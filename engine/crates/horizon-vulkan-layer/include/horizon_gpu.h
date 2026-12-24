#ifndef HORIZON_GPU_H
#define HORIZON_GPU_H

#include <android/native_window.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define HORIZON_GPU_ABI_VERSION 0x00010000u

enum HorizonGpuStatus {
    HORIZON_GPU_OK = 0,
    HORIZON_GPU_SWAPCHAIN_RECREATED = 1,
    HORIZON_GPU_SUSPENDED = 2,
    HORIZON_GPU_ERROR = -1,
    HORIZON_GPU_PANIC_CONTAINED = -2
};

enum HorizonGpuPresentMode {
    HORIZON_GPU_PRESENT_FIFO = 0,
    HORIZON_GPU_PRESENT_MAILBOX = 1,
    HORIZON_GPU_PRESENT_IMMEDIATE = 2
};

typedef struct HorizonGpuStats {
    uint32_t struct_size;
    uint32_t width;
    uint32_t height;
    uint32_t image_count;
    uint32_t requested_present_mode;
    uint32_t actual_present_mode;
    uint32_t format;
    uint32_t supported_present_modes;
    uint64_t present_queue_calls;
    float present_queue_hz;
    float cpu_frame_ms;
    float gpu_frame_us;
    uint32_t lit_pixels;
    uint32_t shadowed_pixels;
    uint32_t cpu_mismatches;
} HorizonGpuStats;

uint32_t horizon_gpu_abi_version(void);
const char *horizon_gpu_last_error(void);

int32_t horizon_gpu_init(ANativeWindow *window, uint32_t width, uint32_t height,
                         uint32_t present_mode);
int32_t horizon_gpu_frame(void);
int32_t horizon_gpu_resize(uint32_t width, uint32_t height);
int32_t horizon_gpu_suspend(void);
int32_t horizon_gpu_resume(ANativeWindow *window, uint32_t width, uint32_t height,
                           uint32_t present_mode);
int32_t horizon_gpu_get_stats(HorizonGpuStats *out_stats);
int32_t horizon_gpu_shutdown(void);

#ifdef __cplusplus
}
#endif

#endif
