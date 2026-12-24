# FORK — provenance of `engine/`

Дата вендоринга: 2026-12-21. Ветка проекта: `engine/graphics`.

## Источник (pin)

- Репозиторий: `GoyDevv/Horizon-Android`, ветка `android`.
- Commit: `5ad955a955f3c8ab63da3b7e0cbd26924f38e964` (03.12.2026).
- URL загрузки: `https://codeload.github.com/GoyDevv/Horizon-Android/tar.gz/5ad955a955f3c8ab63da3b7e0cbd26924f38e964`
- SHA-256 tarball (проверено при загрузке): `44563b1a6b77c28042ce6b09949cbfcc8e7ac42d4214c9db7de81e255c2d3438`
- Лицензия базы: MIT, `Copyright (c) 2026 Ludovic Marie and the Horizon contributors` (`engine/LICENSE` сохранён без изменений).
- Полный аудит: `../docs/LICENSE-AUDIT.md`; реестр: `../THIRD_PARTY_NOTICES.md` и `engine/THIRD_PARTY_NOTICES.md` (сохранён).

## Что сделано при вендоринге

- Содержимое tarball скопировано в `engine/` без `.git` (истории upstream в репозитории нет).
- Исключено только `docs/media/` (35 МБ скриншотов документации upstream; не часть APK, на сборку не влияет). Всё остальное, включая `third_party/`, шрифты, моды и их лицензии, сохранено.
- Добавлены только: этот `FORK.md`, `crates/horizon-voxel-probe/` (M1 CPU-эталон, см. `../docs/graphics/M1-VOXEL-PROBE.md`), `crates/horizon-vulkan-probe/` (M1b raw-Vulkan/ash probe, см. `../docs/graphics/M1B-DEVICE-CAPS.md`) и `crates/horizon-vulkan-layer/` (M2-start raw-Vulkan/ash offscreen-слой, см. `../docs/graphics/M2-PLAN.md`). Все три — свои `[workspace]`, в workspace базы не входят.
- Бинарников (APK/`.so`/jar/class/keystore) в tarball не было — проверено поиском по архиву; единственное совпадение по расширению — тестовый `xsettings.dat` в `third_party/winit`.

## DO-NOT-USE (legacy shaderpack / OptiFine) — не наш код, не развивать

Следующие части базы сохранены как есть (иначе ломается workspace: `horizon-client-render` и `horizon-android` зависят от `horizon-shaders`), но **наш рендер их не использует и не копирует**:

- `crates/horizon-optifine/` — парсер/совместимость формата OptiFine;
- `crates/horizon-shaders/` — старый загрузчик классических shader pack;
- `crates/horizon-client-render/src/gfx/pack_*.rs` (`pack_atlas`, `pack_draw`, `pack_entities`, `pack_hand`, `pack_images`, `pack_post`, `pack_shadow`, `pack_sky`, `pack_textures`, `pack_timing`, `pack_uniforms`, `pack_weather`);
- `crates/horizon-client/src/game/shader_packs.rs`;
- нативные `pack_*`-хуки внутри `gfx.rs` (поиск по `pack_post`, `native`).

Причина: provenance этого кода оспаривался upstream (`docs/LICENSE-AUDIT.md` §3 — документы upstream противоречат присутствию файлов). Наш Vulkan-пайплайн пишется с нуля.

## Запрещённые источники (не тащить никогда)

- Starling после `97dd365` (PolyForm Shield + Starling Additional Terms);
- Rayan-XOO (противоречие MIT/LGPL), MocLG (LGPL-3.0), PojavLauncher/Amethyst (LGPL/GPL);
- Iris/OptiFine код и шейдеры;
- любые файлы Minecraft/Mojang;
- SGSR/Snapdragon GSR — до проверки лицензии/условий Qualcomm (см. `../docs/graphics/M0-AUDIT.md`).

## Сохраняемые сторонние notices внутри базы

- `third_party/wgpu-hal` — MIT/Apache-2.0; `third_party/naga` — MIT/Apache-2.0; `third_party/winit` — Apache-2.0 (все LICENSE-файлы на месте, `[patch.crates-io]` в корневом `Cargo.toml` базы их и использует);
- шрифты `crates/horizon-theme/fonts/` — SIL OFL 1.1 (`OFL-*.txt` на месте). **GoogleSans-*.ttf удалены 2026-12-21** (проприетарный шрифт Google, права на редистрибуцию в APK не подтверждены; константы `GOOGLE_SANS_*` в `horizon-theme/src/lib.rs` нигде не использовались — проверено `cargo check -p horizon-theme -p horizon-client-render`). Правка также в `engine/THIRD_PARTY_NOTICES.md` («Removed fonts») и в upstream-тесте `tests/test_android_launcher_overhaul.py` (теперь пинит отсутствие);
- `crates/horizon-theme/icons/pixel/` — Pixelarticons MIT;
- `crates/horizon-client-render/src/gfx/frame_gen/{optical_flow,interpolation}.wgsl`, `optical_flow.rs` — порты AMD FidelityFX SDK 1.1.4, MIT © 2024 AMD (заголовки не удалять);
- встроенные Android-моды `crates/horizon-client/src/game/android_bundled/` — MIT, `PROVENANCE.json` сохранён;
- логотипы Quilt (CC0) / NeoForged (CC BY 4.0) в `launcher/assets/` — в нашем UI не используем.

## Правила провенанса для дальнейших изменений

1. Каждый новый заимствованный файл: строка в `../THIRD_PARTY_NOTICES.md` (repo+commit, путь, лицензия, изменения) до коммита.
2. Copyright-заголовки и LICENSE-тексты upstream не удалять и не переписывать; свои файлы — с пометкой изменений.
3. Секреты, APK, `.so`, keystore, `*.bak-*`, бинарники в git не коммитить.
