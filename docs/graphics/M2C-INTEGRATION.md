# M2c — raw-Vulkan слой в NativeActivity движка под флагом (2026-12-22)

Ветка `engine/v13-graphics` (worktree `horizon-launcher-work/graphics-v13`), поверх
влитого W3 `engine/v13-host` @ `87e8a05`. Владелец: graphics.

## Что сделано

Под флагом `HORIZON_RAW_VULKAN` NativeActivity движка запускает **тестовый
renderer-режим M2c**: raw-Vulkan слой `horizon_gpu_*` (C ABI v1) становится
единственным владельцем `ANativeWindow`/surface/present и рисует кадр M2b
(compute 3D DDA 160×90 → полноэкранный fragment pass с градиентом/сеткой →
`vkQueuePresentKHR`). Игровой мир, wgpu-surface и wgpu-present в этом режиме
**не стартуют**, поэтому в одном кадре никогда не смешиваются два present-владельца.

По умолчанию флаг выключен: без него `android_main` идёт прежним путём
(`game_launch::run_host` → wgpu-игра), код слоя лишь слинкован и не вызывается.

Это **тестовый renderer-режим**, а не замена мирового рендера. Полный кадр мира на
raw Vulkan (G-буфер, ReSTIR/SVGF, AgX) остаётся M3+.

## Флаг

| Уровень | Значение | Поведение |
|---|---|---|
| Сборка (`option_env!`) | `HORIZON_RAW_VULKAN=1` | Режим включён по умолчанию в собранном `.so` |
| Сборка | не задан / иное | Режим выключен по умолчанию |
| Процесс (`std::env`) | `HORIZON_RAW_VULKAN=1` | Включает (перекрывает сборку) |
| Процесс | `HORIZON_RAW_VULKAN=0` | Выключает (перекрывает сборку) |

Логика: `raw_vulkan_host::enabled()` в
`engine/crates/horizon-client/src/android_main.rs`. На устройстве окружение
процесса задать обычным `adb shell am start` нельзя, поэтому рабочий способ
включения на телефоне — **установить APK, собранный с `HORIZON_RAW_VULKAN=1`**.
Runtime-переменная нужна для ПК/отладочных обёрток (`wrap.sh` у debuggable-сборок).

## Один present owner и точки интеграции

Изменённые/добавленные файлы:

- `engine/crates/horizon-client/src/android_main.rs` — модуль `raw_vulkan_host`:
  отдельная ветка в `android_main` (`if raw_vulkan_host::enabled()`), свой цикл
  событий через `AndroidApp::poll_events`, владение окном и HOST-IPC события.
- `engine/crates/horizon-android/Cargo.toml` — зависимость
  `horizon-vulkan-layer = { path = "../horizon-vulkan-layer" }` (линкуется в
  `libhorizon_android.so`).
- `engine/crates/horizon-vulkan-layer/src/lib.rs` — `pub mod android`; добавлен
  `last_error_message()` в `android.rs` для Rust-хоста.
- `engine/Cargo.toml` — `crates/horizon-vulkan-layer` и `crates/horizon-voxel-probe`
  добавлены в `exclude` (у них собственные `[workspace]`; без exclude Cargo
  видит несколько workspace roots).

В raw-режиме:

1. `android_main` по-прежнему берёт process lock и one-shot (`OneShot`,
   `ProcessLock`) из W3.
2. Ветка `raw_vulkan_host::run` не создаёт winit `EventLoop` и не вызывает
   `game_launch::start`/`android_game`, поэтому winit/wgpu surface не создаются.
3. `ANativeWindow*` приходит из `AndroidApp::native_window()` (тот же системный
   window NativeActivity/GameActivity), слой сам делает `ANativeWindow_acquire`.
4. HOST-IPC (`events.jsonl`, schema 1): `REQUEST_ACCEPTED` → `ENGINE_STARTING` →
   `FIRST_FRAME` + progress 100 + `RUNNING` → `DONE` (или `ERROR`). Запись — через
   тот же `horizon_client::android_host::HostEventFile`.

## Lifecycle / surface

| Android | Действие |
|---|---|
| `InitWindow` | при наличии окна: первый раз `horizon_gpu_init(window,w,h,present)`, после suspend — `horizon_gpu_resume` |
| `WindowResized` / `RedrawNeeded` | `horizon_gpu_resize(w,h)`; out-of-date пересоздаёт swapchain с `oldSwapchain` внутри слоя |
| `Pause` | кадры останавливаются, `horizon_gpu_suspend()` |
| `TerminateWindow` | `horizon_gpu_suspend()` внутри callback, пока окно ещё живо |
| `Resume` | `paused=false`, ожидание окна → `resume` |
| `Destroy` | выход из цикла |
| stopFile | выход из цикла кадров (проверяется каждый виток) |

Порядок teardown: сначала выход из цикла кадров (stop-маркер/Back/Destroy),
затем `suspend` (device idle → swapchain/framebuffers/views/semaphores → surface →
`ANativeWindow_release`), затем `horizon_gpu_shutdown`, затем терминальное событие
и выход процесса. `suspend`/`shutdown` идемпотентны, поэтому повторные
`Pause`+`TerminateWindow` безопасны. Паника не пересекает C ABI (`ffi_guard` +
`catch_unwind` в слое, возврат `-2`).

Back в этом режиме не перехватывается отдельно: Activity завершается системой →
`Pause`/`Stop`/`Destroy` → тот же teardown. StopWatcher W3 не используется, потому
что raw-цикл живёт без winit EventLoop; stopFile проверяется напрямую (тот же
контракт: обычный файл, не symlink).

## Бюджет и замеры

- **dpr**: в raw-режиме нет render-scale/суперсэмплинга — swapchain создаётся в
  нативном разрешении окна, DDA фиксирован 160×90, fragment pass растягивается на
  extent. Ограничение dpr ≤ 1.5 не применяется (рендер 1:1); при появлении
  промежуточных target'ов в M3 его нужно ввести.
- **GPU timestamps**: два timestamp-запроса на кадр (TOP_OF_PIPE…BOTTOM_OF_PIPE),
  хост копит `gpu_frame_us` из `HorizonGpuStats` и логирует min/avg/max.
- **present rate vs display**: `present_queue_hz` из C ABI — частота успешных
  `vkQueuePresentKHR`, не подтверждённый display FPS. На FIFO она близка к
  герцовке экрана; сравнение с дисплеем фиксируется в device-прогоне.
- **draw calls**: DDA compute dispatch (240 groups) + 1 graphics draw (fullscreen
  triangle) на кадр; новых проходов не добавляли.

Замеры на устройстве должен снять тимлид (в этой работе телефон/ADB не
использовались). Исторические наблюдения M2b на RMX3853 (Adreno 732,
Vulkan 1.3.128, до передачи устройства): present 60.1–60.6/с на FIFO, CPU вызова
12.7–18.24 ms, GPU timestamp 1.964–2.030 ms, DDA mismatches 0. Это **не**
подтверждение текущей сборки; после device-прогона числа обновить здесь.

## Сборка (ПК)

`glslc` и Android NDK 28.2.13676358 нужны, как и для отдельного слоя.
`build.rs` слоя компилирует GLSL в SPIR-V внутри Cargo `OUT_DIR` (не коммитится).
`cargo` должен быть rustup-тулчейном с установленным target `aarch64-linux-android`
(на этой машине системный `/usr/bin/cargo` его не имеет, поэтому
`PATH="$HOME/.cargo/bin:$PATH"`).

```bash
# Только .so, public fast, с включённым по умолчанию raw-режимом:
HORIZON_RAW_VULKAN=1 python3 engine/tools/android_build.py \
  --abi arm64-v8a --public --profile fast --rust-only

# Без флага (обычный wgpu-путь; raw-код просто не активируется):
python3 engine/tools/android_build.py \
  --abi arm64-v8a --public --profile fast --rust-only

# Проверка target'а с флагом и без:
NDK=$HOME/Android/Sdk/ndk/28.2.13676358
CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER=$NDK/toolchains/llvm/prebuilt/linux-x86_64/bin/aarch64-linux-android28-clang \
  HORIZON_RAW_VULKAN=1 ~/.cargo/bin/cargo check -p horizon-android --target aarch64-linux-android
```

`.so`, APK и keystore не коммитятся.

## Device-тест для тимлида

Предусловия: APK с `HORIZON_RAW_VULKAN=1`, ресурсы движка установлены, телефон свободен.

```bash
adb -s <device> install -r horizon-android-public.apk
adb -s <device> logcat -c
# Запустить игру из лаунчера (GameActivity/:engine) как обычно.
adb -s <device> logcat -v time | grep -E 'Horizon|horizon-vulkan|HORIZON_HOST_EVENT'
```

Ожидаемое:

- `raw-vulkan M2c test renderer: abi=0x00010000 ...`
- `horizon-vulkan: physical device=Adreno ... initialized ... Vulkan swapchain`
- `raw-vulkan: window attached WxH`
- `HORIZON_HOST_EVENT ... "bootStage":"FIRST_FRAME"` / `"RUNNING"`
- периодически `raw-vulkan: gpu_frame_us min=… avg=… max=… present_hz=…`

Проверить 5 циклов: launch → abort (stopFile из лаунчера) → DONE → повторный
launch в новом процессе; Back во время кадра; pause/resume (Home) и возврат;
поворот portrait↔landscape (configChanges). В каждом цикле: кадр на экране,
нет `ERROR`-события, нет краша, `DONE` в events.jsonl, после выхода process lock
освобождён.

## Ограничения и что осталось

- Тестовый рендер: DDA-сцена/градиент, без мира, HUD, ввода и звука; ресурсы не
  устанавливаются и мир не загружается даже при `resourceBundle`.
- wgpu остаётся путём по умолчанию и единственным путём мирового рендера.
- Полный перенос кадра мира (G-буфер, 2-subpass transient/LAZILY_ALLOCATED,
  ReSTIR GI + SVGF, AgX, апскейл) — M3+.
- Реальная частота дисплея не читается из окна; `present_queue_hz` сравнивать с
  `dumpsys display` в device-прогоне.
- Если поверхность после поворота сменит формат, слой возвращает ошибку и
  остаётся suspended (C ABI v1 контракт); тогда нужен `shutdown` + новый процесс.
