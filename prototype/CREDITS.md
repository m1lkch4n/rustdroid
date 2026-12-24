# Credits & Open-Source Assets / Атрибуция

Прототип использует только свободные лицензии (CC-BY 4.0, CC-BY-SA 4.0). Все исходники и
производные файлы лежат в `src/assets/`.

## Rust logo (шестерня + буква R)

- **Источник:** официальный репозиторий [rust-lang/rust-artwork](https://github.com/rust-lang/rust-artwork),
  файлы `logo/rust-logo.svg` и `logo/rust-logo-gear-only.svg` (ветка `main`, получено 2026-12-21).
- **Автор:** The Rust Project Contributors / Mozilla (Rust logo).
- **Лицензия:** [Creative Commons Attribution 4.0 International (CC-BY 4.0)](https://creativecommons.org/licenses/by/4.0/).
- **Товарные знаки:** Rust и логотип Rust являются товарными знаками Rust Foundation;
  использование в некоммерческом прототипе не подразумевает официального одобрения
  ([Rust Trademark Policy](https://rustfoundation.org/policy/rust-trademark-policy/)).
- **Изменения:** SVG отрендерены в белые альфа-маски 512×512 (`rust/rust-gear.png`,
  `rust/rust-r.png`), шестерня и буква **R** разделены на отдельные слои для анимации
  (обод вращается, R стоит ровно), в шейдере добавлены стальная эмбоссировка, оранжевая
  подсветка и свечение. Исходные SVG и маски — в `rust/source/`.

## Minecraft-совместимый блок травы (текстуры 16×16)

- **Источник:** open-source resource pack [Pixel Perfection Community Edition (CE)](https://github.com/Athemis/PixelPerfectionCE)
  от XSSheep и участников сообщества (Athemis/PixelPerfectionCE, ветка `master`, получено 2026-12-21):
  `assets/minecraft/textures/block/grass_block_top.png`, `grass_block_side.png`,
  `grass_block_side_overlay.png`, `dirt.png` и модель `models/block/grass_block.json`.
- **Авторы:** XSSheep (оригинальный Pixel Perfection, 2012), участники Pixel Perfection CE.
- **Лицензия:** [Creative Commons Attribution-ShareAlike 4.0 International (CC-BY-SA 4.0)](https://creativecommons.org/licenses/by-sa/4.0/);
  полный текст — `src/assets/LICENSE-CC-BY-SA-4.0.txt`.
- **Изменения:** скрипт `scripts/build_atlas.py` перекрашивает текстуры в контрастную мшисто-изумрудную
  палитру Horizon (top `#244e2e → #68aa68`, side/overlay `#1e4228 → #68aa62`, земля — контраст ×1.12
  и ×0.97), тонирует overlay-бахрому и сводит её с боковой гранью; трава на боковой грани ограничена
  верхними рядами 0–4, чтобы срезы `INSTANCES` делили текстуру на три чистых трети без зелёной бахромы
  на нижних слоях. Скрипт собирает атлас 48×16 `minecraft/grass_atlas.png` (top | side | dirt) для
  блока и его срезов и упрощённый атлас 24×8 `minecraft/voxel_atlas.png` (8×8 на грань, 2×2 box-даунсэмпл)
  для микро-вокселей; оба сэмплируются NEAREST в изометрической проекции шейдера.
  Производные текстуры распространяются под той же лицензией **CC-BY-SA 4.0**.
- Minecraft — товарный знак Mojang Synergies AB; проект не содержит официальных ассетов
  Minecraft и не связан с Mojang/Microsoft.

## Шрифты и библиотеки

- **Space Grotesk Variable**, **JetBrains Mono Variable** — SIL Open Font License 1.1,
  подключены локально через `@fontsource-variable/*`.
- **React 19**, **Vite 8** — MIT; **GSAP 3.15.1** и **@gsap/react** — стандартная бесплатная лицензия GreenSock («no charge»), не OSI (см. https://gsap.com/standard-license); Three.js/R3F в проекте отсутствуют.
