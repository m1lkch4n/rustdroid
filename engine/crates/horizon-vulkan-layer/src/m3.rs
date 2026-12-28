//! M3 reflection/GI/post prototype on raw Vulkan (`ash`).
//!
//! Pass graph (all compute, FP16 colour targets, one command buffer):
//!   gbuffer      primary voxel-DDA ray -> albedo/roughness, normal/metallic,
//!                depth, position, shaded HDR colour
//!   hiz          min-depth pyramid (mip 0 = depth, then 2x2 reductions)
//!   ssr          half-res Hi-Z screen-space reflections (Granite ffx-sssr
//!                algorithm, adapted)
//!   voxel        half-res voxel-DDA reflection fallback for off-screen rays
//!   composite    Fresnel + roughness blur, SSR/voxel/sky mix -> HDR
//!   bloom        threshold + 4 downsamples + 4 tent upsamples (Granite kernels)
//!   luminance    log-luminance reduction + temporal exposure adaptation
//!   tonemap      AgX (Filament port) + bloom + exposure + vignette + grain -> RGBA8
//!
//! The prototype renders the existing M1b/M2 DDA scene (floor with wet/dry
//! roughness, wall, floating block). It is not the world renderer.

use ash::vk;
use horizon_voxel_probe::test_scene;

const WG: u32 = 8;
const BLOOM_LEVELS: usize = 4;
const TIMESTAMP_COUNT: u32 = 7;

pub const M3_WIDTH: u32 = 320;
pub const M3_HEIGHT: u32 = 180;

#[allow(dead_code)] // format/extent are kept for future render-pass views
struct Image {
    image: vk::Image,
    memory: vk::DeviceMemory,
    view: vk::ImageView,
    mip_views: Vec<vk::ImageView>,
    format: vk::Format,
    extent: vk::Extent2D,
}

struct Buffer {
    buffer: vk::Buffer,
    memory: vk::DeviceMemory,
    size: u64,
}

struct Pass {
    pipeline: vk::Pipeline,
    layout: vk::PipelineLayout,
    set_layout: vk::DescriptorSetLayout,
    set: vk::DescriptorSet,
}

#[derive(Clone, Copy)]
enum Desc {
    Sampled(vk::ImageView, vk::Sampler),
    Storage(vk::ImageView),
    StorageBuffer(vk::Buffer),
}

pub struct M3Renderer {
    device: ash::Device,
    extent: vk::Extent2D,
    half: vk::Extent2D,
    timestamp_period: f32,
    reflections: bool,
    debug: u32,
    frame_index: u32,
    first_use: bool,
    pool: vk::DescriptorPool,
    occupancy: Buffer,
    exposure: Buffer,
    g_albedo: Image,
    g_normal: Image,
    g_depth: Image,
    g_position: Image,
    g_color: Image,
    hiz: Image,
    ssr: Image,
    voxel: Image,
    hdr: Image,
    bloom: Vec<Image>,
    ldr: Image,
    samplers: Vec<vk::Sampler>,
    gbuffer_pass: Pass,
    hiz_passes: Vec<Pass>,
    ssr_pass: Pass,
    voxel_pass: Pass,
    composite_pass: Pass,
    bloom_threshold_pass: Pass,
    bloom_down_passes: Vec<Pass>,
    bloom_up_passes: Vec<Pass>,
    luminance_pass: Pass,
    tonemap_pass: Pass,
    query_pool: Option<vk::QueryPool>,
    readback: Option<Buffer>,
}

fn extent_at(base: vk::Extent2D, level: u32) -> vk::Extent2D {
    vk::Extent2D {
        width: (base.width >> level).max(1),
        height: (base.height >> level).max(1),
    }
}

unsafe fn find_mem_type(
    props: &vk::PhysicalDeviceMemoryProperties,
    type_bits: u32,
    flags: vk::MemoryPropertyFlags,
) -> Option<u32> {
    (0..props.memory_type_count).find(|&i| {
        (type_bits & (1 << i)) != 0
            && props.memory_types[i as usize]
                .property_flags
                .contains(flags)
    })
}

unsafe fn create_buffer(
    device: &ash::Device,
    mem_props: &vk::PhysicalDeviceMemoryProperties,
    size: u64,
    usage: vk::BufferUsageFlags,
    flags: vk::MemoryPropertyFlags,
) -> Result<Buffer, String> {
    let buffer = device
        .create_buffer(
            &vk::BufferCreateInfo::default()
                .size(size)
                .usage(usage)
                .sharing_mode(vk::SharingMode::EXCLUSIVE),
            None,
        )
        .map_err(|e| format!("m3 create buffer: {e:?}"))?;
    let req = device.get_buffer_memory_requirements(buffer);
    let ty = find_mem_type(mem_props, req.memory_type_bits, flags)
        .ok_or_else(|| "m3 no buffer memory type".to_string())?;
    let memory = device
        .allocate_memory(
            &vk::MemoryAllocateInfo::default()
                .allocation_size(req.size)
                .memory_type_index(ty),
            None,
        )
        .map_err(|e| format!("m3 alloc buffer memory: {e:?}"))?;
    device
        .bind_buffer_memory(buffer, memory, 0)
        .map_err(|e| format!("m3 bind buffer: {e:?}"))?;
    Ok(Buffer {
        buffer,
        memory,
        size,
    })
}

unsafe fn create_image(
    device: &ash::Device,
    mem_props: &vk::PhysicalDeviceMemoryProperties,
    format: vk::Format,
    extent: vk::Extent2D,
    mips: u32,
    usage: vk::ImageUsageFlags,
    per_mip_views: bool,
) -> Result<Image, String> {
    let image = device
        .create_image(
            &vk::ImageCreateInfo::default()
                .image_type(vk::ImageType::TYPE_2D)
                .format(format)
                .extent(vk::Extent3D {
                    width: extent.width,
                    height: extent.height,
                    depth: 1,
                })
                .mip_levels(mips)
                .array_layers(1)
                .samples(vk::SampleCountFlags::TYPE_1)
                .tiling(vk::ImageTiling::OPTIMAL)
                .usage(usage)
                .sharing_mode(vk::SharingMode::EXCLUSIVE)
                .initial_layout(vk::ImageLayout::UNDEFINED),
            None,
        )
        .map_err(|e| format!("m3 create image: {e:?}"))?;
    let req = device.get_image_memory_requirements(image);
    let ty = find_mem_type(
        mem_props,
        req.memory_type_bits,
        vk::MemoryPropertyFlags::DEVICE_LOCAL,
    )
    .ok_or_else(|| "m3 no image memory type".to_string())?;
    let memory = device
        .allocate_memory(
            &vk::MemoryAllocateInfo::default()
                .allocation_size(req.size)
                .memory_type_index(ty),
            None,
        )
        .map_err(|e| format!("m3 alloc image memory: {e:?}"))?;
    device
        .bind_image_memory(image, memory, 0)
        .map_err(|e| format!("m3 bind image: {e:?}"))?;
    let view = device
        .create_image_view(
            &vk::ImageViewCreateInfo::default()
                .image(image)
                .view_type(vk::ImageViewType::TYPE_2D)
                .format(format)
                .subresource_range(vk::ImageSubresourceRange {
                    aspect_mask: vk::ImageAspectFlags::COLOR,
                    base_mip_level: 0,
                    level_count: mips,
                    base_array_layer: 0,
                    layer_count: 1,
                }),
            None,
        )
        .map_err(|e| format!("m3 image view: {e:?}"))?;
    let mut mip_views = Vec::new();
    if per_mip_views {
        for mip in 0..mips {
            mip_views.push(
                device
                    .create_image_view(
                        &vk::ImageViewCreateInfo::default()
                            .image(image)
                            .view_type(vk::ImageViewType::TYPE_2D)
                            .format(format)
                            .subresource_range(vk::ImageSubresourceRange {
                                aspect_mask: vk::ImageAspectFlags::COLOR,
                                base_mip_level: mip,
                                level_count: 1,
                                base_array_layer: 0,
                                layer_count: 1,
                            }),
                        None,
                    )
                    .map_err(|e| format!("m3 mip view: {e:?}"))?,
            );
        }
    }
    Ok(Image {
        image,
        memory,
        view,
        mip_views,
        format,
        extent,
    })
}

unsafe fn create_sampler(device: &ash::Device, linear: bool) -> Result<vk::Sampler, String> {
    device
        .create_sampler(
            &vk::SamplerCreateInfo::default()
                .mag_filter(if linear {
                    vk::Filter::LINEAR
                } else {
                    vk::Filter::NEAREST
                })
                .min_filter(if linear {
                    vk::Filter::LINEAR
                } else {
                    vk::Filter::NEAREST
                })
                .address_mode_u(vk::SamplerAddressMode::CLAMP_TO_EDGE)
                .address_mode_v(vk::SamplerAddressMode::CLAMP_TO_EDGE)
                .address_mode_w(vk::SamplerAddressMode::CLAMP_TO_EDGE)
                .max_lod(32.0),
            None,
        )
        .map_err(|e| format!("m3 sampler: {e:?}"))
}

unsafe fn make_pass(
    device: &ash::Device,
    pool: vk::DescriptorPool,
    spv: &[u8],
    bindings: &[(u32, vk::DescriptorType, vk::ShaderStageFlags, Desc)],
    push_size: u32,
) -> Result<Pass, String> {
    let dsl_bindings: Vec<_> = bindings
        .iter()
        .map(|(binding, ty, stage, _)| {
            vk::DescriptorSetLayoutBinding::default()
                .binding(*binding)
                .descriptor_type(*ty)
                .descriptor_count(1)
                .stage_flags(*stage)
        })
        .collect();
    let set_layout = device
        .create_descriptor_set_layout(
            &vk::DescriptorSetLayoutCreateInfo::default().bindings(&dsl_bindings),
            None,
        )
        .map_err(|e| format!("m3 dsl: {e:?}"))?;
    let set_layouts = [set_layout];
    let push_range = [vk::PushConstantRange::default()
        .stage_flags(vk::ShaderStageFlags::COMPUTE)
        .offset(0)
        .size(push_size)];
    let layout = device
        .create_pipeline_layout(
            &vk::PipelineLayoutCreateInfo::default()
                .set_layouts(&set_layouts)
                .push_constant_ranges(&push_range),
            None,
        )
        .map_err(|e| format!("m3 pipeline layout: {e:?}"))?;
    let words: Vec<u32> = spv
        .chunks_exact(4)
        .map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]]))
        .collect();
    let shader = device
        .create_shader_module(&vk::ShaderModuleCreateInfo::default().code(&words), None)
        .map_err(|e| format!("m3 shader module: {e:?}"))?;
    let stage = vk::PipelineShaderStageCreateInfo::default()
        .stage(vk::ShaderStageFlags::COMPUTE)
        .module(shader)
        .name(c"main");
    let pipeline = match device.create_compute_pipelines(
        vk::PipelineCache::null(),
        &[vk::ComputePipelineCreateInfo::default()
            .stage(stage)
            .layout(layout)],
        None,
    ) {
        Ok(p) => p[0],
        Err((_, e)) => {
            device.destroy_shader_module(shader, None);
            device.destroy_pipeline_layout(layout, None);
            device.destroy_descriptor_set_layout(set_layout, None);
            return Err(format!("m3 compute pipeline: {e:?}"));
        }
    };
    device.destroy_shader_module(shader, None);

    let set = device
        .allocate_descriptor_sets(
            &vk::DescriptorSetAllocateInfo::default()
                .descriptor_pool(pool)
                .set_layouts(&set_layouts),
        )
        .map_err(|e| format!("m3 descriptor set: {e:?}"))?[0];

    // Fill every descriptor info first, then build the writes: a write borrows
    // its info and the vec must not be pushed to while that borrow lives.
    let mut image_infos: Vec<[vk::DescriptorImageInfo; 1]> = Vec::new();
    let mut buffer_infos: Vec<[vk::DescriptorBufferInfo; 1]> = Vec::new();
    let mut slots: Vec<(u32, vk::DescriptorType, bool, usize)> = Vec::new();
    for (binding, ty, _, desc) in bindings {
        match desc {
            Desc::Sampled(view, sampler) => {
                image_infos.push([vk::DescriptorImageInfo::default()
                    .image_view(*view)
                    .sampler(*sampler)
                    .image_layout(vk::ImageLayout::GENERAL)]);
                slots.push((*binding, *ty, true, image_infos.len() - 1));
            }
            Desc::Storage(view) => {
                image_infos.push([vk::DescriptorImageInfo::default()
                    .image_view(*view)
                    .image_layout(vk::ImageLayout::GENERAL)]);
                slots.push((*binding, *ty, true, image_infos.len() - 1));
            }
            Desc::StorageBuffer(buffer) => {
                buffer_infos.push([vk::DescriptorBufferInfo::default()
                    .buffer(*buffer)
                    .offset(0)
                    .range(vk::WHOLE_SIZE)]);
                slots.push((*binding, *ty, false, buffer_infos.len() - 1));
            }
        }
    }
    let writes: Vec<_> = slots
        .iter()
        .map(|(binding, ty, is_image, index)| {
            let w = vk::WriteDescriptorSet::default()
                .dst_set(set)
                .dst_binding(*binding)
                .descriptor_type(*ty);
            if *is_image {
                w.image_info(&image_infos[*index])
            } else {
                w.buffer_info(&buffer_infos[*index])
            }
        })
        .collect();
    device.update_descriptor_sets(&writes, &[]);
    Ok(Pass {
        pipeline,
        layout,
        set_layout,
        set,
    })
}

unsafe fn dispatch(
    device: &ash::Device,
    cmd: vk::CommandBuffer,
    pass: &Pass,
    push: Option<&[u8]>,
    groups: (u32, u32, u32),
) {
    device.cmd_bind_pipeline(cmd, vk::PipelineBindPoint::COMPUTE, pass.pipeline);
    device.cmd_bind_descriptor_sets(
        cmd,
        vk::PipelineBindPoint::COMPUTE,
        pass.layout,
        0,
        &[pass.set],
        &[],
    );
    if let Some(bytes) = push {
        device.cmd_push_constants(cmd, pass.layout, vk::ShaderStageFlags::COMPUTE, 0, bytes);
    }
    device.cmd_dispatch(cmd, groups.0, groups.1, groups.2);
}

fn as_bytes<T>(value: &T) -> &[u8] {
    unsafe {
        std::slice::from_raw_parts((value as *const T).cast::<u8>(), std::mem::size_of::<T>())
    }
}

fn group_count(extent: vk::Extent2D) -> (u32, u32, u32) {
    (extent.width.div_ceil(WG), extent.height.div_ceil(WG), 1)
}

// Push-constant mirrors (std430, all members 4-byte aligned or vec4).
#[repr(C)]
#[derive(Clone, Copy)]
struct CameraPush {
    cam_pos_tan: [f32; 4],
    cam_forward: [f32; 4],
    cam_right: [f32; 4],
    cam_up: [f32; 4],
    grid_steps: [i32; 4],
}

#[repr(C)]
#[derive(Clone, Copy)]
struct CameraExtra {
    cam_pos_tan: [f32; 4],
    cam_forward: [f32; 4],
    cam_right: [f32; 4],
    cam_up: [f32; 4],
    full_maxlod_steps: [i32; 4],
    params: [f32; 4],
}

#[repr(C)]
#[derive(Clone, Copy)]
struct HizPush {
    src_size: [i32; 2],
    dst_size: [i32; 2],
}

#[repr(C)]
#[derive(Clone, Copy)]
struct CompositePush {
    size_flags: [i32; 4],
    params: [f32; 4],
    cam_pos: [f32; 4],
}

#[repr(C)]
#[derive(Clone, Copy)]
struct BloomPush {
    out_size: [i32; 2],
    in_size: [i32; 2],
    threshold: f32,
    pad: f32,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct SizePairPush {
    dst_size: [i32; 2],
    src_size: [i32; 2],
}

#[repr(C)]
#[derive(Clone, Copy)]
struct LuminancePush {
    size: [i32; 2],
    lerp: f32,
    min_log: f32,
    max_log: f32,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct TonemapPush {
    size: [i32; 2],
    bloom_strength: f32,
    vignette: f32,
    grain: f32,
    frame: f32,
    exposure_bias: f32,
    debug: f32,
}

pub struct Camera {
    pub position: [f32; 3],
    pub forward: [f32; 3],
    pub right: [f32; 3],
    pub up: [f32; 3],
    pub tan_half_fov: f32,
    pub aspect: f32,
}

impl Camera {
    fn push(&self, grid: [i32; 3], max_steps: i32) -> CameraPush {
        CameraPush {
            cam_pos_tan: [
                self.position[0],
                self.position[1],
                self.position[2],
                self.tan_half_fov,
            ],
            cam_forward: [
                self.forward[0],
                self.forward[1],
                self.forward[2],
                self.aspect,
            ],
            cam_right: [self.right[0], self.right[1], self.right[2], 0.0],
            cam_up: [self.up[0], self.up[1], self.up[2], 0.0],
            grid_steps: [grid[0], grid[1], grid[2], max_steps],
        }
    }

    fn extra(&self, full: vk::Extent2D, max_lod: i32, steps: i32) -> CameraExtra {
        CameraExtra {
            cam_pos_tan: [
                self.position[0],
                self.position[1],
                self.position[2],
                self.tan_half_fov,
            ],
            cam_forward: [
                self.forward[0],
                self.forward[1],
                self.forward[2],
                self.aspect,
            ],
            cam_right: [self.right[0], self.right[1], self.right[2], 0.0],
            cam_up: [self.up[0], self.up[1], self.up[2], 0.0],
            full_maxlod_steps: [full.width as i32, full.height as i32, max_lod, steps],
            params: [0.5, 48.0, 1.0, 0.0],
        }
    }
}

impl M3Renderer {
    /// # Safety
    /// `device` must be a live device and `mem_props` its memory properties;
    /// the renderer is destroyed with [`Self::destroy`] before the device.
    #[allow(clippy::too_many_arguments)]
    pub unsafe fn new(
        device: &ash::Device,
        mem_props: &vk::PhysicalDeviceMemoryProperties,
        _queue_family: u32,
        extent: vk::Extent2D,
        timestamp_period: f32,
        reflections: bool,
        with_readback: bool,
    ) -> Result<Self, String> {
        let extent = vk::Extent2D {
            width: extent.width.max(16),
            height: extent.height.max(16),
        };
        let half = vk::Extent2D {
            width: (extent.width / 2).max(8),
            height: (extent.height / 2).max(8),
        };
        let levels = (32 - extent.width.max(extent.height).max(1).leading_zeros()).max(1); // floor(log2)+1
        let linear = create_sampler(device, true)?;
        let nearest = create_sampler(device, false)?;

        let pool_sizes = [
            vk::DescriptorPoolSize::default()
                .ty(vk::DescriptorType::COMBINED_IMAGE_SAMPLER)
                .descriptor_count(96),
            vk::DescriptorPoolSize::default()
                .ty(vk::DescriptorType::STORAGE_IMAGE)
                .descriptor_count(96),
            vk::DescriptorPoolSize::default()
                .ty(vk::DescriptorType::STORAGE_BUFFER)
                .descriptor_count(16),
        ];
        let pool = device
            .create_descriptor_pool(
                &vk::DescriptorPoolCreateInfo::default()
                    .pool_sizes(&pool_sizes)
                    .max_sets(96),
                None,
            )
            .map_err(|e| format!("m3 pool: {e:?}"))?;

        let grid = m3_scene();
        let occ: Vec<u32> = grid.occ.iter().map(|&v| u32::from(v)).collect();
        let occupancy = create_buffer(
            device,
            mem_props,
            (occ.len() * 4) as u64,
            vk::BufferUsageFlags::STORAGE_BUFFER,
            vk::MemoryPropertyFlags::HOST_VISIBLE | vk::MemoryPropertyFlags::HOST_COHERENT,
        )?;
        let mapped = device
            .map_memory(
                occupancy.memory,
                0,
                occupancy.size,
                vk::MemoryMapFlags::empty(),
            )
            .map_err(|e| format!("m3 map occupancy: {e:?}"))?;
        std::ptr::copy_nonoverlapping(occ.as_ptr(), mapped.cast::<u32>(), occ.len());
        device.unmap_memory(occupancy.memory);

        let exposure = create_buffer(
            device,
            mem_props,
            16,
            vk::BufferUsageFlags::STORAGE_BUFFER,
            vk::MemoryPropertyFlags::HOST_VISIBLE | vk::MemoryPropertyFlags::HOST_COHERENT,
        )?;
        let mapped = device
            .map_memory(exposure.memory, 0, 16, vk::MemoryMapFlags::empty())
            .map_err(|e| format!("m3 map exposure: {e:?}"))?;
        let init = [0.0f32, 1.0, 1.0, 0.18];
        std::ptr::copy_nonoverlapping(init.as_ptr(), mapped.cast::<f32>(), 4);
        device.unmap_memory(exposure.memory);

        let sampled = vk::ImageUsageFlags::SAMPLED;
        let storage = vk::ImageUsageFlags::STORAGE;
        let g_albedo = create_image(
            device,
            mem_props,
            vk::Format::R16G16B16A16_SFLOAT,
            extent,
            1,
            sampled | storage,
            false,
        )?;
        let g_normal = create_image(
            device,
            mem_props,
            vk::Format::R16G16B16A16_SFLOAT,
            extent,
            1,
            sampled | storage,
            false,
        )?;
        let g_depth = create_image(
            device,
            mem_props,
            vk::Format::R32_SFLOAT,
            extent,
            1,
            sampled | storage,
            false,
        )?;
        let g_position = create_image(
            device,
            mem_props,
            vk::Format::R16G16B16A16_SFLOAT,
            extent,
            1,
            sampled | storage,
            false,
        )?;
        let g_color = create_image(
            device,
            mem_props,
            vk::Format::R16G16B16A16_SFLOAT,
            extent,
            1,
            sampled | storage,
            false,
        )?;
        let hiz = create_image(
            device,
            mem_props,
            vk::Format::R32_SFLOAT,
            extent,
            levels,
            sampled | storage,
            true,
        )?;
        let ssr = create_image(
            device,
            mem_props,
            vk::Format::R16G16B16A16_SFLOAT,
            half,
            1,
            sampled | storage,
            false,
        )?;
        let voxel = create_image(
            device,
            mem_props,
            vk::Format::R16G16B16A16_SFLOAT,
            half,
            1,
            sampled | storage,
            false,
        )?;
        let hdr = create_image(
            device,
            mem_props,
            vk::Format::R16G16B16A16_SFLOAT,
            extent,
            1,
            sampled | storage,
            false,
        )?;
        let mut bloom = Vec::new();
        for level in 0..=BLOOM_LEVELS {
            bloom.push(create_image(
                device,
                mem_props,
                vk::Format::R16G16B16A16_SFLOAT,
                extent_at(half, level as u32),
                1,
                sampled | storage,
                false,
            )?);
        }
        let ldr = create_image(
            device,
            mem_props,
            vk::Format::R8G8B8A8_UNORM,
            extent,
            1,
            storage | vk::ImageUsageFlags::TRANSFER_SRC,
            false,
        )?;

        let readback = if with_readback {
            Some(create_buffer(
                device,
                mem_props,
                (extent.width * extent.height * 4) as u64,
                vk::BufferUsageFlags::TRANSFER_DST,
                vk::MemoryPropertyFlags::HOST_VISIBLE | vk::MemoryPropertyFlags::HOST_COHERENT,
            )?)
        } else {
            None
        };

        let compute = vk::ShaderStageFlags::COMPUTE;
        let gbuffer_pass = make_pass(
            device,
            pool,
            include_bytes!(concat!(env!("OUT_DIR"), "/m3_gbuffer.comp.spv")),
            &[
                (
                    0,
                    vk::DescriptorType::STORAGE_IMAGE,
                    compute,
                    Desc::Storage(g_albedo.view),
                ),
                (
                    1,
                    vk::DescriptorType::STORAGE_IMAGE,
                    compute,
                    Desc::Storage(g_normal.view),
                ),
                (
                    2,
                    vk::DescriptorType::STORAGE_IMAGE,
                    compute,
                    Desc::Storage(g_depth.view),
                ),
                (
                    3,
                    vk::DescriptorType::STORAGE_IMAGE,
                    compute,
                    Desc::Storage(g_position.view),
                ),
                (
                    4,
                    vk::DescriptorType::STORAGE_IMAGE,
                    compute,
                    Desc::Storage(g_color.view),
                ),
                (
                    5,
                    vk::DescriptorType::STORAGE_BUFFER,
                    compute,
                    Desc::StorageBuffer(occupancy.buffer),
                ),
            ],
            80,
        )?;

        let mut hiz_passes = Vec::new();
        for level in 0..levels {
            let src = if level == 0 {
                g_depth.view
            } else {
                hiz.mip_views[(level - 1) as usize]
            };
            hiz_passes.push(make_pass(
                device,
                pool,
                include_bytes!(concat!(env!("OUT_DIR"), "/m3_hiz_build.comp.spv")),
                &[
                    (
                        0,
                        vk::DescriptorType::COMBINED_IMAGE_SAMPLER,
                        compute,
                        Desc::Sampled(src, nearest),
                    ),
                    (
                        1,
                        vk::DescriptorType::STORAGE_IMAGE,
                        compute,
                        Desc::Storage(hiz.mip_views[level as usize]),
                    ),
                ],
                16,
            )?);
        }

        let ssr_pass = make_pass(
            device,
            pool,
            include_bytes!(concat!(env!("OUT_DIR"), "/m3_ssr_trace.comp.spv")),
            &[
                (
                    0,
                    vk::DescriptorType::COMBINED_IMAGE_SAMPLER,
                    compute,
                    Desc::Sampled(hiz.view, nearest),
                ),
                (
                    1,
                    vk::DescriptorType::COMBINED_IMAGE_SAMPLER,
                    compute,
                    Desc::Sampled(g_depth.view, nearest),
                ),
                (
                    2,
                    vk::DescriptorType::COMBINED_IMAGE_SAMPLER,
                    compute,
                    Desc::Sampled(g_normal.view, linear),
                ),
                (
                    3,
                    vk::DescriptorType::COMBINED_IMAGE_SAMPLER,
                    compute,
                    Desc::Sampled(g_position.view, linear),
                ),
                (
                    4,
                    vk::DescriptorType::COMBINED_IMAGE_SAMPLER,
                    compute,
                    Desc::Sampled(g_color.view, linear),
                ),
                (
                    5,
                    vk::DescriptorType::STORAGE_IMAGE,
                    compute,
                    Desc::Storage(ssr.view),
                ),
                (
                    6,
                    vk::DescriptorType::COMBINED_IMAGE_SAMPLER,
                    compute,
                    Desc::Sampled(g_albedo.view, linear),
                ),
            ],
            96,
        )?;

        let voxel_pass = make_pass(
            device,
            pool,
            include_bytes!(concat!(env!("OUT_DIR"), "/m3_voxel_reflect.comp.spv")),
            &[
                (
                    0,
                    vk::DescriptorType::STORAGE_BUFFER,
                    compute,
                    Desc::StorageBuffer(occupancy.buffer),
                ),
                (
                    1,
                    vk::DescriptorType::COMBINED_IMAGE_SAMPLER,
                    compute,
                    Desc::Sampled(g_normal.view, linear),
                ),
                (
                    2,
                    vk::DescriptorType::COMBINED_IMAGE_SAMPLER,
                    compute,
                    Desc::Sampled(g_position.view, linear),
                ),
                (
                    3,
                    vk::DescriptorType::COMBINED_IMAGE_SAMPLER,
                    compute,
                    Desc::Sampled(g_albedo.view, linear),
                ),
                (
                    4,
                    vk::DescriptorType::COMBINED_IMAGE_SAMPLER,
                    compute,
                    Desc::Sampled(g_depth.view, nearest),
                ),
                (
                    5,
                    vk::DescriptorType::STORAGE_IMAGE,
                    compute,
                    Desc::Storage(voxel.view),
                ),
            ],
            96,
        )?;

        let composite_pass = make_pass(
            device,
            pool,
            include_bytes!(concat!(env!("OUT_DIR"), "/m3_composite.comp.spv")),
            &[
                (
                    0,
                    vk::DescriptorType::COMBINED_IMAGE_SAMPLER,
                    compute,
                    Desc::Sampled(g_albedo.view, linear),
                ),
                (
                    1,
                    vk::DescriptorType::COMBINED_IMAGE_SAMPLER,
                    compute,
                    Desc::Sampled(g_normal.view, linear),
                ),
                (
                    2,
                    vk::DescriptorType::COMBINED_IMAGE_SAMPLER,
                    compute,
                    Desc::Sampled(g_position.view, linear),
                ),
                (
                    3,
                    vk::DescriptorType::COMBINED_IMAGE_SAMPLER,
                    compute,
                    Desc::Sampled(g_color.view, linear),
                ),
                (
                    4,
                    vk::DescriptorType::COMBINED_IMAGE_SAMPLER,
                    compute,
                    Desc::Sampled(ssr.view, linear),
                ),
                (
                    5,
                    vk::DescriptorType::COMBINED_IMAGE_SAMPLER,
                    compute,
                    Desc::Sampled(voxel.view, linear),
                ),
                (
                    6,
                    vk::DescriptorType::STORAGE_IMAGE,
                    compute,
                    Desc::Storage(hdr.view),
                ),
            ],
            48,
        )?;

        let bloom_threshold_pass = make_pass(
            device,
            pool,
            include_bytes!(concat!(env!("OUT_DIR"), "/m3_bloom_threshold.comp.spv")),
            &[
                (
                    0,
                    vk::DescriptorType::COMBINED_IMAGE_SAMPLER,
                    compute,
                    Desc::Sampled(hdr.view, linear),
                ),
                (
                    1,
                    vk::DescriptorType::STORAGE_IMAGE,
                    compute,
                    Desc::Storage(bloom[0].view),
                ),
            ],
            24,
        )?;

        let mut bloom_down_passes = Vec::new();
        for level in 1..=BLOOM_LEVELS {
            bloom_down_passes.push(make_pass(
                device,
                pool,
                include_bytes!(concat!(env!("OUT_DIR"), "/m3_bloom_downsample.comp.spv")),
                &[
                    (
                        0,
                        vk::DescriptorType::COMBINED_IMAGE_SAMPLER,
                        compute,
                        Desc::Sampled(bloom[level - 1].view, linear),
                    ),
                    (
                        1,
                        vk::DescriptorType::STORAGE_IMAGE,
                        compute,
                        Desc::Storage(bloom[level].view),
                    ),
                ],
                16,
            )?);
        }
        let mut bloom_up_passes = Vec::new();
        for level in (1..=BLOOM_LEVELS).rev() {
            bloom_up_passes.push(make_pass(
                device,
                pool,
                include_bytes!(concat!(env!("OUT_DIR"), "/m3_bloom_upsample.comp.spv")),
                &[
                    (
                        0,
                        vk::DescriptorType::COMBINED_IMAGE_SAMPLER,
                        compute,
                        Desc::Sampled(bloom[level].view, linear),
                    ),
                    (
                        1,
                        vk::DescriptorType::STORAGE_IMAGE,
                        compute,
                        Desc::Storage(bloom[level - 1].view),
                    ),
                ],
                16,
            )?);
        }

        let luminance_pass = make_pass(
            device,
            pool,
            include_bytes!(concat!(env!("OUT_DIR"), "/m3_luminance.comp.spv")),
            &[
                (
                    0,
                    vk::DescriptorType::COMBINED_IMAGE_SAMPLER,
                    compute,
                    Desc::Sampled(hdr.view, linear),
                ),
                (
                    1,
                    vk::DescriptorType::STORAGE_BUFFER,
                    compute,
                    Desc::StorageBuffer(exposure.buffer),
                ),
            ],
            20,
        )?;

        let tonemap_pass = make_pass(
            device,
            pool,
            include_bytes!(concat!(env!("OUT_DIR"), "/m3_tonemap.comp.spv")),
            &[
                (
                    0,
                    vk::DescriptorType::COMBINED_IMAGE_SAMPLER,
                    compute,
                    Desc::Sampled(hdr.view, linear),
                ),
                (
                    1,
                    vk::DescriptorType::COMBINED_IMAGE_SAMPLER,
                    compute,
                    Desc::Sampled(bloom[0].view, linear),
                ),
                (
                    2,
                    vk::DescriptorType::STORAGE_BUFFER,
                    compute,
                    Desc::StorageBuffer(exposure.buffer),
                ),
                (
                    3,
                    vk::DescriptorType::STORAGE_IMAGE,
                    compute,
                    Desc::Storage(ldr.view),
                ),
                (
                    4,
                    vk::DescriptorType::COMBINED_IMAGE_SAMPLER,
                    compute,
                    Desc::Sampled(ssr.view, linear),
                ),
                (
                    5,
                    vk::DescriptorType::COMBINED_IMAGE_SAMPLER,
                    compute,
                    Desc::Sampled(voxel.view, linear),
                ),
                (
                    6,
                    vk::DescriptorType::COMBINED_IMAGE_SAMPLER,
                    compute,
                    Desc::Sampled(g_color.view, linear),
                ),
                (
                    7,
                    vk::DescriptorType::COMBINED_IMAGE_SAMPLER,
                    compute,
                    Desc::Sampled(g_normal.view, linear),
                ),
            ],
            32,
        )?;

        let query_pool = if timestamp_period > 0.0 {
            Some(
                device
                    .create_query_pool(
                        &vk::QueryPoolCreateInfo::default()
                            .query_type(vk::QueryType::TIMESTAMP)
                            .query_count(TIMESTAMP_COUNT),
                        None,
                    )
                    .map_err(|e| format!("m3 query pool: {e:?}"))?,
            )
        } else {
            None
        };

        Ok(Self {
            device: device.clone(),
            extent,
            half,
            timestamp_period,
            reflections,
            debug: 0,
            frame_index: 0,
            first_use: true,
            pool,
            occupancy,
            exposure,
            g_albedo,
            g_normal,
            g_depth,
            g_position,
            g_color,
            hiz,
            ssr,
            voxel,
            hdr,
            bloom,
            ldr,
            samplers: vec![linear, nearest],
            gbuffer_pass,
            hiz_passes,
            ssr_pass,
            voxel_pass,
            composite_pass,
            bloom_threshold_pass,
            bloom_down_passes,
            bloom_up_passes,
            luminance_pass,
            tonemap_pass,
            query_pool,
            readback,
        })
    }

    #[allow(dead_code)] // the Android path reads it, the host probe has its own extent
    pub fn extent(&self) -> vk::Extent2D {
        self.extent
    }

    pub fn set_reflections(&mut self, enabled: bool) {
        self.reflections = enabled;
    }

    /// 0 = final image, 1 = SSR buffer, 2 = voxel fallback, 3 = shaded scene,
    /// 4 = world normals. Used by the host probe to save debug screenshots.
    pub fn set_debug(&mut self, mode: u32) {
        self.debug = mode;
    }

    #[allow(dead_code)] // only the Android present path copies this image
    pub fn output_image(&self) -> vk::Image {
        self.ldr.image
    }

    pub fn camera(&self) -> Camera {
        let aspect = self.extent.width as f32 / self.extent.height as f32;
        let position = [16.0, 6.5, 28.0];
        let target = [15.0, 4.0, 8.0];
        let forward = normalize3([
            target[0] - position[0],
            target[1] - position[1],
            target[2] - position[2],
        ]);
        let right = normalize3(cross3(forward, [0.0, 1.0, 0.0]));
        let up = cross3(right, forward);
        Camera {
            position,
            forward,
            right,
            up,
            tan_half_fov: (60.0f32.to_radians() * 0.5).tan(),
            aspect,
        }
    }

    fn barrier(&self, cmd: vk::CommandBuffer, src: vk::AccessFlags, dst: vk::AccessFlags) {
        // Every consumer may also write (bloom upsample accumulates in place),
        // so always order against SHADER_WRITE as well.
        let memory = vk::MemoryBarrier::default()
            .src_access_mask(src)
            .dst_access_mask(dst | vk::AccessFlags::SHADER_WRITE);
        unsafe {
            self.device.cmd_pipeline_barrier(
                cmd,
                vk::PipelineStageFlags::COMPUTE_SHADER,
                vk::PipelineStageFlags::COMPUTE_SHADER,
                vk::DependencyFlags::empty(),
                &[memory],
                &[],
                &[],
            );
        }
    }

    unsafe fn transition_all(&mut self, cmd: vk::CommandBuffer) {
        let old = if self.first_use {
            vk::ImageLayout::UNDEFINED
        } else {
            vk::ImageLayout::GENERAL
        };
        let images = [
            self.g_albedo.image,
            self.g_normal.image,
            self.g_depth.image,
            self.g_position.image,
            self.g_color.image,
            self.hiz.image,
            self.ssr.image,
            self.voxel.image,
            self.hdr.image,
            self.ldr.image,
        ];
        let mut barriers: Vec<vk::ImageMemoryBarrier> = images
            .iter()
            .map(|&image| {
                vk::ImageMemoryBarrier::default()
                    .src_access_mask(if self.first_use {
                        vk::AccessFlags::empty()
                    } else {
                        vk::AccessFlags::SHADER_WRITE
                    })
                    .dst_access_mask(vk::AccessFlags::SHADER_READ | vk::AccessFlags::SHADER_WRITE)
                    .old_layout(old)
                    .new_layout(vk::ImageLayout::GENERAL)
                    .image(image)
                    .subresource_range(vk::ImageSubresourceRange {
                        aspect_mask: vk::ImageAspectFlags::COLOR,
                        base_mip_level: 0,
                        level_count: vk::REMAINING_MIP_LEVELS,
                        base_array_layer: 0,
                        layer_count: 1,
                    })
            })
            .collect();
        for bloom in &self.bloom {
            barriers.push(
                vk::ImageMemoryBarrier::default()
                    .src_access_mask(if self.first_use {
                        vk::AccessFlags::empty()
                    } else {
                        vk::AccessFlags::SHADER_WRITE
                    })
                    .dst_access_mask(vk::AccessFlags::SHADER_READ | vk::AccessFlags::SHADER_WRITE)
                    .old_layout(old)
                    .new_layout(vk::ImageLayout::GENERAL)
                    .image(bloom.image)
                    .subresource_range(vk::ImageSubresourceRange {
                        aspect_mask: vk::ImageAspectFlags::COLOR,
                        base_mip_level: 0,
                        level_count: 1,
                        base_array_layer: 0,
                        layer_count: 1,
                    }),
            );
        }
        self.device.cmd_pipeline_barrier(
            cmd,
            if self.first_use {
                vk::PipelineStageFlags::TOP_OF_PIPE
            } else {
                vk::PipelineStageFlags::COMPUTE_SHADER
            },
            vk::PipelineStageFlags::COMPUTE_SHADER,
            vk::DependencyFlags::empty(),
            &[],
            &[],
            &barriers,
        );
        self.first_use = false;
    }

    fn timestamp(&self, cmd: vk::CommandBuffer, index: u32) {
        if let Some(pool) = self.query_pool {
            unsafe {
                self.device.cmd_write_timestamp(
                    cmd,
                    vk::PipelineStageFlags::BOTTOM_OF_PIPE,
                    pool,
                    index,
                );
            }
        }
    }

    /// Records the whole M3 graph into `cmd`.
    ///
    /// # Safety
    /// `cmd` must be a primary command buffer in the recording state, allocated
    /// from the same device, with the device's compute queue available.
    ///
    /// `write_timestamps` needs the renderer to own a timestamp query pool
    /// (host probe); the Android path records without timestamps because
    /// frames overlap.
    pub unsafe fn record(&mut self, cmd: vk::CommandBuffer, write_timestamps: bool) {
        let camera = self.camera();
        let grid = [32, 16, 32];
        let max_lod = self.hiz.mip_views.len().saturating_sub(1) as i32;
        self.transition_all(cmd);

        if write_timestamps {
            if let Some(pool) = self.query_pool {
                self.device
                    .cmd_reset_query_pool(cmd, pool, 0, TIMESTAMP_COUNT);
                self.device
                    .cmd_write_timestamp(cmd, vk::PipelineStageFlags::TOP_OF_PIPE, pool, 0);
            }
        }

        // G-buffer.
        let push = camera.push(grid, 4096);
        dispatch(
            &self.device,
            cmd,
            &self.gbuffer_pass,
            Some(as_bytes(&push)),
            group_count(self.extent),
        );
        self.barrier(
            cmd,
            vk::AccessFlags::SHADER_WRITE,
            vk::AccessFlags::SHADER_READ,
        );
        self.timestamp(cmd, 1);

        // Hi-Z pyramid.
        for (level, pass) in self.hiz_passes.iter().enumerate() {
            let dst = extent_at(self.extent, level as u32);
            let src = if level == 0 {
                self.extent
            } else {
                extent_at(self.extent, level as u32 - 1)
            };
            let push = HizPush {
                src_size: [src.width as i32, src.height as i32],
                dst_size: [dst.width as i32, dst.height as i32],
            };
            dispatch(
                &self.device,
                cmd,
                pass,
                Some(as_bytes(&push)),
                group_count(dst),
            );
            self.barrier(
                cmd,
                vk::AccessFlags::SHADER_WRITE,
                vk::AccessFlags::SHADER_READ,
            );
        }

        // SSR at half resolution.
        let mut push = camera.extra(self.extent, max_lod, 256);
        push.params[3] = self.frame_index as f32;
        dispatch(
            &self.device,
            cmd,
            &self.ssr_pass,
            Some(as_bytes(&push)),
            group_count(self.half),
        );
        self.barrier(
            cmd,
            vk::AccessFlags::SHADER_WRITE,
            vk::AccessFlags::SHADER_READ,
        );
        self.timestamp(cmd, 2);

        // Voxel-DDA reflection fallback at half resolution.
        dispatch(
            &self.device,
            cmd,
            &self.voxel_pass,
            Some(as_bytes(&push)),
            group_count(self.half),
        );
        self.barrier(
            cmd,
            vk::AccessFlags::SHADER_WRITE,
            vk::AccessFlags::SHADER_READ,
        );
        self.timestamp(cmd, 3);

        // Composite.
        let push = CompositePush {
            size_flags: [
                self.extent.width as i32,
                self.extent.height as i32,
                i32::from(self.reflections),
                self.frame_index as i32,
            ],
            params: [1.6, 6.0, 0.0, 0.0],
            cam_pos: [
                camera.position[0],
                camera.position[1],
                camera.position[2],
                0.0,
            ],
        };
        dispatch(
            &self.device,
            cmd,
            &self.composite_pass,
            Some(as_bytes(&push)),
            group_count(self.extent),
        );
        self.barrier(
            cmd,
            vk::AccessFlags::SHADER_WRITE,
            vk::AccessFlags::SHADER_READ,
        );
        self.timestamp(cmd, 4);

        // Bloom.
        let push = BloomPush {
            out_size: [self.half.width as i32, self.half.height as i32],
            in_size: [self.extent.width as i32, self.extent.height as i32],
            threshold: 1.0,
            pad: 0.0,
        };
        dispatch(
            &self.device,
            cmd,
            &self.bloom_threshold_pass,
            Some(as_bytes(&push)),
            group_count(self.half),
        );
        self.barrier(
            cmd,
            vk::AccessFlags::SHADER_WRITE,
            vk::AccessFlags::SHADER_READ,
        );
        for (i, pass) in self.bloom_down_passes.iter().enumerate() {
            let dst = extent_at(self.half, i as u32 + 1);
            let src = extent_at(self.half, i as u32);
            let push = SizePairPush {
                dst_size: [dst.width as i32, dst.height as i32],
                src_size: [src.width as i32, src.height as i32],
            };
            dispatch(
                &self.device,
                cmd,
                pass,
                Some(as_bytes(&push)),
                group_count(dst),
            );
            self.barrier(
                cmd,
                vk::AccessFlags::SHADER_WRITE,
                vk::AccessFlags::SHADER_READ,
            );
        }
        for (i, pass) in self.bloom_up_passes.iter().enumerate() {
            let level = BLOOM_LEVELS - i;
            let dst = extent_at(self.half, level as u32 - 1);
            let src = extent_at(self.half, level as u32);
            let push = SizePairPush {
                dst_size: [dst.width as i32, dst.height as i32],
                src_size: [src.width as i32, src.height as i32],
            };
            dispatch(
                &self.device,
                cmd,
                pass,
                Some(as_bytes(&push)),
                group_count(dst),
            );
            self.barrier(
                cmd,
                vk::AccessFlags::SHADER_WRITE,
                vk::AccessFlags::SHADER_READ | vk::AccessFlags::SHADER_WRITE,
            );
        }
        self.timestamp(cmd, 5);

        // Exposure adaptation + AgX tonemap.
        let luminance_size = vk::Extent2D {
            width: (self.extent.width / 8).max(1),
            height: (self.extent.height / 8).max(1),
        };
        let push = LuminancePush {
            size: [luminance_size.width as i32, luminance_size.height as i32],
            lerp: 0.1,
            min_log: -8.0,
            max_log: 8.0,
        };
        dispatch(
            &self.device,
            cmd,
            &self.luminance_pass,
            Some(as_bytes(&push)),
            (1, 1, 1),
        );
        self.barrier(
            cmd,
            vk::AccessFlags::SHADER_WRITE,
            vk::AccessFlags::SHADER_READ | vk::AccessFlags::SHADER_WRITE,
        );
        let push = TonemapPush {
            size: [self.extent.width as i32, self.extent.height as i32],
            bloom_strength: 0.35,
            vignette: 0.25,
            grain: 0.015,
            frame: self.frame_index as f32,
            exposure_bias: 1.0,
            debug: self.debug as f32,
        };
        dispatch(
            &self.device,
            cmd,
            &self.tonemap_pass,
            Some(as_bytes(&push)),
            group_count(self.extent),
        );
        // Make the tonemapped image visible to the transfer stage (readback on
        // the host probe, copy/blit to the swapchain on Android).
        let memory = vk::MemoryBarrier::default()
            .src_access_mask(vk::AccessFlags::SHADER_WRITE)
            .dst_access_mask(vk::AccessFlags::TRANSFER_READ);
        self.device.cmd_pipeline_barrier(
            cmd,
            vk::PipelineStageFlags::COMPUTE_SHADER,
            vk::PipelineStageFlags::TRANSFER,
            vk::DependencyFlags::empty(),
            &[memory],
            &[],
            &[],
        );
        self.timestamp(cmd, 6);

        if let Some(readback) = self.readback.as_ref() {
            self.device.cmd_copy_image_to_buffer(
                cmd,
                self.ldr.image,
                vk::ImageLayout::GENERAL,
                readback.buffer,
                &[vk::BufferImageCopy::default()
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
                    .image_extent(vk::Extent3D {
                        width: self.extent.width,
                        height: self.extent.height,
                        depth: 1,
                    })],
            );
            let barrier = vk::BufferMemoryBarrier::default()
                .src_access_mask(vk::AccessFlags::TRANSFER_WRITE)
                .dst_access_mask(vk::AccessFlags::HOST_READ)
                .src_queue_family_index(vk::QUEUE_FAMILY_IGNORED)
                .dst_queue_family_index(vk::QUEUE_FAMILY_IGNORED)
                .buffer(readback.buffer)
                .offset(0)
                .size(vk::WHOLE_SIZE);
            self.device.cmd_pipeline_barrier(
                cmd,
                vk::PipelineStageFlags::TRANSFER,
                vk::PipelineStageFlags::HOST,
                vk::DependencyFlags::empty(),
                &[],
                &[barrier],
                &[],
            );
        }
        self.frame_index = self.frame_index.wrapping_add(1);
    }

    /// Per-group GPU microseconds: gbuffer, hiz+ssr, voxel, composite, bloom,
    /// exposure+tonemap.
    ///
    /// # Safety
    /// The command buffer that recorded the timestamps must have completed
    /// (`vkWaitForFences`) and `device` must be the device that owns the pool.
    pub unsafe fn timings(&self, device: &ash::Device) -> Option<[f64; 6]> {
        let pool = self.query_pool?;
        let mut data = [0u64; TIMESTAMP_COUNT as usize];
        device
            .get_query_pool_results(
                pool,
                0,
                &mut data,
                vk::QueryResultFlags::TYPE_64 | vk::QueryResultFlags::WAIT,
            )
            .ok()?;
        let mut out = [0.0f64; 6];
        for i in 0..6 {
            out[i] =
                data[i + 1].saturating_sub(data[i]) as f64 * self.timestamp_period as f64 / 1000.0;
        }
        Some(out)
    }

    /// # Safety
    /// The frame that filled the readback buffer must have completed and
    /// `device` must be the device that allocated it.
    pub unsafe fn readback(&self, device: &ash::Device) -> Result<Vec<u8>, String> {
        let buffer = self
            .readback
            .as_ref()
            .ok_or("m3 readback was not requested")?;
        let mapped = device
            .map_memory(buffer.memory, 0, buffer.size, vk::MemoryMapFlags::empty())
            .map_err(|e| format!("m3 map readback: {e:?}"))?;
        let bytes = std::slice::from_raw_parts(mapped.cast::<u8>(), buffer.size as usize).to_vec();
        device.unmap_memory(buffer.memory);
        Ok(bytes)
    }

    /// # Safety
    /// The device must be idle, every recorded command buffer that used the
    /// renderer must have completed, and this must be called once.
    pub unsafe fn destroy(&mut self, device: &ash::Device) {
        if let Some(pool) = self.query_pool.take() {
            device.destroy_query_pool(pool, None);
        }
        for pass in std::iter::once(&self.gbuffer_pass)
            .chain(self.hiz_passes.iter())
            .chain(std::iter::once(&self.ssr_pass))
            .chain(std::iter::once(&self.voxel_pass))
            .chain(std::iter::once(&self.composite_pass))
            .chain(std::iter::once(&self.bloom_threshold_pass))
            .chain(self.bloom_down_passes.iter())
            .chain(self.bloom_up_passes.iter())
            .chain(std::iter::once(&self.luminance_pass))
            .chain(std::iter::once(&self.tonemap_pass))
        {
            device.destroy_pipeline(pass.pipeline, None);
            device.destroy_pipeline_layout(pass.layout, None);
            device.destroy_descriptor_set_layout(pass.set_layout, None);
        }
        device.destroy_descriptor_pool(self.pool, None);
        for image in [
            &self.g_albedo,
            &self.g_normal,
            &self.g_depth,
            &self.g_position,
            &self.g_color,
            &self.hiz,
            &self.ssr,
            &self.voxel,
            &self.hdr,
            &self.ldr,
        ]
        .into_iter()
        .chain(self.bloom.iter())
        {
            for view in image.mip_views.iter().chain(std::iter::once(&image.view)) {
                device.destroy_image_view(*view, None);
            }
            device.destroy_image(image.image, None);
            device.free_memory(image.memory, None);
        }
        for sampler in &self.samplers {
            device.destroy_sampler(*sampler, None);
        }
        for buffer in [&self.occupancy, &self.exposure]
            .into_iter()
            .chain(self.readback.as_ref())
        {
            device.destroy_buffer(buffer.buffer, None);
            device.free_memory(buffer.memory, None);
        }
    }
}

/// The unchanged M1b/M2 reference scene plus M3-only set dressing (back wall,
/// pillar) so reflected rays have geometry to hit. `test_scene()` itself is not
/// modified, so the M1/M2 CPU references stay valid.
pub fn m3_scene() -> horizon_voxel_probe::VoxelGrid {
    let mut grid = test_scene();
    for z in 4..6 {
        for y in 2..14 {
            for x in 0..32 {
                grid.set(x, y, z, 1);
            }
        }
    }
    for z in 14..17 {
        for y in 2..9 {
            for x in 10..13 {
                grid.set(x, y, z, 1);
            }
        }
    }
    // Partial ceiling: upward reflected rays otherwise leave the open top.
    for z in 6..28 {
        for x in 0..32 {
            grid.set(x, 15, z, 1);
        }
    }
    grid
}

fn normalize3(v: [f32; 3]) -> [f32; 3] {
    let len = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt().max(1e-6);
    [v[0] / len, v[1] / len, v[2] / len]
}

fn cross3(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reflected_ray_from_wet_floor_reaches_geometry() {
        let grid = m3_scene();
        let camera = [16.0f32, 6.5, 28.0];
        let floor = [16.0f32, 2.04, 20.0];
        let view = normalize3([
            floor[0] - camera[0],
            floor[1] - camera[1],
            floor[2] - camera[2],
        ]);
        // Mirror about the floor normal (+Y).
        let refl = [view[0], -view[1], view[2]];
        let hit = horizon_voxel_probe::trace_dda(&grid, floor, refl, 48.0);
        assert!(hit.is_some(), "reflected ray escaped the decorated scene");
        let hit = hit.unwrap();
        assert!(
            hit.voxel[2] <= 6,
            "expected the back wall, got {:?}",
            hit.voxel
        );
    }
}
