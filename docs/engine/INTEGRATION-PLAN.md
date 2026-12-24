# Integration plan — WebView UI + Horizon Rust engine, one APK

> **Примечание интеграции (main):** спайк выполнялся на отдельном submodule `third_party/horizon-android`. В `main` база завендорена в `engine/` (ветка `engine/graphics`, `engine/FORK.md`); пути `third_party/horizon-android/...` в этом документе соответствуют `engine/...`, а скрипты `scripts/*` уже переключены на `engine/`. Команды и выводы сборки спайка приведены как исторический протокол.

## Recommendation

The pinned engine is a viable **source base**, not a drop-in library. The Android
APK can have one `applicationId` and one signing identity while containing our
WebView launcher plus the Rust `libhorizon_android.so`. The current Rust launcher
is hardwired as the `NativeActivity`'s root event-loop handler, so UI removal
needs a small native host refactor. Do not attempt to embed the desktop GPUI
launcher or its unused Compose prototype.

## App shape and lifecycle

1. Keep the existing Android-shell WebView Activity as the exported `MAIN` /
   `LAUNCHER` Activity and preserve its `WebViewAssetLoader` origin. Keep its
   `applicationId` as the sole package ID; use the same release signing
   certificate for updates.
2. Add an internal, `exported=false` Horizon game `NativeActivity` in the same
   APK. Pass validated, non-secret launch parameters through an explicit
   internal request. The Activity loads the packaged `libhorizon_android.so`
   and starts the engine. Do not expose a JavaScript interface on the game
   Activity.
3. **Run the game NativeActivity in a private `:engine` process for the first
   integration.** The current Rust entry deliberately calls `std::process::exit`
   when its winit event loop ends (`android_main.rs:225-234,286-290`) because
   winit will not recreate an Android event loop in the same process. A
   same-process Activity could therefore kill the WebView host on quit. A
   separate process isolates that exit while retaining the same package UID and
   private app data. Send progress/state back over an app-internal Binder/
   `ResultReceiver` or a local IPC channel; never send credentials. Alternate,
   larger refactor: make one NativeActivity the permanent host, keep one event
   loop, and overlay the WebView while the Rust game owns the native surface.
4. On engine quit/error, finish the game Activity and return to the still-live
   WebView Activity. Abort should cancel installer/shader workers and remove
   only staging files owned by that run. Lifecycle pause/resume must be tested
   on the phone.

Android's supported local-asset path is `WebViewAssetLoader` at
`https://appassets.androidplatform.net` and a trusted-origin-only bridge; do not
enable broad `file://` access or leave `@JavascriptInterface` reachable from
external content. (Android Developers / Context7, `WebViewAssetLoader`
documentation; existing project security rules are in `API-CONTRACT.md:35-43`.)

## Keep from the engine; replace/remove from its launcher

**Keep and adapt**

- `crates/horizon-android`, `crates/horizon-client`, `horizon-client-render`,
  `horizon-world`, `horizon-protocol`, `horizon-assets`,
  `horizon-shader-api`, and their pinned dependencies.
- `crates/horizon-client/src/android/game_launch.rs` as the launch-request
  seam; expose a narrow native entry point rather than exposing internal Rust
  structs as a general JNI API.
- Android host request and log-event contract: `docs/engine/HOST-IPC.md`.
- `official_install.rs`, `android_resources.rs`, the hash-verifying on-device
  resource downloader, per-profile `options.txt`, worlds/saves, resource-pack
  validation and Android input/IME/display handling.

**Renderer direction (per `docs/GRAPHICS-ARCHITECTURE.md` §3 and
`docs/graphics/M0-AUDIT.md` §4):** the project's new renderer is a separate
raw-Vulkan (`ash`) layer with its own swapchain/pipeline; the base engine's
wgpu path remains only as the unchanged fallback for devices without Vulkan.
Do not mix two renderers in one frame. The native `.hshader`/WGSL API is an
upstream surface-style API (it does not provide G-buffer/subpasses/compute
control), so it is **not** the project renderer path.

**DO-NOT-USE — legacy shaderpack code (do not develop, copy, or route rendering
through it):** `crates/horizon-shaders/`, `crates/horizon-optifine/`,
`crates/horizon-client-render/src/gfx/pack_*.rs`,
`crates/horizon-client/src/game/shader_packs.rs`, and the `pack_*`/`native_*`
shader hooks inside `gfx.rs`. These remain only because the upstream workspace
currently depends on them (`engine/FORK.md`); new Horizon rendering code is
written from scratch on the raw-Vulkan path.
- `HorizonActivity`-derived platform glue or a new equivalent NativeActivity
  subclass for surface lifecycle, input, display refresh, keyboard and
  Keystore access. Preserve upstream `LICENSE` and `THIRD_PARTY_NOTICES.md`.

**Replace or omit from the app's primary UI**

- Make the WebView Activity the only launcher entry point; remove the
  `com.google.androidgamesdk.GameActivity` launcher alias from the merged
  manifest and keep the game Activity internal.
- Do not instantiate `android::launcher::Launcher` on the normal WebView path.
  Its UI-only modules include `android/launcher_pages.rs`, `chooser.rs`,
  `wardrobe.rs`, and `login.rs`; port only required business logic/worker
  callbacks. Keep the game's own in-game menus/HUD in Rust.
- Do not include `launcher/` desktop GPUI screens or assume
  `HorizonComposeLauncher.kt` is active; current Gradle does not compile it.
- Remove/disable upstream self-updater and catalog UI. `Catalog::new()` calls
  `updater::check_in_background()` (`android/catalog.rs:796`), which can issue
  a GitHub update request. Its request carries no auth token, but the WebView
  app must not unexpectedly check/update another product.
- Keep `HorizonDocumentsProvider` only if the final app needs it for world/file
  operations. Our WebView UI's SAF/media-background workflow remains owned by
  the Android shell.
- Do not load native `.hmod` modules in this spike; they add another code
  loading and permission surface.

## `window.HorizonNative` mapping

The current interface has no one-to-one implementation for several proposed
fields. Make the native adapter authoritative, report the **effective** setting
back to the UI, and return `E_UNSUPPORTED` rather than claiming unsupported
settings were applied.

| Contract surface | Engine adapter behavior / gap |
|---|---|
| `game.launch({instanceId, serverId, options})` | Backend resolves IDs to app-private `resources`, `gameHome`, and optional short-lived `sessionFile`, then sends the schema-1 Intent payload documented in `HOST-IPC.md`. Engine canonicalizes paths under its private data root. No shell text, arbitrary argv, tokens or credentials. |
| `backend: VULKAN` | Map to `GraphicsApi::Vulkan`; Android tries Vulkan first and may fall back to GLES (including the existing PowerVR safety fallback). Report the adapter actually selected from renderer telemetry/logs; separately map `mode` to GPU batching. |
| `backend: WGPU` | Map explicitly to `GraphicsApi::Auto`: wgpu is the renderer abstraction, not a distinct GPU backend; Android's current auto order is Vulkan then GLES. Do not claim that WGPU names a native driver. |
| `mode: BATCHED \| COMPAT` | Map to the existing `gpu_batching` switch (`BATCHED=true`, `COMPAT=false`). |
| `present: AUTO \| FIFO \| IMMEDIATE` | `AUTO` retains profile settings; `FIFO` sets VSync/FIFO; `IMMEDIATE` sets VSync off/Immediate. Android's `android_chosen_present_mode()` excludes MAILBOX and uses the existing surface fallback (`crates/horizon-client-input/src/window.rs:131-167`). MAILBOX is not in the host schema. |
| `msaa: OFF \| 2X \| 4X` | Only `OFF` is accepted. `2X`/`4X` return `E_UNSUPPORTED`: there is no MSAA setting or resolve path and pipelines use `sample_count: 1`. |
| `shaderCache`, `validation` | `shaderCache=false` and `validation=false` leave existing behavior/build-profile defaults; either `true` returns `E_UNSUPPORTED` because there is no runtime switch/cache control. |
| `shaderPack` | **Classic Iris/OptiFine ZIP packs: `E_UNSUPPORTED`/ignored — legacy `horizon-shaders` translator is DO-NOT-USE.** Native `.hshader` packs, if enabled at all, are an upstream surface-style feature (`horizon_shader_api::check`); they are not the project renderer. Accept an ID/name only, resolve inside the profile's `shaderpacks/`, and reject paths/traversal/unknown IDs. |
| `game.abort()` | Cancel the request's resource-install worker; if game is active, send an engine stop event and wait for its lifecycle completion. Clean only that run's `.partial` staging files; do not kill the WebView host. |

No arbitrary tokens, file paths or third-party URLs should be accepted from JS.
The WebView receives account IDs/profile metadata only; native code resolves
those IDs to the sealed credential store.

## Events and telemetry

The Rust host emits schema-1 JSON events to the private engine process's
`Horizon` logcat stream (`HORIZON_HOST_EVENT ` prefix); the backend maps these
to `bootStage`, `progress`, and `gameState`. See `HOST-IPC.md`. Current limits:

- Resource installer exposes stages `Metadata`, `Download`, `Extract`,
  `WorldData`, `Controls`, `Finalize`, plus byte totals
  (`official_install.rs:294-317,343-411`). Map these to `LOADING ASSETS` and
  0–100 progress by stage weights; only Download has exact byte progress.
- Legacy classic shaderpack loader (`game/shader_packs.rs:163-175`,
  DO-NOT-USE) is not part of the product path. `COMPILING SHADERS` may be used
  only for the base renderer's own pipeline creation or for a validated native
  `.hshader` check if that upstream feature is enabled; send validation errors
  as bounded `E_ENGINE` detail.
- Renderer marks UI/core/rest readiness and stores GPU name/vendor/device
  type/driver/wgpu backend (`crates/horizon-client-render/src/telemetry.rs:
  22-79`). Add callbacks for `CORE READY` and first presented frame; do not
  infer these from UI copy or logcat text.
- Current `gameState` transitions are accepted → first frame/running → done,
  with an error path. Resource-install, download-progress and cancellation
  events still require backend/installer integration; the Rust host emits only
  exact 0% acceptance and 100% first-frame progress, not estimated fractions.
- `telemetry` can report adapter backend/name and FPS only after adding a
  thread-safe sampler from the renderer. The existing opt-in telemetry records
  session summaries, not a live bridge. `pingMs` needs a separately measured
  server ping or should be absent.
- Disable the engine's unsolicited heartbeat for Horizon Launcher builds
  (`HORIZON_NO_HEARTBEAT=1` is already honored), and remove its updater check.
  Decide separately whether the project wants opt-in diagnostics.

## APK, licenses and data

- Build `horizon-android` as one `libhorizon_android.so` per ABI; stage it under
  Gradle `jniLibs/<abi>/` and package in the single application module. Current
  build.gradle uses `jniLibs.srcDirs` and `assets.srcDirs`
  (`packaging/android/build.gradle:54-63`); upstream build script verifies and
  strips the library (`tools/android_build.py:183-207`).
- Use the shell's one `applicationId`, not upstream default
  `com.goydevv.horizon`. Preserve the same signing certificate across updates;
  never commit release/debug keystore files or passwords. Same ID with another
  signature will not update in place.
- Include upstream `LICENSE`, full `THIRD_PARTY_NOTICES.md`, and any license
  text for assets actually staged. Do not include development
  `.local/android/minecraft`, resource packs, game JARs or Mojang/Bedrock
  textures. Public preparation data must remain within the build script's
  generated-table allowlist. Upstream's debug `engine_data()` does not apply
  that public filter.
- Do not package unused Compose fonts/icons, updater assets, demo screenshots,
  or `.so` files from external native mods. The WebView UI assets are packaged
  by the Android-shell build.
- Measure final debug and release APK sizes separately. The unstripped debug
  engine library in this spike is 270,829,048 bytes; stripping, release LTO
  and ABI splitting will change APK size substantially.

## Risks and order of work

| Step | Work | Estimate | Main acceptance/risk |
|---|---|---:|---|
| 1 | Merge shell Activity/Gradle app identity; WebView launcher owns MAIN, internal engine Activity owns NativeActivity/window | 0.5–1 day | Activity/process lifecycle and consistent signing |
| 2 | Native `LaunchRequest` adapter; profile/world/server resolution; engine stop/cancel | 1–2 days | Private Rust API today; single-winit-event-loop behavior |
| 3 | Map backend/present; explicitly reject MSAA and unsupported WGPU/MAILBOX claims | 0.5–1 day | Current API contract promises unavailable options |
| 4 | Native event sink for download/compile/core/first-frame/state/telemetry | 1–2 days | Renderer/install progress is currently internal |
| 5 | Reuse shell MSAL credentials through a secure native session-file handoff | 1–2 days | Do not put token in JS; Minecraft service app approval may block production |
| 6 | License packaging, release allowlist, debug/native smoke and RMX3853 validation | 1–2 days | Adreno/Vulkan crashes, app size; legacy shaderpack code excluded from render path |

Engineering estimate: **5–8 developer-days** to a first integrated APK,
excluding Microsoft/Mojang registration approval, full gameplay regression
testing and polish. The risk is moderate-to-high until `game_launch.rs` is
exposed behind a stable host seam and the Adreno 732 Vulkan path is exercised.

## RMX3853 verification checklist

Use the connected device only; no emulator result substitutes for it:

```sh
adb -s 192.168.1.216:33447 install -r <debug-apk>
adb -s 192.168.1.216:33447 shell am start -n <applicationId>/<launcher-activity>
adb -s 192.168.1.216:33447 logcat -d -s Horizon:* AndroidRuntime:E
adb -s 192.168.1.216:33447 shell dumpsys SurfaceFlinger
```

Then verify: actual wgpu backend logged as Vulkan (not only `getprop`),
first-frame and pause/resume, resource download hash checks, profile/world
create/reopen, abort/relaunch, back navigation to WebView, effective present
mode, frame pacing/FPS/temperature and crash-free Vulkan/GLES fallback.
**Do not test classic Iris/OptiFine ZIP shader packs as a product path** —
legacy `horizon-shaders`/`shader_packs.rs` code is DO-NOT-USE. A native
`.hshader` may be smoke-checked only as an upstream feature; the project
renderer is the raw-Vulkan (`ash`) layer, with wgpu kept as fallback.
