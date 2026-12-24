# Horizon Android — local build and device checks

> **Примечание интеграции (main):** спайк выполнялся на отдельном submodule `third_party/horizon-android`. В `main` база завендорена в `engine/` (ветка `engine/graphics`, `engine/FORK.md`); пути `third_party/horizon-android/...` в этом документе соответствуют `engine/...`, а скрипты `scripts/*` уже переключены на `engine/`. Команды и выводы сборки спайка приведены как исторический протокол.

Date: 2026-12-21. All installs below are user-local; no root packages were
changed. Build outputs, keystore and local resources stay ignored under the
submodule's `.local/` or `target/`.

## Toolchain state

The machine was not completely empty: `~/Android/Sdk` already had command-line
tools, API 36, Build Tools 36.0.0 and platform-tools. It lacked the versions
needed by this pin. `/usr/bin/java` was OpenJDK 27.0.1.1, outside the supported
runtime range for Gradle 8.14; system Rust was 1.100.1, newer than the pinned
toolchain.

Installed and verified:

| Tool | Local version/path | Verification |
|---|---|---|
| Android CLI / SDK | `~/Android/Sdk/cmdline-tools/latest/bin/android`, CLI 1.1.17205650 | `android --sdk="$HOME/Android/Sdk" sdk list`; existing SDK retained |
| SDK platform | `platforms/android-35` | Installed |
| Build Tools | `build-tools/35.0.0` | Installed |
| NDK | `ndk/28.2.13676358` (r28c) | `source.properties` says `Pkg.Revision = 28.2.13676358` |
| JDK | Temurin `21.0.13.1+2`, `~/Android/jdks/jdk-21.0.13.1+2` | Adoptium asset SHA-256 `bb8a93f9ae6e7a693b2b721e85dbeff26ae1a77447985a8d7afcdd9c7cf6222e` verified |
| Gradle | `~/.gradle/gradle-8.14` | `gradle --version` → Gradle 8.14, Launcher JVM 21.0.13.1; SHA-256 `61ad310d3c7d3e5da131b76bbf22b5a4c0786e9d892dae8c1658d4b484de3caa` verified |
| Rust | rustup user-local, Rust 1.95.0 + `aarch64-linux-android` | `rustup show active-toolchain`; target list includes arm64 |
| cargo-ndk | 4.1.2 in `~/.cargo/bin` | Installed from crates.io with `cargo +1.95.0 install cargo-ndk --version 4.1.2 --locked`; MIT OR Apache-2.0 |

The checked-out Android CLI already included the new `android` command, so the
suggested CLI installer script was not needed. Its `sdkmanager` compatibility
command warned that it is deprecated, but successfully installed the three
missing packages from Google's SDK repository:

```sh
yes | "$HOME/Android/Sdk/cmdline-tools/latest/bin/sdkmanager" \
  --licenses --sdk_root="$HOME/Android/Sdk"
"$HOME/Android/Sdk/cmdline-tools/latest/bin/sdkmanager" \
  --install 'platforms;android-35' 'build-tools;35.0.0' 'ndk;28.2.13676358' \
  --sdk_root="$HOME/Android/Sdk"
```

JDK, Gradle and rustup-init archives were downloaded separately (not piped to a
shell), SHA-256 checked, then extracted/installed to the paths above.

## Build result

The upstream developer `--profile dev` build path automatically packages
prepared engine data and Bedrock controls. Those inputs come from Mojang; they
were not downloaded or copied into the APK in this spike. Instead, the Rust
Android `cdylib` itself was compiled first:

```sh
CARGO_HOME="$HOME/.cargo" RUSTUP_HOME="$HOME/.rustup" \
PATH="$HOME/.cargo/bin:$HOME/Android/jdks/jdk-21.0.13.1+2/bin:$PATH" \
ANDROID_HOME="$HOME/Android/Sdk" \
JAVA_HOME="$HOME/Android/jdks/jdk-21.0.13.1+2" \
python3 third_party/horizon-android/tools/android_build.py \
  --abi arm64-v8a \
  --sdk "$HOME/Android/Sdk" \
  --java-home "$HOME/Android/jdks/jdk-21.0.13.1+2" \
  --ndk-version 28.2.13676358 \
  --build-tools-version 35.0.0 \
  --profile dev \
  --rust-only
```

Result: **PASS**, `cargo build -p horizon-android --target
aarch64-linux-android --profile dev`, 3m38s; output
`third_party/horizon-android/target/aarch64-linux-android/debug/
libhorizon_android.so` (270,829,048 bytes, unstripped). Rust emitted upstream
dead-code/unused-import warnings in Naga, audio, native hooks and native-mod
adapters; no compile errors. The NDK strip step is applied to a staged copy,
not this source build output.

`scripts/build-engine-smoke-apk.sh` packages that library as a **smoke-only
debug APK** with upstream license notices and fonts, but deliberately omits
`engine-data.zip`, Bedrock textures and Mojang resources. It can exercise the
Rust NativeActivity/renderer without downloading game files; it is **not a
playable APK**. A full distributable candidate requires the official upstream
flow below.

### Full upstream APK (not run in this spike)

The repository documents:

```sh
cd third_party/horizon-android
python3 tools/android_prepare.py
python3 tools/android_build.py --abi arm64-v8a --public
```

`android_prepare.py` downloads Mojang manifests, JARs and assets into ignored
`.local/android/minecraft`, verifies pinned hashes, then derives engine tables.
`--public` includes only the build script's allowlisted generated JSON/NBT
tables; original game resources download to app-private storage on first run.
This command produces an optimized, non-debuggable public/candidate APK, not a
debug APK. It was intentionally not run here: this worktree must not acquire
Mojang files or package developer-prepared resources. For a release acceptance
build, re-check the public allowlist and APK contents before distribution.

## RMX3853 ADB evidence

ADB endpoint: `192.168.1.216:33447`. The first
`adb connect 192.168.1.216:33447` reported `already connected`; subsequent
`get-state` returned `device`.

```sh
adb -s 192.168.1.216:33447 shell getprop ro.product.model
# RMX3853
adb -s 192.168.1.216:33447 shell getprop ro.build.version.release
# 16
adb -s 192.168.1.216:33447 shell getprop ro.build.version.sdk
# 36
adb -s 192.168.1.216:33447 shell getprop ro.product.cpu.abi
# arm64-v8a
adb -s 192.168.1.216:33447 shell wm size
# Physical size: 1264x2780
adb -s 192.168.1.216:33447 shell wm density
# Physical density: 560
adb -s 192.168.1.216:33447 shell getprop ro.hardware.vulkan
# adreno
adb -s 192.168.1.216:33447 shell dumpsys SurfaceFlinger
# GLES: Qualcomm, Adreno (TM) 732, OpenGL ES 3.2 V@0762.41 ...
```

`dumpsys SurfaceFlinger` identifies the SurfaceFlinger/GLES driver. The smoke
run below proves more: the engine's own log reports a Vulkan device on this
phone. That is launcher/renderer startup, not gameplay with Mojang assets.

## Smoke APK/device run (completed 2026-12-21)

`scripts/build-engine-smoke-apk.sh` succeeded and produced
`third_party/horizon-android/.local/android/apk/arm64-v8a/
horizon-android-smoke-debug.apk` (50,640,144-byte APK; internal stripped
`lib/arm64-v8a/libhorizon_android.so` is 157,879,600 bytes uncompressed in the
ZIP listing). The script verified APK signature v2 (1 signer),
`package: name='dev.horizon.engineprobe'`, and asserted that no
`assets/engine-data.zip`, `assets/bedrock-controls.zip` or `assets/minecraft/`
entry is present. Assets are only `LICENSE.txt`, `THIRD_PARTY_NOTICES.md`.
Installed to the phone with the unique package ID:

```sh
adb -s 192.168.1.216:33447 install -r \
  third_party/horizon-android/.local/android/apk/arm64-v8a/horizon-android-smoke-debug.apk
# Success
adb -s 192.168.1.216:33447 shell monkey -p dev.horizon.engineprobe 1
# Events injected: 1; resolved activity dev.horizon.engineprobe/com.google.androidgamesdk.GameActivity
```

The process stayed alive (PID 26511 at last check) and
`dumpsys activity activities` reported that GameActivity as
`topResumedActivity`. PID-scoped logcat (`--pid=26511`) contained, in order:

```text
Horizon: Android memory class: 11296 MiB RAM -> recommended cache budget 80 MiB
Horizon: Adreno (TM) 732 (Vulkan, IntegratedGpu)
Horizon: requesting the device (driver Qualcomm Technologies Inc. Adreno Vulkan Driver
         Driver Build: f6b5df5188, I29aebc4401, 1758283784, Compiler E031.45.02.26, compat=true)
Horizon: device ready; configuring the surface (2626x1264 Rgba8Unorm, Immediate)
Horizon: pipelines ready (multi-draw off, occlusion culling off, GPU timer off)
Horizon: presenting the first frame
Horizon updater: Horizon is up to date (version 1.0.2)
```

A screenshot (`adb exec-out screencap`, 2780×1264, kept outside git at
`/tmp/opencode/horizon-engine-smoke-rmx3853.png`) showed the upstream Rust
launcher in landscape: Play/Downloads, profiles, `Renderer: Vulkan /
compatibility`, FPS mode, Shaders and Installed Mods. `dumpsys meminfo
dev.horizon.engineprobe` at that point: TOTAL PSS 162,568 KB (later sample
179,679 KB), Native Heap ≈62–66 MB, Graphics dev ≈6.5 MB. Process-scoped logs
also showed non-fatal `qdgralloc` format warnings and a JNI `GlobalRef` warning;
the unscoped `AndroidRuntime` OOM traces were from another app and must not be
attributed to this smoke process.

Do **not** tap “Download Minecraft” in this smoke APK: it has no packaged
engine-data/controls, and this spike intentionally did not download Mojang
resources. Gameplay, resource download, account/session hand-off and shader
packs remain untested.

The upstream launcher's asynchronous GitHub release check
(`android/catalog.rs:796`) did run once on this install and reported the
current version; it carries no account/session data. Remove/disable it before
shipping the WebView product. The game's separate anonymous live ping starts
only when the game itself starts, so it did not start in this launcher smoke.

## Backend bridge and engine verification (2026-12-21)

Run from the repository root. This verification started from backend base
`7af303e`; build outputs remain ignored under `android/app/build/` and
`engine/.local/`.

```sh
export JAVA_HOME="$HOME/Android/jdks/jdk-21.0.13.1+2"
export ANDROID_HOME="$HOME/Android/Sdk"
export PATH="$HOME/.cargo/bin:$JAVA_HOME/bin:$PATH"

./scripts/check-engine-base.sh

(
  cd android
  ./gradlew --offline testDebugUnitTest verifyProfileFixtures
  ./gradlew --offline verifyProfileFixtures assembleDebug
)

./scripts/build-engine-smoke-apk.sh
```

Results from this run:

- `scripts/check-engine-base.sh`: **PASS** — vendored pin
  `5ad955a955f3c8ab63da3b7e0cbd26924f38e964`, public-tree check and source
  marker scan passed.
- Android unit/fixture tests: **PASS**, 7 JUnit tests (4 launch-options and 3
  storage tests); profile fixture runner: 11 assertions / 2 JSON fixtures.
  The first offline attempt correctly reported that JUnit 4.13.2 was not in
  Gradle's cache. One online Gradle run fetched that dependency; the subsequent
  offline run above passed.
- Shell debug APK: **PASS**, 20,585,823 bytes,
  SHA-256 `eb609979b3cb01b6803df212b6b645fd4d2f7d138b367677943b0a1f8171d96f`,
  package `dev.horizonlauncher.app`, SDK 36.
- `scripts/build-engine-smoke-apk.sh`: **PASS**, 197 seconds (3m17s) total.
  Rust output is `engine/target/aarch64-linux-android/debug/libhorizon_android.so`
  (270,829,024 bytes, unstripped); staged library is
  `engine/.local/android/gradle-jni/arm64-v8a/libhorizon_android.so`
  (157,879,600 bytes, stripped). Smoke APK:
  `engine/.local/android/apk/arm64-v8a/horizon-android-smoke-debug.apk`
  (50,640,596 bytes, SHA-256
  `bcced6fc2f5773a3dca0c4645cecdbc14c36c1980c3430be498eb1e66546f58c`).
  `apksigner` verified v2 with one signer; package is
  `dev.horizon.engineprobe`; the build script's check found no packaged
  `engine-data.zip`, `bedrock-controls.zip` or Minecraft assets. This round
  built but did not install or launch the upstream smoke APK.
- Toolchain check: NDK `28.2.13676358`; Rust/Cargo `1.95.0`; target
  `aarch64-linux-android` installed; `cargo-ndk 4.1.2`; JDK
  `21.0.13.1+2`; `glslc 2026.5`; `spirv-val` SPIRV-Tools `2026.5`.
  The shell's default PATH points at system Rust 1.100.1; put
  `~/.cargo/bin` first (as the smoke script does) to select the pinned rustup
  toolchain.
- `engine/crates/horizon-voxel-probe`: `cargo +1.95.0 test --release` — 3/3
  passed. The compute shader was rebuilt and validated:

  ```sh
  glslc -fshader-stage=compute shaders/voxel_sun_shadow.comp \
    -o /tmp/opencode/horizon-engine-probes/voxel_sun_shadow.spv
  spirv-val /tmp/opencode/horizon-engine-probes/voxel_sun_shadow.spv
  ```

  Result: **PASS**, 6,612-byte SPIR-V, SHA-256
  `6328ce9e69e2c24ec7c570f631fae6e74e4eedab4d10f3f7b5d7941242160af8`.
  The generated `.spv` is outside the repository.

### RMX3853 shell WebView check

Device: RMX3853, Android 16 / API 36, `arm64-v8a`. The shell APK above was
installed and launched with `adb -s 192.168.1.216:33447`; cold start completed
in 722 ms and `MainActivity` remained `topResumedActivity`. CDP was forwarded to
local port `9224` (WebView PID 14697). The current worktree has no
`prototype/dist`, so the WebView correctly displayed the checked-in
“UI not built” placeholder; no files under `prototype/` were changed.

After reload, CDP observed **0 console errors, warnings or exceptions**.
`apiVersion()` returned `1`. A nested object was written to
`storage.set("horizon.engine", …)`, read back equal to the written object, then
the prior logical value was restored. Launch-option checks through the real
JavaScript bridge returned:

- Valid Vulkan defaults: `E_UNSUPPORTED`, `Game engine is not integrated yet`.
- `backend: "WGPU"` and legacy `present: "MAILBOX"`: `E_UNSUPPORTED`.
- Invalid `backend: "vulkan"`: `E_ENGINE` with the expected-enum message.

No fatal exception or Chromium error appeared in the device log tail. Microsoft
sign-in and engine gameplay were not tested.

### Next: package the raw-Vulkan `ash` probe

The CPU DDA crate and GLSL compute source are present and tested, but there is
not yet an Android `ash` probe or GPU dispatch/readback harness in this branch.
The smoke APK currently packages the upstream `horizon-android` library and
starts its `GameActivity`; merely adding the `.spv` file would not execute it.
Once the graphics probe is ready:

1. Provide an Android-callable, debug-only probe entry point that enumerates
   Vulkan capabilities, dispatches `voxel_sun_shadow.comp`, reads back the
   result and compares it with the CPU probe's known output. Prefer an
   offscreen compute test so it does not depend on surface presentation.
2. Package the probe native code in the ARM64 APK (as a feature in
   `libhorizon_android.so` or a dedicated `libhorizon_ash_probe.so`) and either
   embed the generated SPIR-V in that library or stage it as an APK asset.
   Keep generated binaries in ignored build output; do not commit `.so`, `.spv`
   or APK files.
3. Give the smoke APK a dedicated test Activity/entry point that invokes only
   the probe, then install it on RMX3853, launch that probe path, and verify
   capability, dispatch and CPU-vs-GPU readback markers in PID-scoped logcat.
   Do not use the normal upstream launcher path as evidence that the compute
   shader ran.

## v12 launcher APK: NativeActivity and schema-1 host IPC

The Android shell packages the ARM64 `libhorizon_android.so`, the generated
public engine tables, and the engine's license/notices. It never packages the
Mojang resource bundle. If `resource-bootstrap.json` is available, only its
version-pinned URL, SHA-256 and size are passed in the private launch request;
the Rust host downloads and verifies the bundle into app-private storage.
`scripts/build-engine-native.sh` refuses an engine checkout whose Android host
does not consume `resourceBundle`, `eventFile` and `stopFile`.

The prepared public tables and optional bootstrap may be in a separate local
workspace. Set their paths explicitly; neither input is tracked:

```sh
HORIZON_ANDROID_DATA_ZIP="$HOME/Проекты/horizon-launcher/engine/.local/android/engine-data-generated.zip" \
HORIZON_RESOURCE_BOOTSTRAP="$HOME/Проекты/horizon-launcher/engine/.local/android/serve/bootstrap.json" \
scripts/build-engine-native.sh
```

By default the script builds from `engine/` with the pinned Android toolchain,
`--public --profile fast --rust-only`, checks every ZIP member against
`tools/android_build.py`'s generated-table allowlist, strips a staged copy of
the `.so`, and writes only ignored staging files under
`engine/.local/android/{launcher-jni,launcher-assets}/`. Point
`HORIZON_ENGINE_DIR` at an alternate Rust source root only when that source has
the complete schema-1 request/event/stop implementation.

Build and run the offline PC checks:

```sh
export ANDROID_HOME="$HOME/Android/Sdk"
cd android
./gradlew --offline testDebugUnitTest verifyProfileFixtures assembleDebug
```

`assembleDebug` requires the staged engine library, `engine-data.zip`,
`LICENSE.txt` and `THIRD_PARTY_NOTICES.md`. The optional staged
`resource-bootstrap.json` is included only when present. Inspect the resulting
APK before sharing it:

```sh
APK=app/build/outputs/apk/debug/app-debug.apk
unzip -l "$APK" | grep -E 'lib/arm64-v8a/libhorizon_android.so|assets/(engine-data.zip|LICENSE.txt|THIRD_PARTY_NOTICES.md|resource-bootstrap.json)'
! unzip -l "$APK" | grep -F '.bak-'
"$ANDROID_HOME/build-tools/35.0.0/aapt" dump badging "$APK"
"$ANDROID_HOME/build-tools/35.0.0/aapt" dump xmltree "$APK" AndroidManifest.xml
```

The manifest check must show `MainActivity` as the sole `MAIN`/`LAUNCHER`,
`.GameActivity` as `exported=false` in `:engine`, and the NativeActivity
metadata `android.app.lib_name=horizon_android` /
`android.app.func_name=horizon_on_create`. Inspect the nested
`assets/engine-data.zip` separately if needed; it must contain only generated
public tables, not Minecraft jars, assets, textures, sounds or prepared
resources. APKs, `.so` files, local bundles and bootstrap descriptors stay out
of git.

### Centralized RMX3853 checks (not run in the PC round)

The device owner should serve the already-prepared test bundle only on loopback
port 8123, then use ADB reverse so the phone reaches that local server:

```sh
python3 -m http.server 8123 --bind 127.0.0.1 \
  --directory engine/.local/android/serve
adb -s 192.168.1.216:33447 reverse tcp:8123 tcp:8123
adb -s 192.168.1.216:33447 install -r android/app/build/outputs/apk/debug/app-debug.apk
```

Verify on-device that the WebView starts with `auth.status=signed_out` and
`game.state=idle`; an offline `game.launch` emits request-matched
`bootStage`/`progress`/`gameState` events and presents the game; `game.abort`
and system Back return to the shell; and a second launch succeeds. Confirm the
`:engine` process exits, resource bundle SHA-256/size validation succeeds, and
no token or session contents appear in Intent extras, UI events or logs. Record
the device/OS, exact APK hash, first-frame evidence, FPS interval, abort/retry
result and any engine error. No phone, ADB or device logcat was used in the PC
round.

### Round 2 PC verification record (2026-12-22)

- `./gradlew --offline cleanTest testDebugUnitTest verifyProfileFixtures`:
  **PASS**, 16 JUnit tests, 0 failures/errors/skips; profile fixture check:
  11 assertions / 2 fixtures.
- Required combined command
  `./gradlew --offline testDebugUnitTest verifyProfileFixtures assembleDebug`:
  **PASS**. `aapt dump badging` reports package
  `dev.horizonlauncher.app`, `minSdk=29`, `targetSdk=36`, `arm64-v8a`.
  `aapt dump xmltree` confirms MainActivity is the only MAIN/LAUNCHER,
  GameActivity is `exported=false` in `:engine`, and native metadata selects
  `horizon_android` / `horizon_on_create`. `apksigner verify --verbose` passes
  with one v2 signer.
- Packaging-check APK: 187,203,273 bytes, SHA-256
  `9b14a74da6cf19a7d294db6c0b04138fc37e0a6147bc74fec0947b694f2376de`.
- APK ZIP contains `lib/arm64-v8a/libhorizon_android.so`,
  `assets/engine-data.zip`, license/notices and (for this local package check)
  `assets/resource-bootstrap.json`; no `*.bak-*`. The nested public data ZIP
  has 33 members, all accepted by `generated_engine_file`; no Mojang bundle or
  assets are included.
- Native-source build was **not run successfully**: the checked-out
  `engine/` HOST-IPC still lacks `resource_bundle`/`event_file`/`stop_file` in
  `android/game_launch.rs`, so `scripts/build-engine-native.sh` stops before
  compiling. To verify APK packaging before that Rust update is merged, the
  local test used the pre-existing staged 157,879,600-byte smoke library. This
  APK proves packaging/manifest only and is **not for device installation**;
  rebuild with a compatible Rust HOST-IPC first.
- Device launch, download, frame/FPS, abort, process-exit and retry checks are
  deferred to the centralized RMX3853 run.

## 2026-12-22 — v12 host IPC, public ARM64 fast build

After adding optional `resourceBundle`, `eventFile`, and `stopFile` support,
the public Rust-only build completed successfully. It compiles the library but
does not assemble or sign an APK. Run from the repository root
`~/Проекты/horizon-launcher-work/engine`:

```sh
set -o pipefail
time -p env CARGO_HOME="$HOME/.cargo" \
  RUSTUP_HOME="$HOME/.rustup" \
  PATH="$HOME/.cargo/bin:$PATH" \
  python3 engine/tools/android_build.py \
    --abi arm64-v8a \
    --public \
    --profile fast \
    --rust-only \
    --sdk "$HOME/Android/Sdk" \
    --java-home "$HOME/Android/jdks/jdk-21.0.13.1+2" \
    --ndk-version 28.2.13676358 \
    --build-tools-version 35.0.0 \
    2>&1 | tee /tmp/opencode/horizon-engine-host-fast-build.log
```

Result: **PASS**, `cargo build -p horizon-android --target
aarch64-linux-android --profile fast`, 153.72 seconds. The unstripped ARM64
shared library is:

```text
engine/target/aarch64-linux-android/fast/libhorizon_android.so
```

Size: **98,758,240 bytes**. SHA-256:
`3b90a3a7bd7b912b913efc688ea9b5bd339b1259c0cb34e93b0efbca4d46dfe1`.
`file` identifies it as an ELF 64-bit AArch64 shared object for Android API 28,
built with NDK r28c. The `.so` is a local build artifact and is not committed.
Per team-lead instruction, this round used no phone or ADB; device validation
is deferred to the centralized RMX3853 test.
