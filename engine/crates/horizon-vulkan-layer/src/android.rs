//! Android ANativeWindow Vulkan swapchain and versioned C ABI.

use super::present::{choose_present_mode, present_mode_id, present_mode_mask};
use crate::m3::M3Renderer;
use ash::{khr, vk, Entry, Instance};
use horizon_voxel_probe::{sun_shadow_samples, test_scene};
use std::cell::RefCell;
use std::ffi::{c_char, c_void, CStr, CString};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::ptr;
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::Instant;

const DDA_WIDTH: u32 = 160;
const DDA_HEIGHT: u32 = 90;
const DDA_WORKGROUP: u32 = 8;
const DDA_COUNT: usize = (DDA_WIDTH * DDA_HEIGHT) as usize;
const FRAME_SLOTS: usize = 2;
const API_VERSION: u32 = 0x0001_0000;

/// C ABI v1 statistics. `struct_size` is always set to `sizeof(HorizonGpuStats)`.
#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct HorizonGpuStats {
    pub struct_size: u32,
    pub width: u32,
    pub height: u32,
    pub image_count: u32,
    pub requested_present_mode: u32,
    pub actual_present_mode: u32,
    pub format: u32,
    pub supported_present_modes: u32,
    pub present_queue_calls: u64,
    pub present_queue_hz: f32,
    pub cpu_frame_ms: f32,
    pub gpu_frame_us: f32,
    pub lit_pixels: u32,
    pub shadowed_pixels: u32,
    pub cpu_mismatches: u32,
}

const _: [(); 64] = [(); std::mem::size_of::<HorizonGpuStats>()];

#[derive(Clone, Copy)]
struct BufferAllocation {
    buffer: vk::Buffer,
    memory: vk::DeviceMemory,
}

struct FrameSlot {
    command_buffer: vk::CommandBuffer,
    fence: vk::Fence,
    image_available: vk::Semaphore,
    query_pool: Option<vk::QueryPool>,
    submitted: bool,
    used_m3: bool,
}

struct SwapchainBundle {
    handle: vk::SwapchainKHR,
    images: Vec<vk::Image>,
    views: Vec<vk::ImageView>,
    framebuffers: Vec<vk::Framebuffer>,
    present_ready: Vec<vk::Semaphore>,
    images_in_flight: Vec<vk::Fence>,
    extent: vk::Extent2D,
    format: vk::Format,
    color_space: vk::ColorSpaceKHR,
    present_mode: vk::PresentModeKHR,
    supported_modes: u32,
}

struct SurfaceRenderer {
    entry: Option<Entry>,
    instance: Option<Instance>,
    android_surface_loader: Option<khr::android_surface::Instance>,
    surface_loader: Option<khr::surface::Instance>,
    surface: vk::SurfaceKHR,
    window: *mut c_void,
    physical_device: vk::PhysicalDevice,
    device: Option<ash::Device>,
    swapchain_loader: Option<khr::swapchain::Device>,
    queue: vk::Queue,
    queue_family: u32,
    memory_properties: vk::PhysicalDeviceMemoryProperties,
    timestamp_period: f32,
    timestamp_supported: bool,
    requested_width: u32,
    requested_height: u32,
    requested_present_mode: u32,
    format: vk::Format,
    color_space: vk::ColorSpaceKHR,
    render_pass: vk::RenderPass,
    compute_set_layout: vk::DescriptorSetLayout,
    fragment_set_layout: vk::DescriptorSetLayout,
    compute_pipeline_layout: vk::PipelineLayout,
    fragment_pipeline_layout: vk::PipelineLayout,
    compute_pipeline: vk::Pipeline,
    fragment_pipeline: vk::Pipeline,
    descriptor_pool: vk::DescriptorPool,
    compute_sets: Vec<vk::DescriptorSet>,
    fragment_sets: Vec<vk::DescriptorSet>,
    occupancy: Option<BufferAllocation>,
    outputs: Vec<BufferAllocation>,
    command_pool: vk::CommandPool,
    frames: Vec<FrameSlot>,
    m3: Option<M3Renderer>,
    m3_enabled: bool,
    swapchain_transfer_dst: bool,
    swapchain: Option<SwapchainBundle>,
    expected_lit: Vec<u32>,
    next_frame: usize,
    present_queue_calls: u64,
    fps_window_frames: u64,
    fps_window_start: Instant,
    present_queue_hz: f32,
    cpu_frame_ms: f32,
    gpu_frame_us: f32,
    lit_pixels: u32,
    cpu_mismatches: u32,
}

// All renderer access and Vulkan queue operations are serialized by STATE's mutex.
// The Android window reference is acquired/released by this object; it is not
// accessed concurrently from Rust outside that lock.
unsafe impl Send for SurfaceRenderer {}

#[link(name = "android")]
unsafe extern "C" {
    fn ANativeWindow_acquire(window: *mut c_void);
    fn ANativeWindow_release(window: *mut c_void);
}

#[link(name = "log")]
unsafe extern "C" {
    fn __android_log_write(priority: i32, tag: *const c_char, text: *const c_char) -> i32;
}

thread_local! {
    static LAST_ERROR: RefCell<CString> = RefCell::new(CString::new("").expect("empty CString"));
}

static STATE: OnceLock<Mutex<Option<SurfaceRenderer>>> = OnceLock::new();

fn state() -> &'static Mutex<Option<SurfaceRenderer>> {
    STATE.get_or_init(|| Mutex::new(None))
}

fn lock_state() -> MutexGuard<'static, Option<SurfaceRenderer>> {
    state()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn set_last_error(message: &str) {
    let clean = message.replace('\0', " ");
    LAST_ERROR.with(|slot| {
        *slot.borrow_mut() = CString::new(clean).unwrap_or_else(|_| CString::default());
    });
}

fn log_info(message: &str) {
    let tag = c"horizon-vulkan";
    let clean = CString::new(message.replace('\0', " ")).unwrap_or_default();
    unsafe {
        __android_log_write(4, tag.as_ptr(), clean.as_ptr());
    }
}

fn ffi_guard<F>(call: F) -> i32
where
    F: FnOnce() -> Result<i32, String>,
{
    match catch_unwind(AssertUnwindSafe(call)) {
        Ok(Ok(status)) => {
            set_last_error("");
            status
        }
        Ok(Err(message)) => {
            log_info(&format!("C-ABI error: {message}"));
            set_last_error(&message);
            -1
        }
        Err(_) => {
            let message = "Rust panic was contained at the C ABI boundary";
            log_info(message);
            set_last_error(message);
            -2
        }
    }
}

/// ABI version encoded as `major << 16 | minor`.
#[no_mangle]
pub extern "C" fn horizon_gpu_abi_version() -> u32 {
    catch_unwind(|| API_VERSION).unwrap_or(0)
}

/// Return the most recent error on the calling thread, valid until the next
/// Horizon GPU API call on that same thread.
#[no_mangle]
pub extern "C" fn horizon_gpu_last_error() -> *const c_char {
    catch_unwind(AssertUnwindSafe(|| {
        LAST_ERROR.with(|slot| slot.borrow().as_ptr())
    }))
    .unwrap_or(ptr::null())
}

/// The most recent error on the calling thread as owned text (empty when the
/// previous call succeeded). Useful for Rust hosts that embed the C ABI.
pub fn last_error_message() -> String {
    let pointer = horizon_gpu_last_error();
    if pointer.is_null() {
        return String::new();
    }
    unsafe { CStr::from_ptr(pointer) }
        .to_string_lossy()
        .into_owned()
}

/// Initialize the single process-wide renderer from a live ANativeWindow.
///
/// `present_mode`: 0 = FIFO, 1 = MAILBOX, 2 = IMMEDIATE. Unsupported requests
/// fall back to FIFO. The renderer acquires its own ANativeWindow reference.
#[no_mangle]
pub extern "C" fn horizon_gpu_init(
    window: *mut c_void,
    width: u32,
    height: u32,
    present_mode: u32,
) -> i32 {
    ffi_guard(|| {
        if window.is_null() || width == 0 || height == 0 || present_mode > 2 {
            return Err(
                "init requires a non-null window, non-zero extent, and present_mode 0..=2".into(),
            );
        }
        let mut state = lock_state();
        if state.is_some() {
            return Err("renderer is already initialized".into());
        }
        *state = Some(unsafe { SurfaceRenderer::new(window, width, height, present_mode)? });
        Ok(0)
    })
}

/// Render and present one frame. Returns 0 on present, 1 after swapchain
/// recreation, and 2 when suspended or the drawable extent is zero.
#[no_mangle]
pub extern "C" fn horizon_gpu_frame() -> i32 {
    ffi_guard(|| {
        let mut state = lock_state();
        let renderer = state
            .as_mut()
            .ok_or_else(|| "renderer is not initialized".to_string())?;
        renderer.frame()
    })
}

/// Update the requested surface extent and recreate the swapchain when needed.
#[no_mangle]
pub extern "C" fn horizon_gpu_resize(width: u32, height: u32) -> i32 {
    ffi_guard(|| {
        let mut state = lock_state();
        let renderer = state
            .as_mut()
            .ok_or_else(|| "renderer is not initialized".to_string())?;
        renderer.resize(width, height)
    })
}

/// Stop presenting, destroy swapchain/surface, and release the acquired window.
#[no_mangle]
pub extern "C" fn horizon_gpu_suspend() -> i32 {
    ffi_guard(|| {
        let mut state = lock_state();
        let renderer = state
            .as_mut()
            .ok_or_else(|| "renderer is not initialized".to_string())?;
        renderer.suspend();
        Ok(0)
    })
}

/// Attach a new live window after suspend and recreate its surface/swapchain.
#[no_mangle]
pub extern "C" fn horizon_gpu_resume(
    window: *mut c_void,
    width: u32,
    height: u32,
    present_mode: u32,
) -> i32 {
    ffi_guard(|| {
        if window.is_null() || width == 0 || height == 0 || present_mode > 2 {
            return Err(
                "resume requires a non-null window, non-zero extent, and present_mode 0..=2".into(),
            );
        }
        let mut state = lock_state();
        let renderer = state
            .as_mut()
            .ok_or_else(|| "renderer is not initialized".to_string())?;
        renderer.resume(window, width, height, present_mode)?;
        Ok(0)
    })
}

/// Shut down the process-wide renderer. Safe to call more than once.
#[no_mangle]
pub extern "C" fn horizon_gpu_shutdown() -> i32 {
    ffi_guard(|| {
        lock_state().take();
        Ok(0)
    })
}

/// Copy the most recent rendering and CPU-reference counters into `out_stats`.
#[no_mangle]
pub extern "C" fn horizon_gpu_get_stats(out_stats: *mut HorizonGpuStats) -> i32 {
    ffi_guard(|| {
        if out_stats.is_null() {
            return Err("out_stats must not be null".into());
        }
        let state = lock_state();
        let renderer = state
            .as_ref()
            .ok_or_else(|| "renderer is not initialized".to_string())?;
        unsafe {
            ptr::write(out_stats, renderer.stats());
        }
        Ok(0)
    })
}

impl SurfaceRenderer {
    unsafe fn new(
        window: *mut c_void,
        width: u32,
        height: u32,
        present_mode: u32,
    ) -> Result<Self, String> {
        let mut renderer = Self {
            entry: Some(Entry::linked()),
            instance: None,
            android_surface_loader: None,
            surface_loader: None,
            surface: vk::SurfaceKHR::null(),
            window: ptr::null_mut(),
            physical_device: vk::PhysicalDevice::null(),
            device: None,
            swapchain_loader: None,
            queue: vk::Queue::null(),
            queue_family: 0,
            memory_properties: vk::PhysicalDeviceMemoryProperties::default(),
            timestamp_period: 0.0,
            timestamp_supported: false,
            requested_width: width,
            requested_height: height,
            requested_present_mode: present_mode,
            format: vk::Format::UNDEFINED,
            color_space: vk::ColorSpaceKHR::SRGB_NONLINEAR,
            render_pass: vk::RenderPass::null(),
            compute_set_layout: vk::DescriptorSetLayout::null(),
            fragment_set_layout: vk::DescriptorSetLayout::null(),
            compute_pipeline_layout: vk::PipelineLayout::null(),
            fragment_pipeline_layout: vk::PipelineLayout::null(),
            compute_pipeline: vk::Pipeline::null(),
            fragment_pipeline: vk::Pipeline::null(),
            descriptor_pool: vk::DescriptorPool::null(),
            compute_sets: Vec::new(),
            fragment_sets: Vec::new(),
            occupancy: None,
            outputs: Vec::new(),
            command_pool: vk::CommandPool::null(),
            frames: Vec::new(),
            m3: None,
            m3_enabled: m3_requested(),
            swapchain_transfer_dst: false,
            swapchain: None,
            expected_lit: Vec::new(),
            next_frame: 0,
            present_queue_calls: 0,
            fps_window_frames: 0,
            fps_window_start: Instant::now(),
            present_queue_hz: 0.0,
            cpu_frame_ms: 0.0,
            gpu_frame_us: 0.0,
            lit_pixels: 0,
            cpu_mismatches: 0,
        };

        let result = (|| {
            renderer.create_instance()?;
            renderer.attach_window(window)?;
            renderer.create_device()?;
            renderer.create_rendering_resources()?;
            renderer.recreate_swapchain()?;
            Ok(())
        })();
        if let Err(error) = result {
            renderer.destroy_all();
            return Err(error);
        }

        let stats = renderer.stats();
        log_info(&format!(
            "initialized {}x{} Vulkan swapchain: format={} present={} modes-mask=0x{:x}, images={}",
            stats.width,
            stats.height,
            stats.format,
            present_mode_name(renderer.swapchain.as_ref().unwrap().present_mode),
            stats.supported_present_modes,
            stats.image_count
        ));
        Ok(renderer)
    }

    fn create_instance(&mut self) -> Result<(), String> {
        let entry = self.entry.as_ref().ok_or("Vulkan entry is unavailable")?;
        let available = unsafe {
            entry
                .enumerate_instance_extension_properties(None)
                .map_err(|e| format!("enumerate instance extensions: {e:?}"))?
        };
        for required in [khr::surface::NAME, khr::android_surface::NAME] {
            if !has_extension(&available, required) {
                return Err(format!(
                    "required instance extension {} is unavailable",
                    required.to_string_lossy()
                ));
            }
        }
        let app = vk::ApplicationInfo::default()
            .application_name(c"horizon-vulkan-android")
            .engine_name(c"horizon-graphics-rd")
            .api_version(vk::make_api_version(0, 1, 1, 0));
        let extensions = [
            khr::surface::NAME.as_ptr(),
            khr::android_surface::NAME.as_ptr(),
        ];
        let info = vk::InstanceCreateInfo::default()
            .application_info(&app)
            .enabled_extension_names(&extensions);
        let instance = unsafe {
            entry
                .create_instance(&info, None)
                .map_err(|e| format!("vkCreateInstance: {e:?}"))?
        };
        self.android_surface_loader = Some(khr::android_surface::Instance::new(entry, &instance));
        self.surface_loader = Some(khr::surface::Instance::new(entry, &instance));
        self.instance = Some(instance);
        Ok(())
    }

    unsafe fn attach_window(&mut self, window: *mut c_void) -> Result<(), String> {
        if window.is_null() {
            return Err("ANativeWindow is null".into());
        }
        ANativeWindow_acquire(window);
        self.window = window;
        let create_info = vk::AndroidSurfaceCreateInfoKHR::default().window(window.cast());
        let surface = self
            .android_surface_loader
            .as_ref()
            .ok_or("Android surface loader is unavailable")?
            .create_android_surface(&create_info, None)
            .map_err(|e| format!("vkCreateAndroidSurfaceKHR: {e:?}"))?;
        self.surface = surface;
        Ok(())
    }

    fn create_device(&mut self) -> Result<(), String> {
        let instance = self
            .instance
            .as_ref()
            .ok_or("Vulkan instance is unavailable")?;
        let surface_loader = self
            .surface_loader
            .as_ref()
            .ok_or("surface loader is unavailable")?;
        let devices = unsafe {
            instance
                .enumerate_physical_devices()
                .map_err(|e| format!("vkEnumeratePhysicalDevices: {e:?}"))?
        };
        let mut selected = None;
        for physical_device in devices {
            let device_extensions = unsafe {
                instance
                    .enumerate_device_extension_properties(physical_device)
                    .map_err(|e| format!("enumerate device extensions: {e:?}"))?
            };
            if !has_extension(&device_extensions, khr::swapchain::NAME) {
                continue;
            }
            let queue_properties =
                unsafe { instance.get_physical_device_queue_family_properties(physical_device) };
            for (index, properties) in queue_properties.iter().enumerate() {
                if properties.queue_count == 0
                    || !properties.queue_flags.contains(vk::QueueFlags::GRAPHICS)
                {
                    continue;
                }
                let present = unsafe {
                    surface_loader
                        .get_physical_device_surface_support(
                            physical_device,
                            index as u32,
                            self.surface,
                        )
                        .map_err(|e| format!("query Android surface support: {e:?}"))?
                };
                if present {
                    selected = Some((
                        physical_device,
                        index as u32,
                        properties.timestamp_valid_bits > 0,
                    ));
                    break;
                }
            }
            if selected.is_some() {
                break;
            }
        }
        let (physical_device, queue_family, timestamp_supported) =
            selected.ok_or("no graphics queue supports presentation to this ANativeWindow")?;
        let props = unsafe { instance.get_physical_device_properties(physical_device) };
        let name = unsafe { CStr::from_ptr(props.device_name.as_ptr()) }.to_string_lossy();
        self.timestamp_period = props.limits.timestamp_period;
        self.timestamp_supported = timestamp_supported;
        self.physical_device = physical_device;
        self.queue_family = queue_family;
        self.memory_properties =
            unsafe { instance.get_physical_device_memory_properties(physical_device) };

        let queue_priority = [1.0_f32];
        let queue_info = [vk::DeviceQueueCreateInfo::default()
            .queue_family_index(queue_family)
            .queue_priorities(&queue_priority)];
        let extensions = [khr::swapchain::NAME.as_ptr()];
        let device_info = vk::DeviceCreateInfo::default()
            .queue_create_infos(&queue_info)
            .enabled_extension_names(&extensions);
        let device = unsafe {
            instance
                .create_device(physical_device, &device_info, None)
                .map_err(|e| format!("vkCreateDevice: {e:?}"))?
        };
        self.queue = unsafe { device.get_device_queue(queue_family, 0) };
        self.swapchain_loader = Some(khr::swapchain::Device::new(instance, &device));
        self.device = Some(device);
        log_info(&format!(
            "physical device={name}, API={}.{}.{} queue-family={queue_family} timestamp={timestamp_supported}",
            vk::api_version_major(props.api_version),
            vk::api_version_minor(props.api_version),
            vk::api_version_patch(props.api_version)
        ));
        Ok(())
    }

    fn create_rendering_resources(&mut self) -> Result<(), String> {
        let device = self
            .device
            .as_ref()
            .ok_or("Vulkan device is unavailable")?
            .clone();
        let grid = test_scene();
        let cpu = sun_shadow_samples(
            &grid,
            [0.0, 2.0, 0.0],
            [32.0, 2.0, 32.0],
            DDA_WIDTH,
            DDA_HEIGHT,
            [-0.5, 1.0, 0.2],
            64.0,
        );
        self.expected_lit = cpu.iter().map(|&v| u32::from(v > 0.5)).collect();

        let occ: Vec<u32> = grid.occ.iter().map(|&value| u32::from(value)).collect();
        let occupancy_size = (occ.len() * std::mem::size_of::<u32>()) as u64;
        let output_size = (DDA_COUNT * std::mem::size_of::<u32>()) as u64;
        let host_flags =
            vk::MemoryPropertyFlags::HOST_VISIBLE | vk::MemoryPropertyFlags::HOST_COHERENT;
        self.occupancy = Some(create_buffer(
            &device,
            &self.memory_properties,
            occupancy_size,
            vk::BufferUsageFlags::STORAGE_BUFFER,
            host_flags,
        )?);
        for _ in 0..FRAME_SLOTS {
            self.outputs.push(create_buffer(
                &device,
                &self.memory_properties,
                output_size,
                vk::BufferUsageFlags::STORAGE_BUFFER,
                host_flags,
            )?);
        }
        let occ_mem = self.occupancy.unwrap().memory;
        let mapped = unsafe {
            device
                .map_memory(occ_mem, 0, occupancy_size, vk::MemoryMapFlags::empty())
                .map_err(|e| format!("map occupancy: {e:?}"))?
        };
        unsafe {
            ptr::copy_nonoverlapping(occ.as_ptr(), mapped.cast::<u32>(), occ.len());
            device.unmap_memory(occ_mem);
        }

        self.create_compute_pipeline()?;
        self.create_surface_pipeline()?;
        self.create_descriptors()?;
        self.create_frame_slots()?;
        let pool_info = vk::CommandPoolCreateInfo::default()
            .queue_family_index(self.queue_family)
            .flags(vk::CommandPoolCreateFlags::RESET_COMMAND_BUFFER);
        self.command_pool = unsafe {
            device
                .create_command_pool(&pool_info, None)
                .map_err(|e| format!("create command pool: {e:?}"))?
        };
        let command_buffers = unsafe {
            device
                .allocate_command_buffers(
                    &vk::CommandBufferAllocateInfo::default()
                        .command_pool(self.command_pool)
                        .level(vk::CommandBufferLevel::PRIMARY)
                        .command_buffer_count(FRAME_SLOTS as u32),
                )
                .map_err(|e| format!("allocate frame command buffers: {e:?}"))?
        };
        for (frame, command_buffer) in self.frames.iter_mut().zip(command_buffers) {
            frame.command_buffer = command_buffer;
        }
        Ok(())
    }

    fn create_compute_pipeline(&mut self) -> Result<(), String> {
        let device = self.device.as_ref().ok_or("Vulkan device is unavailable")?;
        let bindings = [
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
        self.compute_set_layout = unsafe {
            device
                .create_descriptor_set_layout(
                    &vk::DescriptorSetLayoutCreateInfo::default().bindings(&bindings),
                    None,
                )
                .map_err(|e| format!("create DDA descriptor layout: {e:?}"))?
        };
        let set_layouts = [self.compute_set_layout];
        let push_ranges = [vk::PushConstantRange::default()
            .stage_flags(vk::ShaderStageFlags::COMPUTE)
            .offset(0)
            .size(std::mem::size_of::<ComputePush>() as u32)];
        self.compute_pipeline_layout = unsafe {
            device
                .create_pipeline_layout(
                    &vk::PipelineLayoutCreateInfo::default()
                        .set_layouts(&set_layouts)
                        .push_constant_ranges(&push_ranges),
                    None,
                )
                .map_err(|e| format!("create DDA pipeline layout: {e:?}"))?
        };
        let shader = unsafe {
            load_shader(
                device,
                include_bytes!(concat!(env!("OUT_DIR"), "/voxel_sun_shadow.comp.spv")),
            )?
        };
        let stage = vk::PipelineShaderStageCreateInfo::default()
            .stage(vk::ShaderStageFlags::COMPUTE)
            .module(shader)
            .name(c"main");
        let result = unsafe {
            device.create_compute_pipelines(
                vk::PipelineCache::null(),
                &[vk::ComputePipelineCreateInfo::default()
                    .stage(stage)
                    .layout(self.compute_pipeline_layout)],
                None,
            )
        };
        unsafe {
            device.destroy_shader_module(shader, None);
        }
        self.compute_pipeline =
            result.map_err(|(_, e)| format!("create DDA compute pipeline: {e:?}"))?[0];
        Ok(())
    }

    fn create_surface_pipeline(&mut self) -> Result<(), String> {
        let device = self.device.as_ref().ok_or("Vulkan device is unavailable")?;
        let surface_loader = self
            .surface_loader
            .as_ref()
            .ok_or("surface loader is unavailable")?;
        let formats = unsafe {
            surface_loader
                .get_physical_device_surface_formats(self.physical_device, self.surface)
                .map_err(|e| format!("query Android surface formats: {e:?}"))?
        };
        let chosen = choose_surface_format(&formats)?;
        self.format = chosen.format;
        self.color_space = chosen.color_space;

        let binding = [vk::DescriptorSetLayoutBinding::default()
            .binding(0)
            .descriptor_type(vk::DescriptorType::STORAGE_BUFFER)
            .descriptor_count(1)
            .stage_flags(vk::ShaderStageFlags::FRAGMENT)];
        self.fragment_set_layout = unsafe {
            device
                .create_descriptor_set_layout(
                    &vk::DescriptorSetLayoutCreateInfo::default().bindings(&binding),
                    None,
                )
                .map_err(|e| format!("create fragment descriptor layout: {e:?}"))?
        };
        let attachment = [vk::AttachmentDescription::default()
            .format(self.format)
            .samples(vk::SampleCountFlags::TYPE_1)
            .load_op(vk::AttachmentLoadOp::CLEAR)
            .store_op(vk::AttachmentStoreOp::STORE)
            .stencil_load_op(vk::AttachmentLoadOp::DONT_CARE)
            .stencil_store_op(vk::AttachmentStoreOp::DONT_CARE)
            .initial_layout(vk::ImageLayout::UNDEFINED)
            .final_layout(vk::ImageLayout::PRESENT_SRC_KHR)];
        let color_ref = [vk::AttachmentReference::default()
            .attachment(0)
            .layout(vk::ImageLayout::COLOR_ATTACHMENT_OPTIMAL)];
        let subpasses = [vk::SubpassDescription::default()
            .pipeline_bind_point(vk::PipelineBindPoint::GRAPHICS)
            .color_attachments(&color_ref)];
        let dependencies = [
            vk::SubpassDependency::default()
                .src_subpass(vk::SUBPASS_EXTERNAL)
                .dst_subpass(0)
                .src_stage_mask(vk::PipelineStageFlags::COLOR_ATTACHMENT_OUTPUT)
                .dst_stage_mask(vk::PipelineStageFlags::COLOR_ATTACHMENT_OUTPUT)
                .src_access_mask(vk::AccessFlags::empty())
                .dst_access_mask(vk::AccessFlags::COLOR_ATTACHMENT_WRITE),
            vk::SubpassDependency::default()
                .src_subpass(0)
                .dst_subpass(vk::SUBPASS_EXTERNAL)
                .src_stage_mask(vk::PipelineStageFlags::COLOR_ATTACHMENT_OUTPUT)
                .dst_stage_mask(vk::PipelineStageFlags::BOTTOM_OF_PIPE)
                .src_access_mask(vk::AccessFlags::COLOR_ATTACHMENT_WRITE)
                .dst_access_mask(vk::AccessFlags::empty()),
        ];
        self.render_pass = unsafe {
            device
                .create_render_pass(
                    &vk::RenderPassCreateInfo::default()
                        .attachments(&attachment)
                        .subpasses(&subpasses)
                        .dependencies(&dependencies),
                    None,
                )
                .map_err(|e| format!("create swapchain render pass: {e:?}"))?
        };
        let set_layouts = [self.fragment_set_layout];
        let push_ranges = [vk::PushConstantRange::default()
            .stage_flags(vk::ShaderStageFlags::FRAGMENT)
            .offset(0)
            .size(std::mem::size_of::<PresentPush>() as u32)];
        self.fragment_pipeline_layout = unsafe {
            device
                .create_pipeline_layout(
                    &vk::PipelineLayoutCreateInfo::default()
                        .set_layouts(&set_layouts)
                        .push_constant_ranges(&push_ranges),
                    None,
                )
                .map_err(|e| format!("create presentation pipeline layout: {e:?}"))?
        };
        let vertex = unsafe {
            load_shader(
                device,
                include_bytes!(concat!(env!("OUT_DIR"), "/swapchain_dda.vert.spv")),
            )?
        };
        let fragment = match unsafe {
            load_shader(
                device,
                include_bytes!(concat!(env!("OUT_DIR"), "/swapchain_dda.frag.spv")),
            )
        } {
            Ok(module) => module,
            Err(error) => {
                unsafe { device.destroy_shader_module(vertex, None) };
                return Err(error);
            }
        };
        let stages = [
            vk::PipelineShaderStageCreateInfo::default()
                .stage(vk::ShaderStageFlags::VERTEX)
                .module(vertex)
                .name(c"main"),
            vk::PipelineShaderStageCreateInfo::default()
                .stage(vk::ShaderStageFlags::FRAGMENT)
                .module(fragment)
                .name(c"main"),
        ];
        let dynamic_states = [vk::DynamicState::VIEWPORT, vk::DynamicState::SCISSOR];
        let blend_attachments = [vk::PipelineColorBlendAttachmentState::default()
            .blend_enable(false)
            .color_write_mask(vk::ColorComponentFlags::RGBA)];
        let viewport_state = vk::PipelineViewportStateCreateInfo::default()
            .viewport_count(1)
            .scissor_count(1);
        let result = unsafe {
            device.create_graphics_pipelines(
                vk::PipelineCache::null(),
                &[vk::GraphicsPipelineCreateInfo::default()
                    .stages(&stages)
                    .vertex_input_state(&vk::PipelineVertexInputStateCreateInfo::default())
                    .input_assembly_state(
                        &vk::PipelineInputAssemblyStateCreateInfo::default()
                            .topology(vk::PrimitiveTopology::TRIANGLE_LIST),
                    )
                    .viewport_state(&viewport_state)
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
                        &vk::PipelineColorBlendStateCreateInfo::default()
                            .attachments(&blend_attachments),
                    )
                    .dynamic_state(
                        &vk::PipelineDynamicStateCreateInfo::default()
                            .dynamic_states(&dynamic_states),
                    )
                    .layout(self.fragment_pipeline_layout)
                    .render_pass(self.render_pass)
                    .subpass(0)],
                None,
            )
        };
        unsafe {
            device.destroy_shader_module(fragment, None);
            device.destroy_shader_module(vertex, None);
        }
        self.fragment_pipeline =
            result.map_err(|(_, e)| format!("create swapchain graphics pipeline: {e:?}"))?[0];
        Ok(())
    }

    fn create_descriptors(&mut self) -> Result<(), String> {
        let device = self.device.as_ref().ok_or("Vulkan device is unavailable")?;
        let pool_sizes = [vk::DescriptorPoolSize::default()
            .ty(vk::DescriptorType::STORAGE_BUFFER)
            .descriptor_count((FRAME_SLOTS * 3) as u32)];
        self.descriptor_pool = unsafe {
            device
                .create_descriptor_pool(
                    &vk::DescriptorPoolCreateInfo::default()
                        .pool_sizes(&pool_sizes)
                        .max_sets((FRAME_SLOTS * 2) as u32),
                    None,
                )
                .map_err(|e| format!("create descriptor pool: {e:?}"))?
        };
        let compute_layouts = [self.compute_set_layout; FRAME_SLOTS];
        self.compute_sets = unsafe {
            device
                .allocate_descriptor_sets(
                    &vk::DescriptorSetAllocateInfo::default()
                        .descriptor_pool(self.descriptor_pool)
                        .set_layouts(&compute_layouts),
                )
                .map_err(|e| format!("allocate DDA descriptor sets: {e:?}"))?
        };
        let fragment_layouts = [self.fragment_set_layout; FRAME_SLOTS];
        self.fragment_sets = unsafe {
            device
                .allocate_descriptor_sets(
                    &vk::DescriptorSetAllocateInfo::default()
                        .descriptor_pool(self.descriptor_pool)
                        .set_layouts(&fragment_layouts),
                )
                .map_err(|e| format!("allocate fragment descriptor sets: {e:?}"))?
        };
        let occupancy = self.occupancy.ok_or("occupancy buffer is unavailable")?;
        for index in 0..FRAME_SLOTS {
            let output = self.outputs[index];
            let occupancy_info = [vk::DescriptorBufferInfo::default()
                .buffer(occupancy.buffer)
                .offset(0)
                .range(vk::WHOLE_SIZE)];
            let output_info = [vk::DescriptorBufferInfo::default()
                .buffer(output.buffer)
                .offset(0)
                .range(vk::WHOLE_SIZE)];
            let compute_writes = [
                vk::WriteDescriptorSet::default()
                    .dst_set(self.compute_sets[index])
                    .dst_binding(0)
                    .descriptor_type(vk::DescriptorType::STORAGE_BUFFER)
                    .buffer_info(&occupancy_info),
                vk::WriteDescriptorSet::default()
                    .dst_set(self.compute_sets[index])
                    .dst_binding(1)
                    .descriptor_type(vk::DescriptorType::STORAGE_BUFFER)
                    .buffer_info(&output_info),
            ];
            let fragment_writes = [vk::WriteDescriptorSet::default()
                .dst_set(self.fragment_sets[index])
                .dst_binding(0)
                .descriptor_type(vk::DescriptorType::STORAGE_BUFFER)
                .buffer_info(&output_info)];
            unsafe {
                device.update_descriptor_sets(&compute_writes, &[]);
                device.update_descriptor_sets(&fragment_writes, &[]);
            }
        }
        Ok(())
    }

    fn create_frame_slots(&mut self) -> Result<(), String> {
        let device = self.device.as_ref().ok_or("Vulkan device is unavailable")?;
        for _ in 0..FRAME_SLOTS {
            let fence = unsafe {
                device
                    .create_fence(
                        &vk::FenceCreateInfo::default().flags(vk::FenceCreateFlags::SIGNALED),
                        None,
                    )
                    .map_err(|e| format!("create frame fence: {e:?}"))?
            };
            let image_available =
                match unsafe { device.create_semaphore(&vk::SemaphoreCreateInfo::default(), None) }
                {
                    Ok(semaphore) => semaphore,
                    Err(error) => {
                        unsafe { device.destroy_fence(fence, None) };
                        return Err(format!("create acquire semaphore: {error:?}"));
                    }
                };
            let query_pool = if self.timestamp_supported {
                match unsafe {
                    device.create_query_pool(
                        &vk::QueryPoolCreateInfo::default()
                            .query_type(vk::QueryType::TIMESTAMP)
                            .query_count(2),
                        None,
                    )
                } {
                    Ok(pool) => Some(pool),
                    Err(error) => {
                        unsafe {
                            device.destroy_semaphore(image_available, None);
                            device.destroy_fence(fence, None);
                        }
                        return Err(format!("create timestamp query pool: {error:?}"));
                    }
                }
            } else {
                None
            };
            self.frames.push(FrameSlot {
                command_buffer: vk::CommandBuffer::null(),
                fence,
                image_available,
                query_pool,
                submitted: false,
                used_m3: false,
            });
        }
        Ok(())
    }

    fn create_swapchain_bundle(
        &mut self,
        old_swapchain: vk::SwapchainKHR,
    ) -> Result<SwapchainBundle, String> {
        let instance = self
            .instance
            .as_ref()
            .ok_or("Vulkan instance is unavailable")?;
        let device = self.device.as_ref().ok_or("Vulkan device is unavailable")?;
        let surface_loader = self
            .surface_loader
            .as_ref()
            .ok_or("surface loader is unavailable")?;
        let swapchain_loader = self
            .swapchain_loader
            .as_ref()
            .ok_or("swapchain loader is unavailable")?;
        let capabilities = unsafe {
            surface_loader
                .get_physical_device_surface_capabilities(self.physical_device, self.surface)
                .map_err(|e| format!("query Android surface capabilities: {e:?}"))?
        };
        let formats = unsafe {
            surface_loader
                .get_physical_device_surface_formats(self.physical_device, self.surface)
                .map_err(|e| format!("query Android surface formats: {e:?}"))?
        };
        let chosen_format = choose_surface_format(&formats)?;
        if chosen_format.format != self.format || chosen_format.color_space != self.color_space {
            return Err(format!(
                "surface format changed from {:?}/{:?} to {:?}/{:?}; shutdown and initialize again",
                self.format, self.color_space, chosen_format.format, chosen_format.color_space
            ));
        }
        let modes = unsafe {
            surface_loader
                .get_physical_device_surface_present_modes(self.physical_device, self.surface)
                .map_err(|e| format!("query Android present modes: {e:?}"))?
        };
        if !modes.contains(&vk::PresentModeKHR::FIFO) {
            return Err("Android surface does not expose required FIFO present mode".into());
        }
        let supported_modes = present_mode_mask(&modes);
        let present_mode = choose_present_mode(self.requested_present_mode, &modes);
        if !capabilities
            .supported_usage_flags
            .contains(vk::ImageUsageFlags::COLOR_ATTACHMENT)
        {
            return Err("Android surface images do not support COLOR_ATTACHMENT usage".into());
        }
        let extent = if capabilities.current_extent.width != u32::MAX {
            capabilities.current_extent
        } else {
            vk::Extent2D {
                width: self.requested_width.clamp(
                    capabilities.min_image_extent.width,
                    capabilities.max_image_extent.width,
                ),
                height: self.requested_height.clamp(
                    capabilities.min_image_extent.height,
                    capabilities.max_image_extent.height,
                ),
            }
        };
        if extent.width == 0 || extent.height == 0 {
            return Err("Android surface currently has a zero-sized extent".into());
        }
        let mut image_count = capabilities.min_image_count.max(2);
        if capabilities.max_image_count > 0 {
            image_count = image_count.min(capabilities.max_image_count);
        }
        let composite_alpha = choose_composite_alpha(capabilities.supported_composite_alpha)
            .ok_or("Android surface has no supported composite alpha mode")?;
        // TRANSFER_DST lets the M3 prototype blit its (clamped-resolution)
        // output onto the swapchain image; keep COLOR_ATTACHMENT-only when the
        // surface does not offer it.
        let mut usage = vk::ImageUsageFlags::COLOR_ATTACHMENT;
        if capabilities
            .supported_usage_flags
            .contains(vk::ImageUsageFlags::TRANSFER_DST)
        {
            usage |= vk::ImageUsageFlags::TRANSFER_DST;
        }
        self.swapchain_transfer_dst = usage.contains(vk::ImageUsageFlags::TRANSFER_DST);
        let create_info = vk::SwapchainCreateInfoKHR::default()
            .surface(self.surface)
            .min_image_count(image_count)
            .image_format(self.format)
            .image_color_space(self.color_space)
            .image_extent(extent)
            .image_array_layers(1)
            .image_usage(usage)
            .image_sharing_mode(vk::SharingMode::EXCLUSIVE)
            .pre_transform(capabilities.current_transform)
            .composite_alpha(composite_alpha)
            .present_mode(present_mode)
            .clipped(true)
            .old_swapchain(old_swapchain);
        let handle = unsafe {
            swapchain_loader
                .create_swapchain(&create_info, None)
                .map_err(|e| format!("vkCreateSwapchainKHR: {e:?}"))?
        };
        let mut bundle = SwapchainBundle {
            handle,
            images: Vec::new(),
            views: Vec::new(),
            framebuffers: Vec::new(),
            present_ready: Vec::new(),
            images_in_flight: Vec::new(),
            extent,
            format: self.format,
            color_space: self.color_space,
            present_mode,
            supported_modes,
        };
        let built = (|| {
            bundle.images = unsafe {
                swapchain_loader
                    .get_swapchain_images(handle)
                    .map_err(|e| format!("get swapchain images: {e:?}"))?
            };
            for image in &bundle.images {
                let view_info = vk::ImageViewCreateInfo::default()
                    .image(*image)
                    .view_type(vk::ImageViewType::TYPE_2D)
                    .format(bundle.format)
                    .subresource_range(vk::ImageSubresourceRange {
                        aspect_mask: vk::ImageAspectFlags::COLOR,
                        base_mip_level: 0,
                        level_count: 1,
                        base_array_layer: 0,
                        layer_count: 1,
                    });
                let view = unsafe {
                    device
                        .create_image_view(&view_info, None)
                        .map_err(|e| format!("create swapchain image view: {e:?}"))?
                };
                bundle.views.push(view);
                let attachments = [view];
                let framebuffer = unsafe {
                    device
                        .create_framebuffer(
                            &vk::FramebufferCreateInfo::default()
                                .render_pass(self.render_pass)
                                .attachments(&attachments)
                                .width(extent.width)
                                .height(extent.height)
                                .layers(1),
                            None,
                        )
                        .map_err(|e| format!("create swapchain framebuffer: {e:?}"))?
                };
                bundle.framebuffers.push(framebuffer);
                let semaphore = unsafe {
                    device
                        .create_semaphore(&vk::SemaphoreCreateInfo::default(), None)
                        .map_err(|e| format!("create per-image present semaphore: {e:?}"))?
                };
                bundle.present_ready.push(semaphore);
            }
            bundle.images_in_flight = vec![vk::Fence::null(); bundle.images.len()];
            Ok(())
        })();
        if let Err(error) = built {
            self.destroy_swapchain_bundle(&mut bundle);
            return Err(error);
        }

        log_info(&format!(
            "surface formats={} chosen={:?}/{:?}; present modes={:?} selected={} mask=0x{:x}; extent={}x{} images={}",
            formats.len(),
            bundle.format,
            bundle.color_space,
            modes.iter().map(|mode| mode.as_raw()).collect::<Vec<_>>(),
            present_mode_name(bundle.present_mode),
            bundle.supported_modes,
            extent.width,
            extent.height,
            bundle.images.len()
        ));
        let _ = instance;
        Ok(bundle)
    }

    fn recreate_swapchain(&mut self) -> Result<(), String> {
        if self.surface == vk::SurfaceKHR::null() {
            return Err("cannot create swapchain without an Android surface".into());
        }
        if self.requested_width == 0 || self.requested_height == 0 {
            return Ok(());
        }
        let device = self.device.as_ref().ok_or("Vulkan device is unavailable")?;
        unsafe {
            device
                .device_wait_idle()
                .map_err(|e| format!("wait before swapchain recreation: {e:?}"))?;
        }
        let old_handle = self
            .swapchain
            .as_ref()
            .map(|bundle| bundle.handle)
            .unwrap_or(vk::SwapchainKHR::null());
        let new_bundle = self.create_swapchain_bundle(old_handle)?;
        if let Some(mut old) = self.swapchain.replace(new_bundle) {
            self.destroy_swapchain_bundle(&mut old);
        }
        self.next_frame = 0;
        Ok(())
    }

    fn destroy_swapchain_bundle(&mut self, bundle: &mut SwapchainBundle) {
        if let Some(device) = self.device.as_ref().cloned() {
            unsafe {
                for framebuffer in bundle.framebuffers.drain(..) {
                    device.destroy_framebuffer(framebuffer, None);
                }
                for view in bundle.views.drain(..) {
                    device.destroy_image_view(view, None);
                }
                for semaphore in bundle.present_ready.drain(..) {
                    device.destroy_semaphore(semaphore, None);
                }
            }
        }
        if bundle.handle != vk::SwapchainKHR::null() {
            if let Some(loader) = self.swapchain_loader.as_ref() {
                unsafe { loader.destroy_swapchain(bundle.handle, None) };
            }
            bundle.handle = vk::SwapchainKHR::null();
        }
    }

    fn ensure_m3(&mut self) {
        if !self.m3_enabled {
            return;
        }
        let swap_extent = match self.swapchain.as_ref() {
            Some(bundle) => bundle.extent,
            None => return,
        };
        let extent = m3_render_extent(swap_extent, self.swapchain_transfer_dst);
        if self
            .m3
            .as_ref()
            .is_some_and(|renderer| renderer.extent() == extent)
        {
            return;
        }
        let device = match self.device.as_ref() {
            Some(device) => device.clone(),
            None => return,
        };
        if let Some(mut old) = self.m3.take() {
            unsafe { old.destroy(&device) };
        }
        let timestamp_period = if self.timestamp_supported {
            self.timestamp_period
        } else {
            0.0
        };
        match unsafe {
            M3Renderer::new(
                &device,
                &self.memory_properties,
                self.queue_family,
                extent,
                timestamp_period,
                true,
                false,
            )
        } {
            Ok(renderer) => {
                log_info(&format!(
                    "M3 reflection prototype enabled at {}x{} (swapchain {}x{})",
                    extent.width, extent.height, swap_extent.width, swap_extent.height
                ));
                self.m3 = Some(renderer);
            }
            Err(error) => {
                log_info(&format!("M3 disabled after init failure: {error}"));
                self.m3_enabled = false;
            }
        }
    }

    fn frame(&mut self) -> Result<i32, String> {
        let started = Instant::now();
        if self.window.is_null()
            || self.surface == vk::SurfaceKHR::null()
            || self.swapchain.is_none()
        {
            return Ok(2);
        }
        if self.requested_width == 0 || self.requested_height == 0 {
            return Ok(2);
        }
        self.ensure_m3();
        let slot_index = self.next_frame % FRAME_SLOTS;
        self.finish_frame_slot(slot_index)?;
        let (fence, image_available, command_buffer, query_pool) = {
            let frame = &self.frames[slot_index];
            (
                frame.fence,
                frame.image_available,
                frame.command_buffer,
                frame.query_pool,
            )
        };
        let (swapchain_handle, image_count) = {
            let bundle = self.swapchain.as_ref().ok_or("swapchain is unavailable")?;
            (bundle.handle, bundle.images.len())
        };
        let swapchain_loader = self
            .swapchain_loader
            .as_ref()
            .ok_or("swapchain loader is unavailable")?;
        let device = self.device.as_ref().ok_or("Vulkan device is unavailable")?;

        let (image_index, acquire_suboptimal) = match unsafe {
            swapchain_loader.acquire_next_image(
                swapchain_handle,
                u64::MAX,
                image_available,
                vk::Fence::null(),
            )
        } {
            Ok(result) => result,
            Err(vk::Result::ERROR_OUT_OF_DATE_KHR) => {
                self.recreate_swapchain()?;
                self.cpu_frame_ms = started.elapsed().as_secs_f32() * 1000.0;
                return Ok(1);
            }
            Err(vk::Result::ERROR_SURFACE_LOST_KHR) => {
                self.suspend();
                return Ok(2);
            }
            Err(error) => return Err(format!("vkAcquireNextImageKHR: {error:?}")),
        };
        let image_index = image_index as usize;
        if image_index >= image_count {
            return Err(format!(
                "acquired swapchain image index {image_index} >= {image_count}"
            ));
        }
        let image_fence = self.swapchain.as_ref().unwrap().images_in_flight[image_index];
        if image_fence != vk::Fence::null() && image_fence != fence {
            unsafe {
                device
                    .wait_for_fences(&[image_fence], true, u64::MAX)
                    .map_err(|e| format!("wait for swapchain image fence: {e:?}"))?;
            }
        }
        self.swapchain.as_mut().unwrap().images_in_flight[image_index] = fence;

        unsafe {
            device
                .reset_command_buffer(command_buffer, vk::CommandBufferResetFlags::empty())
                .map_err(|e| format!("reset frame command buffer: {e:?}"))?;
            device
                .begin_command_buffer(
                    command_buffer,
                    &vk::CommandBufferBeginInfo::default()
                        .flags(vk::CommandBufferUsageFlags::ONE_TIME_SUBMIT),
                )
                .map_err(|e| format!("begin frame command buffer: {e:?}"))?;
            if let Some(renderer) = self.m3.as_mut() {
                renderer.record(command_buffer, false);
                self.frames[slot_index].used_m3 = true;
                let (swap_image, swap_extent) = {
                    let bundle = self.swapchain.as_ref().unwrap();
                    (bundle.images[image_index], bundle.extent)
                };
                let range = vk::ImageSubresourceRange {
                    aspect_mask: vk::ImageAspectFlags::COLOR,
                    base_mip_level: 0,
                    level_count: 1,
                    base_array_layer: 0,
                    layer_count: 1,
                };
                let to_dst = vk::ImageMemoryBarrier::default()
                    .src_access_mask(vk::AccessFlags::empty())
                    .dst_access_mask(vk::AccessFlags::TRANSFER_WRITE)
                    .old_layout(vk::ImageLayout::UNDEFINED)
                    .new_layout(vk::ImageLayout::TRANSFER_DST_OPTIMAL)
                    .image(swap_image)
                    .subresource_range(range);
                device.cmd_pipeline_barrier(
                    command_buffer,
                    vk::PipelineStageFlags::TOP_OF_PIPE,
                    vk::PipelineStageFlags::TRANSFER,
                    vk::DependencyFlags::empty(),
                    &[],
                    &[],
                    &[to_dst],
                );
                let src_extent = renderer.extent();
                let subresource = vk::ImageSubresourceLayers::default()
                    .aspect_mask(vk::ImageAspectFlags::COLOR)
                    .mip_level(0)
                    .base_array_layer(0)
                    .layer_count(1);
                if src_extent == swap_extent {
                    device.cmd_copy_image(
                        command_buffer,
                        renderer.output_image(),
                        vk::ImageLayout::GENERAL,
                        swap_image,
                        vk::ImageLayout::TRANSFER_DST_OPTIMAL,
                        &[vk::ImageCopy::default()
                            .src_subresource(subresource)
                            .dst_subresource(subresource)
                            .extent(vk::Extent3D {
                                width: swap_extent.width,
                                height: swap_extent.height,
                                depth: 1,
                            })],
                    );
                } else {
                    device.cmd_blit_image(
                        command_buffer,
                        renderer.output_image(),
                        vk::ImageLayout::GENERAL,
                        swap_image,
                        vk::ImageLayout::TRANSFER_DST_OPTIMAL,
                        &[vk::ImageBlit::default()
                            .src_subresource(subresource)
                            .src_offsets([
                                vk::Offset3D { x: 0, y: 0, z: 0 },
                                vk::Offset3D {
                                    x: src_extent.width as i32,
                                    y: src_extent.height as i32,
                                    z: 1,
                                },
                            ])
                            .dst_subresource(subresource)
                            .dst_offsets([
                                vk::Offset3D { x: 0, y: 0, z: 0 },
                                vk::Offset3D {
                                    x: swap_extent.width as i32,
                                    y: swap_extent.height as i32,
                                    z: 1,
                                },
                            ])],
                        vk::Filter::LINEAR,
                    );
                }
                let to_present = vk::ImageMemoryBarrier::default()
                    .src_access_mask(vk::AccessFlags::TRANSFER_WRITE)
                    .dst_access_mask(vk::AccessFlags::empty())
                    .old_layout(vk::ImageLayout::TRANSFER_DST_OPTIMAL)
                    .new_layout(vk::ImageLayout::PRESENT_SRC_KHR)
                    .image(swap_image)
                    .subresource_range(range);
                device.cmd_pipeline_barrier(
                    command_buffer,
                    vk::PipelineStageFlags::TRANSFER,
                    vk::PipelineStageFlags::BOTTOM_OF_PIPE,
                    vk::DependencyFlags::empty(),
                    &[],
                    &[],
                    &[to_present],
                );
            } else {
                if let Some(query_pool) = query_pool {
                    device.cmd_reset_query_pool(command_buffer, query_pool, 0, 2);
                    device.cmd_write_timestamp(
                        command_buffer,
                        vk::PipelineStageFlags::TOP_OF_PIPE,
                        query_pool,
                        0,
                    );
                }

                let occupancy_barrier = vk::BufferMemoryBarrier::default()
                    .src_access_mask(vk::AccessFlags::HOST_WRITE)
                    .dst_access_mask(vk::AccessFlags::SHADER_READ)
                    .src_queue_family_index(vk::QUEUE_FAMILY_IGNORED)
                    .dst_queue_family_index(vk::QUEUE_FAMILY_IGNORED)
                    .buffer(self.occupancy.unwrap().buffer)
                    .offset(0)
                    .size(vk::WHOLE_SIZE);
                device.cmd_pipeline_barrier(
                    command_buffer,
                    vk::PipelineStageFlags::HOST,
                    vk::PipelineStageFlags::COMPUTE_SHADER,
                    vk::DependencyFlags::empty(),
                    &[],
                    &[occupancy_barrier],
                    &[],
                );

                device.cmd_bind_pipeline(
                    command_buffer,
                    vk::PipelineBindPoint::COMPUTE,
                    self.compute_pipeline,
                );
                device.cmd_bind_descriptor_sets(
                    command_buffer,
                    vk::PipelineBindPoint::COMPUTE,
                    self.compute_pipeline_layout,
                    0,
                    &[self.compute_sets[slot_index]],
                    &[],
                );
                let push = ComputePush {
                    sun_dir: [-0.5, 1.0, 0.2],
                    max_dist: 64.0,
                    bounds_min: [0.0, 2.0, 0.0],
                    _pad0: 0.0,
                    bounds_extent: [32.0, 0.0, 32.0],
                    _pad1: 0.0,
                    grid_size: [32, 16, 32],
                    width: DDA_WIDTH,
                    height: DDA_HEIGHT,
                    _pad: [0; 3],
                };
                let push_bytes = std::slice::from_raw_parts(
                    (&push as *const ComputePush).cast::<u8>(),
                    std::mem::size_of::<ComputePush>(),
                );
                device.cmd_push_constants(
                    command_buffer,
                    self.compute_pipeline_layout,
                    vk::ShaderStageFlags::COMPUTE,
                    0,
                    push_bytes,
                );
                device.cmd_dispatch(
                    command_buffer,
                    DDA_WIDTH.div_ceil(DDA_WORKGROUP),
                    DDA_HEIGHT.div_ceil(DDA_WORKGROUP),
                    1,
                );

                let output_barrier = vk::BufferMemoryBarrier::default()
                    .src_access_mask(vk::AccessFlags::SHADER_WRITE)
                    .dst_access_mask(vk::AccessFlags::SHADER_READ | vk::AccessFlags::HOST_READ)
                    .src_queue_family_index(vk::QUEUE_FAMILY_IGNORED)
                    .dst_queue_family_index(vk::QUEUE_FAMILY_IGNORED)
                    .buffer(self.outputs[slot_index].buffer)
                    .offset(0)
                    .size(vk::WHOLE_SIZE);
                device.cmd_pipeline_barrier(
                    command_buffer,
                    vk::PipelineStageFlags::COMPUTE_SHADER,
                    vk::PipelineStageFlags::FRAGMENT_SHADER | vk::PipelineStageFlags::HOST,
                    vk::DependencyFlags::empty(),
                    &[],
                    &[output_barrier],
                    &[],
                );

                let bundle = self.swapchain.as_ref().unwrap();
                let render_area = vk::Rect2D {
                    offset: vk::Offset2D { x: 0, y: 0 },
                    extent: bundle.extent,
                };
                let clear_values = [vk::ClearValue {
                    color: vk::ClearColorValue {
                        float32: [0.015, 0.025, 0.035, 1.0],
                    },
                }];
                device.cmd_begin_render_pass(
                    command_buffer,
                    &vk::RenderPassBeginInfo::default()
                        .render_pass(self.render_pass)
                        .framebuffer(bundle.framebuffers[image_index])
                        .render_area(render_area)
                        .clear_values(&clear_values),
                    vk::SubpassContents::INLINE,
                );
                device.cmd_bind_pipeline(
                    command_buffer,
                    vk::PipelineBindPoint::GRAPHICS,
                    self.fragment_pipeline,
                );
                device.cmd_bind_descriptor_sets(
                    command_buffer,
                    vk::PipelineBindPoint::GRAPHICS,
                    self.fragment_pipeline_layout,
                    0,
                    &[self.fragment_sets[slot_index]],
                    &[],
                );
                let present_push = PresentPush {
                    surface_extent: [bundle.extent.width as f32, bundle.extent.height as f32],
                };
                let present_push_bytes = std::slice::from_raw_parts(
                    (&present_push as *const PresentPush).cast::<u8>(),
                    std::mem::size_of::<PresentPush>(),
                );
                device.cmd_push_constants(
                    command_buffer,
                    self.fragment_pipeline_layout,
                    vk::ShaderStageFlags::FRAGMENT,
                    0,
                    present_push_bytes,
                );
                let viewport = [vk::Viewport {
                    x: 0.0,
                    y: 0.0,
                    width: bundle.extent.width as f32,
                    height: bundle.extent.height as f32,
                    min_depth: 0.0,
                    max_depth: 1.0,
                }];
                let scissors = [render_area];
                device.cmd_set_viewport(command_buffer, 0, &viewport);
                device.cmd_set_scissor(command_buffer, 0, &scissors);
                device.cmd_draw(command_buffer, 3, 1, 0, 0);
                device.cmd_end_render_pass(command_buffer);
                if let Some(query_pool) = query_pool {
                    device.cmd_write_timestamp(
                        command_buffer,
                        vk::PipelineStageFlags::BOTTOM_OF_PIPE,
                        query_pool,
                        1,
                    );
                }
            }
            device
                .end_command_buffer(command_buffer)
                .map_err(|e| format!("end frame command buffer: {e:?}"))?;
        }

        unsafe {
            device
                .reset_fences(&[fence])
                .map_err(|e| format!("reset frame fence: {e:?}"))?;
        }
        let wait_semaphores = [image_available];
        let wait_stages = [if self.m3.is_some() {
            vk::PipelineStageFlags::ALL_COMMANDS
        } else {
            vk::PipelineStageFlags::COLOR_ATTACHMENT_OUTPUT
        }];
        let command_buffers = [command_buffer];
        let signal_semaphores = [self.swapchain.as_ref().unwrap().present_ready[image_index]];
        let submit = [vk::SubmitInfo::default()
            .wait_semaphores(&wait_semaphores)
            .wait_dst_stage_mask(&wait_stages)
            .command_buffers(&command_buffers)
            .signal_semaphores(&signal_semaphores)];
        if let Err(error) = unsafe { device.queue_submit(self.queue, &submit, fence) } {
            self.repair_frame_fence(slot_index)?;
            return Err(format!("vkQueueSubmit: {error:?}"));
        }
        self.frames[slot_index].submitted = true;

        let swapchains = [self.swapchain.as_ref().unwrap().handle];
        let image_indices = [image_index as u32];
        let present_wait = [signal_semaphores[0]];
        let present_info = vk::PresentInfoKHR::default()
            .wait_semaphores(&present_wait)
            .swapchains(&swapchains)
            .image_indices(&image_indices);
        let (present_suboptimal, queued_for_present) = match unsafe {
            self.swapchain_loader
                .as_ref()
                .unwrap()
                .queue_present(self.queue, &present_info)
        } {
            Ok(suboptimal) => (suboptimal, true),
            Err(vk::Result::ERROR_OUT_OF_DATE_KHR) => (true, false),
            Err(vk::Result::ERROR_SURFACE_LOST_KHR) => {
                self.suspend();
                return Ok(2);
            }
            Err(error) => return Err(format!("vkQueuePresentKHR: {error:?}")),
        };

        if queued_for_present {
            self.present_queue_calls += 1;
            self.fps_window_frames += 1;
            let elapsed = self.fps_window_start.elapsed().as_secs_f32();
            if elapsed >= 1.0 {
                self.present_queue_hz = self.fps_window_frames as f32 / elapsed;
                self.fps_window_frames = 0;
                self.fps_window_start = Instant::now();
            }
        }
        self.cpu_frame_ms = started.elapsed().as_secs_f32() * 1000.0;
        self.next_frame = (slot_index + 1) % FRAME_SLOTS;

        if acquire_suboptimal || present_suboptimal {
            self.recreate_swapchain()?;
            return Ok(1);
        }
        Ok(0)
    }

    fn finish_frame_slot(&mut self, slot_index: usize) -> Result<(), String> {
        let device = self.device.as_ref().ok_or("Vulkan device is unavailable")?;
        let frame = &self.frames[slot_index];
        unsafe {
            device
                .wait_for_fences(&[frame.fence], true, u64::MAX)
                .map_err(|e| format!("wait for frame fence: {e:?}"))?;
        }
        if !frame.submitted {
            return Ok(());
        }
        if frame.used_m3 {
            return Ok(());
        }
        if let Some(query_pool) = frame.query_pool {
            let mut timestamps = [0_u64; 2];
            unsafe {
                device
                    .get_query_pool_results(
                        query_pool,
                        0,
                        &mut timestamps,
                        vk::QueryResultFlags::TYPE_64 | vk::QueryResultFlags::WAIT,
                    )
                    .map_err(|e| format!("read frame timestamp queries: {e:?}"))?;
            }
            let ticks = timestamps[1].wrapping_sub(timestamps[0]);
            self.gpu_frame_us = ticks as f32 * self.timestamp_period / 1000.0;
        }
        let memory = self.outputs[slot_index].memory;
        let mapped = unsafe {
            device
                .map_memory(
                    memory,
                    0,
                    (DDA_COUNT * std::mem::size_of::<u32>()) as u64,
                    vk::MemoryMapFlags::empty(),
                )
                .map_err(|e| format!("map DDA result for CPU validation: {e:?}"))?
        };
        let actual = unsafe { std::slice::from_raw_parts(mapped.cast::<u32>(), DDA_COUNT) };
        let lit_pixels = actual.iter().filter(|&&value| value != 0).count() as u32;
        let mismatches = actual
            .iter()
            .zip(self.expected_lit.iter())
            .filter(|(actual, expected)| actual != expected)
            .count() as u32;
        unsafe { device.unmap_memory(memory) };
        self.lit_pixels = lit_pixels;
        self.cpu_mismatches = mismatches;
        if mismatches != 0 {
            return Err(format!(
                "GPU DDA diverged from CPU reference: mismatches={mismatches}, lit={lit_pixels}, shadowed={}",
                DDA_COUNT as u32 - lit_pixels
            ));
        }
        Ok(())
    }

    fn repair_frame_fence(&mut self, slot_index: usize) -> Result<(), String> {
        let device = self.device.as_ref().ok_or("Vulkan device is unavailable")?;
        let old_fence = self.frames[slot_index].fence;
        let replacement = unsafe {
            device
                .create_fence(
                    &vk::FenceCreateInfo::default().flags(vk::FenceCreateFlags::SIGNALED),
                    None,
                )
                .map_err(|e| format!("repair frame fence after submit failure: {e:?}"))?
        };
        unsafe { device.destroy_fence(old_fence, None) };
        self.frames[slot_index].fence = replacement;
        if let Some(bundle) = self.swapchain.as_mut() {
            for fence in &mut bundle.images_in_flight {
                if *fence == old_fence {
                    *fence = vk::Fence::null();
                }
            }
        }
        Ok(())
    }

    fn resize(&mut self, width: u32, height: u32) -> Result<i32, String> {
        self.requested_width = width;
        self.requested_height = height;
        if width == 0 || height == 0 || self.surface == vk::SurfaceKHR::null() {
            return Ok(2);
        }
        if self
            .swapchain
            .as_ref()
            .is_some_and(|bundle| bundle.extent.width == width && bundle.extent.height == height)
        {
            return Ok(0);
        }
        self.recreate_swapchain()?;
        Ok(1)
    }

    fn suspend(&mut self) {
        if let Some(device) = self.device.as_ref() {
            let _ = unsafe { device.device_wait_idle() };
        }
        if let Some(mut bundle) = self.swapchain.take() {
            self.destroy_swapchain_bundle(&mut bundle);
        }
        if self.surface != vk::SurfaceKHR::null() {
            if let Some(loader) = self.surface_loader.as_ref() {
                unsafe { loader.destroy_surface(self.surface, None) };
            }
            self.surface = vk::SurfaceKHR::null();
        }
        if !self.window.is_null() {
            unsafe { ANativeWindow_release(self.window) };
            self.window = ptr::null_mut();
        }
        log_info(
            "suspended: swapchain and Android surface destroyed; ANativeWindow reference released",
        );
    }

    fn resume(
        &mut self,
        window: *mut c_void,
        width: u32,
        height: u32,
        present_mode: u32,
    ) -> Result<(), String> {
        if !self.window.is_null()
            || self.surface != vk::SurfaceKHR::null()
            || self.swapchain.is_some()
        {
            return Err("resume requires the renderer to be suspended first".into());
        }
        if present_mode > 2 {
            return Err("present_mode must be 0..=2".into());
        }
        self.requested_width = width;
        self.requested_height = height;
        self.requested_present_mode = present_mode;
        let result = (|| {
            unsafe { self.attach_window(window)? };
            let surface_loader = self
                .surface_loader
                .as_ref()
                .ok_or("surface loader unavailable")?;
            let supported = unsafe {
                surface_loader
                    .get_physical_device_surface_support(
                        self.physical_device,
                        self.queue_family,
                        self.surface,
                    )
                    .map_err(|e| format!("query resumed surface support: {e:?}"))?
            };
            if !supported {
                return Err("existing Vulkan queue cannot present to resumed ANativeWindow".into());
            }
            self.recreate_swapchain()?;
            Ok(())
        })();
        if result.is_err() {
            self.suspend();
        }
        result
    }

    fn stats(&self) -> HorizonGpuStats {
        let bundle = self.swapchain.as_ref();
        HorizonGpuStats {
            struct_size: std::mem::size_of::<HorizonGpuStats>() as u32,
            width: bundle.map_or(0, |value| value.extent.width),
            height: bundle.map_or(0, |value| value.extent.height),
            image_count: bundle.map_or(0, |value| value.images.len() as u32),
            requested_present_mode: self.requested_present_mode,
            actual_present_mode: bundle
                .map_or(u32::MAX, |value| present_mode_id(value.present_mode)),
            format: bundle.map_or(self.format.as_raw() as u32, |value| {
                value.format.as_raw() as u32
            }),
            supported_present_modes: bundle.map_or(0, |value| value.supported_modes),
            present_queue_calls: self.present_queue_calls,
            present_queue_hz: self.present_queue_hz,
            cpu_frame_ms: self.cpu_frame_ms,
            gpu_frame_us: self.gpu_frame_us,
            lit_pixels: self.lit_pixels,
            shadowed_pixels: DDA_COUNT as u32 - self.lit_pixels,
            cpu_mismatches: self.cpu_mismatches,
        }
    }

    fn destroy_all(&mut self) {
        if let Some(device) = self.device.as_ref().cloned() {
            let _ = unsafe { device.device_wait_idle() };
            if let Some(mut renderer) = self.m3.take() {
                unsafe { renderer.destroy(&device) };
            }
            if let Some(mut bundle) = self.swapchain.take() {
                self.destroy_swapchain_bundle(&mut bundle);
            }
            for frame in self.frames.drain(..) {
                unsafe {
                    if let Some(query_pool) = frame.query_pool {
                        device.destroy_query_pool(query_pool, None);
                    }
                    if frame.image_available != vk::Semaphore::null() {
                        device.destroy_semaphore(frame.image_available, None);
                    }
                    if frame.fence != vk::Fence::null() {
                        device.destroy_fence(frame.fence, None);
                    }
                }
            }
            if self.command_pool != vk::CommandPool::null() {
                unsafe { device.destroy_command_pool(self.command_pool, None) };
                self.command_pool = vk::CommandPool::null();
            }
            if self.descriptor_pool != vk::DescriptorPool::null() {
                unsafe { device.destroy_descriptor_pool(self.descriptor_pool, None) };
                self.descriptor_pool = vk::DescriptorPool::null();
            }
            unsafe {
                if self.fragment_pipeline != vk::Pipeline::null() {
                    device.destroy_pipeline(self.fragment_pipeline, None);
                }
                if self.compute_pipeline != vk::Pipeline::null() {
                    device.destroy_pipeline(self.compute_pipeline, None);
                }
                if self.fragment_pipeline_layout != vk::PipelineLayout::null() {
                    device.destroy_pipeline_layout(self.fragment_pipeline_layout, None);
                }
                if self.compute_pipeline_layout != vk::PipelineLayout::null() {
                    device.destroy_pipeline_layout(self.compute_pipeline_layout, None);
                }
                if self.render_pass != vk::RenderPass::null() {
                    device.destroy_render_pass(self.render_pass, None);
                }
                if self.fragment_set_layout != vk::DescriptorSetLayout::null() {
                    device.destroy_descriptor_set_layout(self.fragment_set_layout, None);
                }
                if self.compute_set_layout != vk::DescriptorSetLayout::null() {
                    device.destroy_descriptor_set_layout(self.compute_set_layout, None);
                }
                for output in self.outputs.drain(..) {
                    device.destroy_buffer(output.buffer, None);
                    device.free_memory(output.memory, None);
                }
                if let Some(occupancy) = self.occupancy.take() {
                    device.destroy_buffer(occupancy.buffer, None);
                    device.free_memory(occupancy.memory, None);
                }
            }
        }
        if let Some(device) = self.device.take() {
            unsafe { device.destroy_device(None) };
        }
        if self.surface != vk::SurfaceKHR::null() {
            if let Some(loader) = self.surface_loader.as_ref() {
                unsafe { loader.destroy_surface(self.surface, None) };
            }
            self.surface = vk::SurfaceKHR::null();
        }
        if !self.window.is_null() {
            unsafe { ANativeWindow_release(self.window) };
            self.window = ptr::null_mut();
        }
        self.swapchain_loader = None;
        self.android_surface_loader = None;
        self.surface_loader = None;
        if let Some(instance) = self.instance.take() {
            unsafe { instance.destroy_instance(None) };
        }
        self.entry = None;
    }
}

impl Drop for SurfaceRenderer {
    fn drop(&mut self) {
        self.destroy_all();
    }
}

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
    _pad: [u32; 3],
}

#[repr(C)]
struct PresentPush {
    surface_extent: [f32; 2],
}

/// Internal M3 render resolution on Android: clamped so the swapchain-sized
/// FP16 intermediate targets stay bounded (max 1280 px on the long side). When
/// the swapchain cannot be a blit destination we must match it exactly.
fn m3_render_extent(swap_extent: vk::Extent2D, transfer_dst: bool) -> vk::Extent2D {
    let long = swap_extent.width.max(swap_extent.height);
    if !transfer_dst || long <= 1280 {
        return swap_extent;
    }
    let scale = 1280.0 / long as f32;
    vk::Extent2D {
        width: ((swap_extent.width as f32 * scale).round() as u32).max(16),
        height: ((swap_extent.height as f32 * scale).round() as u32).max(16),
    }
}

/// M3 reflection prototype switch. Off by default: the M2b frame is unchanged.
/// `HORIZON_M3=1|on` at run time, or a build with `HORIZON_M3=1`.
fn m3_requested() -> bool {
    match std::env::var("HORIZON_M3") {
        Ok(value) => value == "1" || value.eq_ignore_ascii_case("on"),
        Err(_) => matches!(option_env!("HORIZON_M3"), Some("1") | Some("on")),
    }
}

unsafe fn load_shader(device: &ash::Device, bytes: &[u8]) -> Result<vk::ShaderModule, String> {
    if !bytes.len().is_multiple_of(4) {
        return Err("embedded SPIR-V size is not a multiple of four".into());
    }
    let words: Vec<u32> = bytes
        .chunks_exact(4)
        .map(|chunk| u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]))
        .collect();
    device
        .create_shader_module(&vk::ShaderModuleCreateInfo::default().code(&words), None)
        .map_err(|e| format!("create embedded shader module: {e:?}"))
}

fn has_extension(properties: &[vk::ExtensionProperties], required: &CStr) -> bool {
    properties
        .iter()
        .any(|property| unsafe { CStr::from_ptr(property.extension_name.as_ptr()) == required })
}

fn choose_surface_format(formats: &[vk::SurfaceFormatKHR]) -> Result<vk::SurfaceFormatKHR, String> {
    if formats.is_empty() {
        return Err("Android surface returned no supported formats".into());
    }
    let color_space = vk::ColorSpaceKHR::SRGB_NONLINEAR;
    if formats.len() == 1 && formats[0].format == vk::Format::UNDEFINED {
        return Ok(vk::SurfaceFormatKHR {
            format: vk::Format::B8G8R8A8_UNORM,
            color_space: formats[0].color_space,
        });
    }
    for format in [vk::Format::B8G8R8A8_UNORM, vk::Format::R8G8B8A8_UNORM] {
        if let Some(found) = formats
            .iter()
            .find(|candidate| candidate.format == format && candidate.color_space == color_space)
        {
            return Ok(*found);
        }
    }
    formats
        .iter()
        .find(|candidate| candidate.format == vk::Format::B8G8R8A8_UNORM)
        .copied()
        .or_else(|| formats.first().copied())
        .ok_or_else(|| "no usable Android surface format".into())
}

fn present_mode_name(mode: vk::PresentModeKHR) -> &'static str {
    match mode {
        vk::PresentModeKHR::FIFO => "FIFO",
        vk::PresentModeKHR::MAILBOX => "MAILBOX",
        vk::PresentModeKHR::IMMEDIATE => "IMMEDIATE",
        _ => "OTHER",
    }
}

fn choose_composite_alpha(
    supported: vk::CompositeAlphaFlagsKHR,
) -> Option<vk::CompositeAlphaFlagsKHR> {
    [
        vk::CompositeAlphaFlagsKHR::OPAQUE,
        vk::CompositeAlphaFlagsKHR::PRE_MULTIPLIED,
        vk::CompositeAlphaFlagsKHR::POST_MULTIPLIED,
        vk::CompositeAlphaFlagsKHR::INHERIT,
    ]
    .into_iter()
    .find(|mode| supported.contains(*mode))
}

fn create_buffer(
    device: &ash::Device,
    memory_properties: &vk::PhysicalDeviceMemoryProperties,
    size: u64,
    usage: vk::BufferUsageFlags,
    properties: vk::MemoryPropertyFlags,
) -> Result<BufferAllocation, String> {
    let buffer = unsafe {
        device
            .create_buffer(
                &vk::BufferCreateInfo::default()
                    .size(size)
                    .usage(usage)
                    .sharing_mode(vk::SharingMode::EXCLUSIVE),
                None,
            )
            .map_err(|e| format!("create storage buffer: {e:?}"))?
    };
    let requirements = unsafe { device.get_buffer_memory_requirements(buffer) };
    let memory_type = (0..memory_properties.memory_type_count).find(|index| {
        requirements.memory_type_bits & (1 << index) != 0
            && memory_properties.memory_types[*index as usize]
                .property_flags
                .contains(properties)
    });
    let Some(memory_type) = memory_type else {
        unsafe { device.destroy_buffer(buffer, None) };
        return Err(format!(
            "no Vulkan memory type matching {properties:?} for host-visible storage"
        ));
    };
    let memory = match unsafe {
        device.allocate_memory(
            &vk::MemoryAllocateInfo::default()
                .allocation_size(requirements.size)
                .memory_type_index(memory_type),
            None,
        )
    } {
        Ok(memory) => memory,
        Err(error) => {
            unsafe { device.destroy_buffer(buffer, None) };
            return Err(format!("allocate storage buffer memory: {error:?}"));
        }
    };
    if let Err(error) = unsafe { device.bind_buffer_memory(buffer, memory, 0) } {
        unsafe {
            device.free_memory(memory, None);
            device.destroy_buffer(buffer, None);
        }
        return Err(format!("bind storage buffer memory: {error:?}"));
    }
    Ok(BufferAllocation { buffer, memory })
}
