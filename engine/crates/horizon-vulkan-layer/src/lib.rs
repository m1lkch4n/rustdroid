//! Raw Vulkan rendering library and Android C ABI.

pub mod m3;

#[cfg(any(target_os = "android", test))]
mod present;

#[cfg(target_os = "android")]
mod android;

/// Safe Rust entry points for a host that embeds the C ABI (M2c). The
/// `horizon_gpu_*` symbols in `include/horizon_gpu.h` remain the ABI; these
/// wrappers only replace raw pointers with `NonNull`/references.
#[cfg(target_os = "android")]
pub mod host {
    use std::ffi::c_void;
    use std::ptr::NonNull;

    use super::android::{
        horizon_gpu_abi_version, horizon_gpu_frame, horizon_gpu_get_stats, horizon_gpu_init,
        horizon_gpu_resize, horizon_gpu_resume, horizon_gpu_shutdown, horizon_gpu_suspend,
        last_error_message,
    };

    pub use super::android::HorizonGpuStats;

    pub fn abi_version() -> u32 {
        horizon_gpu_abi_version()
    }

    /// Most recent error on this thread; empty after a successful call.
    pub fn last_error() -> String {
        last_error_message()
    }

    pub fn init(window: NonNull<c_void>, width: u32, height: u32, present_mode: u32) -> i32 {
        horizon_gpu_init(window.as_ptr(), width, height, present_mode)
    }

    pub fn frame() -> i32 {
        horizon_gpu_frame()
    }

    pub fn resize(width: u32, height: u32) -> i32 {
        horizon_gpu_resize(width, height)
    }

    pub fn suspend() -> i32 {
        horizon_gpu_suspend()
    }

    pub fn resume(window: NonNull<c_void>, width: u32, height: u32, present_mode: u32) -> i32 {
        horizon_gpu_resume(window.as_ptr(), width, height, present_mode)
    }

    pub fn shutdown() -> i32 {
        horizon_gpu_shutdown()
    }

    pub fn get_stats(out: &mut HorizonGpuStats) -> i32 {
        horizon_gpu_get_stats(std::ptr::from_mut(out))
    }
}
