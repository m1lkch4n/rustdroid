# Credits — what is ours and what we borrowed

RUSTDROID is an open-source fork. We want the provenance to be explicit: every
asset and every piece of code that was not written for RUSTDROID is listed
below with its source revision, license and the changes we made. Full license
texts and notices live in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md),
[`engine/THIRD_PARTY_NOTICES.md`](engine/THIRD_PARTY_NOTICES.md),
[`prototype/CREDITS.md`](prototype/CREDITS.md) and next to the files themselves.

If you think something is missing or misattributed, please open an issue.

## Original RUSTDROID work

Written for this project and licensed under the MIT license (see [`LICENSE`](LICENSE)),
unless a file says otherwise:

- **RUSTDROID brand and No-Box HUD** — name, isometric box mark, dark graphite
  design tokens, launch HUD with kinetic typography, hairline/45° geometry and
  the 2.5D WebGL scene in the React prototype (`prototype/`).
- **Launcher screens** — PLAY, INSTANCES (builds, mods/packs, QUICK / MAX
  PERFORMANCE), SERVERS (DISCOVER / SEARCH / SAVED / LAN surfaces), ENGINE
  settings catalog, themes, density, appearance and wallpapers.
- **In-game `RUSTDROID // MENU`** — WGSL 2.5D scene, RUSTDROID buttons and
  press/release springs, TOUCH CONTROLS / Custom Buttons editor (key mapping,
  labels, always-visible, icon picker) and placement editor.
- **Touch controls** — layout, swipe scrolling, custom button logic and the
  pixel icon pipeline (rasterise → 24×24 alpha grid → clean → 96×96 nearest).
  The source glyphs are third-party (see below); the pixel-art treatment and
  the INVENTORY box mark are ours.
- **Android shell and bridge** (`android/`, `API-CONTRACT.md`) — `window.HorizonNative`
  v2 contract, Kotlin activity/overlay, launch lifecycle ownership, high-refresh
  rate handling, settings validation, error/boot-stage mapping, relocation of
  engine assets, offline profile flow and auth scaffolding.
- **Raw-Vulkan R&D layer** (`engine/crates/horizon-vulkan-probe`,
  `engine/crates/horizon-vulkan-layer`, `shaders/`) — M1/M1b/M2/M2b/M2c/M3
  prototypes: offscreen DDA test scene, swapchain integration, Hi-Z SSR trace,
  voxel reflection fallback, bloom/luminance/tonemap passes. Shaders adapted
  from Granite/Filament are marked below; the rest is our own code.
- **In-game post-processing (v19)** — `m3_post.wgsl`, `m3_post_luminance.wgsl`,
  `gfx/m3_post.rs`: WGSL port of AgX, bloom, auto-exposure, vignette and grain
  for the wgpu game renderer, plus the sampleable frame-target fix for mobile
  swapchains.
- **Documentation, README and landing page** — architecture notes, hardware
  reports and showcase media, unless a section says otherwise.

## Borrowed code, assets and fonts

| What | Source | License | What was taken / changed |
|---|---|---|---|
| Engine base (`engine/`) | [`GoyDevv/Horizon-Android`](https://github.com/GoyDevv/Horizon-Android) @ `5ad955a` (branch `android`, 2026-12-03) | MIT, © 2026 Ludovic Marie and the Horizon contributors | Vendored fork. Upstream code largely unmodified; added our Vulkan crates and renderer work; removed `docs/media` and the proprietary GoogleSans fonts. Legacy Iris/OptiFine shader-pack code is kept only because the workspace links it and is marked DO-NOT-USE in [`engine/FORK.md`](engine/FORK.md) — our renderer does not use it. |
| Starling widgets | [`starling-client/starling`](https://github.com/starling-client/starling) @ `97dd365` (last MIT revision) | MIT, © 2026 Ludovic Marie and the Horizon contributors | Only the mechanics and vocabulary of switches/sliders/boxes for `ingame_menu.rs`; controls were rewritten as RUSTDROID controls. **No code after `97dd365` (PolyForm Shield / Additional Terms) is used.** |
| Granite shaders | [`Themaister/Granite`](https://github.com/Themaister/Granite) @ `ba8b472` | MIT, © 2017–2026 Hans-Kristian Arntzen; ffx-sssr portions © AMD (MIT) | `third_party/granite/` vendored unmodified (`ffx-sssr/*`, bloom, luminance, tonemap). Our adaptations live in `horizon-vulkan-layer/shaders/m3_*.comp` with header references and change notes. |
| Filament AgX / exposure | [`google/filament`](https://github.com/google/filament) @ `3cd45c52` | Apache-2.0, © 2025 The Android Open Source Project | `third_party/filament/` vendored verbatim as reference (`ToneMapper.cpp`, `Exposure.cpp`, `post_process_main.fs`). AgX curve and exposure were ported into our `m3_tonemap.comp` and `m3_post.wgsl`. |
| Touch-control icons | Material Symbols Rounded Filled (Google, `fonts.gstatic.com`); [`lucide-icons/lucide`](https://github.com/lucide-icons/lucide) 1.94.0 | Apache-2.0; ISC | Glyphs rasterised to monochrome 24×24 alpha masks, cleaned and nearest-scaled to 96×96 PNG; tinted by the engine. Source list is in `assets/icons/manifest.json`. |
| Rust logo artwork | [`rust-lang/rust-artwork`](https://github.com/rust-lang/rust-artwork) (`rust-logo.svg`, `rust-logo-gear-only.svg`) | CC-BY 4.0, The Rust Project Contributors / Mozilla | Rendered to 512×512 white alpha masks, split into gear rim and R layers, tinted and animated in the in-game menu. Rust and the Rust logo are trademarks of the Rust Foundation; use is non-commercial and not endorsed by them. |
| Grass block textures | [`Athemis/PixelPerfectionCE`](https://github.com/Athemis/PixelPerfectionCE) by XSSheep and contributors | CC-BY-SA 4.0 | Recoloured into the Horizon moss palette and packed into the prototype's 2.5D scene atlas. Derived textures remain CC-BY-SA 4.0. |
| HUD fonts | Space Grotesk, JetBrains Mono via `@fontsource-variable` | SIL OFL 1.1 | Bundled locally with the app and landing page. |
| Engine fonts | Monocraft, Pixelify Sans, Geist, Bricolage Grotesque (inside upstream `engine/`) | SIL OFL 1.1 | Kept from the fork with their OFL files. GoogleSans was removed. |
| Runtime libraries | React 19, React DOM, Vite 8, `@vitejs/plugin-react`, `@gsap/react`, GSAP 3.15.1 | MIT (React, Vite); GSAP standard "no charge" license | Used in the launcher HUD prototype. GSAP is free under its standard license but is not an OSI license; it is not part of the Rust engine. |
| Engine third-party code | wgpu-hal / naga (MIT OR Apache-2.0), winit (Apache-2.0), ash 0.38.0 (MIT OR Apache-2.0), Pixelarticons (MIT), AMD FidelityFX SDK 1.1.4 optical-flow/interpolation ports (MIT), bundled Android mods (MIT; SmartF3 © d3grando), Quilt logo (CC0) | see left | All kept inside `engine/` from the upstream fork or added by us; copyright headers, `LICENSE` files and `PROVENANCE.json` records are preserved. Full list in [`engine/THIRD_PARTY_NOTICES.md`](engine/THIRD_PARTY_NOTICES.md). |

## Reference-only research (no code shipped)

We read public papers and repositories for ideas, but did not copy code from
them: AMD FidelityFX SDK 2.x (binary-only), NVIDIA RTXDI/NRD, LearnOpenGL (NC),
sobotka/AgX (no license), Iris/OptiFine shader packs, Starling after `97dd365`
(PolyForm), Rayan-XOO (conflicting MIT/LGPL), MocLG (LGPL-3.0),
PojavLauncher/Amethyst (LGPL/GPL). Our shaders and algorithms in the
RUSTDROID layer are written from scratch or ported from the MIT/Apache sources
listed above.

## Minecraft / Mojang

RUSTDROID is an unofficial project. It is not affiliated with, approved by or
associated with Mojang or Microsoft. Minecraft is a trademark of Mojang Synergies
AB. No Minecraft/Mojang game files, assets, sounds or textures are stored in
this repository or bundled in our APK; the engine downloads them from official
endpoints with size/hash checks into app-private storage, as required by the
user's own game account.
