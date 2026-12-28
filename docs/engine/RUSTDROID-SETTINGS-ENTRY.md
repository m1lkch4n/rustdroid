# RUSTDROID // SETTINGS entry in vanilla Minecraft options

Ветка `engine/v22-settings-entry` (worktree `engine-v22`, от `integration/v13` @ `a5449c0`).
Задача: перенести вход в in-game `RUSTDROID // MENU` в физическую строку
настроек Minecraft, сохранив старый оверлей/плавающую кнопку как fallback.

## Где кнопка

- Экран: vanilla **Video Settings** (`OptionsUi`, `Page::Video`), первая строка
  списка — полноширинная кнопка `RUSTDROID // SETTINGS` (310 GUI px,
  высота 24 GUI px вместо стандартных 20, чтобы при GUI scale 2+ хитбокс был
  ≥48 физических px; в сетке строк 25 px остаётся 1 px зазор).
- Файл: `engine/crates/horizon-client-render/src/options_ui.rs`
  (`Act::RustDroidSettings`, `Event::RustDroidSettings`).
- Кнопка не фильтруется поиском (`Row::Buttons` сохраняется всегда), не
  смещает/не перекрывает `Done` (проверено на 320×240 и 427×240), вписывается
  в существующую сетку Vanilla OptionsList.
- Pointer click, touch tap, `Tab`/focus + `Enter`/`Space` выдают
  `Event::ButtonClick` + `Event::RustDroidSettings`.

## Как открывается меню

- Android (`Game::handle_option_events`, `Event::RustDroidSettings`):
  `ingame_menu::open_from_settings(&mut touch_ui.horizon, &mut touch_ui.floating_menu)`
  — поднимает существующий `RUSTDROID // MENU` поверх `Screen::Options`,
  не меняя `OptionsUi::stack`. Пока оверлей открыт, `options_mouse` / `options_key` /
  `options_scroll` перенаправляют ввод в меню (скролл, `Escape` = закрыть оверлей),
  тач на Android уже идёт через `android_aux_touch` → `floating_menu_touch`.
- Title/Startup (`StartupMenu::menu_option_events`): то же на Android; `Back`/
  `Escape` и колесо/клавиши сначала закрывают/скроллят оверлей.
- Desktop fallback: у desktop нет touch-HUD оверлея, поэтому событие открывает
  существующую страницу `Options > Horizon Settings` (`Page::Horizon`).
- Возврат: `RESUME`, тап по scrim или `Escape`/`Back` закрывают только
  `floating_menu`; под ним остаётся тот же `Page::Video` (стек Options не
  трогается), затем обычный `Back` возвращает `Video -> Main -> Close`.
- Старый доступ (перетаскиваемая плавающая кнопка `RUSTDROID`/жест/`touch_ui.floating_menu`)
  не менялся: `ingame_menu::touch` по-прежнему открывает меню с кнопки, тест
  `legacy_floating_button_still_opens_and_scrim_still_closes` это проверяет.
- `prefers-reduced-motion` / `motion::set_game_animations_disabled`: кнопка Options
  статична, меню рисуется существующим reduced-motion путём (`open_from_settings`
  не запускает анимаций), HUD/рука/титул не затрагивались.

## Проверки

- `cargo test -p horizon-client-render --lib options_ui::tests` — 57 passed,
  2 ignored; новый `rustdroid_settings_button_is_in_video_settings_with_a_48px_touch_target`
  (наличие/лейбл/геометрия/48px scale/click/Enter/Space/фильтр/возврат стека).
- `cargo test -p horizon-client --lib ingame_menu::tests` заблокирован
  предсуществующими ошибками test-таргета (`mod_content_tests.rs`,
  `mod_registry.rs` без tests.rs, `jar_transpiler.rs` tempfile, `resource_install.rs`
  unsafe при `forbid(unsafe_code)`); новые unit-тесты добавлены в `ingame_menu.rs`.
- `cargo check -p horizon-client-render --lib` и `cargo check -p horizon-client --lib` OK.
- `android_build.py --abi arm64-v8a --check` PASS (1m58s).
- `rustfmt --edition 2024 --check`: новый код `options_ui.rs` 0 diff; в
  `options.rs`/`startup_menu.rs`/`ingame_menu.rs` остались только предсуществующие
  diff-хунки вне добавленных строк; `git diff --check` чисто.
- `clippy`: новых замечаний в изменённых файлах нет (предсуществующие ошибки/варнинги
  upstream: `horizon-client-render` deny в `mesher/sides.rs`, клиентские dead_code).
- ARM64 `.so`: см. `docs/engine/BUILD.md` (fast build, `scripts/build-engine-native.sh`).

## Осталось проверить на устройстве

- RMX3853 landscape: тап по `Video Settings > RUSTDROID // SETTINGS` открывает
  `RUSTDROID // MENU`, `RESUME`/scrim/`Back` возвращают на Video Settings;
  touch-хитбокс ≥48 px при фактическом GUI scale; свайп-скролл и слайдеры внутри
  меню работают поверх Options; старый floating-button fallback не сломан.
- Клавиатура/виртуальная мышь Android: фокус `Tab`, `Enter`, `Escape`, hover/active
  визуал строки; `prefers-reduced-motion` (game animations disabled) без залипаний.
