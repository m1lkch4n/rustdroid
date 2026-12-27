#include <android/log.h>
#include <android/native_window.h>
#include <android_native_app_glue.h>
#include "../include/horizon_gpu.h"
#include <stddef.h>
#include <dlfcn.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#define LOG_TAG "HorizonVkTest"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, LOG_TAG, __VA_ARGS__)
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, __VA_ARGS__)

_Static_assert(sizeof(HorizonGpuStats) == 64, "HorizonGpuStats ABI size changed");
_Static_assert(offsetof(HorizonGpuStats, present_queue_calls) == 32,
               "HorizonGpuStats ABI field offset changed");

#ifndef TEST_PRESENT_MODE
#define TEST_PRESENT_MODE 0
#endif

typedef int32_t (*gpu_init_fn)(ANativeWindow *, uint32_t, uint32_t, uint32_t);
typedef int32_t (*gpu_frame_fn)(void);
typedef int32_t (*gpu_resize_fn)(uint32_t, uint32_t);
typedef int32_t (*gpu_suspend_fn)(void);
typedef int32_t (*gpu_resume_fn)(ANativeWindow *, uint32_t, uint32_t, uint32_t);
typedef int32_t (*gpu_shutdown_fn)(void);
typedef int32_t (*gpu_stats_fn)(HorizonGpuStats *);
typedef uint32_t (*gpu_version_fn)(void);
typedef const char *(*gpu_error_fn)(void);

struct gpu_api {
    void *library;
    gpu_init_fn init;
    gpu_frame_fn frame;
    gpu_resize_fn resize;
    gpu_suspend_fn suspend;
    gpu_resume_fn resume;
    gpu_shutdown_fn shutdown;
    gpu_stats_fn stats;
    gpu_version_fn version;
    gpu_error_fn last_error;
};

struct app_state {
    struct gpu_api gpu;
    int initialized;
    int active;
    int paused;
    uint64_t frame_calls;
};

static void *load_symbol(void *library, const char *name) {
    void *symbol = dlsym(library, name);
    if (!symbol) {
        LOGE("dlsym(%s): %s", name, dlerror());
    }
    return symbol;
}

static int load_gpu_api(struct gpu_api *gpu) {
    memset(gpu, 0, sizeof(*gpu));
    gpu->library = dlopen("libhorizon_gpu.so", RTLD_NOW);
    if (!gpu->library) {
        LOGE("dlopen libhorizon_gpu.so: %s", dlerror());
        return 0;
    }
#define LOAD(member, type, symbol_name) \
    gpu->member = (type)load_symbol(gpu->library, symbol_name); \
    if (!gpu->member) goto load_failed
    LOAD(init, gpu_init_fn, "horizon_gpu_init");
    LOAD(frame, gpu_frame_fn, "horizon_gpu_frame");
    LOAD(resize, gpu_resize_fn, "horizon_gpu_resize");
    LOAD(suspend, gpu_suspend_fn, "horizon_gpu_suspend");
    LOAD(resume, gpu_resume_fn, "horizon_gpu_resume");
    LOAD(shutdown, gpu_shutdown_fn, "horizon_gpu_shutdown");
    LOAD(stats, gpu_stats_fn, "horizon_gpu_get_stats");
    LOAD(version, gpu_version_fn, "horizon_gpu_abi_version");
    LOAD(last_error, gpu_error_fn, "horizon_gpu_last_error");
#undef LOAD
    uint32_t version = gpu->version();
    LOGI("loaded cdylib, C ABI version %u.%u",
         version >> 16, version & 0xffffu);
    if (version == HORIZON_GPU_ABI_VERSION) {
        return 1;
    }

    LOGE("unsupported Horizon GPU ABI version 0x%x", version);
load_failed:
    if (gpu->library) {
        dlclose(gpu->library);
        gpu->library = NULL;
    }
    return 0;
}

static void report_error(struct app_state *state, const char *operation, int32_t code) {
    const char *message = state->gpu.last_error ? state->gpu.last_error() : "no ABI error string";
    LOGE("%s returned %d: %s", operation, code, message ? message : "(null)");
}

static void start_window(struct android_app *app, struct app_state *state) {
    if (!app->window || state->paused || state->active) {
        return;
    }
    const uint32_t width = (uint32_t)ANativeWindow_getWidth(app->window);
    const uint32_t height = (uint32_t)ANativeWindow_getHeight(app->window);
    int32_t result;
    if (state->initialized) {
        result = state->gpu.resume(app->window, width, height, TEST_PRESENT_MODE);
    } else {
        result = state->gpu.init(app->window, width, height, TEST_PRESENT_MODE);
        if (result == 0) {
            state->initialized = 1;
        }
    }
    if (result != 0) {
        report_error(state, state->initialized ? "resume" : "init", result);
        return;
    }
    state->active = 1;
    LOGI("window active: %ux%u requested-present-mode=%u",
         width, height, TEST_PRESENT_MODE);
}

static void stop_window(struct app_state *state, const char *reason) {
    if (!state->active) {
        return;
    }
    int32_t result = state->gpu.suspend();
    if (result != 0) {
        report_error(state, "suspend", result);
    }
    state->active = 0;
    LOGI("window suspended (%s)", reason);
}

static void handle_app_command(struct android_app *app, int32_t command) {
    struct app_state *state = (struct app_state *)app->userData;
    switch (command) {
    case APP_CMD_INIT_WINDOW:
        start_window(app, state);
        break;
    case APP_CMD_TERM_WINDOW:
        stop_window(state, "TERM_WINDOW");
        break;
    case APP_CMD_PAUSE:
        state->paused = 1;
        stop_window(state, "PAUSE");
        break;
    case APP_CMD_RESUME:
        state->paused = 0;
        start_window(app, state);
        break;
    case APP_CMD_WINDOW_RESIZED:
    case APP_CMD_CONTENT_RECT_CHANGED:
    case APP_CMD_CONFIG_CHANGED:
        if (state->active && app->window) {
            uint32_t width = (uint32_t)ANativeWindow_getWidth(app->window);
            uint32_t height = (uint32_t)ANativeWindow_getHeight(app->window);
            int32_t result = state->gpu.resize(width, height);
            if (result < 0) {
                report_error(state, "resize", result);
            } else {
                LOGI("resize/config changed: %ux%u", width, height);
            }
        } else if (state->initialized && !state->paused && app->window) {
            start_window(app, state);
        }
        break;
    default:
        break;
    }
}

void android_main(struct android_app *app) {
    struct app_state state;
    memset(&state, 0, sizeof(state));
    app->userData = &state;
    app->onAppCmd = handle_app_command;
    if (!load_gpu_api(&state.gpu)) {
        LOGE("failed to load Horizon Vulkan C ABI");
        return;
    }

    LOGI("NativeActivity swapchain probe started");
    while (!app->destroyRequested) {
        int events;
        struct android_poll_source *source = NULL;
        int timeout = state.active ? 0 : -1;
        int poll_result = ALooper_pollOnce(timeout, NULL, &events, (void **)&source);
        if (poll_result >= 0 && source) {
            source->process(app, source);
        }
        if (app->destroyRequested) {
            break;
        }
        if (!state.active) {
            continue;
        }

        int32_t result = state.gpu.frame();
        if (result < 0) {
            report_error(&state, "frame", result);
            (void)state.gpu.suspend();
            state.active = 0;
            continue;
        }
        ++state.frame_calls;
        if (result == 2) {
            (void)state.gpu.suspend();
            state.active = 0;
            LOGI("renderer suspended itself after surface/window loss");
            continue;
        }
        if (state.frame_calls % 120 == 0) {
            HorizonGpuStats stats;
            memset(&stats, 0, sizeof(stats));
            if (state.gpu.stats(&stats) == 0) {
                LOGI("queue-present=%llu queue-rate=%.1f/s cpu-frame=%.2fms gpu=%.1fus "
                     "extent=%ux%u images=%u mode=%u format=%u "
                     "modes-mask=0x%x DDA lit=%u shadowed=%u mismatches=%u",
                     (unsigned long long)stats.present_queue_calls,
                     stats.present_queue_hz, stats.cpu_frame_ms, stats.gpu_frame_us,
                     stats.width, stats.height, stats.image_count,
                     stats.actual_present_mode, stats.format,
                     stats.supported_present_modes, stats.lit_pixels,
                     stats.shadowed_pixels, stats.cpu_mismatches);
            } else {
                report_error(&state, "stats", -1);
            }
        }
    }

    stop_window(&state, "destroy");
    if (state.initialized) {
        int32_t result = state.gpu.shutdown();
        if (result != 0) {
            report_error(&state, "shutdown", result);
        }
    }
    if (state.gpu.library) {
        dlclose(state.gpu.library);
    }
    LOGI("NativeActivity swapchain probe stopped");
}
