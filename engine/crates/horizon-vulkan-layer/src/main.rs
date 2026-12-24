//! M2 start: raw-Vulkan (ash) offscreen render layer probe for Horizon Launcher.
//!
//! One offscreen GPU frame:
//!   1. compute pass: 3D DDA sun-shadow trace (voxel_sun_shadow.comp) into a
//!      storage buffer `lit[160*90]`;
//!   2. render pass with two subpasses: the first draws a gradient to a
//!      TRANSIENT_ATTACHMENT FP16 color image (using LAZILY_ALLOCATED memory
//!      when offered); the second reads it as an INPUT ATTACHMENT and combines
//!      it with the DDA storage buffer to write the final B8G8R8A8 image;
//!   3. copy the final image to a host-visible buffer, verify pixel colors
//!      against the CPU reference and measure the whole frame with timestamp
//!      queries.
//!
//! The probe also checks that shaderFloat16 is usable when enabled: a 64-lane
//! FP16 compute shader must match exactly.
mod m3;

use ash::{vk, Entry, Instance};
use horizon_voxel_probe::{sun_shadow_samples, test_scene, VoxelGrid};
use std::ffi::{c_char, CStr};

const W: u32 = 160;
const H: u32 = 90;
const WG: u32 = 8;
const MAX_DIST: f32 = 64.0;
const SUN_DIR: [f32; 3] = [-0.5, 1.0, 0.2];

#[repr(C)]
struct ComputePush {
    sun_dir: [f32; 3],
    max_dist: f32,
    bounds_min: [f32; 3],
    _pad0: f32,
    bounds_extent: [f32; 3],
    _pad1: f32,
    grid_size: [i32; 3],
    width: u32,
    height: u32,
    _pad2: u32,
    _pad3: u32,
    _pad4: u32,
}
const COMPUTE_PUSH_SIZE: usize = std::mem::size_of::<ComputePush>(); // 80

fn cstr(buf: &[c_char]) -> String {
    unsafe { CStr::from_ptr(buf.as_ptr()) }.to_string_lossy().into_owned()
}

unsafe fn load_shader(device: &ash::Device, bytes: &[u8]) -> Result<vk::ShaderModule, String> {
    if !bytes.len().is_multiple_of(4) {
        return Err("SPIR-V size is not a multiple of 4".into());
    }
    let words: Vec<u32> = bytes
        .chunks_exact(4)
        .map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]]))
        .collect();
    let info = vk::ShaderModuleCreateInfo::default().code(&words);
    device
        .create_shader_module(&info, None)
        .map_err(|e| format!("shader module: {e:?}"))
}

unsafe fn find_mem_type(
    props: &vk::PhysicalDeviceMemoryProperties,
    type_bits: u32,
    flags: vk::MemoryPropertyFlags,
) -> Option<u32> {
    (0..props.memory_type_count).find(|&i| {
        (type_bits & (1 << i)) != 0 && props.memory_types[i as usize].property_flags.contains(flags)
    })
}

unsafe fn make_buffer(
    device: &ash::Device,
    mem_props: &vk::PhysicalDeviceMemoryProperties,
    size: u64,
    usage: vk::BufferUsageFlags,
    flags: vk::MemoryPropertyFlags,
) -> Result<(vk::Buffer, vk::DeviceMemory), String> {
    let info = vk::BufferCreateInfo::default()
        .size(size)
        .usage(usage)
        .sharing_mode(vk::SharingMode::EXCLUSIVE);
    let buf = device
        .create_buffer(&info, None)
        .map_err(|e| format!("create_buffer: {e:?}"))?;
    let req = device.get_buffer_memory_requirements(buf);
    let ty = find_mem_type(mem_props, req.memory_type_bits, flags)
        .ok_or_else(|| "no suitable buffer memory type".to_string())?;
    let mem = device
        .allocate_memory(
            &vk::MemoryAllocateInfo::default()
                .allocation_size(req.size)
                .memory_type_index(ty),
            None,
        )
        .map_err(|e| format!("allocate buffer memory: {e:?}"))?;
    device
        .bind_buffer_memory(buf, mem, 0)
        .map_err(|e| format!("bind buffer memory: {e:?}"))?;
    Ok((buf, mem))
}

/// Creates a 2D DEVICE_LOCAL image. When `prefer_lazy` is set, binds LAZILY_ALLOCATED
/// memory if available (only valid for TRANSIENT_ATTACHMENT images); returns whether it did.
unsafe fn make_image(
    device: &ash::Device,
    mem_props: &vk::PhysicalDeviceMemoryProperties,
    format: vk::Format,
    usage: vk::ImageUsageFlags,
    prefer_lazy: bool,
) -> Result<(vk::Image, vk::DeviceMemory, bool), String> {
    let info = vk::ImageCreateInfo::default()
        .image_type(vk::ImageType::TYPE_2D)
        .format(format)
        .extent(vk::Extent3D {
            width: W,
            height: H,
            depth: 1,
        })
        .mip_levels(1)
        .array_layers(1)
        .samples(vk::SampleCountFlags::TYPE_1)
        .tiling(vk::ImageTiling::OPTIMAL)
        .usage(usage)
        .sharing_mode(vk::SharingMode::EXCLUSIVE)
        .initial_layout(vk::ImageLayout::UNDEFINED);
    let img = device
        .create_image(&info, None)
        .map_err(|e| format!("create_image: {e:?}"))?;
    let req = device.get_image_memory_requirements(img);
    let mut lazy = false;
    let ty = if prefer_lazy {
        if let Some(t) = find_mem_type(mem_props, req.memory_type_bits, vk::MemoryPropertyFlags::LAZILY_ALLOCATED) {
            lazy = true;
            t
        } else {
            find_mem_type(mem_props, req.memory_type_bits, vk::MemoryPropertyFlags::DEVICE_LOCAL)
                .ok_or_else(|| "no device local image memory".to_string())?
        }
    } else {
        find_mem_type(mem_props, req.memory_type_bits, vk::MemoryPropertyFlags::DEVICE_LOCAL)
            .ok_or_else(|| "no device local image memory".to_string())?
    };
    let mem = device
        .allocate_memory(
            &vk::MemoryAllocateInfo::default()
                .allocation_size(req.size)
                .memory_type_index(ty),
            None,
        )
        .map_err(|e| format!("allocate image memory: {e:?}"))?;
    device
        .bind_image_memory(img, mem, 0)
        .map_err(|e| format!("bind image memory: {e:?}"))?;
    Ok((img, mem, lazy))
}

unsafe fn fp16_probe(
    device: &ash::Device,
    queue: vk::Queue,
    mem_props: &vk::PhysicalDeviceMemoryProperties,
    cmd: vk::CommandBuffer,
    fence: vk::Fence,
) -> Result<(), String> {
    let binding = vk::DescriptorSetLayoutBinding::default()
        .binding(0)
        .descriptor_type(vk::DescriptorType::STORAGE_BUFFER)
        .descriptor_count(1)
        .stage_flags(vk::ShaderStageFlags::COMPUTE);
    let bindings = [binding];
    let dsl = device
        .create_descriptor_set_layout(
            &vk::DescriptorSetLayoutCreateInfo::default().bindings(&bindings),
            None,
        )
        .map_err(|e| format!("fp16 dsl: {e:?}"))?;
    let layouts = [dsl];
    let pl = device
        .create_pipeline_layout(
            &vk::PipelineLayoutCreateInfo::default().set_layouts(&layouts),
            None,
        )
        .map_err(|e| format!("fp16 pl: {e:?}"))?;
    let spv: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/fp16_probe.comp.spv"));
    let shader = load_shader(device, spv)?;
    let stage = vk::PipelineShaderStageCreateInfo::default()
        .stage(vk::ShaderStageFlags::COMPUTE)
        .module(shader)
        .name(c"main");
    let cp = vk::ComputePipelineCreateInfo::default().stage(stage).layout(pl);
    let pipeline = match device.create_compute_pipelines(vk::PipelineCache::null(), &[cp], None) {
        Ok(p) => p[0],
        Err((_, e)) => return Err(format!("fp16 pipeline: {e:?}")),
    };
    let bytes = (64 * 4) as u64;
    let host = vk::MemoryPropertyFlags::HOST_VISIBLE | vk::MemoryPropertyFlags::HOST_COHERENT;
    let (buf, mem) = make_buffer(device, mem_props, bytes, vk::BufferUsageFlags::STORAGE_BUFFER, host)?;
    let pool = device
        .create_descriptor_pool(
            &vk::DescriptorPoolCreateInfo::default()
                .pool_sizes(&[vk::DescriptorPoolSize::default()
                    .ty(vk::DescriptorType::STORAGE_BUFFER)
                    .descriptor_count(1)])
                .max_sets(1),
            None,
        )
        .map_err(|e| format!("fp16 pool: {e:?}"))?;
    let set = device
        .allocate_descriptor_sets(
            &vk::DescriptorSetAllocateInfo::default()
                .descriptor_pool(pool)
                .set_layouts(&layouts),
        )
        .map_err(|e| format!("fp16 set: {e:?}"))?[0];
    let binfo = [vk::DescriptorBufferInfo::default().buffer(buf).offset(0).range(bytes)];
    let write = [vk::WriteDescriptorSet::default()
        .dst_set(set)
        .dst_binding(0)
        .descriptor_type(vk::DescriptorType::STORAGE_BUFFER)
        .buffer_info(&binfo)];
    device.update_descriptor_sets(&write, &[]);

    device
        .reset_command_buffer(cmd, vk::CommandBufferResetFlags::empty())
        .map_err(|e| format!("fp16 reset cmd: {e:?}"))?;
    device
        .begin_command_buffer(
            cmd,
            &vk::CommandBufferBeginInfo::default().flags(vk::CommandBufferUsageFlags::ONE_TIME_SUBMIT),
        )
        .map_err(|e| format!("fp16 begin: {e:?}"))?;
    let barrier = vk::BufferMemoryBarrier::default()
        .src_access_mask(vk::AccessFlags::HOST_WRITE)
        .dst_access_mask(vk::AccessFlags::SHADER_WRITE)
        .src_queue_family_index(vk::QUEUE_FAMILY_IGNORED)
        .dst_queue_family_index(vk::QUEUE_FAMILY_IGNORED)
        .buffer(buf)
        .offset(0)
        .size(vk::WHOLE_SIZE);
    device.cmd_pipeline_barrier(
        cmd,
        vk::PipelineStageFlags::HOST,
        vk::PipelineStageFlags::COMPUTE_SHADER,
        vk::DependencyFlags::empty(),
        &[],
        &[barrier],
        &[],
    );
    device.cmd_bind_pipeline(cmd, vk::PipelineBindPoint::COMPUTE, pipeline);
    device.cmd_bind_descriptor_sets(cmd, vk::PipelineBindPoint::COMPUTE, pl, 0, &[set], &[]);
    device.cmd_dispatch(cmd, 1, 1, 1);
    let barrier2 = vk::BufferMemoryBarrier::default()
        .src_access_mask(vk::AccessFlags::SHADER_WRITE)
        .dst_access_mask(vk::AccessFlags::HOST_READ)
        .src_queue_family_index(vk::QUEUE_FAMILY_IGNORED)
        .dst_queue_family_index(vk::QUEUE_FAMILY_IGNORED)
        .buffer(buf)
        .offset(0)
        .size(vk::WHOLE_SIZE);
    device.cmd_pipeline_barrier(
        cmd,
        vk::PipelineStageFlags::COMPUTE_SHADER,
        vk::PipelineStageFlags::HOST,
        vk::DependencyFlags::empty(),
        &[],
        &[barrier2],
        &[],
    );
    device.end_command_buffer(cmd).map_err(|e| format!("fp16 end: {e:?}"))?;
    let cmds = [cmd];
    device
        .queue_submit(queue, &[vk::SubmitInfo::default().command_buffers(&cmds)], fence)
        .map_err(|e| format!("fp16 submit: {e:?}"))?;
    device
        .wait_for_fences(&[fence], true, u64::MAX)
        .map_err(|e| format!("fp16 fence: {e:?}"))?;
    device.reset_fences(&[fence]).map_err(|e| format!("fp16 reset fence: {e:?}"))?;

    let mapped = device
        .map_memory(mem, 0, bytes, vk::MemoryMapFlags::empty())
        .map_err(|e| format!("fp16 map: {e:?}"))?;
    let words = std::slice::from_raw_parts(mapped as *const u32, 64);
    let mut ok = 0u32;
    for (i, &w) in words.iter().enumerate() {
        let a = (i % 8) as f32 * 0.5;
        let expect = (a * a + 1.0f32).to_bits();
        if w == expect {
            ok += 1;
        } else if i < 3 {
            println!("  fp16 lane {i}: got {:#010x} expect {:#010x}", w, expect);
        }
    }
    device.unmap_memory(mem);
    println!("FP16 compute probe (shaderFloat16 enabled, GL_EXT_shader_explicit_arithmetic_types_float16): {ok}/64 lanes match");
    if ok != 64 {
        return Err(format!("FP16 probe mismatch: only {ok}/64 lanes matched"));
    }
    device.destroy_descriptor_pool(pool, None);
    device.destroy_buffer(buf, None);
    device.free_memory(mem, None);
    device.destroy_pipeline(pipeline, None);
    device.destroy_shader_module(shader, None);
    device.destroy_pipeline_layout(pl, None);
    device.destroy_descriptor_set_layout(dsl, None);
    Ok(())
}

unsafe fn run_frame(
    instance: &Instance,
    pd: vk::PhysicalDevice,
    device: &ash::Device,
    queue: vk::Queue,
    qf: u32,
    grid: &VoxelGrid,
    cpu: &[f32],
) -> Result<(), String> {
    let mem_props = instance.get_physical_device_memory_properties(pd);
    let props = instance.get_physical_device_properties(pd);
    let host = vk::MemoryPropertyFlags::HOST_VISIBLE | vk::MemoryPropertyFlags::HOST_COHERENT;

    // Buffer formats: final color and the transient intermediate.
    let final_format = vk::Format::B8G8R8A8_UNORM;
    let fp16_ok = instance
        .get_physical_device_format_properties(pd, vk::Format::R16G16B16A16_SFLOAT)
        .optimal_tiling_features
        .contains(vk::FormatFeatureFlags::COLOR_ATTACHMENT);
    let inter_format = if fp16_ok {
        vk::Format::R16G16B16A16_SFLOAT
    } else {
        vk::Format::R8G8B8A8_UNORM
    };

    let occ: Vec<u32> = grid.occ.iter().map(|&v| v as u32).collect();
    let occ_bytes = (occ.len() * 4) as u64;
    let lit_bytes = (W * H * 4) as u64;
    let out_bytes = (W * H * 4) as u64;
    let (occ_buf, occ_mem) = make_buffer(device, &mem_props, occ_bytes, vk::BufferUsageFlags::STORAGE_BUFFER, host)?;
    let (lit_buf, lit_mem) = make_buffer(device, &mem_props, lit_bytes, vk::BufferUsageFlags::STORAGE_BUFFER, host)?;
    let (out_buf, out_mem) = make_buffer(device, &mem_props, out_bytes, vk::BufferUsageFlags::TRANSFER_DST, host)?;
    let mapped = device
        .map_memory(occ_mem, 0, occ_bytes, vk::MemoryMapFlags::empty())
        .map_err(|e| format!("map occ: {e:?}"))?;
    std::ptr::copy_nonoverlapping(occ.as_ptr(), mapped as *mut u32, occ.len());
    device.unmap_memory(occ_mem);

    // Images: intermediate (TRANSIENT_ATTACHMENT, try LAZILY_ALLOCATED) + final.
    let inter_usage = vk::ImageUsageFlags::TRANSIENT_ATTACHMENT
        | vk::ImageUsageFlags::COLOR_ATTACHMENT
        | vk::ImageUsageFlags::INPUT_ATTACHMENT;
    let (inter_img, inter_mem, lazy) = make_image(device, &mem_props, inter_format, inter_usage, true)?;
    let final_usage = vk::ImageUsageFlags::COLOR_ATTACHMENT | vk::ImageUsageFlags::TRANSFER_SRC;
    let (final_img, final_mem, _) = make_image(device, &mem_props, final_format, final_usage, false)?;
    let view_info = vk::ImageViewCreateInfo::default()
        .view_type(vk::ImageViewType::TYPE_2D)
        .subresource_range(vk::ImageSubresourceRange {
            aspect_mask: vk::ImageAspectFlags::COLOR,
            base_mip_level: 0,
            level_count: 1,
            base_array_layer: 0,
            layer_count: 1,
        });
    let inter_view = device
        .create_image_view(&view_info.image(inter_img).format(inter_format), None)
        .map_err(|e| format!("inter view: {e:?}"))?;
    let final_view = device
        .create_image_view(&view_info.image(final_img).format(final_format), None)
        .map_err(|e| format!("final view: {e:?}"))?;

    // --- Render pass: 2 subpasses (transient -> input attachment -> final). ---
    let att_final = vk::AttachmentDescription::default()
        .format(final_format)
        .samples(vk::SampleCountFlags::TYPE_1)
        .load_op(vk::AttachmentLoadOp::CLEAR)
        .store_op(vk::AttachmentStoreOp::STORE)
        .stencil_load_op(vk::AttachmentLoadOp::DONT_CARE)
        .stencil_store_op(vk::AttachmentStoreOp::DONT_CARE)
        .initial_layout(vk::ImageLayout::UNDEFINED)
        .final_layout(vk::ImageLayout::TRANSFER_SRC_OPTIMAL);
    let att_inter = vk::AttachmentDescription::default()
        .format(inter_format)
        .samples(vk::SampleCountFlags::TYPE_1)
        .load_op(vk::AttachmentLoadOp::CLEAR)
        .store_op(vk::AttachmentStoreOp::STORE) // read by subpass 1 as input attachment
        .stencil_load_op(vk::AttachmentLoadOp::DONT_CARE)
        .stencil_store_op(vk::AttachmentStoreOp::DONT_CARE)
        .initial_layout(vk::ImageLayout::UNDEFINED)
        .final_layout(vk::ImageLayout::COLOR_ATTACHMENT_OPTIMAL);
    let attachments = [att_final, att_inter];

    let color0 = [vk::AttachmentReference::default()
        .attachment(1)
        .layout(vk::ImageLayout::COLOR_ATTACHMENT_OPTIMAL)];
    let color1 = [vk::AttachmentReference::default()
        .attachment(0)
        .layout(vk::ImageLayout::COLOR_ATTACHMENT_OPTIMAL)];
    let input1 = [vk::AttachmentReference::default()
        .attachment(1)
        .layout(vk::ImageLayout::SHADER_READ_ONLY_OPTIMAL)];
    let subpasses = [
        vk::SubpassDescription::default()
            .pipeline_bind_point(vk::PipelineBindPoint::GRAPHICS)
            .color_attachments(&color0),
        vk::SubpassDescription::default()
            .pipeline_bind_point(vk::PipelineBindPoint::GRAPHICS)
            .input_attachments(&input1)
            .color_attachments(&color1),
    ];
    let deps = [
        vk::SubpassDependency::default()
            .src_subpass(vk::SUBPASS_EXTERNAL)
            .dst_subpass(0)
            .src_stage_mask(vk::PipelineStageFlags::TOP_OF_PIPE)
            .dst_stage_mask(vk::PipelineStageFlags::COLOR_ATTACHMENT_OUTPUT)
            .src_access_mask(vk::AccessFlags::empty())
            .dst_access_mask(vk::AccessFlags::COLOR_ATTACHMENT_WRITE),
        vk::SubpassDependency::default()
            .src_subpass(0)
            .dst_subpass(1)
            .src_stage_mask(vk::PipelineStageFlags::COLOR_ATTACHMENT_OUTPUT)
            .dst_stage_mask(vk::PipelineStageFlags::FRAGMENT_SHADER)
            .src_access_mask(vk::AccessFlags::COLOR_ATTACHMENT_WRITE)
            .dst_access_mask(vk::AccessFlags::INPUT_ATTACHMENT_READ)
            .dependency_flags(vk::DependencyFlags::BY_REGION),
        vk::SubpassDependency::default()
            .src_subpass(1)
            .dst_subpass(vk::SUBPASS_EXTERNAL)
            .src_stage_mask(vk::PipelineStageFlags::COLOR_ATTACHMENT_OUTPUT)
            .dst_stage_mask(vk::PipelineStageFlags::TRANSFER)
            .src_access_mask(vk::AccessFlags::COLOR_ATTACHMENT_WRITE)
            .dst_access_mask(vk::AccessFlags::TRANSFER_READ),
    ];
    let rp_info = vk::RenderPassCreateInfo::default()
        .attachments(&attachments)
        .subpasses(&subpasses)
        .dependencies(&deps);
    let render_pass = device
        .create_render_pass(&rp_info, None)
        .map_err(|e| format!("render pass: {e:?}"))?;
    let fb_atts = [final_view, inter_view];
    let fb = device
        .create_framebuffer(
            &vk::FramebufferCreateInfo::default()
                .render_pass(render_pass)
                .attachments(&fb_atts)
                .width(W)
                .height(H)
                .layers(1),
            None,
        )
        .map_err(|e| format!("framebuffer: {e:?}"))?;

    // --- Shaders. ---
    let sh_comp = load_shader(device, include_bytes!(concat!(env!("OUT_DIR"), "/voxel_sun_shadow.comp.spv")))?;
    let sh_grad_v = load_shader(device, include_bytes!(concat!(env!("OUT_DIR"), "/voxel_frame_grad.vert.spv")))?;
    let sh_grad_f = load_shader(device, include_bytes!(concat!(env!("OUT_DIR"), "/voxel_frame_grad.frag.spv")))?;
    let sh_final_f = load_shader(device, include_bytes!(concat!(env!("OUT_DIR"), "/voxel_frame.frag.spv")))?;

    // --- Compute pipeline (DDA). ---
    let comp_bindings = [
        vk::DescriptorSetLayoutBinding::default()
            .binding(0)
            .descriptor_type(vk::DescriptorType::STORAGE_BUFFER)
            .descriptor_count(1)
            .stage_flags(vk::ShaderStageFlags::COMPUTE),
        vk::DescriptorSetLayoutBinding::default()
            .binding(1)
            .descriptor_type(vk::DescriptorType::STORAGE_BUFFER)
            .descriptor_count(1)
            .stage_flags(vk::ShaderStageFlags::COMPUTE),
    ];
    let comp_dsl = device
        .create_descriptor_set_layout(
            &vk::DescriptorSetLayoutCreateInfo::default().bindings(&comp_bindings),
            None,
        )
        .map_err(|e| format!("comp dsl: {e:?}"))?;
    let comp_sets = [comp_dsl];
    let comp_push = [vk::PushConstantRange::default()
        .stage_flags(vk::ShaderStageFlags::COMPUTE)
        .offset(0)
        .size(COMPUTE_PUSH_SIZE as u32)];
    let comp_pl = device
        .create_pipeline_layout(
            &vk::PipelineLayoutCreateInfo::default()
                .set_layouts(&comp_sets)
                .push_constant_ranges(&comp_push),
            None,
        )
        .map_err(|e| format!("comp pl: {e:?}"))?;
    let comp_stage = vk::PipelineShaderStageCreateInfo::default()
        .stage(vk::ShaderStageFlags::COMPUTE)
        .module(sh_comp)
        .name(c"main");
    let comp_pipeline = match device.create_compute_pipelines(
        vk::PipelineCache::null(),
        &[vk::ComputePipelineCreateInfo::default().stage(comp_stage).layout(comp_pl)],
        None,
    ) {
        Ok(p) => p[0],
        Err((_, e)) => return Err(format!("comp pipeline: {e:?}")),
    };

    // --- Graphics pipeline 0: gradient into the transient attachment. ---
    let pl0_info = vk::PipelineLayoutCreateInfo::default();
    let pl0 = device
        .create_pipeline_layout(&pl0_info, None)
        .map_err(|e| format!("pl0: {e:?}"))?;
    let grad_stages = [
        vk::PipelineShaderStageCreateInfo::default()
            .stage(vk::ShaderStageFlags::VERTEX)
            .module(sh_grad_v)
            .name(c"main"),
        vk::PipelineShaderStageCreateInfo::default()
            .stage(vk::ShaderStageFlags::FRAGMENT)
            .module(sh_grad_f)
            .name(c"main"),
    ];
    let dyn_states = [vk::DynamicState::VIEWPORT, vk::DynamicState::SCISSOR];
    let io0 = [vk::PipelineColorBlendAttachmentState::default()
        .blend_enable(false)
        .color_write_mask(vk::ColorComponentFlags::RGBA)];
    let vp0 = vk::PipelineViewportStateCreateInfo::default()
        .viewport_count(1)
        .scissor_count(1);
    let grad_pipeline = device
        .create_graphics_pipelines(
            vk::PipelineCache::null(),
            &[vk::GraphicsPipelineCreateInfo::default()
                .stages(&grad_stages)
                .vertex_input_state(&vk::PipelineVertexInputStateCreateInfo::default())
                .input_assembly_state(
                    &vk::PipelineInputAssemblyStateCreateInfo::default().topology(vk::PrimitiveTopology::TRIANGLE_LIST),
                )
                .viewport_state(&vp0)
                .rasterization_state(
                    &vk::PipelineRasterizationStateCreateInfo::default()
                        .polygon_mode(vk::PolygonMode::FILL)
                        .cull_mode(vk::CullModeFlags::NONE)
                        .front_face(vk::FrontFace::COUNTER_CLOCKWISE)
                        .line_width(1.0),
                )
                .multisample_state(
                    &vk::PipelineMultisampleStateCreateInfo::default()
                        .rasterization_samples(vk::SampleCountFlags::TYPE_1),
                )
                .color_blend_state(
                    &vk::PipelineColorBlendStateCreateInfo::default().attachments(&io0),
                )
                .dynamic_state(&vk::PipelineDynamicStateCreateInfo::default().dynamic_states(&dyn_states))
                .layout(pl0)
                .render_pass(render_pass)
                .subpass(0)],
            None,
        )
        .map_err(|(_, e)| format!("grad pipeline: {e:?}"))?[0];

    // --- Graphics pipeline 1: input attachment + DDA lit buffer -> final. ---
    let frag_bindings = [
        vk::DescriptorSetLayoutBinding::default()
            .binding(0)
            .descriptor_type(vk::DescriptorType::STORAGE_BUFFER)
            .descriptor_count(1)
            .stage_flags(vk::ShaderStageFlags::FRAGMENT),
        vk::DescriptorSetLayoutBinding::default()
            .binding(1)
            .descriptor_type(vk::DescriptorType::INPUT_ATTACHMENT)
            .descriptor_count(1)
            .stage_flags(vk::ShaderStageFlags::FRAGMENT),
    ];
    let frag_dsl = device
        .create_descriptor_set_layout(
            &vk::DescriptorSetLayoutCreateInfo::default().bindings(&frag_bindings),
            None,
        )
        .map_err(|e| format!("frag dsl: {e:?}"))?;
    let frag_sets = [frag_dsl];
    let frag_push = [vk::PushConstantRange::default()
        .stage_flags(vk::ShaderStageFlags::FRAGMENT)
        .offset(0)
        .size(8)];
    let frag_pl = device
        .create_pipeline_layout(
            &vk::PipelineLayoutCreateInfo::default()
                .set_layouts(&frag_sets)
                .push_constant_ranges(&frag_push),
            None,
        )
        .map_err(|e| format!("frag pl: {e:?}"))?;
    let final_stages = [
        vk::PipelineShaderStageCreateInfo::default()
            .stage(vk::ShaderStageFlags::VERTEX)
            .module(sh_grad_v)
            .name(c"main"),
        vk::PipelineShaderStageCreateInfo::default()
            .stage(vk::ShaderStageFlags::FRAGMENT)
            .module(sh_final_f)
            .name(c"main"),
    ];
    let io1 = [vk::PipelineColorBlendAttachmentState::default()
        .blend_enable(false)
        .color_write_mask(vk::ColorComponentFlags::RGBA)];
    let vp1 = vk::PipelineViewportStateCreateInfo::default()
        .viewport_count(1)
        .scissor_count(1);
    let final_pipeline = device
        .create_graphics_pipelines(
            vk::PipelineCache::null(),
            &[vk::GraphicsPipelineCreateInfo::default()
                .stages(&final_stages)
                .vertex_input_state(&vk::PipelineVertexInputStateCreateInfo::default())
                .input_assembly_state(
                    &vk::PipelineInputAssemblyStateCreateInfo::default().topology(vk::PrimitiveTopology::TRIANGLE_LIST),
                )
                .viewport_state(&vp1)
                .rasterization_state(
                    &vk::PipelineRasterizationStateCreateInfo::default()
                        .polygon_mode(vk::PolygonMode::FILL)
                        .cull_mode(vk::CullModeFlags::NONE)
                        .front_face(vk::FrontFace::COUNTER_CLOCKWISE)
                        .line_width(1.0),
                )
                .multisample_state(
                    &vk::PipelineMultisampleStateCreateInfo::default()
                        .rasterization_samples(vk::SampleCountFlags::TYPE_1),
                )
                .color_blend_state(
                    &vk::PipelineColorBlendStateCreateInfo::default().attachments(&io1),
                )
                .dynamic_state(&vk::PipelineDynamicStateCreateInfo::default().dynamic_states(&dyn_states))
                .layout(frag_pl)
                .render_pass(render_pass)
                .subpass(1)],
            None,
        )
        .map_err(|(_, e)| format!("final pipeline: {e:?}"))?[0];

    // --- Descriptor pool + sets. ---
    let pool_sizes = [
        vk::DescriptorPoolSize::default()
            .ty(vk::DescriptorType::STORAGE_BUFFER)
            .descriptor_count(3),
        vk::DescriptorPoolSize::default()
            .ty(vk::DescriptorType::INPUT_ATTACHMENT)
            .descriptor_count(1),
    ];
    let pool = device
        .create_descriptor_pool(
            &vk::DescriptorPoolCreateInfo::default()
                .pool_sizes(&pool_sizes)
                .max_sets(2),
            None,
        )
        .map_err(|e| format!("pool: {e:?}"))?;
    let comp_alloc = [comp_dsl];
    let frag_alloc = [frag_dsl];
    let comp_set = device
        .allocate_descriptor_sets(
            &vk::DescriptorSetAllocateInfo::default()
                .descriptor_pool(pool)
                .set_layouts(&comp_alloc),
        )
        .map_err(|e| format!("comp set: {e:?}"))?[0];
    let frag_set = device
        .allocate_descriptor_sets(
            &vk::DescriptorSetAllocateInfo::default()
                .descriptor_pool(pool)
                .set_layouts(&frag_alloc),
        )
        .map_err(|e| format!("frag set: {e:?}"))?[0];

    let occ_info = [vk::DescriptorBufferInfo::default().buffer(occ_buf).offset(0).range(occ_bytes)];
    let lit_info = [vk::DescriptorBufferInfo::default().buffer(lit_buf).offset(0).range(lit_bytes)];
    let comp_writes = [
        vk::WriteDescriptorSet::default()
            .dst_set(comp_set)
            .dst_binding(0)
            .descriptor_type(vk::DescriptorType::STORAGE_BUFFER)
            .buffer_info(&occ_info),
        vk::WriteDescriptorSet::default()
            .dst_set(comp_set)
            .dst_binding(1)
            .descriptor_type(vk::DescriptorType::STORAGE_BUFFER)
            .buffer_info(&lit_info),
    ];
    device.update_descriptor_sets(&comp_writes, &[]);
    let input_image_info = [vk::DescriptorImageInfo::default()
        .image_view(inter_view)
        .image_layout(vk::ImageLayout::SHADER_READ_ONLY_OPTIMAL)];
    let frag_writes = [
        vk::WriteDescriptorSet::default()
            .dst_set(frag_set)
            .dst_binding(0)
            .descriptor_type(vk::DescriptorType::STORAGE_BUFFER)
            .buffer_info(&lit_info),
        vk::WriteDescriptorSet::default()
            .dst_set(frag_set)
            .dst_binding(1)
            .descriptor_type(vk::DescriptorType::INPUT_ATTACHMENT)
            .image_info(&input_image_info),
    ];
    device.update_descriptor_sets(&frag_writes, &[]);

    // --- Command pool / buffer / fence / query pool. ---
    let cmd_pool = device
        .create_command_pool(
            &vk::CommandPoolCreateInfo::default()
                .queue_family_index(qf)
                .flags(vk::CommandPoolCreateFlags::RESET_COMMAND_BUFFER),
            None,
        )
        .map_err(|e| format!("cmd pool: {e:?}"))?;
    let cmd = device
        .allocate_command_buffers(
            &vk::CommandBufferAllocateInfo::default()
                .command_pool(cmd_pool)
                .level(vk::CommandBufferLevel::PRIMARY)
                .command_buffer_count(1),
        )
        .map_err(|e| format!("alloc cmd: {e:?}"))?[0];
    let fence = device
        .create_fence(&vk::FenceCreateInfo::default(), None)
        .map_err(|e| format!("fence: {e:?}"))?;
    let timestamp_ok = instance.get_physical_device_queue_family_properties(pd)[qf as usize].timestamp_valid_bits > 0;
    let query_pool = if timestamp_ok {
        Some(
            device
                .create_query_pool(
                    &vk::QueryPoolCreateInfo::default()
                        .query_type(vk::QueryType::TIMESTAMP)
                        .query_count(2),
                    None,
                )
                .map_err(|e| format!("query pool: {e:?}"))?,
        )
    } else {
        None
    };

    let size = grid.size;
    let cpush = ComputePush {
        sun_dir: SUN_DIR,
        max_dist: MAX_DIST,
        bounds_min: [0.0, 2.0, 0.0],
        _pad0: 0.0,
        bounds_extent: [32.0, 0.0, 32.0],
        _pad1: 0.0,
        grid_size: [size[0] as i32, size[1] as i32, size[2] as i32],
        width: W,
        height: H,
        _pad2: 0,
        _pad3: 0,
        _pad4: 0,
    };
    let cpush_bytes = std::slice::from_raw_parts(&cpush as *const ComputePush as *const u8, COMPUTE_PUSH_SIZE);
    let fpush: [u32; 2] = [W, H];
    let fpush_bytes = std::slice::from_raw_parts(fpush.as_ptr() as *const u8, 8);
    let clears = [
        vk::ClearValue { color: vk::ClearColorValue { float32: [0.0, 0.0, 0.0, 1.0] } },
        vk::ClearValue { color: vk::ClearColorValue { float32: [0.0, 0.0, 0.0, 0.0] } },
    ];
    let viewport = vk::Viewport {
        x: 0.0,
        y: 0.0,
        width: W as f32,
        height: H as f32,
        min_depth: 0.0,
        max_depth: 1.0,
    };
    let scissor = vk::Rect2D {
        offset: vk::Offset2D { x: 0, y: 0 },
        extent: vk::Extent2D { width: W, height: H },
    };

    let record = |with_timestamps: bool| -> Result<(), String> {
        device
            .reset_command_buffer(cmd, vk::CommandBufferResetFlags::empty())
            .map_err(|e| format!("reset cmd: {e:?}"))?;
        device
            .begin_command_buffer(
                cmd,
                &vk::CommandBufferBeginInfo::default().flags(vk::CommandBufferUsageFlags::ONE_TIME_SUBMIT),
            )
            .map_err(|e| format!("begin cmd: {e:?}"))?;

        let occ_barrier = vk::BufferMemoryBarrier::default()
            .src_access_mask(vk::AccessFlags::HOST_WRITE)
            .dst_access_mask(vk::AccessFlags::SHADER_READ)
            .src_queue_family_index(vk::QUEUE_FAMILY_IGNORED)
            .dst_queue_family_index(vk::QUEUE_FAMILY_IGNORED)
            .buffer(occ_buf)
            .offset(0)
            .size(vk::WHOLE_SIZE);
        device.cmd_pipeline_barrier(
            cmd,
            vk::PipelineStageFlags::HOST,
            vk::PipelineStageFlags::COMPUTE_SHADER,
            vk::DependencyFlags::empty(),
            &[],
            &[occ_barrier],
            &[],
        );

        if with_timestamps {
            if let Some(qp) = query_pool {
                device.cmd_reset_query_pool(cmd, qp, 0, 2);
                device.cmd_write_timestamp(cmd, vk::PipelineStageFlags::TOP_OF_PIPE, qp, 0);
            }
        }

        // 1) Compute DDA.
        device.cmd_bind_pipeline(cmd, vk::PipelineBindPoint::COMPUTE, comp_pipeline);
        device.cmd_bind_descriptor_sets(cmd, vk::PipelineBindPoint::COMPUTE, comp_pl, 0, &[comp_set], &[]);
        device.cmd_push_constants(cmd, comp_pl, vk::ShaderStageFlags::COMPUTE, 0, cpush_bytes);
        device.cmd_dispatch(cmd, W.div_ceil(WG), H.div_ceil(WG), 1);

        // Compute writes lit[] -> subpass 1 fragment shader reads it.
        let lit_barrier = vk::BufferMemoryBarrier::default()
            .src_access_mask(vk::AccessFlags::SHADER_WRITE)
            .dst_access_mask(vk::AccessFlags::SHADER_READ)
            .src_queue_family_index(vk::QUEUE_FAMILY_IGNORED)
            .dst_queue_family_index(vk::QUEUE_FAMILY_IGNORED)
            .buffer(lit_buf)
            .offset(0)
            .size(vk::WHOLE_SIZE);
        device.cmd_pipeline_barrier(
            cmd,
            vk::PipelineStageFlags::COMPUTE_SHADER,
            vk::PipelineStageFlags::FRAGMENT_SHADER,
            vk::DependencyFlags::empty(),
            &[],
            &[lit_barrier],
            &[],
        );

        // 2) Render pass with two subpasses.
        device.cmd_begin_render_pass(
            cmd,
            &vk::RenderPassBeginInfo::default()
                .render_pass(render_pass)
                .framebuffer(fb)
                .render_area(scissor)
                .clear_values(&clears),
            vk::SubpassContents::INLINE,
        );
        device.cmd_bind_pipeline(cmd, vk::PipelineBindPoint::GRAPHICS, grad_pipeline);
        device.cmd_set_viewport(cmd, 0, &[viewport]);
        device.cmd_set_scissor(cmd, 0, &[scissor]);
        device.cmd_draw(cmd, 3, 1, 0, 0);

        device.cmd_next_subpass(cmd, vk::SubpassContents::INLINE);
        device.cmd_bind_pipeline(cmd, vk::PipelineBindPoint::GRAPHICS, final_pipeline);
        device.cmd_bind_descriptor_sets(cmd, vk::PipelineBindPoint::GRAPHICS, frag_pl, 0, &[frag_set], &[]);
        device.cmd_push_constants(cmd, frag_pl, vk::ShaderStageFlags::FRAGMENT, 0, fpush_bytes);
        device.cmd_set_viewport(cmd, 0, &[viewport]);
        device.cmd_set_scissor(cmd, 0, &[scissor]);
        device.cmd_draw(cmd, 3, 1, 0, 0);
        device.cmd_end_render_pass(cmd);

        // 3) Copy the final image to the host-visible buffer.
        let region = [vk::BufferImageCopy::default()
            .buffer_offset(0)
            .buffer_row_length(0)
            .buffer_image_height(0)
            .image_subresource(
                vk::ImageSubresourceLayers::default()
                    .aspect_mask(vk::ImageAspectFlags::COLOR)
                    .mip_level(0)
                    .base_array_layer(0)
                    .layer_count(1),
            )
            .image_offset(vk::Offset3D { x: 0, y: 0, z: 0 })
            .image_extent(vk::Extent3D { width: W, height: H, depth: 1 })];
        device.cmd_copy_image_to_buffer(
            cmd,
            final_img,
            vk::ImageLayout::TRANSFER_SRC_OPTIMAL,
            out_buf,
            &region,
        );
        let out_barrier = vk::BufferMemoryBarrier::default()
            .src_access_mask(vk::AccessFlags::TRANSFER_WRITE)
            .dst_access_mask(vk::AccessFlags::HOST_READ)
            .src_queue_family_index(vk::QUEUE_FAMILY_IGNORED)
            .dst_queue_family_index(vk::QUEUE_FAMILY_IGNORED)
            .buffer(out_buf)
            .offset(0)
            .size(vk::WHOLE_SIZE);
        device.cmd_pipeline_barrier(
            cmd,
            vk::PipelineStageFlags::TRANSFER,
            vk::PipelineStageFlags::HOST,
            vk::DependencyFlags::empty(),
            &[],
            &[out_barrier],
            &[],
        );

        if with_timestamps {
            if let Some(qp) = query_pool {
                device.cmd_write_timestamp(cmd, vk::PipelineStageFlags::BOTTOM_OF_PIPE, qp, 1);
            }
        }
        device.end_command_buffer(cmd).map_err(|e| format!("end cmd: {e:?}"))?;
        let cmds = [cmd];
        device
            .queue_submit(queue, &[vk::SubmitInfo::default().command_buffers(&cmds)], fence)
            .map_err(|e| format!("submit: {e:?}"))?;
        device
            .wait_for_fences(&[fence], true, u64::MAX)
            .map_err(|e| format!("fence: {e:?}"))?;
        device.reset_fences(&[fence]).map_err(|e| format!("reset fence: {e:?}"))?;
        Ok(())
    };

    record(false)?; // warm-up

    // Readback + verify.
    let mapped = device
        .map_memory(out_mem, 0, out_bytes, vk::MemoryMapFlags::empty())
        .map_err(|e| format!("map out: {e:?}"))?;
    let pixels = std::slice::from_raw_parts(mapped as *const u8, (W * H * 4) as usize);
    let mut lit_count = 0u32;
    let mut mismatches = 0u32;
    let mut g_min = 255u8;
    let mut g_max = 0u8;
    let mut seen = [false; 256];
    for i in 0..(W * H) as usize {
        let b = pixels[i * 4];
        let g = pixels[i * 4 + 1];
        let r = pixels[i * 4 + 2];
        let _ = (b, r);
        let gpu_lit = g > 100;
        if gpu_lit {
            lit_count += 1;
            g_min = g_min.min(g);
            g_max = g_max.max(g);
            seen[g as usize] = true;
        }
        let expect = cpu[i] > 0.5;
        if gpu_lit != expect {
            mismatches += 1;
        }
    }
    let distinct = seen.iter().filter(|&&v| v).count();
    device.unmap_memory(out_mem);

    println!("M2 offscreen raw-Vulkan layer probe (ash):");
    println!(
        "  attachments: final B8G8R8A8_UNORM {W}x{H}; intermediate {} {W}x{H} (TRANSIENT_ATTACHMENT, memory={})",
        if fp16_ok { "R16G16B16A16_SFLOAT" } else { "R8G8B8A8_UNORM (FP16 attachment unsupported)" },
        if lazy { "LAZILY_ALLOCATED" } else { "DEVICE_LOCAL (lazy unavailable)" }
    );
    println!("  subpasses: 2 (0: gradient -> transient; 1: input attachment + compute DDA SSBO -> final)");
    println!(
        "  pixels: lit={} shadowed={} mismatches_vs_cpu={} | lit green range {}..{} distinct={} (gradient from input attachment)",
        lit_count,
        W * H - lit_count,
        mismatches,
        g_min,
        g_max,
        distinct
    );

    if let Some(qp) = query_pool {
        let mut samples = Vec::new();
        for _ in 0..5 {
            record(true)?;
            let mut data = [0u64; 2];
            device
                .get_query_pool_results(
                    qp,
                    0,
                    &mut data,
                    vk::QueryResultFlags::TYPE_64 | vk::QueryResultFlags::WAIT,
                )
                .map_err(|e| format!("query results: {e:?}"))?;
            let ticks = data[1].saturating_sub(data[0]) as f64;
            samples.push(ticks * props.limits.timestamp_period as f64);
        }
        let min = samples.iter().cloned().fold(f64::INFINITY, f64::min);
        let avg = samples.iter().sum::<f64>() / samples.len() as f64;
        println!(
            "  GPU frame time (timestamp queries, 5 frames, compute DDA + 2 subpasses + copy): min={:.2} us avg={:.2} us",
            min / 1000.0,
            avg / 1000.0
        );
    } else {
        println!("  GPU frame time: timestamp queries unsupported");
    }

    // Teardown (best effort).
    device.destroy_query_pool(query_pool.unwrap_or(vk::QueryPool::null()), None);
    device.destroy_fence(fence, None);
    device.destroy_command_pool(cmd_pool, None);
    device.destroy_descriptor_pool(pool, None);
    device.destroy_pipeline(final_pipeline, None);
    device.destroy_pipeline(grad_pipeline, None);
    device.destroy_pipeline(comp_pipeline, None);
    device.destroy_pipeline_layout(frag_pl, None);
    device.destroy_pipeline_layout(pl0, None);
    device.destroy_pipeline_layout(comp_pl, None);
    device.destroy_descriptor_set_layout(frag_dsl, None);
    device.destroy_descriptor_set_layout(comp_dsl, None);
    device.destroy_shader_module(sh_final_f, None);
    device.destroy_shader_module(sh_grad_f, None);
    device.destroy_shader_module(sh_grad_v, None);
    device.destroy_shader_module(sh_comp, None);
    device.destroy_framebuffer(fb, None);
    device.destroy_render_pass(render_pass, None);
    device.destroy_image_view(final_view, None);
    device.destroy_image_view(inter_view, None);
    device.destroy_image(final_img, None);
    device.free_memory(final_mem, None);
    device.destroy_image(inter_img, None);
    device.free_memory(inter_mem, None);
    device.destroy_buffer(out_buf, None);
    device.free_memory(out_mem, None);
    device.destroy_buffer(lit_buf, None);
    device.free_memory(lit_mem, None);
    device.destroy_buffer(occ_buf, None);
    device.free_memory(occ_mem, None);

    if mismatches != 0 || distinct <= 1 {
        return Err(format!(
            "frame verification failed: mismatches={mismatches}, distinct_green={distinct} (fp16_attachment={fp16_ok})"
        ));
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
unsafe fn run_m3(
    device: &ash::Device,
    queue: vk::Queue,
    qf: u32,
    mem_props: &vk::PhysicalDeviceMemoryProperties,
    cmd: vk::CommandBuffer,
    fence: vk::Fence,
    timestamp_period: f32,
    timestamp_ok: bool,
) -> Result<(), String> {
    let extent = vk::Extent2D {
        width: m3::M3_WIDTH,
        height: m3::M3_HEIGHT,
    };
    let mut renderer = m3::M3Renderer::new(
        device,
        mem_props,
        qf,
        extent,
        if timestamp_ok { timestamp_period } else { 0.0 },
        true,
        true,
    )?;

    let render = |renderer: &mut m3::M3Renderer, timestamps: bool| -> Result<(), String> {
        device
            .reset_command_buffer(cmd, vk::CommandBufferResetFlags::empty())
            .map_err(|e| format!("m3 reset cmd: {e:?}"))?;
        device
            .begin_command_buffer(
                cmd,
                &vk::CommandBufferBeginInfo::default()
                    .flags(vk::CommandBufferUsageFlags::ONE_TIME_SUBMIT),
            )
            .map_err(|e| format!("m3 begin cmd: {e:?}"))?;
        renderer.record(cmd, timestamps);
        device
            .end_command_buffer(cmd)
            .map_err(|e| format!("m3 end cmd: {e:?}"))?;
        device
            .reset_fences(&[fence])
            .map_err(|e| format!("m3 reset fence: {e:?}"))?;
        device
            .queue_submit(
                queue,
                &[vk::SubmitInfo::default().command_buffers(&[cmd])],
                fence,
            )
            .map_err(|e| format!("m3 submit: {e:?}"))?;
        device
            .wait_for_fences(&[fence], true, u64::MAX)
            .map_err(|e| format!("m3 fence: {e:?}"))?;
        Ok(())
    };

    // Warm up (layout transition, pipelines, exposure adaptation), collecting
    // per-group GPU times from frame 2 onwards.
    let mut samples: Vec<[f64; 6]> = Vec::new();
    for frame in 0..10 {
        render(&mut renderer, timestamp_ok)?;
        if frame >= 2 {
            if let Some(t) = renderer.timings(device) {
                samples.push(t);
            }
        }
    }
    let on_pixels = renderer.readback(device)?;
    renderer.set_reflections(false);
    render(&mut renderer, false)?;
    let off_pixels = renderer.readback(device)?;

    // Debug views: SSR buffer, voxel fallback, shaded scene, world normals.
    renderer.set_reflections(true);
    for mode in 1..=6u32 {
        renderer.set_debug(mode);
        render(&mut renderer, false)?;
        let pixels = renderer.readback(device)?;
        write_png(
            &format!("/tmp/opencode/v17-m3-debug{mode}.png"),
            extent.width,
            extent.height,
            &pixels,
        )?;
        if mode == 5 {
            let total = pixels.len() / 4;
            let geom = pixels.chunks_exact(4).filter(|p| p[0] >= 200).count();
            let sky = pixels
                .chunks_exact(4)
                .filter(|p| p[0] > 20 && p[0] < 200)
                .count();
            println!(
                "  voxel-DDA fallback coverage: geometry={geom}/{total} ({:.1}%), sky={sky}/{total} ({:.1}%)",
                100.0 * geom as f64 / total as f64,
                100.0 * sky as f64 / total as f64
            );
        } else if mode == 6 {
            let hits = pixels.chunks_exact(4).filter(|p| p[0] > 128).count();
            let total = pixels.len() / 4;
            println!(
                "  Hi-Z SSR coverage: {hits}/{total} pixels ({:.1}%)",
                100.0 * hits as f64 / total as f64
            );
        }
    }
    renderer.set_debug(0);

    let groups = [
        "gbuffer",
        "hiz+ssr",
        "voxel-dda",
        "composite",
        "bloom",
        "exposure+tonemap",
    ];
    println!("M3 prototype ({}x{}, FP16 G-buffer, Hi-Z SSR + voxel-DDA fallback + AgX/bloom/auto-exposure):", extent.width, extent.height);
    if samples.is_empty() {
        println!("  GPU time per group: timestamp queries unavailable");
    } else {
        let mut mins = [f64::INFINITY; 6];
        let mut avgs = [0.0f64; 6];
        for s in &samples {
            for i in 0..6 {
                mins[i] = mins[i].min(s[i]);
                avgs[i] += s[i];
            }
        }
        for avg in &mut avgs {
            *avg /= samples.len() as f64;
        }
        let total_min: f64 = mins.iter().sum();
        let total_avg: f64 = avgs.iter().sum();
        print!("  GPU time per group (us, {} frames, min/avg):", samples.len());
        for i in 0..6 {
            print!(" {}={:.2}/{:.2}", groups[i], mins[i], avgs[i]);
        }
        println!(" total={total_min:.2}/{total_avg:.2}");
    }

    let mut sum_diff = 0.0f64;
    let mut changed = 0u32;
    let mut sq = 0.0f64;
    let pixels = (extent.width * extent.height) as usize;
    for i in 0..pixels {
        let mut px_diff = 0.0f64;
        for c in 0..3 {
            let a = on_pixels[i * 4 + c] as f64;
            let b = off_pixels[i * 4 + c] as f64;
            px_diff += (a - b).abs();
            sq += (a - b) * (a - b);
        }
        sum_diff += px_diff / 3.0;
        if px_diff / 3.0 > 8.0 {
            changed += 1;
        }
    }
    let mse = sq / (pixels as f64 * 3.0);
    let psnr = if mse > 0.0 {
        10.0 * (255.0f64 * 255.0 / mse).log10()
    } else {
        f64::INFINITY
    };
    println!(
        "  M3 on vs off (old frame path): changed_pixels={changed}/{pixels} ({:.1}%), mean_abs_diff={:.2}, PSNR={psnr:.2} dB",
        100.0 * changed as f64 / pixels as f64,
        sum_diff / pixels as f64
    );
    write_png("/tmp/opencode/v17-m3-on.png", extent.width, extent.height, &on_pixels)?;
    write_png("/tmp/opencode/v17-m3-off.png", extent.width, extent.height, &off_pixels)?;
    println!("  wrote /tmp/opencode/v17-m3-on.png and /tmp/opencode/v17-m3-off.png");
    renderer.destroy(device);
    Ok(())
}

fn crc32(data: &[u8]) -> u32 {
    let mut crc = 0xffff_ffffu32;
    for &byte in data {
        crc ^= byte as u32;
        for _ in 0..8 {
            crc = if crc & 1 != 0 {
                (crc >> 1) ^ 0xedb8_8320
            } else {
                crc >> 1
            };
        }
    }
    !crc
}

fn adler32(data: &[u8]) -> u32 {
    let (mut a, mut b) = (1u32, 0u32);
    for &byte in data {
        a = (a + byte as u32) % 65521;
        b = (b + a) % 65521;
    }
    (b << 16) | a
}

fn push_png_chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    let mut crc_input = kind.to_vec();
    crc_input.extend_from_slice(data);
    out.extend_from_slice(&crc32(&crc_input).to_be_bytes());
}

/// Minimal RGBA8 PNG writer (zlib stored blocks) so the probe has no image
/// dependency; screenshots stay in /tmp/opencode and are not committed.
fn write_png(path: &str, width: u32, height: u32, rgba: &[u8]) -> Result<(), String> {
    let stride = width as usize * 4;
    if rgba.len() != stride * height as usize {
        return Err("png: pixel buffer size mismatch".into());
    }
    let mut raw = Vec::with_capacity((stride + 1) * height as usize);
    for y in 0..height as usize {
        raw.push(0); // filter: none
        raw.extend_from_slice(&rgba[y * stride..(y + 1) * stride]);
    }
    let mut zlib = vec![0x78u8, 0x01];
    let mut offset = 0;
    while offset < raw.len() {
        let chunk = (raw.len() - offset).min(65535);
        let last = offset + chunk == raw.len();
        zlib.push(u8::from(last));
        zlib.extend_from_slice(&(chunk as u16).to_le_bytes());
        zlib.extend_from_slice(&(!(chunk as u16)).to_le_bytes());
        zlib.extend_from_slice(&raw[offset..offset + chunk]);
        offset += chunk;
    }
    zlib.extend_from_slice(&adler32(&raw).to_be_bytes());

    let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
    let mut ihdr = Vec::new();
    ihdr.extend_from_slice(&width.to_be_bytes());
    ihdr.extend_from_slice(&height.to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]); // 8-bit RGBA, deflate, no filter, no interlace
    push_png_chunk(&mut out, b"IHDR", &ihdr);
    push_png_chunk(&mut out, b"IDAT", &zlib);
    push_png_chunk(&mut out, b"IEND", &[]);
    std::fs::write(path, out).map_err(|e| format!("write {path}: {e}"))
}

pub(crate) fn main() {
    let entry = Entry::linked();
    let app = vk::ApplicationInfo::default()
        .application_name(c"horizon-vulkan-layer")
        .engine_name(c"horizon-graphics-rd")
        .api_version(vk::make_api_version(0, 1, 1, 0));
    let instance = unsafe { entry.create_instance(&vk::InstanceCreateInfo::default().application_info(&app), None) }
        .expect("vkCreateInstance failed");
    let pds = unsafe { instance.enumerate_physical_devices() }.expect("enumerate physical devices");
    if pds.is_empty() {
        panic!("no Vulkan physical devices");
    }
    let pd = pds[0];
    unsafe {
        let props = instance.get_physical_device_properties(pd);
        let qfs = instance.get_physical_device_queue_family_properties(pd);
        println!("device: {} | api={}.{}.{}", cstr(&props.device_name),
            vk::api_version_major(props.api_version), vk::api_version_minor(props.api_version), vk::api_version_patch(props.api_version));
        let qf = qfs
            .iter()
            .enumerate()
            .find(|(_, q)| {
                q.queue_flags.contains(vk::QueueFlags::COMPUTE)
                    && q.queue_flags.contains(vk::QueueFlags::GRAPHICS)
            })
            .map(|(i, _)| i as u32)
            .expect("no graphics+compute queue family");

        // Query shaderFloat16, enable it when supported.
        let mut f16 = vk::PhysicalDeviceShaderFloat16Int8Features::default();
        let mut f2 = vk::PhysicalDeviceFeatures2 {
            p_next: &mut f16 as *mut _ as *mut std::ffi::c_void,
            ..Default::default()
        };
        instance.get_physical_device_features2(pd, &mut f2);
        let has_f16 = f16.shader_float16 == vk::TRUE;
        let mut f16_enable = vk::PhysicalDeviceShaderFloat16Int8Features::default();
        if has_f16 {
            f16_enable.shader_float16 = vk::TRUE;
        }
        let prio = [1.0f32];
        let qci = [vk::DeviceQueueCreateInfo::default()
            .queue_family_index(qf)
            .queue_priorities(&prio)];
        let mut dci = vk::DeviceCreateInfo::default().queue_create_infos(&qci);
        if has_f16 {
            dci = dci.push_next(&mut f16_enable);
        }
        let device = instance.create_device(pd, &dci, None).expect("create_device");
        let queue = device.get_device_queue(qf, 0);

        let cmd_pool = device
            .create_command_pool(
                &vk::CommandPoolCreateInfo::default().queue_family_index(qf),
                None,
            )
            .expect("cmd pool");
        let cmd = device
            .allocate_command_buffers(
                &vk::CommandBufferAllocateInfo::default()
                    .command_pool(cmd_pool)
                    .level(vk::CommandBufferLevel::PRIMARY)
                    .command_buffer_count(1),
            )
            .expect("alloc cmd")[0];
        let fence = device
            .create_fence(&vk::FenceCreateInfo::default(), None)
            .expect("fence");
        let mem_props = instance.get_physical_device_memory_properties(pd);

        let mut failed = false;
        let grid = test_scene();
        let cpu = sun_shadow_samples(&grid, [0.0, 2.0, 0.0], [32.0, 2.0, 32.0], W, H, SUN_DIR, MAX_DIST);
        if let Err(e) = run_frame(&instance, pd, &device, queue, qf, &grid, &cpu) {
            eprintln!("M2 FRAME FAILED: {e}");
            failed = true;
        }
        if has_f16 {
            if let Err(e) = fp16_probe(&device, queue, &mem_props, cmd, fence) {
                eprintln!("FP16 PROBE FAILED: {e}");
                failed = true;
            }
        } else {
            println!("FP16 compute probe: shaderFloat16 not supported, skipped");
        }

        let args: Vec<String> = std::env::args().skip(1).collect();
        let skip_m3 = args.iter().any(|a| a == "m2");
        if !skip_m3 {
            let timestamp_ok = qfs[qf as usize].timestamp_valid_bits > 0;
            if let Err(e) = run_m3(
                &device,
                queue,
                qf,
                &mem_props,
                cmd,
                fence,
                props.limits.timestamp_period,
                timestamp_ok,
            ) {
                eprintln!("M3 PROTOTYPE FAILED: {e}");
                failed = true;
            }
        }

        let _ = device.device_wait_idle();
        device.destroy_fence(fence, None);
        device.destroy_command_pool(cmd_pool, None);
        device.destroy_device(None);
        instance.destroy_instance(None);
        if failed {
            std::process::exit(1);
        }
    }
}
