//! M1b raw-Vulkan probe for Horizon Launcher graphics R&D (original code, MIT).
//!
//! Two jobs in one binary:
//!   1. Print the device's Vulkan caps (API version, extensions, shaderFloat16,
//!      subgroup properties, ray query / acceleration structure presence,
//!      queue families, memory heaps/types).
//!   2. Run `shaders/voxel_sun_shadow.comp` (3D DDA sun-shadow trace) on the GPU:
//!      upload the same 32x16x32 occupancy scene as the CPU reference in
//!      `horizon-voxel-probe`, dispatch 160x90 rays at 8x8 workgroups, read the
//!      result back, compare lit/shadowed cell by cell with the CPU reference
//!      and report GPU time from timestamp queries.
//!
//! Usage: `horizon-vulkan-probe` (caps + compute) or `horizon-vulkan-probe caps`.
use ash::{vk, Entry, Instance};
use horizon_voxel_probe::{sun_shadow_samples, test_scene, VoxelGrid};
use std::ffi::{c_char, CStr};
use std::time::Instant;

const WIDTH: u32 = 160;
const HEIGHT: u32 = 90;
const WORKGROUP: u32 = 8;
const MAX_DIST: f32 = 64.0;
const SUN_DIR: [f32; 3] = [-0.5, 1.0, 0.2];

#[repr(C)]
struct Push {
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
const PUSH_SIZE: usize = std::mem::size_of::<Push>(); // 80 bytes

fn cstr(buf: &[c_char]) -> String {
    unsafe { CStr::from_ptr(buf.as_ptr()) }.to_string_lossy().into_owned()
}

fn version(v: u32) -> String {
    format!(
        "{}.{}.{} ({:#x})",
        vk::api_version_major(v),
        vk::api_version_minor(v),
        vk::api_version_patch(v),
        v
    )
}

unsafe fn print_caps(entry: &Entry, instance: &Instance, pd: vk::PhysicalDevice) -> Vec<String> {
    let mut out = Vec::new();
    let props = instance.get_physical_device_properties(pd);
    let api = props.api_version;
    out.push(format!(
        "device: {} | type={:?} | vendor=0x{:04x} device_id=0x{:04x} | driver_version={} | api={}",
        cstr(&props.device_name),
        props.device_type,
        props.vendor_id,
        props.device_id,
        props.driver_version,
        version(api)
    ));

    // Properties2 chain: driver name/info + subgroup properties.
    let mut driver = vk::PhysicalDeviceDriverProperties::default();
    let mut subgroup = vk::PhysicalDeviceSubgroupProperties::default();
    driver.p_next = &mut subgroup as *mut _ as *mut std::ffi::c_void;
    let mut props2 = vk::PhysicalDeviceProperties2::default();
    props2.p_next = &mut driver as *mut _ as *mut std::ffi::c_void;
    instance.get_physical_device_properties2(pd, &mut props2);
    out.push(format!(
        "driver: {} {} | conformance={}.{}.{}",
        cstr(&driver.driver_name),
        cstr(&driver.driver_info),
        driver.conformance_version.major,
        driver.conformance_version.minor,
        driver.conformance_version.subminor
    ));

    // Extensions.
    let exts = instance
        .enumerate_device_extension_properties(pd)
        .unwrap_or_default();
    let mut names: Vec<String> = exts
        .iter()
        .map(|e| cstr(&e.extension_name))
        .collect();
    names.sort();
    out.push(format!("device extensions ({}): {}", names.len(), names.join(", ")));

    // features2: shaderFloat16 / shaderInt8 and core feature bits.
    let mut f16 = vk::PhysicalDeviceShaderFloat16Int8Features::default();
    let mut f2 = vk::PhysicalDeviceFeatures2::default();
    f2.p_next = &mut f16 as *mut _ as *mut std::ffi::c_void;
    instance.get_physical_device_features2(pd, &mut f2);
    let f = f2.features;
    out.push(format!(
        "shaderFloat16={} shaderInt8={} shaderInt64={} shaderInt16={} shaderStorageImageWriteWithoutFormat={} shaderStorageBufferArrayDynamicIndexing={}",
        f16.shader_float16,
        f16.shader_int8,
        f.shader_int64,
        f.shader_int16,
        f.shader_storage_image_write_without_format,
        f.shader_storage_buffer_array_dynamic_indexing
    ));

    // Subgroup properties.
    out.push(format!(
        "subgroup: size={} supportedStages=0x{:x} supportedOperations=0x{:x} quadOperationsInAllStages={}",
        subgroup.subgroup_size,
        subgroup.supported_stages.as_raw(),
        subgroup.supported_operations.as_raw(),
        subgroup.quad_operations_in_all_stages
    ));

    // Ray query / acceleration structure extensions (expected absent on Adreno 732).
    let has = |needle: &str| names.iter().any(|n| n == needle);
    out.push(format!(
        "ray tracing: VK_KHR_ray_query={} VK_KHR_acceleration_structure={} VK_KHR_ray_tracing_pipeline={}",
        has("VK_KHR_ray_query"),
        has("VK_KHR_acceleration_structure"),
        has("VK_KHR_ray_tracing_pipeline")
    ));
    if has("VK_KHR_ray_query") {
        let mut rq = vk::PhysicalDeviceRayQueryFeaturesKHR::default();
        let mut rf2 = vk::PhysicalDeviceFeatures2::default();
        rf2.p_next = &mut rq as *mut _ as *mut std::ffi::c_void;
        instance.get_physical_device_features2(pd, &mut rf2);
        out.push(format!("VkPhysicalDeviceRayQueryFeaturesKHR.rayQuery={}", rq.ray_query));
    } else {
        out.push("VkPhysicalDeviceRayQueryFeaturesKHR.rayQuery=false (extension absent)".into());
    }

    // Queue families.
    let qfs = instance.get_physical_device_queue_family_properties(pd);
    out.push(format!("queue families ({}):", qfs.len()));
    for (i, q) in qfs.iter().enumerate() {
        out.push(format!(
            "  [{}] flags={:?} count={} timestampValidBits={}",
            i, q.queue_flags, q.queue_count, q.timestamp_valid_bits
        ));
    }

    // Memory.
    let mem = instance.get_physical_device_memory_properties(pd);
    out.push(format!(
        "memory: {} heaps, {} types | maxComputeWorkGroupInvocations={} maxComputeWorkGroupSize={:?} maxComputeSharedMemorySize={} timestampPeriod={}ns",
        mem.memory_heap_count,
        mem.memory_type_count,
        props.limits.max_compute_work_group_invocations,
        props.limits.max_compute_work_group_size,
        props.limits.max_compute_shared_memory_size,
        props.limits.timestamp_period
    ));
    for i in 0..mem.memory_heap_count as usize {
        let h = mem.memory_heaps[i];
        out.push(format!(
            "  heap[{}] size={} MiB flags={:?}",
            i,
            h.size / (1024 * 1024),
            h.flags
        ));
    }
    for i in 0..mem.memory_type_count as usize {
        let t = mem.memory_types[i];
        out.push(format!(
            "  type[{}] heap={} flags={:?}",
            i, t.heap_index, t.property_flags
        ));
    }
    if let Ok(v) = entry.try_enumerate_instance_version() {
        out.push(format!("instance api (enumerate_instance_version): {}", v.map_or("1.0".into(), version)));
    }
    out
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
    let buf = device.create_buffer(&info, None).map_err(|e| format!("create_buffer: {e:?}"))?;
    let req = device.get_buffer_memory_requirements(buf);
    let ty = find_mem_type(mem_props, req.memory_type_bits, flags)
        .ok_or_else(|| "no suitable memory type".to_string())?;
    let alloc = vk::MemoryAllocateInfo::default()
        .allocation_size(req.size)
        .memory_type_index(ty);
    let mem = device.allocate_memory(&alloc, None).map_err(|e| format!("allocate_memory: {e:?}"))?;
    device.bind_buffer_memory(buf, mem, 0).map_err(|e| format!("bind_buffer_memory: {e:?}"))?;
    Ok((buf, mem))
}

unsafe fn run_compute(
    _entry: &Entry,
    instance: &Instance,
    pd: vk::PhysicalDevice,
    grid: &VoxelGrid,
    cpu: &[f32],
) -> Result<(), String> {
    let qfs = instance.get_physical_device_queue_family_properties(pd);
    let qf = qfs
        .iter()
        .enumerate()
        .find(|(_, q)| q.queue_flags.contains(vk::QueueFlags::COMPUTE))
        .map(|(i, _)| i as u32)
        .ok_or("no compute queue family")?;
    let timestamp_ok = qfs[qf as usize].timestamp_valid_bits > 0;
    let props = instance.get_physical_device_properties(pd);
    let mem_props = instance.get_physical_device_memory_properties(pd);

    let prio = [1.0f32];
    let qci = [vk::DeviceQueueCreateInfo::default()
        .queue_family_index(qf)
        .queue_priorities(&prio)];
    let dci = vk::DeviceCreateInfo::default().queue_create_infos(&qci);
    let device = instance
        .create_device(pd, &dci, None)
        .map_err(|e| format!("create_device: {e:?}"))?;
    let queue = device.get_device_queue(qf, 0);

    let result = (|| -> Result<(), String> {
        // --- Buffers: occupancy (R32_UINT-equivalent), output u32 flags. ---
        let occ: Vec<u32> = grid.occ.iter().map(|&v| v as u32).collect();
        let occ_bytes = (occ.len() * 4) as u64;
        let out_bytes = (WIDTH * HEIGHT * 4) as u64;
        let host_flags = vk::MemoryPropertyFlags::HOST_VISIBLE | vk::MemoryPropertyFlags::HOST_COHERENT;
        let (occ_buf, occ_mem) = make_buffer(
            &device,
            &mem_props,
            occ_bytes,
            vk::BufferUsageFlags::STORAGE_BUFFER,
            host_flags,
        )?;
        let (out_buf, out_mem) = make_buffer(
            &device,
            &mem_props,
            out_bytes,
            vk::BufferUsageFlags::STORAGE_BUFFER,
            host_flags,
        )?;

        // Upload occupancy from the host.
        let mapped = device
            .map_memory(occ_mem, 0, occ_bytes, vk::MemoryMapFlags::empty())
            .map_err(|e| format!("map occ: {e:?}"))?;
        std::ptr::copy_nonoverlapping(occ.as_ptr(), mapped as *mut u32, occ.len());
        device.unmap_memory(occ_mem);

        // --- Descriptor layout / pipeline layout / shader / pipeline. ---
        let binding = |b: u32| {
            vk::DescriptorSetLayoutBinding::default()
                .binding(b)
                .descriptor_type(vk::DescriptorType::STORAGE_BUFFER)
                .descriptor_count(1)
                .stage_flags(vk::ShaderStageFlags::COMPUTE)
        };
        let dsl_bindings = [binding(0), binding(1)];
        let dsl_info = vk::DescriptorSetLayoutCreateInfo::default().bindings(&dsl_bindings);
        let dsl = device
            .create_descriptor_set_layout(&dsl_info, None)
            .map_err(|e| format!("dsl: {e:?}"))?;
        let push_range = [vk::PushConstantRange::default()
            .stage_flags(vk::ShaderStageFlags::COMPUTE)
            .offset(0)
            .size(PUSH_SIZE as u32)];
        let set_layouts = [dsl];
        let pl_info = vk::PipelineLayoutCreateInfo::default()
            .set_layouts(&set_layouts)
            .push_constant_ranges(&push_range);
        let pl = device
            .create_pipeline_layout(&pl_info, None)
            .map_err(|e| format!("pipeline layout: {e:?}"))?;

        let spv: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/voxel_sun_shadow.spv"));
        if spv.len() % 4 != 0 {
            return Err("SPIR-V size is not a multiple of 4".into());
        }
        let words: Vec<u32> = spv
            .chunks_exact(4)
            .map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]]))
            .collect();
        let sm_info = vk::ShaderModuleCreateInfo::default().code(&words);
        let shader = device
            .create_shader_module(&sm_info, None)
            .map_err(|e| format!("shader module: {e:?}"))?;

        let stage = vk::PipelineShaderStageCreateInfo::default()
            .stage(vk::ShaderStageFlags::COMPUTE)
            .module(shader)
            .name(c"main");
        let cp_info = vk::ComputePipelineCreateInfo::default()
            .stage(stage)
            .layout(pl);
        let pipeline = match device.create_compute_pipelines(vk::PipelineCache::null(), &[cp_info], None) {
            Ok(p) => p[0],
            Err((_, e)) => return Err(format!("create_compute_pipelines: {e:?}")),
        };

        // --- Descriptor pool + set. ---
        let pool_size = [vk::DescriptorPoolSize::default()
            .ty(vk::DescriptorType::STORAGE_BUFFER)
            .descriptor_count(2)];
        let pool_info = vk::DescriptorPoolCreateInfo::default()
            .pool_sizes(&pool_size)
            .max_sets(1);
        let pool = device
            .create_descriptor_pool(&pool_info, None)
            .map_err(|e| format!("descriptor pool: {e:?}"))?;
        let alloc_info = vk::DescriptorSetAllocateInfo::default()
            .descriptor_pool(pool)
            .set_layouts(&set_layouts);
        let set = device
            .allocate_descriptor_sets(&alloc_info)
            .map_err(|e| format!("alloc descriptor set: {e:?}"))?[0];
        let infos = [
            vk::DescriptorBufferInfo::default().buffer(occ_buf).offset(0).range(occ_bytes),
            vk::DescriptorBufferInfo::default().buffer(out_buf).offset(0).range(out_bytes),
        ];
        let writes = [
            vk::WriteDescriptorSet::default()
                .dst_set(set)
                .dst_binding(0)
                .descriptor_type(vk::DescriptorType::STORAGE_BUFFER)
                .buffer_info(&infos[0..1]),
            vk::WriteDescriptorSet::default()
                .dst_set(set)
                .dst_binding(1)
                .descriptor_type(vk::DescriptorType::STORAGE_BUFFER)
                .buffer_info(&infos[1..2]),
        ];
        device.update_descriptor_sets(&writes, &[]);

        // --- Command pool + command buffer. ---
        let cp_info = vk::CommandPoolCreateInfo::default()
            .queue_family_index(qf)
            .flags(vk::CommandPoolCreateFlags::RESET_COMMAND_BUFFER);
        let cmd_pool = device
            .create_command_pool(&cp_info, None)
            .map_err(|e| format!("command pool: {e:?}"))?;
        let cb_info = vk::CommandBufferAllocateInfo::default()
            .command_pool(cmd_pool)
            .level(vk::CommandBufferLevel::PRIMARY)
            .command_buffer_count(1);
        let cmd = device
            .allocate_command_buffers(&cb_info)
            .map_err(|e| format!("alloc cmd: {e:?}"))?[0];

        // --- Push constants. ---
        let size = grid.size;
        let push = Push {
            sun_dir: SUN_DIR,
            max_dist: MAX_DIST,
            bounds_min: [0.0, 2.0, 0.0],
            _pad0: 0.0,
            bounds_extent: [32.0, 0.0, 32.0],
            _pad1: 0.0,
            grid_size: [size[0] as i32, size[1] as i32, size[2] as i32],
            width: WIDTH,
            height: HEIGHT,
            _pad2: 0,
            _pad3: 0,
            _pad4: 0,
        };
        let push_bytes =
            std::slice::from_raw_parts(&push as *const Push as *const u8, PUSH_SIZE);

        // --- Timestamp pool (optional). ---
        let query_pool = if timestamp_ok {
            let qp_info = vk::QueryPoolCreateInfo::default()
                .query_type(vk::QueryType::TIMESTAMP)
                .query_count(2);
            Some(
                device
                    .create_query_pool(&qp_info, None)
                    .map_err(|e| format!("query pool: {e:?}"))?,
            )
        } else {
            None
        };

        let fence = device
            .create_fence(&vk::FenceCreateInfo::default(), None)
            .map_err(|e| format!("fence: {e:?}"))?;

        // Record + submit one dispatch; returns nothing, writes into out_buf.
        let record = |with_timestamps: bool| -> Result<(), String> {
            device
                .reset_command_buffer(cmd, vk::CommandBufferResetFlags::empty())
                .map_err(|e| format!("reset cmd: {e:?}"))?;
            let begin = vk::CommandBufferBeginInfo::default()
                .flags(vk::CommandBufferUsageFlags::ONE_TIME_SUBMIT);
            device
                .begin_command_buffer(cmd, &begin)
                .map_err(|e| format!("begin cmd: {e:?}"))?;

            // Host writes -> compute shader reads.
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
                    device.cmd_write_timestamp(cmd, vk::PipelineStageFlags::COMPUTE_SHADER, qp, 0);
                }
            }
            device.cmd_bind_pipeline(cmd, vk::PipelineBindPoint::COMPUTE, pipeline);
            device.cmd_bind_descriptor_sets(
                cmd,
                vk::PipelineBindPoint::COMPUTE,
                pl,
                0,
                &[set],
                &[],
            );
            device.cmd_push_constants(cmd, pl, vk::ShaderStageFlags::COMPUTE, 0, push_bytes);
            device.cmd_dispatch(
                cmd,
                WIDTH.div_ceil(WORKGROUP),
                HEIGHT.div_ceil(WORKGROUP),
                1,
            );
            if with_timestamps {
                if let Some(qp) = query_pool {
                    device.cmd_write_timestamp(cmd, vk::PipelineStageFlags::COMPUTE_SHADER, qp, 1);
                }
            }

            // Shader write -> host read.
            let out_barrier = vk::BufferMemoryBarrier::default()
                .src_access_mask(vk::AccessFlags::SHADER_WRITE)
                .dst_access_mask(vk::AccessFlags::HOST_READ)
                .src_queue_family_index(vk::QUEUE_FAMILY_IGNORED)
                .dst_queue_family_index(vk::QUEUE_FAMILY_IGNORED)
                .buffer(out_buf)
                .offset(0)
                .size(vk::WHOLE_SIZE);
            device.cmd_pipeline_barrier(
                cmd,
                vk::PipelineStageFlags::COMPUTE_SHADER,
                vk::PipelineStageFlags::HOST,
                vk::DependencyFlags::empty(),
                &[],
                &[out_barrier],
                &[],
            );

            device
                .end_command_buffer(cmd)
                .map_err(|e| format!("end cmd: {e:?}"))?;
            let cmds = [cmd];
            let submit = vk::SubmitInfo::default().command_buffers(&cmds);
            device
                .queue_submit(queue, &[submit], fence)
                .map_err(|e| format!("queue submit: {e:?}"))?;
            device
                .wait_for_fences(&[fence], true, u64::MAX)
                .map_err(|e| format!("wait fence: {e:?}"))?;
            device
                .reset_fences(&[fence])
                .map_err(|e| format!("reset fence: {e:?}"))?;
            Ok(())
        };

        // Warm-up (also compiles the pipeline for real on the driver).
        record(false)?;

        // Readback + compare to CPU reference.
        let mapped = device
            .map_memory(out_mem, 0, out_bytes, vk::MemoryMapFlags::empty())
            .map_err(|e| format!("map out: {e:?}"))?;
        let gpu = std::slice::from_raw_parts(mapped as *const u32, (WIDTH * HEIGHT) as usize);
        let mut gpu_lit = 0u32;
        let mut mismatches = 0u32;
        for (i, &g) in gpu.iter().enumerate() {
            let expect = if cpu[i] > 0.5 { 1u32 } else { 0u32 };
            if g != 0 {
                gpu_lit += 1;
            }
            if g != expect {
                mismatches += 1;
            }
        }
        let total = (WIDTH * HEIGHT) as u32;
        println!("COMPUTE result (raw Vulkan compute, ash):");
        println!("  dispatch: {}x{} rays, workgroup {}x{}, so {} groups", WIDTH, HEIGHT, WORKGROUP, WORKGROUP, WIDTH.div_ceil(WORKGROUP) * HEIGHT.div_ceil(WORKGROUP));
        println!(
            "  GPU: lit={} shadowed={} | CPU reference: lit={} shadowed={} | cell mismatches={}",
            gpu_lit,
            total - gpu_lit,
            cpu.iter().filter(|&&v| v > 0.5).count(),
            cpu.iter().filter(|&&v| v <= 0.5).count(),
            mismatches
        );
        device.unmap_memory(out_mem);

        // GPU time: timestamp queries (5 samples) + wall-clock proxy.
        if let Some(qp) = query_pool {
            let mut samples_ns: Vec<f64> = Vec::new();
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
                samples_ns.push(ticks * props.limits.timestamp_period as f64);
            }
            let min = samples_ns.iter().cloned().fold(f64::INFINITY, f64::min);
            let avg = samples_ns.iter().sum::<f64>() / samples_ns.len() as f64;
            println!(
                "  GPU time (timestamp queries, 5 dispatches): min={:.2} us avg={:.2} us (timestampPeriod={} ns, ticks min={:.0})",
                min / 1000.0,
                avg / 1000.0,
                props.limits.timestamp_period,
                min / props.limits.timestamp_period as f64
            );
        } else {
            println!("  GPU time: timestamp queries unsupported on compute queue; wall-clock proxy only");
        }
        let t0 = Instant::now();
        for _ in 0..20 {
            record(false)?;
        }
        let per = t0.elapsed().as_secs_f64() / 20.0;
        println!(
            "  wall-clock proxy (submit+wait per dispatch, 20 runs): {:.2} us/dispatch (includes submit/wait overhead)",
            per * 1e6
        );

        if mismatches != 0 {
            return Err(format!("GPU result differs from CPU reference in {mismatches} cells"));
        }

        // Cleanup.
        device.destroy_fence(fence, None);
        if let Some(qp) = query_pool {
            device.destroy_query_pool(qp, None);
        }
        device.destroy_command_pool(cmd_pool, None);
        device.destroy_descriptor_pool(pool, None);
        device.destroy_pipeline(pipeline, None);
        device.destroy_shader_module(shader, None);
        device.destroy_pipeline_layout(pl, None);
        device.destroy_descriptor_set_layout(dsl, None);
        device.destroy_buffer(out_buf, None);
        device.free_memory(out_mem, None);
        device.destroy_buffer(occ_buf, None);
        device.free_memory(occ_mem, None);
        Ok(())
    })();

    let _ = device.device_wait_idle();
    device.destroy_device(None);
    result
}

fn main() {
    let caps_only = std::env::args().any(|a| a == "caps");
    let entry = Entry::linked();
    let app = vk::ApplicationInfo::default()
        .application_name(c"horizon-vulkan-probe")
        .engine_name(c"horizon-graphics-rd")
        .api_version(vk::make_api_version(0, 1, 1, 0));
    let ici = vk::InstanceCreateInfo::default().application_info(&app);
    let instance = unsafe { entry.create_instance(&ici, None) }
        .expect("vkCreateInstance failed: is libvulkan.so present?");
    let pds = unsafe { instance.enumerate_physical_devices() }.expect("enumerate_physical_devices failed");
    if pds.is_empty() {
        panic!("no Vulkan physical devices");
    }
    let pd = pds[0];
    let lines = unsafe { print_caps(&entry, &instance, pd) };
    println!("=== CAPS ===");
    for l in &lines {
        println!("{l}");
    }
    if !caps_only {
        let grid = test_scene();
        let cpu = sun_shadow_samples(
            &grid,
            [0.0, 2.0, 0.0],
            [32.0, 2.0, 32.0],
            WIDTH,
            HEIGHT,
            SUN_DIR,
            MAX_DIST,
        );
        println!("=== CPU reference: grid {:?}, {}x{} rays ===", grid.size, WIDTH, HEIGHT);
        if let Err(e) = unsafe { run_compute(&entry, &instance, pd, &grid, &cpu) } {
            eprintln!("COMPUTE FAILED: {e}");
            unsafe { instance.destroy_instance(None) };
            std::process::exit(1);
        }
    }
    unsafe { instance.destroy_instance(None) };
}
