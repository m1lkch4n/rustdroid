# M2b — Android ANativeWindow swapchain и C ABI

Реализация: `engine/crates/horizon-vulkan-layer`; старый M2a offscreen/FP16 probe оставлен и не включается в экранный swapchain кадр. PC-сборка/статические проверки описаны ниже. По указанию тимлида текущую финальную сборку на RMX3853 не устанавливать и не запускать; централизованный device smoke test — следующий шаг.

## Реализованный кадр

- `VK_KHR_android_surface` создаётся из живого `ANativeWindow*`; instance включают `VK_KHR_surface` + `VK_KHR_android_surface`, device — `VK_KHR_swapchain`.
- На кадр: compute shader `voxel_sun_shadow.comp` выполняет 3D DDA на сетке `32×16×32` для `160×90` лучей; fragment pass полноэкранного треугольника читает storage buffer и показывает освещённые/затенённые участки на Android swapchain image; затем acquire/submit/present. Это разрешённый для M2b минимальный вариант gradient + compute DDA. Двух-subpass/FP16 путь остаётся отдельным проверенным M2a offscreen вариантом.
- Output buffers — host-visible/coherent и разделены по двум frame slots. После fence каждый результат проверяется против `horizon-voxel-probe::sun_shadow_samples`; расхождение возвращается как C-ABI error, а счётчики доступны в stats.
- Два frame slots используют отдельные acquire semaphore и fence; render-finished semaphore привязан к acquired swapchain image. Resize/out-of-date создаёт новый swapchain с `oldSwapchain`, затем уничтожает старую цепочку. Для нулевого extent frame приостанавливается.
- На `suspend`: device idle → framebuffer/views/semaphores/swapchain → surface → `ANativeWindow_release`; Vulkan instance/device и pipeline остаются для resume. `resume` acquire-ит новый window ref и создаёт surface/swapchain заново. `shutdown` освобождает весь Vulkan state.

## Caps и предыдущие наблюдения RMX3853

Следующие значения — исторические наблюдения более раннего прогона до передачи устройства тимлиду; текущую финальную сборку на устройстве не проверяли. Тимлиду следует повторить запуск по командам ниже.

Лог Vulkan на RMX3853:

```text
physical device=Adreno (TM) 732, API=1.3.128 queue-family=0 timestamp=true
surface formats=5 chosen=R8G8B8A8_UNORM/SRGB_NONLINEAR
present modes=[1, 2, 1000111000, 1000111001]
```

- Swapchain: **`R8G8B8A8_UNORM` + `VK_COLOR_SPACE_SRGB_NONLINEAR_KHR`**, raw VkFormat `37`; поверхность предлагает 5 форматов. `B8G8R8A8_UNORM` отсутствует, поэтому выбран доступный RGBA-вариант.
- Present modes по Vulkan enum: `1=MAILBOX`, `2=FIFO`, `1000111000=SHARED_DEMAND_REFRESH`, `1000111001=SHARED_CONTINUOUS_REFRESH`. `IMMEDIATE` (raw `0`) **не поддерживается**. Маска поддерживаемых ABI-режимов `0x3` (FIFO + Mailbox).
- Проверены оба применимых режима: default `FIFO` выбран и стабилен; отдельная сборка с запрошенным `MAILBOX` реально создала swapchain в MAILBOX. Для запуска по умолчанию оставлен FIFO; при запросе неподдерживаемого режима слой возвращается к FIFO.
- FIFO swapchain на проверенном Android окне: **4 images**; Mailbox: **5 images**. В режиме AUTO-rotation tested orientation extents: `2780×1264` landscape и `1264×2780` portrait.

## RMX3853: кадр и lifecycle

В предыдущем прогоне NativeActivity вызывал C ABI на отдельном render/event thread. Тогда APK работал около 38 секунд на FIFO; отдельно проверялись background/resume и portrait↔landscape. Эти данные не являются подтверждением работы текущей PC-сборки.

```text
FIFO: queue-present rate 60.1–60.6/s после стартового прогрева (первый интервал 71.4/s)
CPU horizon_gpu_frame call: 12.7–18.24 ms
GPU timestamp (compute DDA + fragment pass): 1.964–2.030 ms
DDA CPU reference: lit=11438, shadowed=2962, mismatches=0
```

Числа `present_queue_hz` — частота успешных `vkQueuePresentKHR` вызовов, **не** подтверждённое число кадров, реально отсканированных дисплеем. На FIFO она близка к частоте обновления экрана. На Mailbox smoke-проверка дала очередь свыше 1000 present-вызовов/с при GPU времени около `0.53–0.80 ms`; это не следует трактовать как display FPS и Mailbox не использовался для FIFO stability отчёта.

Прежний smoke test наблюдал кадр, pause/resume, смену ориентации и `mismatches=0`. Финальная PC-сборка требует повторного централизованного прогона; в этой работе телефон/ADB и screencap не использовались.

## C ABI v1

Публичный заголовок: `engine/crates/horizon-vulkan-layer/include/horizon_gpu.h`.

```c
uint32_t horizon_gpu_abi_version(void);       /* 0x00010000 = 1.0 */
const char *horizon_gpu_last_error(void);      /* valid until next API call on this thread */
int32_t horizon_gpu_init(ANativeWindow *, uint32_t width, uint32_t height,
                         uint32_t present_mode);
int32_t horizon_gpu_frame(void);
int32_t horizon_gpu_resize(uint32_t width, uint32_t height);
int32_t horizon_gpu_suspend(void);
int32_t horizon_gpu_resume(ANativeWindow *, uint32_t width, uint32_t height,
                           uint32_t present_mode);
int32_t horizon_gpu_get_stats(HorizonGpuStats *out_stats);
int32_t horizon_gpu_shutdown(void);
```

Enums/status:

- present request: `0 FIFO`, `1 MAILBOX`, `2 IMMEDIATE`; unsupported mode falls back to FIFO;
- normal result: `0 HORIZON_GPU_OK` (frame presented or API succeeded without a change), `1 swapchain recreated`, `2 suspended/zero extent`;
- errors: `-1` operation/argument error (details from `horizon_gpu_last_error`), `-2` Rust panic contained at the C boundary;
- `HorizonGpuStats` is 64 bytes in ABI v1; `present_queue_calls` offset is 32 (compile-time asserted in Rust and C). `supported_present_modes` is a bitmask using `1 << enum_id` for FIFO/Mailbox/Immediate. `actual_present_mode=UINT32_MAX` when no swapchain exists. `format` is raw VkFormat. Stats also expose extent, image count, queue-present count/rate, CPU/GPU timings and DDA verification.

Ownership/threading contract:

1. `init` and `resume` require a live Android-owned `ANativeWindow*`; the layer calls `ANativeWindow_acquire` before creating its surface. Caller keeps its own reference until the NativeActivity callback returns.
2. On `APP_CMD_TERM_WINDOW` or `APP_CMD_PAUSE`, call `suspend` **before** the app glue releases the window. It destroys `VkSurfaceKHR` before releasing the layer's window reference. On next `APP_CMD_INIT_WINDOW`/`APP_CMD_RESUME`, pass the current window to `resume`.
3. Call `resize` on window-size/config changes. `frame` is called while active; stop it while paused. `shutdown` is idempotent and should run before unloading the cdylib.
4. Layer state is a process-wide singleton guarded by a Rust mutex; all API/Vulkan queue calls are serialized. Recommended integration is one render/lifecycle thread. Do not call wgpu present on the same NativeWindow while this swapchain owns it.
5. API calls return negative errors rather than unwinding into C. `last_error` is thread-local and its pointer is invalidated by the next Horizon GPU API call on that thread.

`horizon_gpu_init` currently chooses the RGBA surface format once. If a replacement surface reports a different format/color space, `resume`/resize returns a descriptive error and leaves the renderer suspended; caller must `shutdown` then `init` again. RMX3853 portrait/landscape retained the same format.

## Сборка и проверки на ПК

Проверяемое окружение: Rust `1.95.0`, Android NDK `28.2.13676358`, Android build-tools `36.0.0`, platform `android-35`, `glslc`. `build.rs` компилирует GLSL в SPIR-V внутри Cargo `OUT_DIR`; generated-файлы не коммитятся.

```bash
# Unit tests (present-mode selection/mask) and host crate checks.
$HOME/.cargo/bin/cargo +1.95.0 test \
  --manifest-path engine/crates/horizon-vulkan-layer/Cargo.toml
$HOME/.cargo/bin/cargo +1.95.0 clippy \
  --manifest-path engine/crates/horizon-vulkan-layer/Cargo.toml \
  --all-targets -- -D warnings

# Cross-check the Android-only FFI/Vulkan module.
NDK=$HOME/Android/Sdk/ndk/28.2.13676358
CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER=$NDK/toolchains/llvm/prebuilt/linux-x86_64/bin/aarch64-linux-android35-clang \
  $HOME/.cargo/bin/cargo +1.95.0 check \
  --manifest-path engine/crates/horizon-vulkan-layer/Cargo.toml \
  --lib --target aarch64-linux-android
CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER=$NDK/toolchains/llvm/prebuilt/linux-x86_64/bin/aarch64-linux-android35-clang \
  $HOME/.cargo/bin/cargo +1.95.0 clippy \
  --manifest-path engine/crates/horizon-vulkan-layer/Cargo.toml \
  --lib --target aarch64-linux-android -- -D warnings

# Builds the ARM64 .so, static archive, harness .so and signed APK; does not install it.
engine/crates/horizon-vulkan-layer/android-test/build-apk.sh \
  /tmp/opencode/horizon-vulkan-m2b-pc-final

# Optional Mailbox build, also without installation.
PRESENT_MODE=1 engine/crates/horizon-vulkan-layer/android-test/build-apk.sh \
  /tmp/opencode/horizon-vulkan-m2b-pc-mailbox

# Static source checks.
$HOME/.cargo/bin/rustfmt +1.95.0 --edition 2021 --check \
  engine/crates/horizon-vulkan-layer/src/android.rs \
  engine/crates/horizon-vulkan-layer/src/present.rs
shellcheck engine/crates/horizon-vulkan-layer/android-test/build-apk.sh
```

Artifacts stay under `/tmp/opencode/` and Cargo `target/` (ignored); the APK script itself runs `apksigner verify`. No APK install, launch, logcat, or screencap is part of the PC check.

## Device smoke test — команды для тимлида

Запускать только после централизованной выдачи RMX3853. APK из PC-сборки:

```bash
DEVICE=192.168.1.216:33447
APK=/tmp/opencode/horizon-vulkan-m2b-pc-final/horizon-vulkan-swapchain-probe.apk

adb -s "$DEVICE" install -r "$APK"
adb -s "$DEVICE" shell am start \
  -n dev.horizon.graphics.swapchainprobe/android.app.NativeActivity
adb -s "$DEVICE" logcat -v time \
  -s HorizonVkTest:I horizon-vulkan:I AndroidRuntime:E
```

Для mailbox отдельной сборки заменить `APK` на `/tmp/opencode/horizon-vulkan-m2b-pc-mailbox/horizon-vulkan-swapchain-probe.apk`. Проверить кадр, статусы/счётчики DDA, pause→resume, затем физический portrait↔landscape и повторный swapchain. Не очищать общий logcat и восстановить системную ориентацию, если менялась.

```bash
# Repeat smoke with the FIFO APK after returning the activity to foreground.
adb -s "$DEVICE" shell am start \
  -n dev.horizon.graphics.swapchainprobe/android.app.NativeActivity
```
Test wrapper dynamically loads `libhorizon_gpu.so` and resolves the symbols from `horizon_gpu.h`; test package does not share IDs with either launcher package.

## Что остаётся для backend/engine

Ветка graphics **не меняла** `android/`, `prototype/` или проект `~/Проекты/horizon-launcher`. Для интеграции backend-владелец должен:

- передать `ANativeWindow*` текущего NativeActivity в `init/resume` и проксировать pause/term/resize/config callbacks;
- выбрать эксклюзивный владелец present для окна: на raw-Vulkan режиме не вызывать `wgpu::SurfaceTexture::present` на том же окне; wgpu остаётся fallback-путём;
- включить `libhorizon_gpu.so` либо слинковать `libhorizon_gpu.a` в принадлежащую backend `libhorizon_android.so`, добавить header в Android build и собирать arm64-v8a с системным `-lvulkan`;
- согласовать с graphics дальнейший перенос 2-subpass transient/LAZILY_ALLOCATED прохода в swapchain кадр. Сейчас swapchain использует проверенный минимальный gradient+DDA pass; FP16/двух-subpass проверен отдельно в M2a.
