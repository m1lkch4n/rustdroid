# Horizon Android — provenance and architecture

> **Примечание интеграции (main):** спайк выполнялся на отдельном submodule `third_party/horizon-android`. В `main` база завендорена в `engine/` (ветка `engine/graphics`, `engine/FORK.md`); пути `third_party/horizon-android/...` в этом документе соответствуют `engine/...`, а скрипты `scripts/*` уже переключены на `engine/`. Команды и выводы сборки спайка приведены как исторический протокол.

Snapshot reviewed: 2026-12-21. Repository evidence below is from the checked-out
submodule, not from assumptions about other Android ports.

## Selected base and license review

| Item | Verified value |
|---|---|
| Repository / branch | [`GoyDevv/Horizon-Android`](https://github.com/GoyDevv/Horizon-Android), `android` |
| Pinned commit | [`5ad955a955f3c8ab63da3b7e0cbd26924f38e964`](https://github.com/GoyDevv/Horizon-Android/commit/5ad955a955f3c8ab63da3b7e0cbd26924f38e964), dated 2026-12-03 |
| Parent-repo path | `third_party/horizon-android` (Git submodule; no source patch) |
| Root license | MIT, copyright 2026 Ludovic Marie and Horizon contributors: `third_party/horizon-android/LICENSE:1-21` |
| Notices | `third_party/horizon-android/THIRD_PARTY_NOTICES.md`; preserved verbatim with upstream root `LICENSE` |
| Older snapshot (not added) | Tag `v1.0.1`, commit `f1a105d2745a866fe287a8159738c0a20421f772`, 2026-11-10, MIT. It is an earlier GoyDevv release, not a second submodule. [Tag/tree](https://github.com/GoyDevv/Horizon-Android/tree/v1.0.1). |

The cutoff commit `97dd36553a67cbd7af3038603464f7725b9efaa0` belongs to the
separate [`starling-client/starling`](https://github.com/starling-client/starling)
`starling` branch, not to GoyDevv's `android` history. GitHub reports the
Starling branch at `1541394ca139a7309c1532af067bee869622fb90` (2026-12-18).
At the cutoff, Starling's root `LICENSE` is MIT. Its current
`THIRD_PARTY_NOTICES.md` says later code is under PolyForm Shield 1.0.0 plus
Starling Additional Terms 1.0, and explicitly treats pre-`97dd365` material
separately. **No Starling/Shield code was copied or used here.**

Audits of the selected GoyDevv pin:

- `git grep` over tracked Rust, Java, Kotlin, C, header and WGSL sources found
  no `Starling`, `PolyForm Shield`, `97dd365` or `Additional Terms` marker.
- `docs/modpacks/atm10-mods.csv:429` and
  `tools/benchmark-deps/mods.lock.json:18` mention
  `LicenseRef-Polyform-Shield-1.0.0` as **third-party catalog/lock metadata for
  Sodium**, not bundled Sodium code. `CONTRIBUTING.md:57` warns against using
  PolyForm code. The Rust `game/shield.rs` is ordinary game shield mechanics,
  not PolyForm Shield.
- `python3 tools/check_public_tree.py` passed on the submodule. It rejects
  tracked Mojang game artifacts; it does not replace a legal review.
- The source keyword scan is a regression check, not proof of code genealogy.
  The current submodule has no `97dd365` object; the unrelated Starling cutoff
  was checked through GitHub metadata and its license files only.

The root project notices include the submodule's MIT provenance. Do not copy
`launcher/`, documentation screenshots, fonts, or other binaries into our
runtime by default. Upstream's notice also records non-MIT asset licenses,
including Monocraft and Pixelify Sans (SIL OFL 1.1); retain their notices if
any such asset is shipped. The upstream Gradle task currently stages
`Monocraft*.ttf` (`packaging/android/build.gradle:65-74`).

## Build and package shape

- The root Cargo workspace pins edition 2024 and patches `wgpu-hal`, `naga`
  and `winit` from `third_party/` (`Cargo.toml:1-81`). The Android crate is a
  `cdylib`, `horizon-android`, with the library source redirected to
  `crates/horizon-client/src/android_lib.rs`
  (`crates/horizon-android/Cargo.toml:1-10`). It uses wgpu 30.0.1 and winit
  0.30.13 (`:42-44`).
- `packaging/android/build.gradle:1,11-20` uses AGP 8.11.1, `compileSdk` /
  `targetSdk` 35, default `applicationId` `com.goydevv.horizon`, default
  `minSdk` 28, and ABI filtering. `packaging/android/AndroidManifest.xml:18-30`
  declares `HorizonActivity` plus a launcher alias.
- `HorizonActivity.java:4` extends `android.app.NativeActivity`. Before
  `super.onCreate`, `loadGame()` calls `System.loadLibrary("horizon_android")`
  (`:51-76`). Manifest metadata selects native callback `horizon_on_create`
  (`AndroidManifest.xml:18-25`); the Rust export is in
  `crates/horizon-client/src/android_lib.rs:5-18`.
- Rust enters at `android_main(AndroidApp)` in
  `crates/horizon-client/src/android_main.rs:200-201`. It obtains the
  app-private data path (`:213-218`), initializes Android/JNI services and
  copies optional packaged `engine-data.zip` into private storage
  (`:235-275`), then directly constructs `launcher::Launcher` and starts the
  winit event loop (`:276-280`).
- The APK build script stages one `libhorizon_android.so` and uses Gradle
  `jniLibs` / assets (`tools/android_build.py:183-229`,
  `packaging/android/build.gradle:54-63`). Release-candidate/public builds
  are distinct from `--profile dev`.

### UI coupling and game entry seam

The active Android installer/settings UI is **Rust-rendered**, not the desktop
GPUI launcher: `crates/horizon-client/src/android/launcher.rs:1-18,37-75`
owns a wgpu `Renderer`, GUI resources and a game handler; screens live in
`android/launcher_pages.rs`. The checked-in `packaging/android/compose/
HorizonComposeLauncher.kt` is not part of Gradle's `java.srcDirs = ['java']`
(`build.gradle:54-59`), and the build has no Kotlin/Compose plugin. The
desktop `launcher/` workspace is not an Android Activity.

The existing launch seam is promising but private:

> “The native host owns the window lifecycle; a future frontend supplies this request.”
> — `crates/horizon-client/src/android/game_launch.rs:45`

`LaunchRequest` carries absolute resource/profile paths, session-file path,
offline name, server, extra argv, `open_gl` and `gpu_batching`
(`game_launch.rs:4-15`). `start()` configures Android graphics and calls
`android_game()` (`:47-67`). The Android launcher builds this request itself
and then transfers the one native surface to the game
(`android/launcher.rs:669-701`). There is no exported stable SDK/JNI launch API
for an external Activity today.

On event-loop exit, `android_main.rs:225-234,286-290` deliberately calls
`std::process::exit(0)`: winit permits one Android event loop per process and
otherwise the next NativeActivity launch can fail. This matters when deciding
how the WebView host survives a game quit; see
[`INTEGRATION-PLAN.md`](INTEGRATION-PLAN.md).

## Resources, profiles and saves

- First-run game data is fetched on device by
  `crates/horizon-client/src/official_install.rs`. Its metadata catalog is
  `https://piston-meta.mojang.com/mc/game/version_manifest_v2.json`
  (`:19`); allowed HTTPS hosts are explicitly checked (`:108-126`).
  The installer downloads the pinned version manifest, client JAR, asset
  index and content-addressed objects from
  `https://resources.download.minecraft.net/<prefix>/<sha1>` and verifies
  SHA-1/size (`:326-405`). It extracts only resource paths, validates paths,
  prepares world tables and touch textures, then commits to
  `<app-private-home>/.local/horizon-client/26.3` (`:440-493`).
- Verified download cache is under Android `Context.getCacheDir()` and is
  separated from persistent app files (`official_install.rs:24-35`). The
  upstream guide estimates the first install at about 500 MiB including
  sounds (`docs/android.md:13-17`).
- The APK may carry `engine-data.zip`; `android_main.rs:235-275` copies it to
  the private app home. The host preparation tool downloads Mojang inputs into
  ignored `.local/android/minecraft` and derives tables
  (`tools/android_prepare.py:1-7,55-103,134-155`). `--public` filters APK
  tables through an explicit allowlist (`tools/android_build.py:49-68,70-93`);
  the ordinary developer build does not use that same filter. Do not put
  prepared Mojang assets/JARs in this repository or APK.
- `android-launcher.json` stores the Android launcher profile/settings;
  numeric profiles resolve to `<home>/profiles/profile-N`, with profile 0 at
  the home root (`crates/horizon-client/src/android/catalog.rs:55-108,193-262`).
  Game options and renderer settings are saved per profile in `options.txt`
  (`:294-359`); saves live under the game directory. `docs/android.md:19-20`
  confirms profiles keep separate saves/settings and app data is private.

## Accounts and session hand-off

The Android launcher has a Rust account panel, but it does **not** use MSAL:
`launcher/src/account.rs:1-13,25-33` describes a direct Microsoft OAuth
device-code flow, followed by Xbox Live, XSTS, Minecraft ownership and profile
calls (`:433-557`). The Android UI starts that flow in `android/login.rs:132-159`
and opens the verification URL (`:245-257`). This differs from our
`API-CONTRACT.md`'s MSAL auth-code + PKCE design.

The engine stores account secrets encrypted with Android Keystore AES/GCM in
app-private files (`crates/horizon-client/src/android/secure_store.rs:1-30`).
For launch, `account::write_session_file()` writes a fresh mode-0600 file with
identity and Minecraft access token, and documents that the game deletes it
when read (`launcher/src/account.rs:1691-1733`). This file must stay native,
short-lived and inaccessible to WebView JavaScript. Prefer our shell's secure
MSAL credential store and generate this narrow game-session hand-off only
inside native code; do not duplicate tokens in JS, logcat or Intent strings.

## Renderer and actual options

- The renderer is wgpu. Android's product choices are
  **Vulkan / GPU batching**, **Vulkan / compatibility** and experimental
  **OpenGL ES** (`crates/horizon-client/src/android/catalog.rs:36-53`).
  These are not `VULKAN` versus `WGPU`: wgpu is the abstraction, while the
  adapter backend is Vulkan or GLES. The renderer's generic `GraphicsApi`
  enum is Auto/Vulkan/DX12/OpenGL (`crates/horizon-client-render/src/
  graphics.rs:125-180`); DX12 is not an Android option.
- `PresentMode` includes Auto/FIFO/Mailbox/Immediate. Android explicitly
  avoids Mailbox due to driver stalls/ANRs and selects FIFO when VSync is on;
  with VSync off it prefers Immediate (`crates/horizon-client-input/src/
  window.rs:108-167`). A contract request for MAILBOX is therefore not
  honored on Android. Default settings use Auto
  (`crates/horizon-client-render/src/graphics.rs:423-457`).
- No user-facing MSAA setting or 2X/4X selection exists. Renderer pipeline
  descriptors in `crates/horizon-client-render/src/gfx.rs` set
  `sample_count: 1` (for example `:2867,2900,2934,2954,3045,3075`).
  `game_launch::LaunchRequest` has no present-mode or MSAA field.
- Renderer telemetry records GPU name, vendor, device kind, driver and wgpu
  backend (`crates/horizon-client-render/src/telemetry.rs:28-42,77-79`;
  adapter data is set in `gfx.rs:1745`). Performance telemetry stores frame
  and tick timing summaries (`telemetry.rs:226-286`) and requires consent
  for upload (`docs/telemetry.md:1-24`). This is not currently a live
  WebView event API; FPS and backend need an explicit native event sink.
- The game can send an anonymous “I'm playing” ping once a minute when its
  heartbeat starts (`crates/horizon-client/src/heartbeat.rs:1-6,21-38`;
  `docs/telemetry.md:69-83`). The smoke APK test stops at the launcher and
  does not start this heartbeat. The final product should explicitly decide
  whether to keep it; it is separate from opt-in performance telemetry.

## Shader support in this pin — project decision

**Project renderer decision (overrides upstream shader systems):** our new
render path is a separate raw-Vulkan (`ash`) layer (see
`docs/GRAPHICS-ARCHITECTURE.md` §3, `docs/graphics/M0-AUDIT.md` §4); the base
engine's wgpu path stays as fallback. Upstream shader-pack systems below are
inventory only, not the product render path.

1. Horizon-native `.hshader` packs use WGSL and `horizon-shaders.toml`.
   The manifest parser in `crates/horizon-shader-api/src/manifest.rs:601-625`
   accepts API 0.1 and 0.2. The format is experimental. `docs/shaders.md:10-17`
   labels API 0.1 experimental; `docs/api/shaders.md:3` is stale (“Horizon has
   no shader packs today”), so implementation code is the authority for this
   pin. This API changes surface appearance only; it does not provide the
   G-buffer/subpass/compute control our Vulkan renderer needs.
2. **DO-NOT-USE — classic Iris/OptiFine-format packs.** Upstream code exists
   (`crates/horizon-shaders/`, `crates/horizon-optifine/`,
   `crates/horizon-client-render/src/gfx/pack_*.rs`,
   `crates/horizon-client/src/game/shader_packs.rs`), but project decision
   (`docs/GRAPHICS-ARCHITECTURE.md` §3.4, `engine/FORK.md` in `engine/graphics`)
   forbids developing, copying, or routing rendering through it. Do not ship
   classic ZIP shader-pack support or test packs as a product feature.

## Device evidence so far

Connected using `adb -s 192.168.1.216:33447`:

- `getprop ro.product.model` → `RMX3853`
- `getprop ro.build.version.release` / `.sdk` → `16` / `36`
- `getprop ro.product.cpu.abi` → `arm64-v8a`
- `wm size` / `wm density` → `1264x2780` / `560`
- `getprop ro.hardware.vulkan` → `adreno`; `dumpsys SurfaceFlinger` reports
  Qualcomm Adreno 732 and OpenGL ES 3.2 driver
  `V@0762.41 (GIT@f6b5df5188, I29aebc4401, 1758283784)`.

The system driver property is not proof that wgpu can create a Vulkan device.
That requires the on-device NativeActivity smoke run in `BUILD.md`.
