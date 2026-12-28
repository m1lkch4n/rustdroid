# Android engine-host IPC contract

Status: schema 1, implemented in `horizon-client/src/android_host.rs` and
`horizon-client/src/android/game_launch.rs`.

The Android shell starts the internal NativeActivity in the private `:engine`
process and supplies one explicit Intent string extra:

```text
dev.horizon.launcher.engine.REQUEST_V1
```

Its value is UTF-8 JSON, at most 16 KiB. No shell command, arbitrary argv list,
credential, access token, or secret is accepted. `sessionFile` is only a path
to a short-lived file in app-private storage; its contents are never placed in
the Intent or emitted to logs.

## Request schema

All keys below are required except `sessionFile`, `resourceBundle`, `eventFile`,
and `stopFile` (each may be omitted or `null`). Unknown keys are rejected.
Enum spelling is case-sensitive.

```json
{
  "protocolVersion": 1,
  "requestId": "launch-01",
  "resources": "/data/user/0/dev.horizon/files/.local/horizon-client/26.3",
  "gameHome": "/data/user/0/dev.horizon/files/profiles/profile-1",
  "sessionFile": "/data/user/0/dev.horizon/files/sessions/short-lived.json",
  "resourceBundle": {
    "url": "https://downloads.example.invalid/26.3.zip",
    "sha256": "<64 hexadecimal characters>",
    "size": 52695462
  },
  "eventFile": "/data/user/0/dev.horizon/files/engine-ipc/launch-01/events.jsonl",
  "stopFile": "/data/user/0/dev.horizon/files/engine-ipc/launch-01/stop",
  "offlineName": "Player",
  "server": "",
  "backend": "VULKAN",
  "mode": "BATCHED",
  "present": "AUTO",
  "msaa": "OFF",
  "shaderCache": false,
  "validation": false
}
```

- `protocolVersion`: exactly `1`.
- `requestId`: 1–64 ASCII letters, digits, `.`, `_` or `-`; echoed in events.
  `.` and `..` are rejected because the id is also an IPC directory name.
- `gameHome`: absolute, existing directory under the app's internal private
  data root.
- `resources`: without `resourceBundle`, any existing absolute directory under
  app-private storage is accepted, preserving the original schema-1 behavior.
  When `resourceBundle` is supplied, this must identify the app-private
  `.local/horizon-client/26.3` directory; it may be absent until installation.
- `sessionFile`: optional absolute, existing regular file under the same
  private root. If absent, `offlineName` must be non-empty and at most 16
  UTF-16 units. `server` may be empty; both strings reject control characters.
- `resourceBundle`: optional object with exactly `url`, `sha256`, and `size`.
  The engine pins the bundle version to its compiled
  `horizon_core::VANILLA_VERSION`; callers must not send a version field.
  `size` must be 1 byte–4 GiB and `sha256` exactly 64 hexadecimal characters.
  The URL must use HTTPS with a non-empty hostname, or HTTP to a loopback host
  (`127.0.0.1`, `localhost`, `[::1]`) on port `8123` (the `adb reverse` test
  server). Credentials and fragments are rejected. The engine enforces the same
  policy as `EngineResourceBundleReader.kt` and
  `scripts/build-engine-native.sh`. If resources
  are not ready, the engine downloads, verifies the exact size and SHA-256,
  safely extracts the archive, and reports download-byte progress. A valid
  existing install is reused; an incomplete version directory or one with a
  symlink manifest is replaced only after the new bundle has been verified.
- `eventFile`: optional append-only JSONL output, created if absent. v13
  requires the exact path
  `<privateRoot>/engine-ipc/<requestId>/events.jsonl`.
- `stopFile`: optional cooperative stop trigger. v13 requires the exact path
  `<privateRoot>/engine-ipc/<requestId>/stop`. Creating this regular file
  signals the event loop to start the running game's normal save-and-close
  path. If the engine is still on the loading screen, the loop exits directly.
  During bundle installation, download/extraction checks the stop request
  between I/O chunks and removes partial staging files; an already-blocked
  network read can take up to its configured 120-second read timeout to return.
  The file is polled every ~175 ms and is never removed by the engine; the
  shell removes the request directory only after the process is dead.
  `eventFile` and `stopFile` must be different paths.
- All supplied paths must be absolute, remain under the canonical app-private
  root, contain no `..` component, and not traverse symlinks. `gameHome` and
  `sessionFile` must exist; the final `eventFile`/`stopFile` may be absent.
  Their parent directory (`engine-ipc/<requestId>/`) must already exist.
  `eventFile` and `stopFile` must not alias each other or `sessionFile`.
  A flat legacy layout such as `engine-ipc/<requestId>.jsonl` is rejected with
  `E_INVALID_REQUEST`; there is no silent compatibility mode.
- `backend`: `VULKAN` requests `GraphicsApi::Vulkan`; on Android the engine
  tries Vulkan first and may fall back to GLES (including the existing
  PowerVR safety fallback). `WGPU` means the existing wgpu-managed `AUTO`
  selection, whose Android order is Vulkan then GLES. WGPU is the renderer
  abstraction, not a separate GPU backend. The actual adapter remains
  authoritative in the engine's adapter log; the request is not an assertion
  that Vulkan was selected.
- `mode`: `BATCHED` sets the existing `gpu_batching` switch; `COMPAT` disables
  it.
- `present`: `AUTO` keeps the profile's VSync/present configuration; `FIFO`
  enables VSync and requests FIFO; `IMMEDIATE` disables VSync and requests
  Immediate. Android's `android_chosen_present_mode` excludes MAILBOX; if the
  surface cannot provide a requested mode, the renderer applies its existing
  fallback. There is no `MAILBOX` request value.

  Before the game reads its settings, the host seeds frame pacing into
  `gameHome/options.txt` (`horizon-graphics.txt` for the present mode). This
  is a one-time migration per profile, recorded by the marker file
  `gameHome/.horizon-frame-pacing-v14`:
  - **No marker** (a fresh or legacy profile): `AUTO` and `IMMEDIATE` apply
    `maxFps=260` (unlimited), `enableVsync=false` and `presentMode=immediate`,
    even when a legacy `options.txt` still holds the old defaults
    `maxFps:120`/`enableVsync:true`. `FIFO` applies `enableVsync=true` and
    leaves `maxFps` as it is. The files are saved and the marker is written
    afterwards.
  - **Marker present**: the profile belongs to the player. Saved values
    (even `maxFps:60`/`enableVsync:true`) are kept; only a missing key is
    filled in, and the present mode is never rewritten.

  The marker contains the effective values at migration time:
  `schema=1`, `maxFps=<n>`, `enableVsync=<bool>`, `presentMode=<name>`, one
  per line. Its presence, not its content, decides whether migration runs.
  This replaces the upstream `apply_experimental_to_game` defaults on the
  direct host path; the in-game options remain authoritative afterwards.

  `run_host` also calls the Activity's optional
  `applyHighRefreshRate(Activity, int)` with 120 Hz before the game starts,
  so the window is not left on a 60 Hz display mode. A shell without that
  method logs one warning and continues normally.

- `msaa`: only `OFF` is accepted. `2X` and `4X` return `E_UNSUPPORTED`;
  current render pipelines use sample count 1 and have no multisample resolve.
- `shaderCache`: `false` is accepted as “do not request a runtime cache”.
  `true` returns `E_UNSUPPORTED`; persistent shader-cache control is not
  implemented.
- `validation`: `false` leaves validation to the engine build profile.
  `true` returns `E_UNSUPPORTED`; there is no runtime validation toggle.

Invalid JSON, unknown fields, unsupported values, missing/out-of-root paths,
symlink traversal, and invalid identities fail closed: the engine does not
fall back to the upstream launcher. The launch arguments are constructed as a
`Vec<String>`; values are not joined into shell text. Error codes are
`E_INVALID_REQUEST`, `E_UNSUPPORTED`, and `E_ENGINE`.

## Process ownership

The `:engine` process is single-use:

```text
<privateRoot>/engine-ipc/
  process.lock            # exclusive FileLock held while :engine is alive
  <requestId>/
    events.jsonl          # append-only, schema 1
    stop                  # cooperative stop marker
```

- On entry, `android_main` takes an exclusive non-blocking lock on
  `engine-ipc/process.lock` and holds it until the process dies (the OS
  releases it). The engine uses POSIX `fcntl(F_SETLK)` byte-range locks on
  every Unix target, the same lock family as the shell's Java
  `FileChannel.tryLock()`: `flock()` and `fcntl()` locks are independent on
  Linux, so mixing them would make a live engine look dead. The shell detects
  a live engine by trying the same lock; it must not delete IPC files until
  that lock is free.
- A second `android_main`/`run_host` in the same process is refused with
  `E_ENGINE` (`engine process already used; one launch per :engine process`)
  before a second winit `EventLoop` is created. Host process statics
  (`HOST_REQUEST_ID`, `HOST_EVENT_FILE`, `HOST_FIRST_FRAME`, ...) belong to
  that one launch.
- `engine-ipc` and `process.lock` must be real files/directories, not
  symlinks. The request directory is never reused between launches.
- In this product build the upstream APK updater and the anonymous live-count
  heartbeat are disabled unconditionally in `:engine`. Without `REQUEST_V1` the
  engine does not start the upstream launcher: it reports an error and exits.
  The launcher remains only as a development fallback behind
  `HORIZON_DEV_LAUNCHER=1`.

## Events

The engine writes one JSON object per event to Android logcat under tag
`Horizon`, prefixed by `HORIZON_HOST_EVENT `. The shell/backend should filter
the private engine process and parse the JSON object after that prefix; it
must not parse human-readable renderer messages as this contract. When
`eventFile` is supplied, the same schema-1 event is appended as one JSON line
and flushed immediately; logcat output remains enabled. Records are written
with their newline as one buffer. If an earlier process left an unterminated
record, opening the file fails with `InvalidData` rather than corrupting that
record by appending another JSON object; the caller should rotate or remove the
truncated event file before retrying.

Every event has `schema: 1`, `requestId`, and `event`. The event writer also
includes the optional keys `gameState`, `bootStage`, `progress`, `code`, and
`message` as `null` when not applicable.

```json
{"schema":1,"requestId":"launch-01","event":"state","gameState":"accepted","bootStage":"REQUEST_ACCEPTED","progress":0,"code":null,"message":null}
{"schema":1,"requestId":"launch-01","event":"stage","gameState":null,"bootStage":"LOADING ASSETS","progress":null,"code":null,"message":null}
{"schema":1,"requestId":"launch-01","event":"progress","gameState":null,"bootStage":"LOADING ASSETS","progress":50,"code":null,"message":null}
{"schema":1,"requestId":"launch-01","event":"stage","gameState":null,"bootStage":"ENGINE_STARTING","progress":null,"code":null,"message":null}
{"schema":1,"requestId":"launch-01","event":"stage","gameState":null,"bootStage":"FIRST_FRAME","progress":null,"code":null,"message":null}
{"schema":1,"requestId":"launch-01","event":"progress","gameState":null,"bootStage":"FIRST_FRAME","progress":100,"code":null,"message":null}
{"schema":1,"requestId":"launch-01","event":"state","gameState":"running","bootStage":"RUNNING","progress":null,"code":null,"message":null}
{"schema":1,"requestId":"launch-01","event":"telemetry","fps":118.5,"frameMs":8.44,"displayHz":120.0,"backend":"VULKAN","gameState":null,"bootStage":null,"progress":null,"code":null,"message":null}
{"schema":1,"requestId":"launch-01","event":"state","gameState":"done","bootStage":"DONE","progress":null,"code":null,"message":null}
```

### Telemetry

Once the first frame is running, the host emits a `telemetry` event about
once per second, as measured by the game's frame counter (frames divided by
the elapsed interval, so it is a real presented-frame rate, not a request):
`fps` (number), `frameMs` (number, `1000/fps`, the average frame time),
`displayHz` (the display's current refresh rate, or `null` when Android does
not report it), and `backend` (`VULKAN` or `WGPU`, the launch request's API
choice). Numeric fields are finite, non-negative, and rounded to two
decimals. The lifecycle keys are present and `null`, matching every other
event. Telemetry stops with the frame loop on stop, `done`, or `error`; it is
never emitted before the first frame.

`progress` is integer percent. Resource installation reports download-byte
progress under `LOADING ASSETS`, capped at `99`; extraction has no fractional
callback. **`100` remains reserved for the first rendered frame**
so schema-1 clients cannot mistake a completed download for a running game.
When resources are already ready, `LOADING ASSETS` events are omitted.
`FIRST_FRAME` emits a stage, then progress `100`, then state `running`.
Renderer initialization has no trustworthy fractional progress callback.
On startup/runtime failure an `error` event carries `gameState: "error"`,
`bootStage: "ERROR"`, one of the error codes above, and a bounded `message`:
one line, at most 160 characters, with URLs and path-like tokens replaced by
`[redacted]`. A rejected request uses `requestId: "unknown"` because the
request identity itself may be invalid; it is written to logcat, and to
`eventFile` when the raw Intent extra still carries a valid path. Since the
normal event writer is not initialized yet at that point, the engine re-reads
the raw JSON and accepts `eventFile` only when `requestId` is a safe component
and the path is exactly
`<privateRoot>/engine-ipc/<requestId>/events.jsonl`, under the canonical
private root, with no `..` or symlinked component. The error is appended and
flushed there, so the shell does not wait for its timeout.

`accepted → [LOADING ASSETS] → ENGINE_STARTING → first rendered
frame/running → done` describes the current host lifecycle. A clean `done` is
emitted only after the game's save-and-close path (or a loading-screen exit)
completes, and the terminal event is flushed before the process exits. A
failure while saving or rendering turns the terminal event into `error`
instead of `done`. A first-frame event is emitted once only. In
integrated-host mode, game quit/close and `stopFile` exit the winit event loop
instead of returning to the upstream launcher; `stopFile` sets the shared
stop flag and the event-loop user event runs the same save-and-close path as
`CloseRequested`. Android Back remains the game's in-game back action.
Upstream Catalog/launcher construction is bypassed on this path.

## Verification record

Checked 2026-12-21 (schema-1 baseline):

- `cargo check -p horizon-client --lib` — PASS (1m 31s); only existing
  dead-code warnings.
- `cargo test -p horizon-client --lib android_host::tests --no-fail-fast` —
  BLOCKED before execution by 24 existing test-build errors outside this
  change: missing `src/mod_registry/tests.rs`, unresolved `tempfile`, and
  stale `mod_content_tests` references (`SignForm`, `FlatSettings`, sign
  helpers).
- `cargo test -p horizon-client --test android_host_contract --no-fail-fast`
  — PASS (3/3, 141.12s). This integration target verifies settings mapping,
  unsupported/unknown inputs, payload size and identity limits without
  compiling the unrelated broken unit-test modules.
- Initial Android build — source compilation reached the final link, then
  failed because the NDK API-21 linker stub lacks `-laaudio`. The plain
  requested environment also first lacked `aarch64-linux-android-clang`.
- Android target build — PASS, 84.16s, using the installed NDK 28.2.13676358
  API-29 compiler/linker and explicit `CC_aarch64-linux-android`,
  `AR_aarch64-linux-android`, and
  `CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER`:

  ```sh
  CARGO_HOME="$HOME/.cargo" RUSTUP_HOME="$HOME/.rustup" \
  PATH="$HOME/.cargo/bin:$HOME/Android/jdks/jdk-21.0.13.1+2/bin:$PATH" \
  ANDROID_HOME="$HOME/Android/Sdk" \
  ANDROID_NDK_HOME="$HOME/Android/Sdk/ndk/28.2.13676358" \
  JAVA_HOME="$HOME/Android/jdks/jdk-21.0.13.1+2" \
  CC_aarch64-linux-android="$HOME/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/aarch64-linux-android29-clang" \
  AR_aarch64-linux-android="$HOME/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/llvm-ar" \
  CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="$HOME/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/aarch64-linux-android29-clang" \
  cargo build -p horizon-android --target aarch64-linux-android --profile dev
  ```

- `cargo fmt --all -- --check` remains blocked by pre-existing formatting
  differences across the vendored workspace and a missing
  `crates/horizon-client/src/mod_registry/tests.rs`; touched host/IPC files
  and `crates/horizon-client/tests/android_host_contract.rs` pass individual
  `rustfmt --check`. `git diff --check` is clean.

Round 2 PC verification (2026-12-22):

- `cargo test -p horizon-client --test android_host_contract --no-fail-fast`
  — PASS, 11/11. Includes legacy/custom and private-path validation,
  `..`/symlink rejection, resource URL/hash/size checks, event-file
  append/flush and truncated-tail protection, session/IPC path collision
  rejection, local-`TcpListener` bundle install/progress and interrupted
  install repair/cancellation coverage.
- `cargo check -p horizon-client --lib` — PASS; existing workspace/dead-code
  warnings only.
- Public ARM64 `fast` Rust build — PASS, 153.72 seconds. Exact command and output
  path/checksum are recorded in `BUILD.md`. No APK or device test was run in
  this round; RMX3853 testing is owned by the team lead.

v13 host lifecycle round (2026-12-22, branch `engine/v13-host`):

- `cargo test -p horizon-client --test android_host_contract` — PASS, 15/15.
  Added coverage for the one-shot gate, exclusive `process.lock`, bounded
  single-line error sanitization, the exact per-request IPC layout (including
  rejection of the flat legacy layout) and `requestId` path-component
  rejection.
- `cargo check -p horizon-client --lib` — PASS; existing warnings only.
- `cargo check -p horizon-android --target aarch64-linux-android` (NDK
  28.2.13676358, API 29) — PASS; existing warnings only.
- Public ARM64 `fast` build of `libhorizon_android.so` via
  `engine/tools/android_build.py --public --profile fast --rust-only` —
  PASS, 505 s. Output
  `engine/target/aarch64-linux-android/fast/libhorizon_android.so`,
  98,609,648 bytes, SHA-256
  `bc53726a8daea7106d3b5178cc1626bdf9b14a79a3a5994698c53245b5fa019c`.
  The `.so` is a local build artifact and is not committed.
- No phone, ADB or device test was used in this round.

v13 fix round (2026-12-22, branch `engine/v13-fixes`):

- `cargo test -p horizon-client --test android_host_contract` — PASS, 16/16
  (one `#[ignore]`d child-process helper is not a test result). Added
  cross-process `fcntl` exclusivity for `process.lock` (a child process is
  required because `fcntl` locks belong to a process, as Java's do), raw-extra
  `eventFile` recovery for rejected requests, the `[::1]:8123` loopback case,
  and rejection of non-8123 loopback ports, remote HTTP, credential and
  fragment URLs.
- `cargo check -p horizon-client --lib` — PASS; existing warnings only.
- `cargo check -p horizon-android --target aarch64-linux-android` (NDK
  28.2.13676358, API 29) — PASS; existing warnings only.
- `cargo test -p horizon-client --lib resource_install` remains BLOCKED by 25
  pre-existing compile errors in unrelated unit-test modules
  (`mod_content_tests` and others); the URL policy is covered by the
  integration target instead.
- Public ARM64 `fast` build of `libhorizon_android.so` via
  `engine/tools/android_build.py --public --profile fast --rust-only` —
  PASS, 3m 49s. Output
  `engine/target/aarch64-linux-android/fast/libhorizon_android.so`,
  98,786,576 bytes, SHA-256
  `a2675c834f7f44a3b7628a9495f09fe58094a5ad59a67ef48ba55a8f06b4475e`.
  The `.so` is a local build artifact and is not committed.
- No phone or ADB was used in this round.

v14 one-time frame-pacing migration (2026-12-22, follow-up):

- `cargo test -p horizon-client --test android_host_contract` — PASS, 20/20.
  New coverage: a legacy `maxFps:120`/`enableVsync:true` profile without the
  marker migrates to 260/false/Immediate and writes the marker; with the
  marker a player's 60/true is kept; `FIFO` keeps `maxFps`; a second call
  after migration does nothing.
- `cargo check -p horizon-android --target aarch64-linux-android` (NDK
  28.2.13676358, API 29) — PASS, 16.55s (incremental); existing warnings only.
- No `.so` rebuild, phone, ADB or device test in this follow-up.

v14 frame-pacing round (2026-12-22, branch `engine/v14-fps`):

- `cargo test -p horizon-client --test android_host_contract` — PASS, 19/19.
  The four new tests cover present-to-seed mapping on a fresh profile
  (`AUTO`/`FIFO`/`IMMEDIATE`), preservation of player-saved `maxFps`/
  `enableVsync`, applying and persisting the seed once, and telemetry JSON
  serialization (fields, nulls, `WGPU`, non-finite clamping).
- `cargo check -p horizon-client --lib` — PASS; existing warnings only.
- `cargo check -p horizon-android --target aarch64-linux-android` (NDK
  28.2.13676358, API 29) — PASS (3m05s); existing warnings only.
- Public ARM64 `fast` build of `libhorizon_android.so` via
  `engine/tools/android_build.py --public --profile fast --rust-only` with the
  pinned rustup toolchain on `PATH` — PASS (8m36s). Output
  `engine/target/aarch64-linux-android/fast/libhorizon_android.so`,
  98,863,168 bytes, SHA-256
  `ce0097e2a445efa795de7a17fa54fe710aa0209e487f7c31b32e25403e558834`.
  The `.so` is a local build artifact and is not committed.
- No phone, ADB or device test was used in this round.
