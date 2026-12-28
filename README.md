<div align="center">

<img src="docs/media/readme/logo.svg" alt="RUSTDROID logo" width="72">

# RUSTDROID

**Android launcher for Horizon — Minecraft Java 26.3 on a Rust engine**

[**Landing page →**](https://m1lkch4n.github.io/rustdroid-site/) · [Source](https://github.com/m1lkch4n/rustdroid)

A landscape, borderless **No-Box HUD** Android launcher for **Horizon**:
**Minecraft Java on Rust** (Java Edition 26.3). The launcher scene is WebGL2/GLSL
inside the WebView; the in-game **RUSTDROID // MENU** is WGSL rendered through
**wgpu**; and a separate **raw-Vulkan** R&D crate sits beside the wgpu renderer.
An Android launcher for Horizon built around a live 2.5D scene instead of cards.

![Android 10+ · arm64-v8a](https://img.shields.io/badge/Android-10%2B%20%C2%B7%20arm64--v8a-3DDC84?style=flat-square&logo=android&logoColor=white)
![Rust engine](https://img.shields.io/badge/engine-Rust-DEA584?style=flat-square&logo=rust&logoColor=white)
![Vulkan](https://img.shields.io/badge/graphics-Vulkan-AC162C?style=flat-square&logo=vulkan&logoColor=white)
![React 19 · Vite 8](https://img.shields.io/badge/HUD-React%2019%20%C2%B7%20Vite%208-61DAFB?style=flat-square&logo=react&logoColor=white)
![Status: v1.0 release candidate](https://img.shields.io/badge/status-v1.0%20release%20candidate-FF5B1F?style=flat-square)

<img src="docs/media/readme/hero.gif" alt="RUSTDROID launcher HUD cycling through PLAY, INSTANCES, SERVERS and ENGINE" width="860">

<sub>Actual prototype recording: PLAY → INSTANCES → SERVERS → ENGINE, with scene motion and section wipes.</sub>

</div>

---

## Why RUSTDROID

- **No-Box HUD over a living 2.5D scene.** The launcher is a React 19 + Vite 8
  + GSAP interface floating over a custom WebGL2 canvas (two draw calls, no
  Three.js). A grass block and a Rust gear react to the active section, launch
  stages and engine settings; kinetic type, hairline engineering marks and 45°
  cuts replace cards, glass panels and rounded corners. A static fallback and a
  `prefers-reduced-motion` path are built in.
- **Tuned for landscape and thumbs.** Large 48 px+ targets, a persistent rail,
  a single launch action under the right thumb, and a visible boot sequence
  (shader compile → asset load → engine start → first frame → handoff) with
  abort and relaunch. The UI renders at an effective DPR cap for mobile GPUs.
- **High-refresh and uncapped frame pacing.** The Android shell asks for a
  120 Hz display mode and passes an uncapped/120 FPS ceiling in launch options,
  while ENGINE exposes present mode, backend, batching and MSAA controls.
- **INSTANCES, SERVERS and MINETHREADS live in the launcher.** INSTANCES
  manages isolated builds (`QUICK` / `MAX PERFORMANCE`) with Horizon content
  mods (`.hmod` into `horizon-mods/` + `horizon-mods.txt` switches) and
  resource packs (`.zip` with validated `pack.mcmeta`, `options.txt:resourcePacks`).
  Mods and resource packs can be added from device storage through SAF or
  searched and installed from the Horizon registry (`index.json`) and Modrinth;
  downloads are host-allowlisted, size-checked and SHA-256/SHA-512 verified.
  Native Horizon mods are listed honestly as `NATIVE // NEEDS COMPILE SERVICE`
  because compiling `horizon-mixins` requires a desktop/build service. SERVERS is a
  compact one-screen surface: the MINETHREADS entry plus WORLDS (singleplayer
  saves scanned on device and joined-server history), backed by the Android
  `instances.*` / `servers.*` / `worlds.*` bridge. MINETHREADS is a portrait
  short-video feed for servers: swipe between cards, play Telegram/YouTube/
  TikTok media in place, like, comment, share, report and JOIN; liked items
  collect in a local Liked catalog. It is
  backed by the versioned `trends.*` API; the public client only talks to a
  configured HTTPS endpoint and never stores raw IP addresses.
- **The same language inside the game.** The engine ships an in-game overlay,
  **RUSTDROID // MENU**, with its own 2.5D WGSL scene and Rust gear backdrop:
  Controls (including Custom Buttons), Video and Exit, plus RUSTDROID touch
  controls. No Starling UI is used; the menu was rebuilt for this fork.
- **Raw-Vulkan R&D in the open.** `engine/crates/horizon-vulkan-layer` already
  contains a working M2b `ANativeWindow` swapchain path (compute 3D DDA scene
  presented through raw Vulkan) and the in-game M3 post chain (AgX tone
  mapping, bloom, auto-exposure and AO, adapted from MIT Granite and
  Apache-2.0 Filament shaders). M3 post, SSR reflections and AO are the
  defaults on Android and marked **experimental**: the first launch requires
  acknowledging an `EXPERIMENTAL SHADERS` HUD notice, and all three can be
  switched off in ENGINE → RENDER SETTINGS (persisted in `horizon.engine` and
  written to per-instance `horizon-graphics.txt` before launch).

## Screens

| PLAY | INSTANCES |
| :---: | :---: |
| ![PLAY screen: RUSTDROID title, launch configuration and 2.5D scene](docs/media/readme/play.png) | ![INSTANCES screen: isolated mod builds list](docs/media/readme/instances.png) |
| **SERVERS** | **ENGINE / GPU** |
| ![SERVERS screen: MINETHREADS entry and WORLDS list](docs/media/readme/servers.png) | ![ENGINE / GPU screen: RENDER SETTINGS, INTERFACE and OTHER categories](docs/media/readme/engine.png) |

| **MINETHREADS** | **MINETHREADS / TELEGRAM** |
| ![MINETHREADS feed: portrait short-video cards with HUD controls](docs/media/readme/minethreads.png) | ![MINETHREADS Telegram video card](docs/media/readme/minethreads-telegram.png) |

<sub>Captured from the `prototype/` build in a desktop browser at 1280×720.
Visible demo telemetry is marked as demo in the UI; mobile layouts are
verified separately at 390×844. MINETHREADS is a portrait Activity and the
screenshots above are the actual HUD.</sub>

## How it works

```text
┌─ WebView HUD ────────────────────────────────────────────────────────────┐
│ prototype/   React 19 · Vite 8 · GSAP · WebGL2 2.5D scene                │
│ PLAY · INSTANCES · SERVERS · ENGINE (landscape) + MINETHREADS (portrait)  │
└──────────────────────────────┬───────────────────────────────────────────┘
                               │  window.HorizonNative v2
                               │  async JSON calls + horizon:* events
┌──────────────────────────────▼───────────────────────────────────────────┐
│ android/   Kotlin shell (MainActivity + WebView)                         │
│ WebViewAssetLoader · bridge v1/v2 · settings/wallpaper · trends backend   │
│ MINETHREADS Activity · haptics · perf/thermal policy · deep links         │
│ auth: MSAL scaffold / offline dev profile · launch request validation    │
└──────────────────────────────┬───────────────────────────────────────────┘
                               │  internal launch request / HOST-IPC
┌──────────────────────────────▼───────────────────────────────────────────┐
│ :engine process — NativeActivity (libhorizon_android.so)                 │
│ engine/   MIT fork of Horizon-Android (Rust, wgpu)                       │
│ game loop · touch controls · RUSTDROID // MENU (2.5D WGSL)               │
│ horizon-vulkan-layer: M2b swapchain · M3/SSR/AO experimental, default ON       │
└──────────────────────────────────────────────────────────────────────────┘
```

- The **WebView HUD** is the exported Android Activity. It talks to Kotlin only
  through the versioned `window.HorizonNative` contract
  ([`API-CONTRACT.md`](API-CONTRACT.md)); in a plain browser the same UI runs
  against a mock bridge that returns empty catalogs and an offline profile.
- The **Kotlin shell** serves the built UI from a trusted local asset origin,
  validates bridge calls, stores non-sensitive settings, and starts the game in
  a private `:engine` process. The game runs as a `NativeActivity` so its
  event-loop exit cannot take down the launcher process.
- The **engine** is the vendored MIT fork of
  `GoyDevv/Horizon-Android` (see [`engine/FORK.md`](engine/FORK.md) and
  [`docs/engine/ARCHITECTURE.md`](docs/engine/ARCHITECTURE.md)). Game resources
  are fetched on device from official endpoints with hash verification; no
  Mojang files ship in the repository or APK.
- **Graphics work** lives in separate raw-Vulkan crates and is documented in
  [`docs/graphics/M2B-SWAPCHAIN.md`](docs/graphics/M2B-SWAPCHAIN.md),
  [`docs/graphics/M2C-INTEGRATION.md`](docs/graphics/M2C-INTEGRATION.md) and
  [`docs/graphics/M3-IN-GAME.md`](docs/graphics/M3-IN-GAME.md).

## Status and roadmap

**v1.0.0 is released.** A signed release APK (`android` arm64, Android 10+)
and `SHA256SUMS.txt` are published on
[GitHub Releases](https://github.com/m1lkch4n/rustdroid/releases/tag/v1.0.0),
with the landing page at <https://m1lkch4n.github.io/rustdroid-site/>. The
repository is developed in integration branches and verified in stages.

**Working in the current integration**

- WebView HUD: PLAY, INSTANCES list/editor, SERVERS one-screen surface (MINETHREADS + WORLDS),
  ENGINE catalog (`RENDER SETTINGS` with experimental shader toggles for M3
  post-processing/SSR/AO, `INTERFACE` with appearance profiles, `OTHER`),
  mandatory first-run experimental shaders acknowledgement, reduced-motion
  and WebGL fallbacks, credits dialog.
- MINETHREADS: portrait feed with swipe/scroll snap, one active player,
  virtualized DOM window, double-tap like, progress/scrubbing for native
  Telegram video, server comments, NOT INTERESTED / RESET, search history +
  recent results, filters (genre, version, online, language, region, free tag,
  whitelist), preset collections (New, With friends, Vanilla without
  donations), fuzzy search with keyboard-layout/typo/RU-EN synonym handling,
  offline snapshot, 180 MB LRU poster/Telegram-media cache, Wi-Fi-only
  next-video prefetch, haptics and `rustdroid://server/<slug>` deep links (plus
  the static [`/s/?id=<slug>`](https://m1lkch4n.github.io/rustdroid-site/s/)
  fallback page). The API exposes `/v1/trending`, `/v1/events`, `/v1/nonce`,
  `/v1/profile`, `/v1/profile/delete`, `/v1/not-interested`,
  `/v1/admin/dashboard` and server comments; YouTube/TikTok use official embeds
  only, Telegram uses public-channel media. Level 18+ content is outside v1.0.
- Android shell: Kotlin `MainActivity` + WebView, bridge v1/v2 with argument
  limits and timeouts, offline development profile, validated launch request,
  `:engine` NativeActivity lifecycle and state reporting.
- Engine fork: game launch with the offline profile; RUSTDROID touch controls;
  in-game `RUSTDROID // MENU` with 2.5D WGSL scene, Controls/Video/Exit and
  custom buttons; 120 Hz display request and uncapped frame pacing.
- Raw-Vulkan layer: M2b swapchain frame (compute DDA → fragment pass → present)
  linked into `libhorizon_android.so`, enabled only with `HORIZON_RAW_VULKAN`.

**Verified on device (v1.0.0)**

- Instances: one-tap create/select/build profiles; content mods `.hmod`
  (`horizon-mod.toml`, id/version checked) in `horizon-mods/` with
  `horizon-mods.txt` toggles; resource packs `.zip` with valid `pack.mcmeta`;
  registry search (Horizon + Modrinth resource packs) with hash-checked
  installs; native mods shown but not installable without a compile service;
  WORLDS scans singleplayer saves and server history. Shader toggles are enforced via
  `horizon-graphics.txt` before launch; the mandatory experimental-shaders
  notice is shown on first run and on a clean app data reset.
- In-game M3 post (AgX/bloom/exposure/AO + SSR) default, switchable OFF in
  the launcher; host benchmark post
  only −48%, with SSR/AO −34%; device measurement ≈93 FPS in-world at 120 Hz
  profile. `RUSTDROID // SETTINGS` is the first row in vanilla Video Settings
  and opens the in-game RUSTDROID menu; `RESUME`/Back returns to Video Settings.
  GPU/thermal-aware MINETHREADS performance policy. Shaders are marked
  experimental: a mandatory first-run notice must be acknowledged, and
  `ENGINE → RENDER SETTINGS` offers toggles for post-processing (M3), SSR and
  AO that are written to `horizon-graphics.txt` before launch.
- MINETHREADS server comments, refresh-triggered content resolution,
  recommendations with seen/TTL/exploration, and a local media cache for
  Telegram posters/videos.

**In progress**

- Optional background video resolver on the production host (the API serves
  the curated catalog and social sources; refresh re-ranks the pool).
- YouTube Data API key for higher-quota background discovery (browser fallback
  is implemented for local tooling).
- Real Microsoft sign-in. MSAL and the Xbox→Minecraft token chain are
  implemented behind configuration, but no client ID or signing hash are
  committed; with the placeholder the app uses the offline dev profile and
  never simulates a successful login
  ([`docs/android/AUTH-SETUP.md`](docs/android/AUTH-SETUP.md)).
- Device/soak validation and remaining polish; see
  [`docs/engine/BUILD.md`](docs/engine/BUILD.md) and
  [`docs/android/TOOLCHAIN.md`](docs/android/TOOLCHAIN.md).

**Service caveats (v1.0.0)**

- The public HTTPS endpoint (`https://cachyos-ssd.tailfbc331.ts.net`) is a
  Tailscale Funnel served by a home PC that forwards to the MINETHREADS host
  on a private LAN. The MINETHREADS server code, data and secrets live in a
  separate private repository and are not part of this public source snapshot.
  If that PC or Tailscale is offline, the API and remote video resolution are
  unavailable; the launcher and cached/offline MINETHREADS snapshot still work.
- `rustdroid://` deep links and MINETHREADS are gated by the experimental
  shaders acknowledgement; clearing app data resets both the notice and the
  native gate.

## Build and run

### Prototype HUD (browser)

```bash
cd prototype
npm install
npm run dev        # http://127.0.0.1:5173 (browser mock bridge)
npm run build      # dist/ — input for the Android WebView shell
npm run test:unit  # node:test unit tests for UI models
```

### Engine and Android shell

The toolchain versions and their verification steps are recorded in
[`docs/android/TOOLCHAIN.md`](docs/android/TOOLCHAIN.md) and
[`docs/engine/BUILD.md`](docs/engine/BUILD.md). In short:

```bash
./scripts/check-engine-base.sh       # verify pinned MIT fork provenance
./scripts/build-engine-native.sh     # build + stage stripped arm64 engine .so and public tables
./scripts/build-engine-smoke-apk.sh  # smoke-only debug APK (not playable, no game data)

cd android
./gradlew --offline testDebugUnitTest verifyProfileFixtures
./gradlew --offline assembleDebug    # requires staged native library + public tables
```

MINETHREADS talks to `HORIZON_TRENDS_API` (default `http://127.0.0.1:8790`
for `adb reverse`). For the public HTTPS endpoint, put this in the ignored
`android/local.properties` (or pass `-PHORIZON_TRENDS_API=...`):

```properties
HORIZON_TRENDS_API=https://cachyos-ssd.tailfbc331.ts.net
HORIZON_AUTH_MODE=offline
```

`assembleDebug` expects the staged engine library, generated public engine
tables and notices under the ignored `engine/.local/` tree; it does not package
Mojang assets. Full steps, including the optional on-device resource bootstrap
and APK inspection commands, are in [`docs/engine/BUILD.md`](docs/engine/BUILD.md).

## Project layout

```text
android/              Kotlin Android shell: WebView host, bridge, launch manager, auth, wallpaper
engine/               Vendored MIT fork of Horizon-Android + raw-Vulkan crates (FORK.md, docs)
prototype/            React/Vite No-Box HUD prototype, 2.5D WebGL2 scene, UI models and tests
docs/                 Architecture, build/toolchain notes, graphics milestones, licensing, plans
docs/media/readme/    README screenshots and hero recording
shaders/              Our M3 WGSL->compute shader sources (MIT headers)
scripts/              Engine provenance/build/staging and device smoke helpers
API-CONTRACT.md       window.HorizonNative v2 contract and limits
THIRD_PARTY_NOTICES.md  Registry of borrowed code, assets and licenses
```

Useful documents: [`docs/engine/ARCHITECTURE.md`](docs/engine/ARCHITECTURE.md),
[`docs/engine/HOST-IPC.md`](docs/engine/HOST-IPC.md),
[`docs/graphics/M2C-INTEGRATION.md`](docs/graphics/M2C-INTEGRATION.md),
[`docs/graphics/M3-IN-GAME.md`](docs/graphics/M3-IN-GAME.md),
[`CREDITS.md`](CREDITS.md) and [`prototype/CREDITS.md`](prototype/CREDITS.md).

## Licensing and credits

RUSTDROID is a fork of the Horizon launcher. **What we wrote ourselves and
what we borrowed is spelled out in [`CREDITS.md`](CREDITS.md)** — with source
revisions, licenses and modification notes.

| Component | Source | License |
| --- | --- | --- |
| Original RUSTDROID code & design (HUD, in-game menu, touch controls, Android shell, Vulkan R&D, v19 post) | this project | MIT |
| Engine base (`engine/`) | `GoyDevv/Horizon-Android` @ `5ad955a` (fork, modified) | MIT |
| In-game menu widgets (mechanics only) | `starling-client/starling` @ `97dd365` (MIT revision) | MIT |
| Launcher HUD (`prototype/`) | React 19, Vite 8 (MIT); GSAP 3.15 (GreenSock standard "no charge" license) | MIT / GSAP standard |
| Rust logo / gear | `rust-lang/rust-artwork` (modified into rotating cog + static R) | CC-BY 4.0 |
| Grass block textures | Pixel Perfection Community Edition by XSSheep and contributors (modified atlas) | CC-BY-SA 4.0 |
| Touch icons | Material Symbols Rounded Filled (Google), Lucide 1.94.0 | Apache-2.0 / ISC |
| Fonts | Space Grotesk, JetBrains Mono (HUD); Monocraft, Pixelify Sans, Geist, Bricolage Grotesque (engine) | SIL OFL 1.1 |
| Granite shaders | `Themaister/Granite` @ `ba8b472` (M3 reference; our adaptations in `m3_*.comp`) | MIT (ffx-sssr: AMD MIT) |
| Filament AgX / exposure | `google/filament` @ `3cd45c52` (M3 tone-mapping reference) | Apache-2.0 |
| `ash` | Vulkan bindings used by the raw-Vulkan layer | MIT OR Apache-2.0 |

Full texts and modification notes: [`CREDITS.md`](CREDITS.md),
[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md),
[`prototype/CREDITS.md`](prototype/CREDITS.md) and
[`engine/THIRD_PARTY_NOTICES.md`](engine/THIRD_PARTY_NOTICES.md).

Rust and the Rust logo are trademarks of the Rust Foundation; this project is
not affiliated with or endorsed by it. Minecraft is a trademark of Mojang
Synergies AB. The project contains no official Minecraft assets.

## Security

- **No secrets in the repository.** OAuth client secrets are not used at all:
  Android is a public client. Local signing keys, `android/local.properties`,
  `.env*`, SDK/NDK paths and build outputs are git-ignored. Entra client IDs and
  redirect signature hashes are supplied locally, never committed.
- **Tokens stay native-side.** Microsoft/Minecraft access tokens are kept out of
  the WebView; the profile passed to JavaScript contains only id, name, skin/cape
  URL and variant. Tokens are stored in an app-private store encrypted with an
  Android Keystore AES-GCM key.
- **Narrow bridge.** `window.HorizonNative` exposes a fixed method allowlist,
  validates argument sizes before parsing, enforces per-method timeouts, rejects
  sensitive storage keys, and is injected into a WebView that serves local
  assets from a trusted origin. Game Activity has no JavaScript interface.
- **No bundled game data.** Game resources are downloaded on device from
  official Mojang endpoints with size/hash checks into app-private storage.
  First launch on a clean install downloads and prepares ~400 MB from Mojang
  (the engine shows LOADING ASSETS progress in logs; this can take a few
  minutes on a phone network), then later launches reuse the verified cache.
  A release APK carries only a placeholder loopback descriptor, so if no
  local bundle server is reachable the engine automatically falls back to
  the official Mojang HTTPS installer.
- **MINETHREADS privacy.** The server stores a random pseudonymous `clientId`
  and hashes IP addresses with a daily rotating salt (`sha256(ip + daily_salt)`)
  for anti-abuse rate limits; raw IPs are never stored. Telemetry (including
  search queries, watch milestones and player errors) is kept for up to 90
  days and used only for server-side recommendations and aggregate statistics.
  One-time nonces plus per-client/IP-hash limits and strike-based weight
  reduction guard likes, comments and joins. `DELETE MY DATA` in Server INFO
  removes the client's server-side rows and rotates the local `clientId`.
  YouTube and TikTok content play through their official embeds; no third-party
  video is downloaded or re-uploaded. See the
  [Privacy](https://m1lkch4n.github.io/rustdroid-site/privacy.html) and
  [Terms](https://m1lkch4n.github.io/rustdroid-site/terms.html) pages.

## Disclaimer

Not an official Minecraft product. Not approved by or associated with Mojang or Microsoft.
