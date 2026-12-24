# Third-party notices

## wgpu-hal

`third_party/wgpu-hal` is [wgpu-hal](https://github.com/gfx-rs/wgpu) 30.0.1 by the gfx-rs
developers, with upstream fixes applied
([gfx-rs/wgpu#10124](https://github.com/gfx-rs/wgpu/pull/10124),
[gfx-rs/wgpu#10714](https://github.com/gfx-rs/wgpu/pull/10714)). It is licensed under MIT or
Apache-2.0; both licenses are in that folder (`LICENSE.MIT`, `LICENSE.APACHE`).

## naga

`third_party/naga` is [naga](https://github.com/gfx-rs/wgpu) 30.0.1 by the gfx-rs developers, with
fixes to its GLSL frontend that shader packs need, each applied in the commit that needed it. It is licensed under MIT or Apache-2.0; both licenses
are in that folder (`LICENSE.MIT`, `LICENSE.APACHE`).

## Monocraft

`crates/horizon-theme/fonts/Monocraft*.ttf` is [Monocraft](https://github.com/IdreesInc/Monocraft)
v4.2.1 by Idrees Hassan, licensed under the SIL Open Font License 1.1
(`crates/horizon-theme/fonts/OFL-Monocraft.txt`).

## Pixelify Sans

`crates/horizon-theme/fonts/PixelifySans-*.ttf` is [Pixelify Sans](https://github.com/eifetx/Pixelify-Sans)
by The Pixelify Sans Project Authors, licensed under the SIL Open Font License 1.1
(`crates/horizon-theme/fonts/OFL-PixelifySans.txt`).

## ash (Horizon Launcher graphics layer, added 2026-12-21; linked into the APK since M2c)

`crates/horizon-vulkan-probe` (M1b) and `crates/horizon-vulkan-layer` (M2 start/M2b/M2c) —
our code, not part of upstream — depend on
[ash](https://github.com/ash-rs/ash) `0.38.0+1.3.281` by the ash contributors,
licensed under MIT OR Apache-2.0 (crates.io checksum `0bb44936d800fea8f016d7f2311c6a4f97aebd5dc86f09906139ec848cf3a46f`,
pinned in each crate's `Cargo.lock`). Used with the `linked` feature against the
platform Vulkan loader; no other transitive dependencies.
Since M2c `crates/horizon-android` depends on `horizon-vulkan-layer`, so `ash` and the
layer are linked into `libhorizon_android.so` and shipped in the launcher APK
(`HORIZON_RAW_VULKAN` defaults to off). License texts: MIT OR Apache-2.0
(https://github.com/ash-rs/ash/blob/master/LICENSE-MIT, LICENSE-APACHE); this notice
and `engine/LICENSE`/`THIRD_PARTY_NOTICES.md` are packaged in the APK assets.

## Removed fonts (Horizon Launcher fork, 2026-12-21)

Upstream's `crates/horizon-theme/fonts/GoogleSans-{Regular,Medium,SemiBold,Bold}.ttf`
(Google Sans, proprietary — no confirmed APK redistribution rights) and the
`GOOGLE_SANS_*` constants in `crates/horizon-theme/src/lib.rs` were **removed** in our
fork: the constants were not referenced outside that module. Remaining bundled fonts
are SIL OFL 1.1 (Monocraft, Pixelify Sans, Geist, Bricolage Grotesque — see the sections
above and `crates/horizon-theme/fonts/OFL-*.txt`).

## Pixelarticons

`crates/horizon-theme/icons/pixel/*.svg` are icons from
[Pixelarticons](https://github.com/halfmage/pixelarticons) by Gerrit Halfmann, under the MIT
license (`crates/horizon-theme/icons/pixel/LICENSE-pixelarticons.txt`). `star.svg` is Horizon's own, drawn on
the same grid.

## winit

`third_party/winit` is [winit](https://github.com/rust-windowing/winit) 0.30.13,
licensed under Apache-2.0 (see `third_party/winit/LICENSE`). The Android backend
has local mouse and modifier-event fixes described in `third_party/winit/PATCHES.md`.

## AMD FidelityFX SDK (FSR 3.1 frame generation)

`crates/horizon-client-render/src/gfx/frame_gen/optical_flow.wgsl` and `interpolation.wgsl` are
ports to WGSL of the optical flow and frame interpolation shaders of the
[AMD FidelityFX SDK](https://github.com/GPUOpen-LibrariesAndSDKs/FidelityFX-SDK) 1.1.4
(`sdk/include/FidelityFX/gpu/{opticalflow,frameinterpolation}`, at commit
[c6efa6bf7f20](https://github.com/GPUOpen-LibrariesAndSDKs/FidelityFX-SDK/tree/c6efa6bf7f2027b3ec94f28578bb5965eabb9e55)),
and `optical_flow.rs` follows the SDK's `sdk/src/components/opticalflow/ffx_opticalflow.cpp`
(its passes, their order and their dispatch sizes). Copyright (C) 2024 Advanced Micro Devices,
Inc., under the MIT license, whose text heads each file. AMD and FidelityFX are AMD's
trademarks; Horizon is not affiliated with AMD.

## Mod loader logos

The launcher shows the logo of the mod loader an instance plays with.

- `launcher/assets/logos/quilt.png` is the Quilt mini icon (`brand/128png/quilt_mini_icon_transparent.png`)
  from [QuiltMC/art](https://github.com/QuiltMC/art), by the Quilt Project, dedicated to the public
  domain under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).
- `launcher/assets/logos/neoforge.png` is NeoForged's icon (`art/neoforged_icon_16x16.png`) from
  [neoforged/.github](https://github.com/neoforged/.github/tree/main/art), © the NeoForged team,
  created by Ridanisaurus, under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). It is
  unmodified (the launcher scales it up by whole pixels).
- Fabric's and Forge's icons are not shipped: neither publishes a license for its logo. The launcher
  fetches them from their own sites when an instance needs them
  ([fabric-loader's icon](https://github.com/FabricMC/fabric-loader/blob/master/src/main/resources/assets/fabricloader/icon.png),
  [files.minecraftforge.net's](https://files.minecraftforge.net/)).

Each logo belongs to its project. Showing it says which loader an instance runs; it does not mean
the project endorses Horizon.

## Sign in with Microsoft

The launcher's sign-in buttons follow Microsoft's published branding guidelines for apps that sign in
with Microsoft accounts
([Sign in with Microsoft branding](https://learn.microsoft.com/en-us/entra/identity-platform/howto-add-branding-in-apps)).
The four-square Microsoft symbol in `launcher/src/microsoft.rs` reproduces the squares, positions and
colours of Microsoft's official `ms-symbollockup_mssymbol_19.svg` from that page, unmodified. Microsoft
and its logo are trademarks of the Microsoft group of companies; Horizon is not endorsed by Microsoft.


## Rust artwork (in-game menu background gear, added 2026-12-22)

`crates/horizon-client-render/assets/rust/rust-gear.png` and `rust-r.png` are
white alpha masks (512x512) derived from the official
[rust-lang/rust-artwork](https://github.com/rust-lang/rust-artwork) repository
(`logo/rust-logo.svg` and `logo/rust-logo-gear-only.svg`, branch `main`,
retrieved 2026-12-21), copied from `prototype/src/assets/rust/` where they were
rendered for the launcher. Author: The Rust Project Contributors / Mozilla.
License: [Creative Commons Attribution 4.0 International (CC-BY 4.0)](https://creativecommons.org/licenses/by/4.0/).
Changes: gear ring and letter **R** are separate layers so the cog ring rotates
while the R stays upright; `fs_scene` in `hud.wgsl` samples them from the atlas
with a linear sampler (the cog rotates in the shader, the R stays upright) and
applies the steel emboss, rim accent and orange R glow, matching the launcher
LiquidScene. Rust and the Rust logo are trademarks of
the Rust Foundation; use in this non-commercial fork does not imply endorsement
by or affiliation with the Rust Foundation. Source SVGs are in the prototype
(`prototype/src/assets/rust/source/`).

## Starling widgets (MIT revision `97dd365`, adapted 2026-12-22)

`crates/horizon-client/src/ingame_menu.rs` adapts widget surface/state helpers
from [starling-client/starling](https://github.com/starling-client/starling) at
commit `97dd36553a67cbd7af3038603464f7725b9efaa0` only — specifically
`android_control_theme.rs` (`color::with_alpha` alpha scaling, `m3_switch`
track/thumb proportions, `rounded`/`border`/`goy_box` plate & frame vocabulary)
and the button usage pattern in `options_ui_draw.rs`. **No code after
`97dd365` (PolyForm Shield / Starling Additional Terms) is used.** Changes:
reimplemented on RUSTDROID's `Ui` — toggles/sliders as gray Bedrock-style
controls (48dp targets) and buttons as RUSTDROID dark flat cut-corner plates
with solid orange active state; plus press/release springs, hover/pressed
states and in-game menu motion.

MIT License

Copyright (c) 2026 Ludovic Marie and the Horizon contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Statically bundled Android mods

Zoom, Minimap and Recipes are adapted from [horizon-rust/horizon-mods](https://github.com/horizon-rust/horizon-mods/tree/e3ee0a7c450b28c3ed58fa59a4881ec78c5ee2e0/native),
copyright 2026 Ludovic Marie and the Horizon contributors, MIT.
SmartF3 is adapted from [d3grando/smartf3](https://github.com/d3grando/smartf3),
copyright 2026 d3grando, MIT. Exact revisions and adaptation notes are recorded in
`crates/horizon-client/src/game/android_bundled/PROVENANCE.json`; each bundled
module retains its full MIT LICENSE. Changes provide static Android hook
adapters, opt-in configuration, profile-state reset and compatibility guards.
These are a fixed compiled set, not support for loading arbitrary native mods.

## Themaister/Granite shaders (Horizon Launcher M3 prototype, added 2026-12-22)

Originals vendored verbatim (unmodified, headers retained) under
`crates/horizon-vulkan-layer/third_party/granite/` from
[Themaister/Granite](https://github.com/Themaister/Granite) commit
`ba8b4726bc1adb01425a93f6790a02f472ab5e71` (MIT, Copyright (c) 2017-2026
Hans-Kristian Arntzen; license text in `third_party/granite/LICENSE`):

- `assets/shaders/post/ffx-sssr/{apply.frag,apply.vert,build_indirect.comp,classify.comp,sssr_util.h,trace_fallback.comp,trace_primary.comp}`
  — Vulkan GLSL port of FidelityFX SSSR; the AMD MIT copyright and the
  "From FidelityFX-SSSR" notice inside `sssr_util.h` are kept as-is;
- `assets/shaders/post/{bloom_threshold.comp,bloom_downsample.comp,bloom_upsample.comp,luminance.comp,tonemap.frag}`.

Adapted shaders in `shaders/` (our own code, MIT, with a header naming the
Granite source and describing the change):
`m3_ssr_trace.comp` (Hi-Z cell walk of the Granite ffx-sssr trace at
half resolution), `m3_bloom_threshold.comp` (soft-knee threshold),
`m3_bloom_downsample.comp` / `m3_bloom_upsample.comp` (13-tap / 9-tap tent
kernels), `m3_luminance.comp` (workgroup log-luminance reduction + temporal
exposure adaptation). The vendored Granite shaders themselves are not compiled
into the layer; they are the reference/adaptation source.

## google/filament AgX tonemapper and Exposure model (Horizon Launcher M3 prototype, added 2026-12-22)

Vendored verbatim as reference under `crates/horizon-vulkan-layer/third_party/filament/`
from [google/filament](https://github.com/google/filament) commit
`3cd45c525741b83078ae0559b2ec213b70f60462`, licensed under the Apache License
2.0 (Copyright (C) 2025 The Android Open Source Project; full license text in
`third_party/filament/LICENSE`; the repository has no separate NOTICE file at
this commit):

- `filament/src/ToneMapper.cpp` — AgX tone mapper (AgXInsetMatrix /
  AgXOutsetMatrixInv, AgxMinEv/AgxMaxEv, polynomial contrast approximation;
  Filament attributes the matrices to Blender's AgX LUT generator
  (EaryChow/AgX_LUT_Gen) and the curve to iolite-engine's minimal AgX write-up);
- `filament/src/Exposure.cpp` — EV100/Exposure formulas (reference for the
  exposure model; the prototype uses the log-luminance adaptation);
- `shaders/src/post_process_main.fs` — reference for post-process ordering.

Adapted shader: `shaders/m3_tonemap.comp` (our code, MIT, header retained)
ports the AgX inset/log2/polynomial/outset curve and adds exposure, bloom
composite, a light vignette and film grain. Only the Apache-2.0-licensed
materials above are used; no FidelityFX SDK 2.x (binary-only license), RTXDI,
NRD, LearnOpenGL or sobotka/AgX code is included.

## Touch-control icon pack (Material Symbols + Lucide + RUSTDROID mark, 2026-12-22)

`crates/horizon-client-render/assets/icons/*.png` are 96x96 RGBA monochrome
masks (24x24 pixel grid, nearest-neighbour) derived from:
- **Material Symbols Rounded Filled**, Copyright Google, licensed under the
  Apache License, Version 2.0 (full text:
  `crates/horizon-client-render/assets/icons/LICENSES/Apache-2.0.txt`); source
  `fonts.gstatic.com`, icons with `source: material` in the pack manifest.
- **Lucide** (`lucide-icons/lucide` tag 1.94.0), Copyright (c) 2026 Lucide
  Icons and Contributors, licensed under the ISC License (full text:
  `crates/horizon-client-render/assets/icons/LICENSES/ISC.txt`); icons with
  `source: lucide`.
- **RUSTDROID brand mark** (`inventory.png`, source `rustdroid`): project
  asset adapted from the isometric box mark in `prototype/src/App.jsx`
  (`BrandMark`).
Modifications: rasterized to a 24x24 monochrome alpha grid, thresholded,
cleaned of isolated pixels and nearest-neighbour scaled to 96x96; in-engine
tints are applied per state (`#F3F1EA` default, `#FF5B1F/#FF7A45` pressed).
Full pack attribution: `crates/horizon-client-render/assets/icons/LICENSES/NOTICE.md`.

### In-game WGSL port (v19, added 2026-12-22)

`crates/horizon-client-render/src/m3_post.wgsl` and
`crates/horizon-client-render/src/m3_post_luminance.wgsl` (our code, MIT, headers
naming the sources) are the wgpu/WGSL port of the same M3 prototype for the
in-game post chain: the AgX curve from Filament's `ToneMapper.cpp` (the outset
matrix is stored in the correct column-major order so neutral grey stays
neutral), the Granite bloom threshold/down/up kernels and the log-luminance
auto exposure. Off by default (`horizon-graphics.txt` `postProcessing: m3` or
`HORIZON_GAME_POST=1`).
