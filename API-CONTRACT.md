# API-CONTRACT — мост WebView ↔ Android (v2)

Нативный слой инжектирует в WebView объект `window.HorizonNative` и функцию `window.__horizonEmit(type, payload)` для событий.
Все методы асинхронные, возвращают JSON-совместимые значения. Ошибки — `{ ok: false, error: { code, message } }`, успех — `{ ok: true, data }`.
Токены, refresh/access tokens, заголовки авторизации и содержимое Keystore в WebView и логи **не передаются**.

Версия контракта: `window.HorizonNative.version === '2'`, `apiVersion()` → `"2"`.
Схема: `docs/v13-plan/schemas/horizon-native.v2.schema.json`.

## Транспорт и лимиты

```
JS:     window.__HorizonNativeBridge.invoke(requestId, method, argumentsJson)
Kotlin: @JavascriptInterface fun invoke(requestId: String?, method: String?, argumentsJson: String?)
Ответ:  window.__horizonResolve(requestId, { ok, data } | { ok, error })
Событие: window.__horizonEmit(type, payload)
```

- `requestId` — `[A-Za-z0-9._-]{1,128}`, генерируется JS, уникален в рамках страницы.
- `argumentsJson` проверяется по длине **до** парсинга: `storage.*` ≤ 256 KiB, `wallpaper.*` ≤ 4 KiB, остальные методы ≤ 16 KiB. Больше — `E_INVALID_ARGUMENT`.
- Таймауты JS-шима: по умолчанию 20 000 мс; `wallpaper.pick` — 600 000 мс (пользователь выбирает файл). Поздний ответ после таймаута игнорируется.
- `auth.signIn` возвращается сразу; завершение приходит событием `authState`. `auth.signOut` отменяет ожидание.
- Неизвестный метод → `E_UNSUPPORTED`. Неизвестные поля `params` игнорируются (совместимость), но `game.launch.options` валидируется строго по enum/типам.
- v1-fallback: если native вернул `E_UNSUPPORTED` на `apiVersion`, JS пробует `version`. Методы `capabilities`, `game.snapshot`, `storage.remove`, `wallpaper.*` в v1-режиме просто отклоняются с `E_UNSUPPORTED` и не ломают остальные вызовы.

## Методы

| Метод | Аргументы | Ответ `data` |
|---|---|---|
| `version()` / `apiVersion()` | — | `"2"` |
| `capabilities()` | — | `{ apiVersion, engine: { backend:[], mode:[], present:[], msaa:[], shaderCache:bool, validation:bool }, auth: { mode:'MSAL'\|'OFFLINE', configured:bool }, wallpaper: { pick:bool, persist:bool }, servers: { providers:['CZECHCRAFT','LOCAL'], attribution, ping:bool, lan:bool, saved:bool }, instances: { filePicker:bool, modes:['QUICK','MAX'], maxModBytes, maxPackBytes }, trends: { enabled:bool, orientation:'portrait', apiBase, attribution }, graphics: { rawVulkan:bool } }` || `auth.status()` | — | `{ state: 'signed_out' \| 'signing_in' \| 'signed_in' \| 'error', accountId?: string, error?: string, mode?: 'OFFLINE' }` |
| `auth.signIn()` | — | `{ state: 'signing_in' }` (Custom Tabs/system browser, auth code + PKCE, tenant `consumers`, scope `XboxLive.signin offline_access`); завершение — событием `authState` |
| `auth.signOut()` | — | `{ state: 'signed_out' }` (очищает токены и кэш профиля, Keystore-ключ не экспортируется) |
| `profile.get()` | — | `{ id: string (UUID), name: string, skinUrl: string \| null, skinVariant: 'classic' \| 'slim' \| null, capeUrl: string \| null, updatedAt: number, offline?: boolean }` |
| `game.state()` | — | `{ state: 'idle' \| 'downloading' \| 'preparing' \| 'launching' \| 'running' \| 'done' \| 'error', requestId?: string, instanceId?: string, error?: string }` |
| `game.snapshot()` | — | То же, что `game.state()`, плюс `stage?`, `progress?`, `telemetry?` (`{ fps?, frameMs?, displayHz?, backend?, source }`), `since?`, `managerState` (`idle/preparing/running/stopping/stopped/crashed`) |
| `game.launch(request)` | `{ instanceId?: string, server?: { name?: string, address: string } \| string, serverId?: string (alias адреса), options?: { backend?: 'VULKAN' \| 'WGPU', mode?: 'BATCHED' \| 'COMPAT', present?: 'AUTO' \| 'FIFO' \| 'IMMEDIATE' \| 'MAILBOX' (legacy), msaa?: 'OFF' \| '2X' \| '4X', shaderCache?: boolean, validation?: boolean, postProcessing?: boolean, reflections?: boolean, ao?: boolean, shaderPack?: string (legacy) } }` | `{ accepted: true, requestId }`; запускает внутренний `NativeActivity` в `:engine`. `instanceId`/`requestId` — только `[A-Za-z0-9._-]` (1..48/64), `.` и `..` запрещены. `server`/`serverId` валидируются как `host[:port]`/`[ipv6]:port` (пробелы, `/`, `\`, `..` и порт вне 1..65535 запрещены; порт по умолчанию 25565), нормализуются, пишутся в `server` launch-запроса и движок передаёт их как `--server` для авто-подключения; невалидный адрес → `E_INVALID_ARGUMENT` |
| `game.abort(requestId?)` | `{ requestId?: string }` | `{ accepted: true, requestId? }` (идемпотентно) |
| `storage.get(key)` | `string` (namespace `horizon.*`, только нечувствительные настройки) | `{ value: unknown \| null }` |
| `storage.set(key, value)` | `string, JSON` | `{ ok: true }` |
| `storage.remove(key)` | `string` | `{ removed: boolean }` |
| `wallpaper.pick()` | — | `{ name, kind:'image'\|'video', size, url } \| null` |
| `wallpaper.get()` | — | как у `pick` или `null` |
| `wallpaper.clear()` | — | `{ cleared: true }` |
| `servers.search(params)` | `{ query?: string (≤80), filters?: ('ALL'\|'26.3'\|'26.4'\|'ONLINE')[] }` | массив нормализованных серверов `{ id, name, address, motd, version, players, maxPlayers, ping, online, tags, source:'CZECHCRAFT'\|'LOCAL', icon?, iconDescription?, attribution, attributionUrl, genres, kind:'PUBLIC'\|'WHITELIST', discordInvite, applyUrl, members, supportedVersions? }`; только серверы с поддержкой 26.3/26.4 (по метаданным, иначе по status ping; неподдерживаемые/неответившие отбрасываются); ошибки `E_NETWORK`/`E_RATE_LIMIT` |
| `servers.discover()` | — | тот же массив; основной источник — встроенный curated-снимок `assets/servers-curated.json` (26.3/26.4 + whitelist, 800 записей) или `files/servers/servers-catalog.json`; при отсутствии/пустом/битом снимке — сетевые провайдеры (Czech-Craft) с фильтром 26.3/26.4; рейтинг — локально в UI |
| `servers.ping(address)` | строка `host[:port]` / `[ipv6]:port` | `{ id, name, address, motd, version, players, maxPlayers, ping (мс), online:true, source:'PING', icon?: data:image/...;base64, iconDescription?: string }`; недоступный сервер → `online:false` без выдуманного пинга; таймаут → `E_TIMEOUT`; неверный адрес → `E_INVALID_ADDRESS` |
| `servers.lan(params?)` | `{ timeoutMs?: number }` | массив LAN-миров `{ id, name, address, motd, source:'LAN', online:true }` (сканирование 224.0.2.60:4445 один раз, сокет закрывается по завершении; пусто — честный `[]`) |
| `servers.saved.list()` | — | `{ servers: [{ id, name, address, addedAt }], count }` |
| `servers.saved.replace(servers)` / `servers.saved.save(servers)` | `{ servers: object[] }` | то же, что `list()`; невалидные адреса/дубликаты отбрасываются |
| `servers.saved.add(name?, address)` | `{ name?: string, address: string }` | `{ id, name, address, addedAt }`; `E_INVALID_ADDRESS` / `E_DUPLICATE` |
| `servers.saved.remove(address?, id?)` | `{ address?: string, id?: string }` | `{ removed: bool }` |
| `worlds.list()` | — | `{ worlds: [{ id, folderName, name, instanceId, lastPlayed, sizeBytes }] }` — только одиночные миры из `files/profiles/<instanceId>/saves/<world>/level.dat` и `files/saves/<world>/level.dat`; имя из gzip NBT `LevelName` (fallback — папка), скрытые `_`/`.` и benchmark пропускаются, сортировка по mtime desc, ≤50, без абсолютных путей |
| `instances.list()` | — | `{ activeId: string, instances: [{ id, name, mode:'QUICK'\|'MAX', status, createdAt, updatedAt, active, modsCount, packsCount }] }` |
| `instances.get(instanceId)` | `string` | `{ id, name, mode, status, createdAt, updatedAt, active, profile: { mode, options: { key: value } }, mods: [entry], packs: [entry] }` |
| `instances.create(request)` | `{ name: string, mode?: 'QUICK'\|'MAX' }` | карточка инстанса как в `instances.get`; `id` — slug из имени, уникальный; новый инстанс стартует со статусом `NEEDS BUILD` (DEFAULT остаётся `READY`) |
| `instances.update(instanceId, patch)` | `{ instanceId, name?: string, mode?: 'QUICK'\|'MAX' }` | карточка инстанса; смена `mode` перезаписывает ключи профиля в `options.txt` и ставит `NEEDS BUILD` |
| `instances.rename(instanceId, name)` | `{ instanceId, name }` | карточка инстанса |
| `instances.build(instanceId)` | `{ instanceId }` | применяет `options.txt` по текущему mode, проверяет layout/списки модов и паков, ставит `READY`, возвращает карточку инстанса; `E_NOT_FOUND` для неизвестного id |
| `instances.delete(instanceId)` | `{ instanceId }` | `{ deleted: true, activeId }`; `default` → `E_PROTECTED`; во время активного запуска → `E_BUSY`; удаляет `files/profiles/<id>` и `files/instances/<id>` |
| `instances.select(instanceId)` | `{ instanceId }` | `{ activeId }` — выбранный инстанс для `game.launch` без `instanceId` |
| `instances.mods.list(instanceId)` | `{ instanceId }` | `{ mods: [{ id, name, version:'', kind:'mod', source:'local', enabled, installed:true, updateAvailable:false, summary:'', fileName, size }] }` |
| `instances.mods.add(instanceId)` | `{ instanceId }` | открывает SAF (`*/*`), принимает только Horizon content mod `.hmod` с `horizon-mod.toml` (id/version; native `.hmod` с `horizon-native.json` → `E_UNSUPPORTED`, мусор → `E_FORMAT`), копирует в `horizon-mods/` и пишет `mod.<id>:true` в `horizon-mods.txt`; `{ added, mods }` / `{ cancelled:true, mods }` |
| `instances.mods.install(instanceId, source, projectId, version?)` | `{ instanceId, source:'HORIZON', projectId, version? }` | скачивает `.hmod` из Horizon registry (allowlist `github.com/horizon-rust/horizon-mods/releases/download/`), проверяет размер/SHA-256/manifest и ставит как `mods.add`; native-mod → `E_UNSUPPORTED` |
| `instances.mods.remove(instanceId, fileName)` | `{ instanceId, fileName }` | `{ mods: [...] }` |
| `instances.mods.toggle(instanceId, fileName, enabled?)` | `{ instanceId, fileName, enabled?: boolean }` | `{ mods: [...] }`; файл физически переносится `horizon-mods/` ↔ `horizon-mods-disabled/`, `horizon-mods.txt` получает `mod.<id>:true/false` |
| `instances.packs.list(instanceId)` | `{ instanceId }` | `{ packs: [entry] }`; локальные паки + запертый `default` (DEFAULT, BASE) последним |
| `instances.packs.add(instanceId)` | `{ instanceId }` | SAF, только `.zip` с валидным `pack.mcmeta` (иначе `E_FORMAT`), копирование в `resourcepacks/`, добавление в `options.txt:resourcePacks`; `{ added, packs }` / `{ cancelled:true, packs }` |
| `instances.packs.install(instanceId, source, projectId, version?)` | `{ instanceId, source:'HORIZON'\|'MODRINTH', projectId, version? }` | скачивает resource pack `26.3` (Horizon — SHA-256, Modrinth — SHA-512), проверяет allowlist хостов, размер ≤256 MiB, `pack.mcmeta`, ставит в `resourcepacks/`; `E_VERIFY` при несовпадении хеша/размера |
| `instances.packs.remove(instanceId, fileName)` | `{ instanceId, fileName }` | `{ packs: [...] }` |
| `instances.packs.toggle(instanceId, fileName, enabled?)` | `{ instanceId, fileName, enabled?: boolean }` | `{ packs: [...] }`; перенос `resourcepacks/` ↔ `resourcepacks-disabled/` и обновление `resourcePacks` |
| `instances.packs.move(instanceId, fileName, direction)` | `{ instanceId, fileName, direction:'up'\|'down' }` | `{ packs: [...] }`; меняет приоритет в `options.txt:resourcePacks` |
| `trends.open()` | — | `{ opened: true }` — запускает портретную `TrendsActivity` (MINETHREADS) (`sensorPortrait`, отдельный WebView `/trends.html`); лаунчер остаётся в landscape и сохраняет состояние |
| `trends.config()` | — | `{ apiBase, enabled, attribution:'Data: Czech-Craft.eu', product:'RUSTDROID MineThreads' }` (в launcher-мосте; в TrendsActivity добавлены также `trends.fetch`, `trends.join`, `trends.openExternal`, `trends.close`) |
| `mods.catalog(params)`* | `{ query?: string, kind: 'mod'\|'resourcepack' }` | `{ entries: [{ id, name, summary, version, kind, source:'HORIZON'\|'MODRINTH', downloads, authors, installable, reason, fileName }] }` — поиск по Horizon `index.json` (кэш 10 мин; content `.hmod` + native-mod с `installable:false`, `reason:'NATIVE // NEEDS COMPILE SERVICE'`) и Modrinth resource packs для 26.3; сеть только из нативного потока `horizon-catalog` |
| `trends.fetch(request)`* | `{ path, query?, method?: 'GET'\|'POST', body?: object }` | Только TrendsActivity: `{ status, data }` — нативный запрос к `HORIZON_TRENDS_API`. GET allowlist: `/health`, `/v1/servers`, `/v1/trending` (`limit,offset,sort,region,genre,seed,excludeSeen,query,clientId,version=26.3|26.4,online=1,lang=ru|en,tag=<≤24>,collection=new|friends|vanilla`), `/v1/profile`, `/v1/threads/<id>/comments`; POST allowlist: `/v1/seen`, `/v1/events`, `/v1/not-interested`, `/v1/profile/reset`, `/v1/profile/delete`, `/v1/nonce` (`{clientId,items:[{slug|serverId,threadId?}]}`), `/v1/threads/<id>/like`, `/v1/threads/<id>/comments`, `/v1/threads/<id>/report` (JSON-тело ≤8 KiB). Ответ ≤2 MiB, таймаут 8 s; ошибки `E_NETWORK`/`E_TIMEOUT`/`E_API`/`E_INVALID_ARGUMENT` |
| `trends.join(server)`* | `{ name, address }` | Только TrendsActivity: `{ selected:true, address }`, сохраняет выбор и закрывает экран; лаунчер получает событие `trends.return` с `join` |
| `trends.openExternal(url)`* | `{ url }` | Только TrendsActivity: открывает через `Intent(ACTION_VIEW)` только https-хосты `youtube.com`, `youtu.be`, `tiktok.com`, `t.me`, `reddit.com`, `2ch.hk` (и поддомены); при отказе — fallback `vnd.youtube:<id>` / toast, ошибка `E_UNSUPPORTED` |
| `trends.mediaPrefetch(payload)`* | `{ posters?: string[], videos?: string[] }` | Только TrendsActivity: валидирует ≤6 URL (постеры — разрешённые https-хосты или локальные `/media/tg/...`; видео — только `http://127.0.0.1:8790/media/tg/...`, ≤2 видео), дедупит и ставит в нативный prefetch (OkHttp, параллельность 1, отмена на onPause/onDestroy). Постеры качаются при наличии сети всегда, видео — только по Wi-Fi/Ethernet/unmetered-validated. Ответ `{ accepted, posters, videos }`; невалидный URL/лимит → `E_INVALID_ARGUMENT` |
| `trends.close()`* | — | Только TrendsActivity: `{ closed:true }` и закрытие экрана |
Нечувствительное = выбор инстанса/сервера/параметров рендера/настройки UI. Токены/секреты через storage не хранятся.

## Обои (`wallpaper.*`)

- `pick` открывает системный SAF-пикер (`ACTION_OPEN_DOCUMENT`, MIME `image/*, video/*`), берёт **persistable read permission** и сохраняет content URI только в app-private настройках.
- Проверка файла: только растровые MIME (`image/png`, `image/jpeg`, `image/webp`, `image/gif`, `image/avif`) и видео (`video/mp4`, `video/webm`, `video/quicktime`, `video/x-matroska`, `video/3gpp`), размер `1..64 MiB`. `image/svg+xml` отклоняется (активный документ), MIME нормализуется к `type/subtype`. Иначе `E_MEDIA`; если провайдер не даёт persistable permission — `E_PERMISSION`.
- WebView получает только метаданные и same-origin URL `https://appassets.androidplatform.net/wallpaper/current`; SAF/content URI и путь файла через мост **не передаются**. URL отдаётся нативным обработчиком с поддержкой Range (видео), ограничением тела ответа 64 MiB, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` и CSP `default-src 'none'; sandbox`.
- Замена обоев освобождает старый persistable grant.
- `clear` удаляет настройки и освобождает persistable permission; URL после этого отвечает 404.
- `wallpaper.get` в v1-native возвращает `E_UNSUPPORTED`.

## Серверы (`servers.*`)

- Провайдеры: **Czech-Craft.eu** (единственный публичный JSON-каталог без ключа, `GET https://czech-craft.eu/api/server/?page=N`, 15/стр.; только HTTPS с проверкой схемы; таймауты connect 5 s / read 8 s / call 12 s; `User-Agent` обязателен; ретрай один раз на 429/5xx с учётом `Retry-After`; локальный лимитер 60/мин и ≥800 мс между запросами; кэш страниц в памяти TTL 10 мин) и **локальный self-serve каталог** (`assets/servers-catalog.json`, пустой по умолчанию; app-private override `files/servers/servers-catalog.json`). При сети/429 без кэша и без локальных записей возвращается ошибка `E_NETWORK`/`E_RATE_LIMIT`; при наличии локальных/устаревших кэш-записей — они как фолбэк.
- Атрибуция: каждая запись Czech-Craft несёт `attribution: "Data: Czech-Craft.eu"` и `attributionUrl: "https://czech-craft.eu/"`; локальные — `Horizon self-serve catalog`. UI показывает атрибуцию в карточке/результатах.
- Нормализация: адрес приводится к `host:port` по тем же правилам, что `normalizeAddress` в UI (default 25565, IPv6 в скобках, без пробелов/слешей/`..`); MOTD ≤160, версия ≤32, игроки 0..1e6, favicon только `data:image/{png,jpeg,webp,gif};base64` ≤96 KiB (SVG/URL отклоняются). Неизвестные поля остаются `null`/пустыми, «онлайн» не выдумывается.
- `servers.ping` — реальный Java status ping (handshake next-state 1, status request, ping/pong RTT) на `host:port` с таймаутом 3 s по умолчанию; сеть только из нативного хоста, WebView наружу не ходит. Реализация Kotlin повторяет протокол `horizon-client::net::ping` (JNI-экспорта статуса в `libhorizon_android.so` пока нет).
- `servers.lan` — одноразовое прослушивание multicast `224.0.2.60:4445` (`[MOTD]..[/MOTD][AD]port[/AD]`, парсинг как в `lan/discovery.rs`), очистка записей по TTL 10 s, без постоянного слушателя. На Android на время сканирования берётся `WifiManager.MulticastLock` (`CHANGE_WIFI_MULTICAST_STATE`/`ACCESS_WIFI_STATE`) и гарантированно освобождается в `finally`; при отсутствии разрешения скан честно возвращает пустой список.
- `servers.discover/search` фильтруют выдачу по поддержке 26.3/26.4: версии берутся из `version`/`server_version`/`supported_game_versions`, тегов и имени (диапазоны вида `1.21.11 - 26.3` поддерживаются, `26.1.x`/`26.2+`/`1.21.x` без 26.3/26.4 — нет); при неизвестной версии выполняется status ping с коротким таймаутом/кэшем, неответившие отбрасываются. `genres`/`kind`/`discordInvite`/`applyUrl`/`members` сериализуются в bridge (для провайдеров без этих полей genres классифицируются по имени/тегам/MOTD, остальные остаются пустыми).
- `servers.saved.*` — app-private JSON `files/servers/servers.json` (`{v:1, servers:[{id,name,address,addedAt}]}`, атомарная запись, ≤500 записей, ≤512 KiB, путь фиксирован под `filesDir`, без path traversal). Файл `servers.dat` движка не трогается (один писатель на файл). `servers.saved.*` принимают аргументы до 256 KiB.

## MineThreads (портретное приложение, `trends.*`)

- `TrendsActivity` — отдельная Activity (`sensorPortrait`, тема `TrendsTheme` без ActionBar, `exported=false`), собственный WebView грузит локальный `https://appassets.androidplatform.net/trends.html` из того же prototype-бандла (Vite multi-page: `index.html` + `trends.html`, без rail/сцены лаунчера). Back/жест: если открыт INFO bottom-sheet — закрывает его (`window.__trendsBack`), иначе `finish()` возвращает в лаунчер без пересоздания.
- Портретный экран подключается к локальному RUSTDROID MineThreads API. Базовый URL — `BuildConfig.HORIZON_TRENDS_API` (gradle property/local.properties `HORIZON_TRENDS_API`, по умолчанию `http://127.0.0.1:8790`; на устройстве `adb reverse tcp:8790 tcp:8790`). Запросы идут **через нативный мост** `trends.fetch` (allowlist выше), поэтому WebView не ходит на cleartext-origin и не нуждается в CORS/mixed-content.
- `res/xml/network_security_config.xml`: `cleartextTrafficPermitted=false` для всего, исключение только для `127.0.0.1` и `localhost` (нужно OkHttp для loopback API); `usesCleartextTraffic="false"` сохранён. Внешние хосты в MineThreads WebView: официальные embed/медиа-хосты YouTube, TikTok, Telegram, Reddit, 2ch через `TrendsWebViewClient` с отдельным CSP (`frame-src` `youtube.com`, `youtube-nocookie.com`, `tiktok.com`; `img-src` https; `Referrer-Policy: strict-origin-when-cross-origin`); остальное → 403.
- WebView: `mediaPlaybackRequiresUserGesture=false`, `domStorageEnabled=true`, `mixedContentMode=NEVER_ALLOW`, User-Agent как обычный Chrome Android (маркер `; wv)` удаляется — это не обходит bot-check Google, а даёт стандартную страницу плеера). Активная карточка без reduced-motion автостартует muted-iframe (`youtube.com/embed/<id>?autoplay=1&mute=1&playsinline=1&rel=0&modestbranding=1` или `tiktok.com/embed/v2/<id>`), неактивные iframe не держатся (≤1 на экран); у каждой медиа-карточки есть постер + `YT`/`OPEN` (внешняя ссылка). `onPause/onStop` → `window.__trendsLifecycle(false)` (iframe размонтируется), `webView.onPause()/pauseTimers()`; `onResume` возобновляет. Серверы без тредов показывают сгенерированную HUD-карточку.
- Мульти-источники: `youtube` (постер + embed, бейдж YOUTUBE), `tiktok` (постер + PLAY → embed, иначе `OPEN IN TIKTOK`), `telegram`/`reddit`/`2ch` (HUD-карточка с заголовком/excerpt/автором и `OPEN TELEGRAM`/`OPEN REDDIT`/`OPEN 2CH`, без фейкового видео). Несколько тредов на сервер листаются кнопками ‹ › / свайпом по медиа. Скачивание/перезаливка видео не выполняется — только официальные embed и внешние ссылки.
- Данные: `GET /v1/trending?limit=30&offset=&sort=for_you|trending|new&region=EU|US|ASIA|RU|GLOBAL&clientId=<uuid>`; `clientId` — uuid в localStorage `rustdroid.trends.client`, выбор `sort`/`region` (`AUTO` по locale/timezone) хранится в `rustdroid.trends.sort`/`rustdroid.trends.region`; кэш страниц в памяти (ключ sort+region+offset), догрузка при приближении к концу. При недоступном API в браузере — `OFFLINE DEMO` на мульти-источник моках (youtube/tiktok/telegram/reddit/2ch).
- Комментарии MINETHREADS: один поток на сервер — `GET/POST /v1/servers/<slug>/comments` (`{comments,count}` / `{ok,comment,count}`, лимит 280, author guest); счётчик на карточке/rail из `serverCommentsCount ?? commentsCount ?? thread.commentsCount ?? 0`; при `E_HTTP_404/405/400`, `E_API` (старый формат) или `E_UNSUPPORTED` — fallback на прежний `/v1/threads/<id>/comments`; rate-limit (`E_HTTP_429`) показывается ошибкой. Прогресс-бар 2px + scrubbing реализован для native `<video>` (Telegram); для YouTube/TikTok iframe не показывается (IFrame API сообщения не гарантированы в WebView).
- Социальные действия (action rail ≥48px): LIKE `POST /v1/threads/<id>/like` (`{clientId, like}`) — оптимистичный toggle + акцент оранжевый + откат при ошибке; COMMENTS — bottom-sheet с `GET/POST /v1/threads/<id>/comments` (лимит 280, `author:'guest'`, loading/error/empty, закрытие backdrop/ESC/Back); SHARE — копирует `thread.url` (или адрес сервера) + toast `COPIED`; REPORT (в INFO-шите) — `POST /v1/threads/<id>/report` + toast `REPORTED`; SAVE/JOIN/INFO/YT-OPEN сохранены.
- Атрибуция: `RUSTDROID MineThreads` + `Data: Czech-Craft.eu · Modrinth · Minehut · Reddit · 2ch · Telegram · YouTube/TikTok embeds`.
- SAVE пишет в общий app-private ключ `horizon.servers` (`storage.get/set` в Trends-мосте разрешены только для него), поэтому сохранённые серверы сразу видны в лаунчере; JOIN сохраняет `join` в `horizon_trends_pending`, закрывает экран, а `MainActivity.onResume` эмитит `trends.return` (`{ opened:true, join? }`) — UI перечитывает список и выбирает сервер (`selectedServer`) в разделе SERVERS.
- Вход из лаунчера: HUD-строка `MINETHREADS // SHORT VIDEO` на экране SERVERS → `window.HorizonNative.trends.open()`; в браузере без native открывается `/trends.html` в новой вкладке.

## События (`window.__horizonEmit(type, payload)`)

| type | payload |
|---|---|
| `authState` | `{ state, accountId?, error?, mode? }` |
| `profileChanged` | объект профиля как в `profile.get()` |
| `bootStage` | `{ stage: string, requestId?, instanceId? }`; значение передаётся из schema-1 HOST-IPC движка (пробелы нормализуются: `LOADING  ASSETS` → `LOADING ASSETS`, UI приводит к `LOADING_ASSETS`), неинтерпретируемые renderer-сообщения не парсятся; повторы стадии не эмитятся |
| `progress` | `{ percent: number (0..100), stage?: string, requestId?, instanceId? }` |
| `gameState` | `{ state, requestId?, instanceId?, error? }` |
| `instances` | `{ action: 'created'\|'updated'\|'built'\|'deleted'\|'selected'\|'mods'\|'packs', instanceId?: string, activeId: string, instances: [...] }` — после успешной мутации `instances.*` (как в `instances.list`); клиент может не перезапрашивать список |
| `telemetry` | `{ fps?: number, frameMs?: number, displayHz?: number, backend?: 'VULKAN' \| 'WGPU', renderer?: string, pingMs?: number, source: 'engine' \| 'demo', instanceId?, requestId? }` — `source:'engine'` это живой срез метрик из HOST-IPC (`event:"telemetry"`): не terminal и не меняет `gameState`, эмитится не чаще 1 раза в секунду, битые/отрицательные значения полей отбрасываются; `renderer`/`pingMs` остаются для `source:'demo'` |
| `error` | `{ code: string, message: string, fatal?: boolean }` |
| `trends.return` | `{ opened: true, join?: { name, address } }` — эмитится `MainActivity.onResume` после закрытия `TrendsActivity`; UI перечитывает `horizon.servers` и фокусирует выбранный JOIN сервер |

События с чужим `requestId` игнорируются; строки > 16 KiB и сырые сообщения движка отбрасываются/санитизируются до кода и короткого текста (≤160 символов).

## Жизненный цикл `:engine`

- Владелец состояния — Android-менеджер. Внутренние состояния: `IDLE → PREPARING → RUNNING → STOPPING → STOPPED|CRASHED → IDLE`. UI видит контрактные значения (`launching/running/done/error`); `stopping` не маскируется под `done`.
- Один живой процесс `:engine` = один запуск. Пока `engine-ipc/process.lock` удерживается движком, `game.launch` возвращает `E_BUSY` (проверка до парсинга options). Повторный запуск возможен только после подтверждённой смерти процесса.
- Shader options (v23): `options.postProcessing` / `options.reflections` / `options.ao` — strict booleans, default `true` when omitted (legacy clients keep M3 + SSR + AO on). Before the engine starts, `EngineLaunchManager` atomically patches `files/profiles/<instanceId>/horizon-graphics.txt` via `HorizonGraphicsFile.patch(...)`: `postProcessing:m3|off`, `reflections:true|false`, `ao:true|false`; other lines/comments/key order are preserved, missing keys are appended. `game.launch` does not need these fields in `options.json`; `horizon-graphics.txt` is the single engine input. `horizon.engine` storage schema is v5 (`settings.shaders: { postProcessing, reflections, ao }`); v1–v4 payloads migrate to all `true`, Android `HorizonSettingsValidator` accepts v1–v5 and preserves the block. SSR/AO are effective only when post-processing is ON (UI disables them and the launcher sends `false` for both when M3 is off).
- First-run notice (v23): the launcher shows a mandatory full-screen HUD acknowledgement (`EXPERIMENTAL SHADERS`, M3/SSR/AO warning, RU short line, 48px `I UNDERSTAND // CONTINUE`) before any use; Esc/backdrop/Back do not dismiss it, sibling app content is marked `inert`/`aria-hidden` while pending. Acknowledged in localStorage key `rustdroid.experimentalNotice.v1` (`{version:1,acknowledged:true}`); clearing app data shows it again. Shown in debug and release. The acknowledgement is mirrored to the Android host via `notice.acknowledge` (and cleared via `notice.reset`) so `ExperimentalNoticeGate` blocks MINETHREADS/deep links (`rustdroid://server/<slug>`) until acknowledged; after CONTINUE a pending deep link opens TrendsActivity. Clearing app data resets both copies.
- IPC на запуск: `files/engine-ipc/<requestId>/` c `events.jsonl` и `stop`. Каталог не переиспользуется; очистка — только после terminal-события **и** смерти процесса.
- `game.abort` создаёт `stop` (идемпотентно), шлёт package-private broadcast и переводит запуск в `STOPPING`; таймаут → `E_TIMEOUT`/`error`, а не вечное `running`.
- `done` ставится только по HOST `DONE`; смерть процесса без terminal-события → `error` (`E_ENGINE`). После принятого abort UI ждёт terminal `gameState` до 20 секунд.

## Инстансы (`instances.*`)

- **Изоляция.** Каждый инстанс — отдельный профиль в app-private storage: игровой каталог `files/profiles/<id>` (его же использует движок как `gameHome`), метаданные — `files/instances/<id>/meta.json`, реестр и выбранный инстанс — `files/instances/registry.json`. Внутри игрового каталога: `horizon-mods/`, `horizon-mods-disabled/`, `horizon-mods.txt`, `resourcepacks/`, `resourcepacks-disabled/`, `options.txt`.
- **Валидация.** `id` — `[a-z0-9][a-z0-9._-]{0,47}`, без `..`; имя инстанса — 1..32 символа без `\ / : * ? " < > |` и control-символов, пробелы схлопываются, уникальность без учёта регистра; файлы модов/паков — безопасное basename-имя 1..96 символов без `/`, `\`, `..`, ведущей точки, только `.hmod` для content-модов и `.zip` для паков, лимиты 64 MiB (мод) и 256 MiB (пак), пустой файл/несовпадение размера отклоняются; `.hmod` обязан содержать `horizon-mod.toml` (id `[a-z0-9_]{1,64}`, version), `pack.mcmeta` обязан быть валидным JSON с форматом пака. Все пути проверяются canonical-путём под private root, symlink-компоненты (`profiles/<id>`, подкаталоги, целевые файлы) отклоняются. Временные файлы импорта удаляются при ошибке.
- **Миграция.** При первом создании реестра legacy-пayload `horizon.instances` (если есть) импортируется один раз: валидные сборки получают свои `profiles/<id>`, активный id сохраняется (иначе `default`), фейковые/невалидные записи отбрасываются. Существующий `profiles/default/options.txt` и файлы `mods/`/`resourcepacks/` не перезаписываются; `default` всегда присутствует и защищён от удаления.
- **QUICK vs MAX PERFORMANCE.** Реальные различия — слияние ключей рендерера (подтверждены `horizon-client-render/src/options_file.rs`) в `profiles/<id>/options.txt` при создании инстанса и смене режима; пользовательские/неизвестные ключи сохраняются:

  | ключ `options.txt` | `QUICK` | `MAX` |
  |---|---|---|
  | `graphicsPreset` | `fast` | `fancy` |
  | `renderDistance` | `6` | `16` |
  | `simulationDistance` | `5` | `12` |
  | `maxFps` | `60` | `260` |
  | `particles` | `2` (minimal) | `0` (all) |
  | `entityDistanceScaling` | `0.5` | `1.5` |
  | `mipmapLevels` | `0` | `4` |
  | `renderClouds` | `false` | `fast` |
  | `ao` | `false` | `true` |
  | `entityShadows` | `false` | `true` |
  | `cutoutLeaves` | `false` | `true` |
  | `enableVsync` | `true` | `false` |

  При запуске `options.txt` не перезаписывается (правки игрока сохраняются). Компиляционный build-профиль движка (release/fast) пока не передаётся: схема launch-запроса v1 (`deny_unknown_fields`) не содержит поля mode сборки; `QUICK`/`MAX` применяются через `options.txt` и профиль рендера. Память/лимит heap на уровне инстанса не настраивается (не фейкуем поле).
- **Моды и паки.** `horizon-mods/` и `resourcepacks/` — физический источник истины: выключение переносит файл в `*-disabled/`, поэтому движок действительно перестаёт его загружать; для content-модов дополнительно пишется `horizon-mods.txt` (`mod.<id>:true|false`). Приоритет паков хранится в `meta.json:packOrder` и синхронизируется с `options.txt:resourcePacks` (`["file/<name>.zip", ...]`). `mods.catalog` читает Horizon `index.json` (кэш `files/mod-browser/horizon-index.json`, 10 мин) и Modrinth resource packs; `instances.mods.install`/`instances.packs.install` качают только с allowlist-хостов и проверяют SHA-256/SHA-512 + архив до записи. Native-моды в каталоге видны, но помечены `NATIVE // NEEDS COMPILE SERVICE` и не устанавливаются.
- **Запуск.** `game.launch` без `instanceId` запускает выбранный (`activeId`) инстанс; явный неизвестный `instanceId` → `E_NOT_FOUND`; `gameHome` остаётся `files/profiles/<id>`, движок читает `options.txt`, `mods/`, `resourcepacks/` из своего каталога. Поведение прежнего `default`-профиля сохранено.

## MINETHREADS v1.0 stage 3 (поиск, фильтры, телеметрия)

- `GET /v1/trending`: новые query-параметры `version=26.3|26.4`, `online=1`, `lang=ru|en`, `tag=<строка ≤24>`, `collection=new|friends|vanilla` (вместе с `query`; ответ может содержать `suggestedQuery`/`suggested_query` — строка исправленного запроса; `license` не используется, данных лицензии в каталоге нет). Фильтры: 12 жанров в UI (ALL + 11), старые PRIVATE/TECH/OTHER остаются валидными; сброс очищает все ключи `rustdroid.trends.{genre,region,whitelist,version,online,lang,tag,collection}`; счётчик активных учитывает все фильтры.
- Поиск: debounce 300мс, пустой/пробельный/короткий (<2) запрос не отправляется; `AbortController` + generation guard отменяет/игнорирует устаревшие ответы (`signal` в `fetchTrendingPage`/browser fetch, `E_ABORTED`), ошибка `SEARCH FAILED // <code>` + RETRY без demo-карточек; `DID YOU MEAN // <suggestedQuery>` кликабельно; `localStorage` история `rustdroid.trends.search.history` (≤8, дедуп, новые сверху) и недавние `rustdroid.trends.search.recent` (≤5 `{slug,name,query}`), панель HISTORY/RECENT/CLEAR HISTORY при пустом запросе; спецсимволы/эмодзи/HTML безопасны (React text + `maxLength=48`).
- Телеметрия: `POST /v1/events` типы `search {query,results}`, `search_empty {query,results:0}` (один раз на новый query/результат, без дублей на poll/loadMore), `player_error {slug,threadId,source,code}` (≤1 раз на карточку/тред/код; YouTube code 2/5/100/101/150, `native_error`, `photo_error`, `timeout`), `watch` дополнительно `{pct:25|50|75|100}` на 25/50/75/98% native video (один раз на порог, сброс при смене карточки); обычная persist-очередь с `eventId` без nonce.
- `POST /v1/profile/delete` `{clientId}` (UUID): кнопка `DELETE MY DATA` в INFO с двухшаговым подтверждением `CONFIRM DELETE`; после успеха очищаются local seen/cache(перед перезагрузкой)/history/recent/resume и генерируется новый `clientId`, перезагрузка ленты, тост `DATA DELETED` / `DELETE FAILED // code`. TrendsBackend POST allowlist += `/v1/profile/delete`.
- Не реализовано осознанно: UI-перевод RU/EN (есть только фильтр языка контента `lang`), фильтр лицензии (нет данных в каталоге), пороги досмотра для iframe YouTube/TikTok (только watchMs на уходе).

## Haptics, deep-link и офлайн-кэш (v42)

- `HorizonNative.haptic(type)` → bridge `haptic` (`{ type: 'light'|'medium'|'heavy'|'tick' }`) в лаунчере и `trends.haptic` в MineThreads; выполняет `View.performHapticFeedback` только при включённой настройке `horizon.engine` `haptics != OFF`; неизвестный тип/ошибка — тихий no-op (`{ performed: false }`), без новых permissions.
- Deep-link: `rustdroid://server/<slug>` (и `intent://server/<slug>#Intent;scheme=rustdroid;package=dev.horizonlauncher.app;...`, а также `rustdroid://minethreads?slug=<slug>`); slug `[a-z0-9][a-z0-9._-]{0,63}` без `..`. MainActivity передаёт slug в TrendsActivity (`#server=<slug>` + JS `window.__trendsOpenServer`/`__trendsOpenSearch`, fallback hash).
- Trends GET `/v1/trending` первая страница (`offset=0`, `limit≤50`, без `query`) кэшируется в `files/trends-cache/last-trending.json` (≤30 items, ≤300 КБ, TTL 7 дней); при сетевой ошибке/таймауте возвращается JSON с `{offlineCache:true,cached:true,offline:true}`, POST не кэшируется.
- Опциональный `HORIZON_CATALOG_URL` (HTTPS, пусто по умолчанию): фоновая синхронизация curated-снимка раз в 6ч в `files/servers/curated-remote.json` (≤5 МБ, фильтр 26.3/26.4 + whitelist), свежий remote используется раньше bundled; ошибки тихие.
- MineThreads WebView: фоновый прогрев скрытого WebView в MainActivity (без сети/JS), `cacheMode=LOAD_DEFAULT`, троттлинг `window.__trendsPerf({low})` по `onTrimMemory`/`PowerManager` thermal status, упрощённый режим при старом/неизвестном WebView (<100 major).
- MineThreads v1.0 stage 2: `TrendsMediaCache` — дисковый LRU `files/trends-media-cache` (**180 МБ**, max файл 100 МБ), имена `<sha256(abs URL)>.bin` + sidecar `contentType/size` без сырых URL/IP; atomic `.tmp`+rename, очистка битых/нулевых/осиротевших при старте, LRU по mtime (hit обновляет), `trim()`; `TrendsWebViewClient.shouldInterceptRequest` отдаёт hit из кэша локальных `/media/...` и разрешённых https-постеров с `Accept-Ranges: bytes`/`Content-Length`, поддержкой `Range` (206 + `Content-Range`, срез файла), 416 на невалидный Range, HEAD без тела; miss → `null` (WebView грузит напрямую). `TrendsMediaPrefetcher` (OkHttp, 1 поток, dedup, пауза на onPause) наполняет кэш; постеры — при наличии сети, видео — только Wi-Fi/Ethernet/validated-NOT_METERED. `TrendsLifecycleGate`: `ACTION_SCREEN_OFF` → пауза + prefetch.pause (SCREEN_ON сам не возобновляет), API 31+ `AudioManager` mode listener (`MODE_IN_CALL`/`MODE_IN_COMMUNICATION` → пауза, обычный режим → resume только если Activity resumed и экран включён); API 29–30 — onPause. `onResume/onPause/onStop` используют gate без двойного resume.

## Правила и совместимость

- Аргументы `options` опциональны; неизвестные ключи игнорируются. Дефолты: `backend=VULKAN`, `mode=BATCHED`, `present=AUTO`, `msaa=OFF`, `shaderCache=false`, `validation=false`. Enum-поля регистрозависимы; неверный тип/enum → `E_INVALID_ARGUMENT`.
- `E_BUSY` — если активен любой запуск, включая `STOPPING`. `E_UNSUPPORTED` — для `MAILBOX`, MSAA 2X/4X, `shaderCache=true`, `validation=true`, `shaderPack` (legacy).
- Android bridge сериализует только типизированные поля launch-запроса. `sessionFile` не передаётся; токены, произвольные argv и содержимое файлов в Intent не попадают. Нормализованный `server` (адрес `host[:port]`) передаётся в `REQUEST_V1` JSON и далее в `--server` движка — авто-подключение работает в native-сборке; пустой `server` означает обычный офлайн-запуск.
- Имя offline-профиля — `Player`, каталог игры — app-private `files/profiles/<instanceId>`.
- `game.launch` без готовых ресурсов требует упакованный проверенный bootstrap descriptor (`resource-bootstrap.json`, HTTPS или HTTP loopback:8123, sha256, size ≤ 4 GiB).
- Движок должен сообщать эффективные настройки, а не только запрошенные:

  | Поле | Планируемый маппинг | Текущая поддержка |
  |---|---|---|
  | `backend=VULKAN` | Native adapter → Android `GraphicsApi::Vulkan` / `prefer_vulkan`; выбор batching задаётся отдельно через `mode`. | Запрос передаётся движку; фактически выбранный API остаётся authoritative в engine logs. |
  | `backend=WGPU` | WGPU означает существующий wgpu-managed `AUTO` selection, а не отдельный backend. | Значение передаётся движку без подмены на Vulkan; фактический adapter остаётся authoritative. |
  | `mode=BATCHED` / `COMPAT` | `gpu_batching=true` / `false`, соответственно. | Поддерживается HOST-IPC. |
  | `present=AUTO` | Оставить выбор Android surface/renderer и сообщить фактический режим после создания surface. | Передаётся движку как `AUTO`. |
  | `present=FIFO` | VSync/FIFO в per-profile graphics config; подтвердить effective mode. | Передаётся движку как `FIFO`; renderer может применить свой документированный fallback. |
  | `present=IMMEDIATE` | Отключить VSync и запросить Immediate; если surface/device не поддерживает его — не рапортовать Immediate. | Передаётся движку как `IMMEDIATE`; фактический режим проверяется на устройстве. |
  | `present=MAILBOX` (legacy) | Историческое значение принимается только для совместимости. | `E_UNSUPPORTED` на Android. |
  | `msaa=OFF` | Оставить текущий `sample_count=1`. | Поддерживается; `2X`/`4X` возвращают `E_UNSUPPORTED`. |
  | `shaderCache=false` | Не запрашивать runtime cache. | Поддерживается как безопасный default; `true` возвращает `E_UNSUPPORTED`. |
  | `validation=false` / `true` | `false` оставляет решение build profile; включение требует реальной validation-layer setup. | `false` поддерживается; `true` возвращает `E_UNSUPPORTED`. |
  | `shaderPack` (legacy) | classic Iris/OptiFine ZIP packs не являются продуктовым путём. | `E_UNSUPPORTED` до запуска процесса. |

- Storage: namespace `horizon.*`, ключ ≤160 байт, значение ≤256 KiB, запрещены подстроки `token`, `secret`, `password`, `credential`, `auth` (без учёта регистра); browser mock применяет те же ограничения.
- `storage.get` для `horizon.engine`, `horizon.wallpaper`, `horizon.appearance` возвращает нормализованное значение по тем же правилам, что JS-модели (`prototype/src/engine/model.js`, `prototype/src/wallpaper/model.js`): битый JSON/неизвестная версия → дефолты, enum — точное совпадение, числа clamp, неизвестные ключи отбрасываются. Валидатор никогда не throw.
- В браузерном mock ENGINE-настройки сохраняются, а game state и выборы инстанса/сервера живут только в текущей вкладке и не восстанавливаются после перезагрузки.
- Обратная совместимость: новые поля добавляются, существующие не удаляются; неизвестные ключи игнорируются; ломающие изменения — только с `version` +1 и записью в этот файл.
- Ошибки: `E_AUTH`, `E_NETWORK`, `E_NO_ACCOUNT`, `E_ENGINE`, `E_BUSY`, `E_UNSUPPORTED`, `E_STORAGE`, `E_TIMEOUT`, `E_MEDIA`, `E_PERMISSION`, `E_INVALID_ARGUMENT`, `E_RATE_LIMIT`, `E_INVALID_ADDRESS`, `E_DUPLICATE`, `E_NOT_FOUND` (нет инстанса/файла), `E_CONFLICT` (имя/файл заняты), `E_PROTECTED` (`default` инстанс/пак), `E_LIMIT` (лимит числа инстансов), `E_INSTANCE` (ошибка файловой операции инстанса). Текст ошибки — короткий, без токенов/персональных данных. `instances.*` при ошибке мутации дополнительно эмитит событие `error` (`fatal:false`).- Безопасность: `@JavascriptInterface` только для разрешённых методов; origin проверяется через `WebViewAssetLoader` (`https://appassets.androidplatform.net`), внешние URL не получают мост; debug-инспекция WebView только в debug-сборке.

> v56 (chore/v56-remove-dossier): Server Dossier API (`/v1/servers/<slug>/dossier`, `/v1/servers/<slug>/dossier/search`, `/v1/dossier/jobs/<id>`, `/v1/servers/<slug>/dossier/feedback`) удалён из v1.0 и клиентского allowlist; backend отключён отдельно. VK/Google возвращены вне allowlist внешних ссылок.
