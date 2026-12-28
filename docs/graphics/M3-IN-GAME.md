# M3 in-game post-processing (v19, 2026-12-22)

Перенос визуальной части M3-прототипа (raw-Vulkan слой, `docs/graphics/M3-REFLECTIONS.md`)
в **реальный игровой рендер** (`crates/horizon-client-render`, wgpu): AgX tone mapping,
Dual-Kawase bloom, автоматическая экспозиция, лёгкая виньетка и зерно. По умолчанию
**выключено** — без флага кадр байт-в-байт прежний.

Ветка `engine/v19-game-shaders` (worktree `horizon-launcher-work/engine-v19-game-shaders`)
от `integration/v13` @ `5d35b32`. Зона: `engine/crates/horizon-client-render/**`,
`engine/crates/horizon-client/src/game/options.rs`, notices, docs.

## Что изменено

| Файл | Что |
|---|---|
| `engine/crates/horizon-client-render/src/m3_post.wgsl` | WGSL: decode 8-bit→linear, bloom threshold, Granite 9-tap down/up, AgX tonemap (Filament) + виньетка/зерно |
| `engine/crates/horizon-client-render/src/m3_post_luminance.wgsl` | WGSL compute: log-яркость 1/8 res, одна workgroup 8×8, временная адаптация `exposure` (storage buffer) |
| `engine/crates/horizon-client-render/src/gfx/m3_post.rs` | `M3Post`: пайплайны/bind groups/таргеты по размеру кадра, `apply()`, `requested()` (env), 3 теста + ignored-бенч |
| `engine/crates/horizon-client-render/src/gfx.rs` | `mod m3_post`, поля `m3_post_on`/`m3_post`, `set_m3_post()`, вставка в `draw_frame` перед HUD |
| `engine/crates/horizon-client-render/src/graphics.rs` | `PostProcessing { Off, M3 }`, ключ `postProcessing:` в `horizon-graphics.txt` (parse/serialize), тест round-trip |
| `engine/crates/horizon-client/src/game/options.rs` | `apply_ui_settings`: `r.set_m3_post(s.horizon.post_processing == M3)` |
| `engine/crates/horizon-client-render/src/hud.rs` | фикс устаревшего теста: добавлено недостающее поле `scene` в `HudBatch` (иначе lib-тесты крейта не собирались, предсуществовало с v15.1) |
| notices (`engine/THIRD_PARTY_NOTICES.md`, корневой) | записи про WGSL-порт AgX (Filament Apache-2.0) / bloom+luminance (Granite MIT) |

## Цепочка проходов

Вставка в `Renderer::draw_frame`: после мира/руки/эффектов/прицела, **до HUD** (HUD
рисуется поверх уже готового кадра и остаётся резким). На экране заголовка (`frame.title`)
и в быстром cached-menu-blur пути не выполняется. Вход — `view_target` (8-bit
`config.format.remove_srgb_suffix()`, гамма-пространство vanilla), выход — он же.

1. `fs_decode` (full res): 8-bit кадр → `pow(c, 2.2)` → `Rgba16Float` `hdr` (full res).
2. `fs_threshold` (1/2): max-канал линейного `hdr`, порог 0.55 → `bloom[0]` (Rgba16Float).
3. `fs_down` ×4: Granite 9-tap (offset 1.75 текселя) → `bloom[1..4]` (1/4, 1/8, 1/16, 1/32).
4. `fs_up` ×4: Granite 9-tap tent (offset 0.875) с add-blend (`One+One`, `LoadOp::Load`) обратно в `bloom[3..0]`.
5. `cs_luminance` (compute, 1×1×1): 8×8 workgroup, `textureDimensions(hdr)/8` сэмплов (не больше
   8×8 на поток), редукция `log2(lum)`, clamp `[-6, 0.5]`, `mix(prev, loglum, lerp)`,
   `exposure = 0.18 / avg` в storage buffer `exposure` (16 байт). На первом кадре `lerp=1.0`
   (мгновенная подстройка), дальше `0.1` (временная адаптация, ~0.5–1 с).
6. `fs_tonemap` (full res): `hdr + bloom·0.5`, × exposure, AgX (Filament: inset matrix →
   log2 → EV normalization `[-12.47393, 4.026069]` → полином контраста → outset matrix →
   `pow(2.2)`), виньетка 0.25, зерно 0.015 по номеру кадра → 8-bit `view_target`.

AgX-матрицы в WGSL — column-major как в Filament/GLSL; `AGX_OUTSET = inverse(AgXOutsetMatrixInv)`
пересчитана и проверена на нейтральность (серый остаётся серым — покрыто тестом). В
GLSL-прототипе `m3_tonemap.comp` outset-матрица была транспонирована (давала синий оттенок
на белом); в игровом WGSL это исправлено, сам прототип в этой ветке не менялся.

Аллокации (на кадр не пересоздаются, кэш по размеру): `hdr` full `Rgba16Float` (8 байт/пиксель),
`bloom[0]` половина + 4 мипа (≈1/3 half-res), буферы params (32 Б) и exposure (16 Б).
Например 1280×720: ~7.4 МБ `hdr` + ~2.5 МБ bloom; 2780×1264: ~28 МБ + ~9 МБ.

## Включение

- `horizon-graphics.txt` (рядом с `options.txt`): `postProcessing: m3` (также `on`/`true`/`1`;
  `off` по умолчанию; пишется в `serialize` как `postProcessing:off`).
- Переменная процесса `HORIZON_GAME_POST=1|on|m3` включает, `0|off|false` выключает;
  она перекрывает файл (`set_m3_post`/`Renderer::new` читают `requested()`).
- UI-переключателя пока нет (прототип; можно добавить в graphics UI отдельно).

На устройстве (тимлид, без ADB в этой работе):
1. Обычный APK/`.so` (public fast) с текущей ветки.
2. Либо `HORIZON_GAME_POST=1` через `wrap.sh` debuggable-сборки, либо дописать
   `postProcessing:m3` в `horizon-graphics.txt` в игровой data-директории (там же, где
   `options.txt`; на Android это рабочий каталог процесса движка) — после перезапуска
   движка. В logcat при смене состояния: `Horizon renderer: M3 post-processing on`.
3. Смотреть: тёплее/контрастнее картинка, яркие источники (солнце, лава, светильники)
   дают мягкий bloom, при входе в тёмную пещеру экспозиция плавно поднимается за ~1 с,
   HUD и текст остаются резкими и без зерна; при выключенном флаге кадр прежний.
4. Отключить: `postProcessing: off` / `HORIZON_GAME_POST=0`, перезапуск.

## Замеры (host GPU, RADV RX 480, Vulkan 1.4.363)

`cargo test -p horizon-client-render --release --lib m3_post::tests::post_chain_gpu_cost_benchmark -- --ignored --nocapture`
(timestamp queries, 10 замеров после 2 прогревов, только compute/render-проходы цепочки):

```text
M3 post 320x180: GPU timestamp min=0.100 ms avg=0.101 ms
M3 post 1280x720: GPU timestamp min=0.558 ms avg=0.563 ms
```

Стоимость растёт почти линейно по пикселям (full-res pass'ы: decode и tonemap; bloom
half-res). Оценка для Adreno 732 (не замер): 720p ≈ 0.56 мс на RX 480 → на мобильном GPU
ожидаемо в 2–4 раза дороже; на нативном 2780×1264 (~3.8× пикселей 720p) ориентир
~2–3 мс на RX 480 и **~5–10 мс на Adreno 732** — на границе бюджета 60 fps; для
устройства оптимизации: рендерить цепочку в `resolution_scale`/ограниченный full-res
(например ≤1280 по длинной стороне) с билинейным апскейлом в swapchain, `mediump`/FP16
в WGSL, объединение passes. Замеры на устройстве — за тимлидом.

## Проверки на ПК (фактические)

- `cargo test -p horizon-client-render --lib m3_post::tests` (host, GPU offscreen):
  `env_overrides_the_graphics_setting`, `post_chain_tonemaps_and_blooms_offscreen` — OK
  (белый квадрат остаётся нейтральным и ярким, фон поднят экспозицией, bloom-ореол
  ярче дальнего угла).
- `cargo test -p horizon-client-render --lib -- shaders_translate_to_hlsl_for_directx_12 graphics::tests`:
  naga-валидация + HLSL-трансляция всех WGSL (включая новые `m3_post*.wgsl`) и
  round-trip `graphics::tests` — OK (9 passed).
- `cargo check -p horizon-client-render`, `cargo check -p horizon-client --lib` — OK.
- `cargo clippy -p horizon-client-render --lib --tests`: новых замечаний в
  `m3_post.rs`/наших правках нет; в крейте есть предсуществующие clippy-ошибки
  (`mesher/sides.rs`, `touch.rs`, `streaming.rs`, не связаны с v19).
- `python3 engine/tools/android_build.py --abi arm64-v8a --check --sdk $HOME/Android/Sdk --java-home $HOME/Android/jdks/jdk-21.0.13.1+2 --ndk-version 28.2.13676358 --build-tools-version 35.0.0` —
  PASS (`Finished dev profile in 1m39s`, только предсуществующие warning'и
  `horizon-client`/`horizon-android`).
- `rustfmt +1.95.0 --check crates/horizon-client-render/src/gfx/m3_post.rs` — OK;
  `git diff --check` — OK.
- public fast `.so` не собирался в этой итерации (только `--check`); артефакты
  (`.so`, `target/`) не коммитятся.

## Ограничения и что осталось

- Вход — 8-bit LDR кадр в гамма-пространстве: линейный `hdr` получается `pow(c, 2.2)`,
  реального HDR-запаса (>1.0) нет; bloom/AgX работают по LDR-диапазону. С HDR10-выходом
  (`hdr.present`) совместимо (цепочка идёт до него), но M3-тонмаппинг остаётся SDR.
- Alpha выходного кадра принудительно 1.0 (для `opaque_output`/прозрачных поверхностей
  на Android некритично, прототип).
- SSR/отражения из M3-прототипа в игру **не переносились** (вторичный пункт брифа):
  впереди half-res SSR по color+depth без G-buffer или полный мир на raw Vulkan.
- Шейдер-паки (`pack_post`/`native_post`) и титульный экран M3-цепочку не используют.
- Нет UI-переключателя и настройки силы bloom/экспозиции; параметры зашиты в `m3_post.rs`.
- Адаптация экспозиции — один workgroup на кадр (как в прототипе), без гистограммы.
- На устройстве не проверялось (телефон/ADB запрещены в задаче).

## Фикс падения на RMX3853 (v19.1, 2026-12-22)

Симптом на устройстве: при `postProcessing: m3` старт падал с wgpu Validation Error
`In Device::create_bind_group, label = 'Horizon M3 post': ... Usage flags
TextureUsages(COPY_SRC | RENDER_ATTACHMENT) ... do not contain required usage flags
TextureUsages(TEXTURE_BINDING)` → panic в render-потоке.

Причина: в обычном SDR-кадре на Android `target_texture` — это сам swapchain image
(`config.usage = RENDER_ATTACHMENT | COPY_SRC`, без `TEXTURE_BINDING`), а `fs_decode`
сэмплирует кадр как texture binding. На host-тесте таргет создавался с
`TEXTURE_BINDING`, поэтому ошибка не воспроизводилась. Пути HDR (`hdr.frame`),
`readback.target`, `frame_scale.frame` и таргеты самой цепочки (`hdr`, `bloom`) уже
имели `TEXTURE_BINDING`; без него были swapchain image и offscreen-таргеты.

Исправление (`gfx.rs`, `gfx/m3_post.rs`):
- swapchain `config.usage` получает `TEXTURE_BINDING`, если surface caps его отдаёт;
- если у выбранного `target_texture` всё равно нет `TEXTURE_BINDING` (swapchain Adreno),
  кадр рисуется в кэшируемый `m3_post::FrameTarget` (`RENDER_ATTACHMENT |
  TEXTURE_BINDING | COPY_SRC`, full-res того же формата) и в конце кадра копируется на
  swapchain через `TextureBlitter` (`present`); вызывается и в основном пути, и в
  cached-menu-blur быстром пути;
- offscreen-конфиг (`--offscreen`) и `draw_scaled_frame` (скриншоты) включают
  `TEXTURE_BINDING` в usage;
- регрессионный тест `m3_post::tests::frame_target_is_sampleable_by_post`: `FrameTarget`
  даёт `TEXTURE_BINDING` и цепочка проходит под validation error scope без ошибок;
  swapchain-подобная текстура (`RENDER_ATTACHMENT | COPY_SRC`, без `TEXTURE_BINDING`)
  обязана давать validation error (фиксирует причину).

Проверки фикса: `cargo test -p horizon-client-render --lib -- m3_post graphics::tests` —
11 passed (1 ignored бенч); `cargo check -p horizon-client-render` / `-p horizon-client --lib`
— OK; `android_build.py --abi arm64-v8a --check ...` — PASS (38.3s); `rustfmt --check
m3_post.rs`, `git diff --check` — OK.
На устройстве: пересобрать `.so`/APK, `postProcessing: m3`, в logcat
`Horizon renderer: M3 post-processing on` без panic/Validation Error, кадр с AgX/bloom
виден; при выключенном флаге — прежний кадр.

## v20: SSR и AO в M3-цепочке (2026-12-22)

В `postProcessing: m3` (и `HORIZON_GAME_POST=1`) добавлены видимые экранные эффекты:
half-res **SSR** (отражения) и half-res **AO** по depth, до bloom/AgX. При
`postProcessing: off` по-прежнему ровно прежний кадр, на титульном экране и в
cached-menu-blur пути эффекты не выполняются.

### Файлы

- `engine/crates/horizon-client-render/src/m3_effects.wgsl` (наш код, MIT): `fs_ssr`,
  `fs_ao`, `fs_ao_blur`, `fs_compose` + общий `vs_full`.
- `engine/crates/horizon-client-render/src/gfx/m3_post.rs`: глубина-снимок
  (`snapshot_depth`), таргеты `hdr_lit`/`ssr`/`ao_raw`/`ao`, 4 пайплайна эффектов,
  uniform `EffectsUniform`, `EffectsView` (камера/флаг), ключи качества
  `SSR_STEPS=20`, `SSR_STRENGTH=0.85`, `AO_STRENGTH=0.55`.
- `engine/crates/horizon-client-render/src/gfx.rs`: снимок world-depth до руки/прицела,
  `EffectsView` из `views.primary()`/`frame.depth_far`/`sun`, поля/сеттер
  `set_m3_effects`.
- `engine/crates/horizon-client-render/src/graphics.rs`: ключи `reflections:on|off`,
  `ao:on|off` (дефолт `on`, действуют только при `postProcessing: m3`); env
  `HORIZON_GAME_SSR`, `HORIZON_GAME_AO` перекрывают файл.
- `engine/crates/horizon-client/src/game/options.rs`: `r.set_m3_effects(reflections, ao)`.

### Как это работает

- **Depth**: движок рисует мир с reversed-Z `Depth32Float` (near=0.05→1.0, far→0.0,
  сравнение GreaterEqual). Рука и 3D-прицел очищают и сбрасывают `self.depth`
  (`Clear(0.0)`/`StoreOp::Discard`), поэтому сразу после мира (после `hdr.keep_world`,
  до прохода руки) world-depth копируется `copy_texture_to_texture` в собственный
  `Horizon M3 depth snapshot` (`Depth32Float`, `COPY_DST|TEXTURE_BINDING`, размер =
  размер world target: окно или `world_post` при resolution_scale/FXAA/TAA). Снимок
  делается только при `m3_post_on && !frame.title`.
- **Линеаризация**: `d = near*far / (raw*(far-near)+near)`; позиция во view-space из
  `uv`, `tan_half_fov`, `aspect`; нормали — центральные разности глубины (без G-buffer),
  всегда к камере.
- **SSR** (half-res, `fs_ssr`): отражённый луч маршируется во view-space до 20 шагов
  (`SSR_STEPS`, max 48 блоков), проекция шага в uv, сравнение с линейной глубиной
  сцены (порог толщины `max(0.35, 0.06*d)`), 4 шага бисекции для уточнения; попадание
  в sky-пиксель на экране засчитывается для восходящих лучей; при выходе луча за экран
  вверх — аналитический sky-fallback (градиент + диск солнца по `sun_dir`), вниз — 0;
  edge-fade и дистанционное затухание. Вес — Schlick Fresnel (F0 0.05, для
  up-facing поверхностей воды/льда/снега/пола 0.12, степень 3.5) × множитель 0.5..1.0
  по `wn.y` (мировые нормали через `inv_view`). Half-res буфер (rgb уже взвешен)
  апскейлится билинейно в compose.
- **AO** (half-res, `fs_ao` + `fs_ao_blur`): 8 сэмплов спиралью (golden angle,
  поворот по hash пикселя) в радиусе ~1 блок (`radius/(d*tan*aspect)`, clamp 0.15 uv),
  окклюзия = `max(dot(v,n)/|v|, 0) * falloff` для образцов перед поверхностью,
  `ao = clamp(1 - occ/8*3.2, 0, 1)`; edge-aware blur 5 тапов крестом с весом
  `1/(1+3*|Δdepth|)`.
- **Compose** (full-res, `fs_compose`): `hdr_lit = hdr * mix(1, ao, 0.55) + ssr * 0.85`,
  далее bloom/экспозиция читают `hdr_lit`, AgX как раньше. `reflections: off`/
  `ao: off` отключают проходы и обнуляют вклад в compose.

### Включение и ключи

```text
# horizon-graphics.txt (рядом с options.txt)
postProcessing:m3     # включает AgX/bloom/экспозицию + SSR + AO
reflections:on        # SSR (дефолт on при m3; off — выключить)
ao:on                 # AO (дефолт on при m3; off — выключить)
```

Env-переопределения: `HORIZON_GAME_POST=1|on|m3` (весь пост), `HORIZON_GAME_SSR=0|off`
(выкл. SSR), `HORIZON_GAME_AO=0|off` (выкл. AO). Лог при старте/смене:
`Horizon renderer: M3 post-processing on`.

### Замеры (host GPU, RADV RX 480, Vulkan 1.4.363)

`cargo test -p horizon-client-render --release --lib m3_post::tests::post_chain_gpu_cost_benchmark -- --ignored --nocapture`
(timestamp queries; включает снимок глубины `copy_texture_to_texture`, только проходы M3):

```text
M3 post only 320x180:   GPU timestamp min=0.274 ms avg=0.281 ms
M3 post+ssr+ao 320x180: GPU timestamp min=0.346 ms avg=0.356 ms
M3 post only 1280x720:  GPU timestamp min=0.693 ms avg=0.698 ms
M3 post+ssr+ao 1280x720: GPU timestamp min=0.897 ms avg=0.903 ms
```

Добавка SSR+AO на RX 480: ~+0.07 мс @320×180, **~+0.20 мс @1280×720** (+29% к посту).
Оценка Adreno 732: в v19 пост дал ~340→182 fps (кадр ~2.94→5.49 мс, т.е. пост ~2.5 мс
на 2780×1264). Пропорциональная добавка SSR+AO ~+0.7–1.5 мс → ориентир ~3.3–4.0 мс на
пост, суммарно ~120–145 fps (цель ≥120 fps); при необходимости снизить `SSR_STEPS`
(20→12) и `AO_STRENGTH`/`radius` — константы в `m3_post.rs`/`m3_effects.wgsl`. Замер на
RMX3853 — за тимлидом.

Превью-скриншоты синтетической сцены (sky + шахматный пол + два блока) на host:
`/tmp/opencode/v20-preview-{base,ssr,ao,both}.png` (не коммитятся; ignored-тест
`write_effect_preview_pngs`).

### Проверки v20

- `cargo test -p horizon-client-render --lib -- m3_post graphics::tests` — 12 passed,
  2 ignored (бенч + превью). Новый тест `m3_post::tests::ssr_and_ao_change_the_synthetic_frame`:
  синтетическая reversed-Z сцена (небо, пол, ближний блок-окклюдер), проверяет, что
  SSR поднимает яркость пола (отражение неба), AO затемняет пол рядом с окклюдером и
  не трогает дальний пол, validation error scope пуст.
- `shaders_translate_to_hlsl_for_directx_12` — naga-валидация + HLSL для
  `m3_effects.wgsl` OK.
- `cargo check -p horizon-client-render`, `cargo check -p horizon-client --lib` — OK.
- `cargo clippy -p horizon-client-render --lib --tests` — новых замечаний в
  `m3_post.rs`/`m3_effects.wgsl` нет (предсуществующие ошибки в `mesher/sides.rs`,
  `touch.rs`, `streaming.rs`).
- `android_build.py --abi arm64-v8a --check ...` — PASS (1m32s).
- `git diff --check`, `rustfmt --check crates/horizon-client-render/src/gfx/m3_post.rs` — OK.

### Ограничения v20

- Нет G-buffer/материалов: «гладкость» — эвристика (up-facing + Fresnel + угол); SSR
  виден на полу/снегу/воде/льду и на стенах при скользящем угле, но это не физически
  точная шероховатость. На полу под ногами отражение неба может быть заметным —
  регулируется `SSR_STRENGTH`/F0.
- Нет temporal накопления/jitter (шаг детерминированный, шум AO гасится blur'ом);
  отражения полурезолюционные, без резкого зеркала.
- Снимок глубины — полный `Depth32Float` copy раз в кадр (на 2780×1264 ~14 МБ чтения +
  14 МБ записи, ~0.4 мс по шине ~67 ГБ/с); можно убрать, если рука/прицел перестанут
  очищать глубину или M3-пасс перенесётся до руки.
- Глубина снимка не содержит руку/прицел и частицы, нарисованные после мира; SSR может
  сэмплить цвет руки как фон — на практике малозаметно.
- HDR10/scRGB: цепочка работает до `hdr.present`, но SSR/AO/AgX в SDR-диапазоне.

## v20b: видимые отражения + мобильная оптимизация (2026-12-22)

### Почему на RMX3853 отражений не было

World-проход движка сохранял depth только при `keep_depth` (`pack_reads_world ||
taa || oit || native_render`), иначе `StoreOp::Discard`. На десктопном RADV
discard часто оставлял данные в памяти (host-тесты проходили), а на Adreno (TBDR)
тайл глубины с `Discard` не записывался — `copy_texture_to_texture` в M3-снимок
копировал пустую/мусорную глубину, `raw <= 1e-5` срабатывал для всех пикселей и
SSR/AO возвращали 0/1 (эффекты работали, но были невидимы и жгли GPU).
Исправление: `keep_depth` теперь включает `self.m3_post_on && !frame.title`
(`gfx.rs`), так что depth мира сохраняется и снимок корректен.

Дополнительно усилена видимость:
- Fresnel: F0 `0.10` (стены) … `0.26` (up-facing вода/лёд/снег/пол), степень 3.0,
  вес `min(fresnel * mix(0.6, 1.0, up), 1.0)`, `SSR_STRENGTH = 1.5`.
- Sky-fallback берёт реальный цвет неба из `src_tex` (верхняя полоса кадра и
  clamp-проекция отражённого направления), ярче ×1.15, с аналитическим градиентом
  как нижней границей — совпадает с закатным/ярким небом; sky-пиксели на экране
  уже сэмплировались из `src_tex`.

### Дебаг-режим

`HORIZON_GAME_SSR_DEBUG=1` (env): `fs_compose` выводит только SSR-буфер
(`ssr * 2.5`) сквозь AgX/экспозицию; в лог пишется `M3 SSR debug view on`.
По умолчанию off (`HORIZON_GAME_SSR_DEBUG=0`). Удобно проверить на устройстве,
что SSR не нулевой.

### Оптимизация

- `SSR_STEPS`: 8 на PC, **6 на Android** (`cfg(target_os = "android")`), было 20;
  ранний выход по первому попаданию/выходу за экран, шаг `max_dist/steps`.
- AO: **4 сэмпла** вместо 8 (спираль golden angle), blur остался edge-aware 5-tap.
- Half-res таргеты как раньше, новых full-res проходов нет.
- Host RADV RX 480: post only 0.692 ms → post+SSR+AO 0.856 ms @1280×720
  (**+0.16 ms**, было +0.20 ms при 20 шагах/8 сэмплах).
- Оценка Adreno 732: на устройстве v20 с 20 шагами/8 сэмплами давал 45 fps против
  74–85 fps post-only (добавка ~9.5 мс). Сокращение шагов/сэмплов в ~2.5–3 раза
  должно дать ~3–4 мс добавки (цель ≥70 fps; при необходимости ещё снизить
  `SSR_STEPS`/`AO_STRENGTH` в `m3_post.rs` или `samples` в `m3_effects.wgsl`).

### Тесты/превью v20b

- `m3_post::tests::ssr_and_ao_change_the_synthetic_frame` усилен: SSR поднимает
  яркость пола > чем в 1.25 раза (фактически 46.2 → 71.5, +55%), AO темнит у
  окклюдера, `EffectsView::off()` даёт байт-в-байт baseline (off = прежний кадр).
- Превью: `/tmp/opencode/v20b-preview-{base,ssr,ao,both}.png` (ignored-тест
  `write_effect_preview_pngs`, не коммитится) — на `both` пол ярко отражает небо.

### Что проверить на устройстве

1. `postProcessing: m3`, `reflections: on`, `ao: on` — на снегу/льду/воде и
   наклонных блоках видно отражение неба/окружения (на закате — тёплое/яркое),
   в углах/под блоками мягкая тень.
2. `HORIZON_GAME_SSR_DEBUG=1` (wrap.sh) — кадр показывает только SSR-буфер:
   на снегу/гладких поверхностях должны быть яркие отражённые силуэты/небо.
3. `reflections: off` / `HORIZON_GAME_SSR=0`, `ao: off` — эффекты отключаются;
   `postProcessing: off` — прежний кадр. FPS мира с m3+SSR+AO (цель ≥70–80).

## v21: контролируемые отражения — материалы, temporal, debug (2026-12-22)

Ветка `engine/v21-ssr` (worktree `engine-v21-ssr`) от `integration/v13` @ `13f7def`
(включает v20b @ `eaafe78`). Правки: `m3_effects.wgsl`, `gfx/m3_post.rs`, `gfx.rs`.

### Материалы и маска (без G-buffer, эвристика)

Полноценный G-buffer не добавлялся (дорого на TBDR и потребовал бы менять мир).
Материал оценивается в шейдере по **линейному цвету сцены** (`hdr`), мировой
нормали из глубины и локальному контрасту (4 соседних сэмпла на 2 текселя
effect-буфера):

- **вода** — синий доминирует над красным, темнее, низкий локальный контраст;
- **лёд** — холодный (b ≥ r), низкая насыщенность, средняя яркость, up-facing, гладкий;
- **полированные/мокрые блоки** — гладкие, низкосатурационные, up-facing;
- **трава/земля/снег и стены** — низкий mask, только слабый шик при скользящем угле.

Формула `material_mask()` возвращает 0..1; `fs_ssr` применяет:
`F0 = mix(0.04, 0.09, mat)` (вместо «пластиковых» 0.10–0.26), Schlick со степенью 5,
`gate = mix(grazing*0.5, 1.0, up)` — стены и шероховатый грунт отражают только на
скользящем угле, горизонтальные вода/лёд/гладкие блоки — по всему Fresnel.
`SSR_STRENGTH = 1.8`. Это убирает «пластик» с нетекстурированных/обычных
поверхностей и оставляет сильные отражения воде/льду/мокрым блокам.

### Качество SSR

- **Edge-aware нормали** (`surface_normal`): односторонняя разность к более
  близкому соседу по каждой оси; если оба соседа за краем глубины
  (`err > d*0.12+0.35`) — возвращается view-facing нормаль (вес SSR/AO = 0),
  что убирает шумные нормали и потёки на кромках силуэтов.
- **Трассировка**: 5 шагов на Android / 7 на PC, early-out за экран/за преграду,
  толщина `max(0.35, d*0.03, scene_d*0.05)`, 4 шага бисекции, отсечение по
  дистанции `SSR_MAX_DIST` (36 блоков Android / 48 PC) с плавным fade,
  sky-fallback берёт реальный цвет неба кадра (верхняя полоса + clamp-проекция
  отражённого направления).
- **Roughness-зависимое размытие**: на effect-разрешении `fs_ssr_temporal`
  делает depth-aware 5-tap крест (радиус 0.5 текселя для воды/льда, 1.6 для
  шероховатых) перед temporal-накоплением.
- **HUD/рука**: HUD рисуется после M3; снимок глубины делается до руки, так что
  SSR не трассирует по руке/прицелу (фон руки может отражаться цветом — как в v20).

### Temporal accumulation

`fs_ssr_temporal` репроецирует прошлый SSR-буфер (half/quarter-res history,
альфа = линейная глубина прошлого кадра) по `prev_view`, `prev_view_proj` и
`cam_delta` (камера-мировые координаты из `gfx.rs`), проверяет дизокклюзию по
относительной разнице глубины (<6%), клампит history цветовыми min/max соседей
и смешивает с весом `TEMPORAL_BLEND=0.22` (для гладких поверхностей чуть выше).
History копируется `copy_texture_to_texture` только при валидном прошлом кадре;
сброс автоматический при resize/пересоздании таргетов и при скачке камеры
> 24 блоков (`TEMPORAL_MAX_DELTA`). Первый кадр/телепорт — без накопления.

### Debug views

`HORIZON_GAME_SSR_DEBUG` (env, по умолчанию off):

- `0`/off — обычный кадр;
- `1`/`ssr` — только SSR-буфер (как в v20b);
- `2`/`normals` — мировые нормали (RGB);
- `3`/`ao` — AO (grayscale);
- `4`/`mask`/`materials` — маска материалов (grayscale: светлее = гладче/вода/лёд).

В лог при включении M3 пишется `Horizon renderer: M3 SSR debug view N (name)`.

### Производительность

Константы качества в `gfx/m3_post.rs`:

| Константа | Android (LOW) | Desktop (HIGH) |
|---|---|---|
| `FX_DIVISOR` (SSR/AO таргеты) | **4** (quarter-res) | 2 (half-res) |
| `SSR_STEPS` | 5 | 7 |
| `SSR_MAX_DIST` | 36 | 48 |
| AO | 4 сэмпла + 5-tap blur | 4 сэмпла + 5-tap blur |
| `SSR_STRENGTH` / `TEMPORAL_BLEND` | 1.8 / 0.22 | 1.8 / 0.22 |

Новых full-res проходов нет; добавлен один effect-res проход (temporal resolve)
и копия effect-res history. На Android эффект-буферы в 4 раза меньше по пикселям,
чем half-res v20b, что должно вернуть мир с m3+SSR+AO к ≥70 FPS на RMX3853
(v20b был ~50–55 FPS при half-res).

Host RADV RX 480 (timestamp, включает снимок глубины):

```text
v20b: post only 1280x720 0.692 ms → post+ssr+ao 0.856 ms (+0.16 ms)
v21:  post only 1280x720 0.694 ms → post+ssr+ao 0.965 ms (+0.27 ms)
v21:  post only  320x180 0.128 ms → post+ssr+ao 0.184 ms (+0.06 ms)
```

Прирост на хосте (+0.11 мс) — temporal resolve + 5 сэмплов материала; на
Adreno выигрыш от quarter-res должен перекрыть его с запасом. Если на устройстве
всё ещё <70 FPS: снизить `SSR_STEPS` до 4, `SSR_MAX_DIST` до 28, `AO_STRENGTH`
до 0.45 или `SSR_STRENGTH` до 1.5; при желании вернуть half-res — `FX_DIVISOR=2`.

### Проверки v21

- `cargo test -p horizon-client-render --lib -- m3_post graphics::tests` —
  13 passed, 2 ignored (бенч + превью). `ssr_and_ao_change_the_synthetic_frame`:
  SSR поднимает нейтральный пол на ~20% (55.5 vs 46.2, порог 1.15; лёд/вода с
  mask≈1 ярче), AO темнит у окклюдера и не трогает дальний пол, debug 1..4 и
  temporal (2-й кадр цепочки) проходят под validation error scope, `EffectsView::off()`
  байт-в-байт равен baseline. Добавлен тест `ssr_debug_env_parses_modes`.
- `shaders_translate_to_hlsl_for_directx_12` — naga-валидация + HLSL `m3_effects.wgsl` OK.
- `cargo check -p horizon-client-render`, `cargo check -p horizon-client --lib` — OK.
- `android_build.py --abi arm64-v8a --check ...` (с `~/.cargo/bin` в PATH, toolchain 1.95.0
  с aarch64-linux-android) — PASS (1m40s).
- `rustfmt --check`, `git diff --check` — OK.
- Превью: `/tmp/opencode/v21-preview-{base,ssr,ao,both,debug-normals,debug-mask}.png`
  (ignored-тест, не коммитятся).

### Что проверить на устройстве (RMX3853, Adreno 732)

1. Обычный кадр (m3+SSR+AO): лёд/вода отражают окружение/небо, снег/трава/земля —
   только слабый шик на скользящих углах, на стенах нет «пластика» и потёков на
   кромках; сравнить с v20b (было грязнее/шумнее).
2. `HORIZON_GAME_SSR_DEBUG=2` — нормали ровные на плоскостях, чёрные/face-on на
   кромках (нет радужного шума); `=4` — маска яркая на льду/воде/гладких блоках,
   тёмная на траве/земле/снеге; `=1` — SSR-буфер с отражённым небом/силуэтами;
   `=3` — AO.
3. Отражения не «плывут» при повороте камеры (temporal clamp/дизокклюзия) и
   сбрасываются при телепорте; HUD/рука не отражаются.
4. FPS мира с m3+SSR+AO — цель ≥70 (post-only 74–85, off 98–112 в v20b);
   при недоборе — константы качества выше.

### Ограничения v21

- Классификация материалов — эвристика по цвету/яркости/насыщенности/контрасту,
  не G-buffer: возможны ошибки на нестандартных текстур-паках и блоках с
  пёстрой текстурой; debug view 4 помогает подстроить пороги.
- Temporal хранит только SSR-буфер и линейную глубину; при резком движении
  возможны кратковременные затухания отражений (clamp/дизокклюзия).
- Quarter-res на Android может давать мягкие отражения на крупных бликах;
  при нехватке качества переключить `FX_DIVISOR` на 2 (цена ~×4 пикселей SSR/AO).


## v21b: чистые отражения без полос (2026-12-22)

Ветка `engine/v21b-ssr-fix` (worktree `engine-v21b-ssr`) от `integration/v13`
@ `5b9212d` (включает v21 @ `645d2de`). Правки: `m3_effects.wgsl`, `gfx/m3_post.rs`.

### Причина полос на льду (RMX3853, скрин v21-world)

Подтверждено по коду:

1. **Sky-fallback сэмплил одну строку кадра**: `fs_ssr` при промахе брал
   `src_tex` в `(uv.x, 0.04)` и clamp-проекцию `rv*64` с `min(dir_uv.y, 0.35)`;
   одна и та же полоса неба/гор растягивалась по поверхности и давала
   горизонтальные полосы/размазню.
2. **Грубый трейс**: 5 шагов по 7.2 блока (Android) + толщина
   `scene_d*0.05` (до ~1.8 блока на дистанции) проскакивали кромки и
   принимали пересечения на силуэтах; quarter-res усугублял.
3. **Нормали**: one-sided разность к «ближнему» соседу с порогом
   `d*0.12+0.35` шумела/смещалась на скользящих плоскостях и кромках.
4. **Temporal/блюр**: blend 0.22 + 5-tap радиус до 1.6 текселя размазывали
   ошибки в «мазню» и удерживали шлейфы.

### Что изменено

- **Аналитическое небо из кадра**: добавлен микро-проход `fs_sky_probe` в
  таргет 4x1 `Rgba16Float` (`sky_tex`, binding 7): один раз за кадр усредняет
  sky-пиксели (`depth == 0`) верхней части кадра в цвета зенита/горизонта,
  берёт самый яркий sky-сэмпл как tint солнца. `sky_color(dir)` строит плавный
  градиент horizon→zenith + аналитический диск солнца; никаких strip/clamp
  выборок из `src_tex` в fallback. Точный sky-пиксель на экране по-прежнему
  можно сэмплить при попадании луча (без растягивания).
- **Нормали**: `surface_normal_info` — взвешенная центральная разность по 4
  соседям (вес падает с ростом скачка глубины, порог `max(0.25*d, 0.35)`),
  силуэты (нет валидного соседа по оси) помечаются `valid=0`; SSR/AO на них
  отдают 0/1 вместо потёков. Плоский лёд даёт ровную нормаль вверх.
- **SSR-трейс**: геометрический шаг `ratio=1.5` от суб-блока (~1.1 блока на
  первом шаге) до `SSR_MAX_DIST`; `SSR_STEPS` 8 Android / 10 PC. Толщина
  `clamp(scene_d*0.05, 0.15, 0.60)`, ловля первого перехода front→back с
  5 бисекциями, отсечение силуэтных попаданий (`silhouette_hit`), при
  попадании — точный HDR-цвет; при промахе/выходе за экран — `sky_color`.
- **Roughness/temporal**: радиус блюра `mix(1.0, 0.25, mat)` (лёд/вода/гладкое
  ~0.05–0.15 roughness-эквивалент — почти без размытия, шероховатое до 1
  текселя); `TEMPORAL_BLEND=0.12`, адаптивно делится на `1+1.5*|Δcam|`,
  clamp history к min/max соседей, максимум blend 0.22, сброс на resize и
  телепорте (>24 блоков) сохранён.
- **Debug**: `HORIZON_GAME_SSR_DEBUG=5`/`sky` — аналитический цвет неба
  отражённого луча до Fresnel/композита; 1 SSR, 2 нормали, 3 AO, 4 маска.

### Проверки v21b

- `cargo test -p horizon-client-render --lib -- m3_post graphics::tests` —
  14 passed, 2 ignored (бенч + превью). Новый тест
  `ssr_sky_reflection_is_smooth_on_flat_ice`: сцена с горизонтом, горами и
  плоским льдом; SSR-отражение гладкое (max шаг между строками 4.19,
  средняя горизонтальная разность 2.55 в debug 1), нормали льда ровные
  (средняя горизонтальная разность 1.36), off==baseline сохранён в
  `ssr_and_ao_change_the_synthetic_frame`.
- `cargo check -p horizon-client-render -p horizon-client --lib` — OK.
- `android_build.py --abi arm64-v8a --check` — PASS (dev profile).
- `rustfmt --check gfx/m3_post.rs`, `git diff --check` — OK.
- Превью (ignored-тест `write_effect_preview_pngs`, не коммитятся):
  `/tmp/opencode/v21b-preview-{base,ssr,ao,both,debug-normals,debug-mask,debug-sky}.png`.
  На `both` лёд чётко отражает две перевёрнутые горы и плавный градиент неба,
  полос нет; `ssr` — те же силуэты без шума; `debug-sky` — плавный градиент
  неба отражённого луча.

### Что проверить на устройстве (RMX3853)

1. Лёд/вода: чёткое отражение неба/гор/блоков, без горизонтальных полос и
   «мазни»; снег/камень — слабый скользящий шик.
2. `HORIZON_GAME_SSR_DEBUG=1` — SSR-буфер с силуэтами/небом без полос;
   `=2` — нормали льда ровные (up-facing), без ряби; `=4` — маска яркая на
   льду/воде; `=5` — плавный градиент неба отражения.
3. FPS мира с m3+SSR+AO ≥70 (v21: 73–88). Если просело: `SSR_STEPS` Android
   8→7 или 6, `SSR_MAX_DIST` 36→28; `TEMPORAL_BLEND` уже 0.12.

## v21c: быстрее и чище на Adreno (2026-12-24, engine/v21-shader)

Ветка `engine/v21-shader` (worktree `engine-v21`) от `integration/v13` @ `2454ce6`
(включает v21b @ `adb2df6`). Учтены рекомендации `docs/graphics/V21-SHADER-RESEARCH.md`
(в integration-v13): один CommandEncoder, без новых full-res таргетов, spatial/temporal
разделены, auto-exposure с ограничением EV-шага, фьюжн threshold+downsample, source
декодируется по месту. `prototype/`, `android/`, телефон/сервер не трогались.

### Что изменено

- **Убран full-res decode-проход и `hdr` Rgba16Float target** (`m3_post.rs`,
  `m3_post.wgsl`, `m3_effects.wgsl`): 8-битный кадр декодируется `pow(2.2)` прямо в
  `fs_compose` и в сэмплах `m3_effects` (`decode_src`: SSR hit-цвет, sky probe,
  material mask). Экономия: один full-res проход (чтение 4 Б + запись 8 Б на пиксель)
  и ~7.4 МБ @720p / ~28 МБ @2780×1264 памяти. `fs_decode` удалён; `hdr_lit` остался.
  Bind-группы с входным source (sky probe, SSR, compose) пересоздаются на кадр,
  остальные (`ssr_temporal`, AO, AO blur) кэшируются в `Targets`.
- **Bloom**: отдельный half-res `fs_threshold` слит с первым 9-tap downsample в
  `fs_threshold_down` (hdr_lit → bloom[1] 1/4 res, 9-тап Granite с threshold на каждом
  тепе), добавлено мягкое квадратичное колено (`bloom_knee = 0.25`, порог 0.55) —
  bloom плавно появляется, без резкого включения. Цепочка: threshold_down + 3 down +
  4 up = 8 проходов вместо 9; `bloom[0]` очищается на финальном add-up (LoadOp::Clear).
- **SSR temporal без дублирующего расчёта** (`m3_effects.wgsl`): `fs_ssr` пишет
  material mask в alpha raw-SSR (0 = пиксель отклонён), `fs_ssr_temporal` больше не
  пересчитывает нормаль (4 depth load) и `material_mask` (5 color taps) — читает
  `mat` из alpha, глубину из depth; блюр/репроекция/клэмп истории/дизокклюзия
  сохранены (blend 0.12, clamp 0.22, edge fade 0.06, сброс на resize/>24 блоков).
- **`material_mask`**: 3 сэмпла (центр + 2 диагонали ×2 texel) вместо 5, контраст
  нормирован ×2 (порог/формула те же), декодирование source в linear.
- **Sky probe**: сетка 8×4 (32 сэмпла) вместо 12×6, декодирование source,
  zenith/horizon/sun/avg LUT и `sky_color()` без изменений.
- **AO**: радиальный 1-блок (проекция в uv корректная, `1/(2·d·tan·aspect)`),
  4 спиральных сэмпла golden-angle с поворотом по hash; edge-aware 5-tap blur
  (центр×2 по глубине, веса `1/(1+3|Δd|)`), на небе/силуэтах AO=1 (без гало),
  blur guard для `raw<=1e-5`. Quarter-res на Android / half-res на PC сохранены.
- **Автоэкспозиция** (`m3_post_luminance.wgsl`): сетка анализа ≤32×18 сэмплов
  (≤9 тапов на поток вместо 160×90 @720p), лерп 0.1→0.06, после первого кадра
  (snap) ограничение шага ±0.15 EV/кадр — плавная адаптация в пещере/портале без
  вспышек. Тест `exposure_ramps_without_jumping`.
- **AgX/виньетка/зерно** не менялись (Filament, EV [-12.47393, 4.026069]); HUD/рука/
  титул/cached-menu-blur/offscreen/`FrameTarget` пути не затронуты (пост как и раньше
  после руки/прицела до HUD; `StoreOp::Discard` для hand-depth сохранён).
- SSR остаётся opt-in (`reflections: off` по умолчанию, `ao: on`, `postProcessing: m3`);
  FPS на RMX3853 не измерялся — после сборки APK проверить, и при ≥60 FPS стабильно
  можно включить `reflections: on` по умолчанию.

### Host-замеры (RADV RX 480, Vulkan, release, timestamp queries)

`cargo test -p horizon-client-render --release --lib m3_post::tests::post_chain_gpu_cost_benchmark -- --ignored --nocapture`
(2 прогрева, 10 замеров, включает `snapshot_depth` copy и все проходы M3):

```text
до v21c (из M3-IN-GAME.md v21):
  post only 320x180:      min 0.128 ms
  post+ssr+ao 320x180:    min 0.184 ms (+0.056)
  post only 1280x720:     min 0.694 ms
  post+ssr+ao 1280x720:   min 0.965 ms (+0.271)
после v21c:
  post only 320x180:      min 0.112 ms avg 0.129 ms
  post+ssr+ao 320x180:    min 0.208 ms avg 0.215 ms (+0.096 min)
  post only 1280x720:     min 0.358 ms avg 0.368 ms  (-48%)
  post+ssr+ao 1280x720:   min 0.636 ms avg 0.642 ms  (-34%; +0.278)
```

Пояснение: base-пост подешевел почти вдвое (merge decode + threshold_down +
32×18 luminance); SSR/AO-добавка на 1280×720 по времени та же (~0.28 мс, temporal
resolve теперь без повторного материала, но SSR-сэмплы декодируют 8-битный source),
суммарно цепочка с эффектами на 34% дешевле. На Adreno 732 (FP16/TBDR) экономия
full-res pass'а и трафика должна быть заметнее; цифры FPS на устройстве — за тимлидом
(RMX3853: v20b SSR on ~50–55 FPS, без SSR ~80+; цель ≥60 стабильно).

### Тесты/сборка v21c

- `cargo test -p horizon-client-render --lib -- m3_post::tests graphics::tests`:
  15 passed, 2 ignored (бенч + превью). Добавлен `exposure_ramps_without_jumping`
  (первый кадр snap 0.18, затем ≤0.15 EV/кадр); существующие
  `post_chain_tonemaps_and_blooms_offscreen`, `ssr_and_ao_change_the_synthetic_frame`,
  `ssr_sky_reflection_is_smooth_on_flat_ice`, `frame_target_is_sampleable_by_post`,
  `ssr_debug_env_parses_modes`, `env_overrides_the_graphics_setting`, `graphics::tests` — OK.
- `shaders_translate_to_hlsl_for_directx_12` — naga/HLSL для `m3_effects.wgsl`/`m3_post*` OK.
- `cargo check -p horizon-client-render -p horizon-client --lib` — OK.
- `cargo clippy -p horizon-client-render --lib --tests`: новых замечаний в наших
  правках нет (предсуществующая deny-ошибка `absurd_extreme_comparisons` в
  `mesher/sides.rs:185`; прочие warning'и — существующие).
- `rustfmt +1.95.0 --check .../gfx/m3_post.rs`, `git diff --check` — OK.
- `scripts/build-engine-native.sh` / `android_build.py --abi arm64-v8a --public
  --profile fast --rust-only` — ARM64 `.so` пересобран, `engine/.local/android/launcher-jni/arm64-v8a/libhorizon_android.so`.
- Превью (ignored `write_effect_preview_pngs`): `/tmp/opencode/v21-preview-{base,ssr,ao,both,debug-normals,debug-mask,debug-sky}.png`
  и парные до/после: `/tmp/opencode/v21-before-{base,ssr,ao,both,debug-normals,debug-mask,debug-sky}.png`
  (v21b HEAD) / `/tmp/opencode/v21-after-*.png` (v21c). Синтетическая сцена:
  отражения льда/неба и AO сохраняют форму, bloom мягче на пороге.

### Что проверить на устройстве (RMX3853, Adreno 732)

1. Собрать APK с ветки и поставить; `postProcessing: m3`, `ao: on`.
2. FPS с `reflections: off` (ожидаемо ≥80, base-пост дешевле v21b) и `reflections: on`
   (цель ≥60 стабильно; если да — можно включить SSR по умолчанию). Если <60:
   `SSR_STEPS` Android 8→7/6, `SSR_MAX_DIST` 36→28.
3. Визуал: лёд/вода/мокрые блоки — плавные отражения неба/гор без полос/мерцания;
   AO без гало на небе/руке/HUD; bloom мягкий (без резкого порога и «мыла»); при
   входе в тёмную пещеру экспозиция плавная (без вспышки); HUD/текст резкие.
4. `HORIZON_GAME_SSR_DEBUG=1|2|3|4|5` — debug-виды живы; `reflections: off`/`ao: off`/
   `postProcessing: off` — отключаются/возвращают прежний кадр.
