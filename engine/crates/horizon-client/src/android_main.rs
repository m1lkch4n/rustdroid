// Android's native entry point. The simulation and renderer are shared with desktop.

pub use horizon_client::mod_list;

#[allow(dead_code, clippy::collapsible_match)]
// Shared vanilla match structure and desktop harnesses.
mod game;
#[path = "android/game_launch.rs"]
mod game_launch;
#[path = "android/launcher.rs"]
mod launcher;
// Share the desktop launcher's actual search, compatibility checks, downloads,
// dependency resolution and Java content porting; GPUI itself is desktop-only.
// These files are formatted in the launcher's separate Rust 2021 workspace.
#[rustfmt::skip]
#[allow(dead_code)]
#[path = "../../../launcher/src/account.rs"]
mod account;
#[rustfmt::skip]
#[allow(dead_code)]
#[path = "../../../launcher/src/browser.rs"]
mod browser;
#[path = "android.rs"]
pub(crate) mod android;
#[path = "android/dns.rs"]
mod android_dns;
#[path = "android/catalog.rs"]
mod catalog;
#[path = "android/device_preferences.rs"]
mod device_preferences;
#[path = "android/device_runtime.rs"]
mod device_runtime;
#[path = "android/diagnostics.rs"]
mod diagnostics;
#[path = "android/display.rs"]
mod display;
#[path = "android/document_bridge.rs"]
mod document_bridge;
#[path = "android/document_provider.rs"]
mod document_provider;
#[path = "android/document_store.rs"]
mod document_store;
#[path = "android/documents.rs"]
mod documents;
#[path = "android/exit_reports.rs"]
mod exit_reports;
#[path = "android/gallery.rs"]
mod gallery;
#[path = "android/native_ime.rs"]
mod native_ime;
#[path = "android/performance.rs"]
mod performance;
#[path = "android/platform.rs"]
mod platform;
#[rustfmt::skip]
#[allow(dead_code)]
#[path = "../../../launcher/src/proxy.rs"]
mod proxy;
#[path = "android/search_queue.rs"]
mod search_queue;
#[path = "android/secure_store.rs"]
mod secure_store;
#[path = "android/shader_catalog.rs"]
mod shader_catalog;
#[path = "android/updater.rs"]
mod updater;
#[rustfmt::skip]
#[allow(dead_code)]
#[path = "../../../launcher/src/skins.rs"]
mod skins;
// The shared account protocol needs only the launcher's version and data path.
mod backend {
    pub const VERSION: &str = "1.0.1";
    static HOME: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();
    pub fn initialize(home: std::path::PathBuf) {
        let _ = HOME.set(home);
    }
    pub fn game_home() -> std::path::PathBuf {
        data_dir()
    }
    pub fn game_mod_api_level() -> Option<u32> {
        Some(horizon_mods::api_level::LEVEL)
    }
    pub fn data_dir() -> std::path::PathBuf {
        HOME.get().expect("android_main sets account home").clone()
    }
}

use std::cell::RefCell;
pub(crate) fn keyboard_mouse_input() -> bool {
    horizon_client::android_runtime::active_input() == catalog::InputHost::KeyboardMouse
}
pub(crate) fn configure_input_mode(mode: catalog::InputHost) {
    horizon_client::android_runtime::configure_input(mode);
}
pub(crate) fn touch_visible() -> bool {
    horizon_client::android_runtime::active_input() == catalog::InputHost::Touch
}
pub(crate) fn touch_input(touch: bool) {
    horizon_client::android_runtime::note_input(if touch {
        catalog::InputHost::Touch
    } else {
        catalog::InputHost::KeyboardMouse
    });
}
pub(crate) fn save_input_mode() {
    APP.with(|app| {
        if let Some(home) = app.borrow().as_ref().and_then(|a| a.internal_data_path()) {
            let mut config = catalog::Config::load(&home);
            let mode = horizon_client::android_runtime::input_mode();
            if config.input_host != mode {
                config.input_host = mode;
                if let Err(e) = config.save(&home) {
                    log::warn!("Saving input mode: {e}");
                }
            }
        }
    });
}
pub(crate) const PUBLIC_BUILD: bool = match option_env!("HORIZON_ANDROID_PUBLIC") {
    Some(value) => value.len() == 1 && value.as_bytes()[0] == b'1',
    None => false,
};

#[unsafe(no_mangle)]
fn android_on_create(state: &winit::platform::android::activity::OnCreateState<'_>) {
    init_logging();
    horizon_protocol::install_system_srv_lookup(android_dns::query_srv);
    if let Err(error) =
        unsafe { native_ime::initialize(state.vm_as_ptr().cast(), state.activity_as_ptr().cast()) }
    {
        log::error!("Android system keyboard initialization: {error}");
    }
}
use winit::{
    event_loop::EventLoop,
    platform::android::{EventLoopBuilderExtAndroid, activity::AndroidApp},
};

thread_local! {
    static APP: RefCell<Option<AndroidApp>> = const { RefCell::new(None) };
}

/// One native entry per process: a second `android_main` must not create a
/// second `EventLoop` or reuse the host statics of the first launch.
static ANDROID_MAIN_ENTERED: horizon_client::android_host::OneShot =
    horizon_client::android_host::OneShot::new();

/// Held until the process dies, so the shell can detect a live `:engine`.
static PROCESS_LOCK: std::sync::OnceLock<horizon_client::android_host::ProcessLock> =
    std::sync::OnceLock::new();

/// The upstream launcher without `REQUEST_V1` is a development fallback only;
/// the product path launches through the validated host request.
fn dev_launcher_enabled() -> bool {
    std::env::var("HORIZON_DEV_LAUNCHER").is_ok_and(|value| value == "1")
}

fn acquire_process_lock(home: &std::path::Path) -> Result<(), String> {
    let directory = home.join("engine-ipc");
    std::fs::create_dir_all(&directory)
        .map_err(|error| format!("cannot create engine-ipc: {error}"))?;
    let metadata = std::fs::symlink_metadata(&directory)
        .map_err(|error| format!("cannot inspect engine-ipc: {error}"))?;
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err("engine-ipc must be a real directory".into());
    }
    let lock =
        horizon_client::android_host::ProcessLock::try_acquire(&directory.join("process.lock"))
            .map_err(|error| {
                format!("another engine process holds engine-ipc/process.lock ({error})")
            })?;
    PROCESS_LOCK
        .set(lock)
        .map_err(|_| "engine process lock is already held".to_string())
}

pub(crate) fn android_event_loop() -> Result<EventLoop<()>, winit::error::EventLoopError> {
    APP.with(|app| {
        EventLoop::builder()
            .with_android_app(
                app.borrow()
                    .as_ref()
                    .expect("android_main sets APP")
                    .clone(),
            )
            .build()
    })
}

/// M2c test-renderer mode: the raw-Vulkan layer (`horizon_gpu_*`, C ABI v1)
/// owns the NativeActivity window and presents every frame instead of wgpu.
/// There is exactly one present owner: this path never creates a winit
/// `EventLoop` or a wgpu surface, and it never starts the game world.
///
/// Enabled when `HORIZON_RAW_VULKAN=1` is set at build time (baked default)
/// or in the process environment (runtime override, `0` disables). Default is
/// off, so the normal wgpu game path is untouched.
#[cfg(target_os = "android")]
mod raw_vulkan_host {
    use super::game_launch::LaunchRequest;
    use horizon_client::android_host::{HostEventFile, sanitize_error_message};
    use horizon_gpu::host::{self, HorizonGpuStats};
    use serde_json::json;
    use std::ffi::c_void;
    use std::path::Path;
    use std::ptr::NonNull;
    use std::time::{Duration, Instant};
    use winit::platform::android::activity::{AndroidApp, MainEvent, PollEvent};

    const ABI_VERSION: u32 = 0x0001_0000;
    /// Frame pacing target: 60 Hz. FIFO present already blocks on vsync, so
    /// this only trims the non-vsync (MAILBOX/IMMEDIATE) paths.
    const FRAME_INTERVAL: Duration = Duration::from_micros(16_667);

    /// Runtime override wins; otherwise the value baked in at build time.
    pub fn enabled() -> bool {
        match std::env::var_os("HORIZON_RAW_VULKAN") {
            Some(value) => value.to_str() == Some("1"),
            None => matches!(option_env!("HORIZON_RAW_VULKAN"), Some("1")),
        }
    }

    fn stop_requested(path: Option<&Path>) -> bool {
        let Some(path) = path else {
            return false;
        };
        std::fs::symlink_metadata(path)
            .is_ok_and(|metadata| metadata.is_file() && !metadata.file_type().is_symlink())
    }

    /// Append-only HOST-IPC writer matching the engine contract's schema 1.
    struct Events {
        request_id: String,
        file: Option<HostEventFile>,
    }

    impl Events {
        fn new(
            request_id: String,
            path: Option<&Path>,
        ) -> Result<Self, Box<dyn std::error::Error>> {
            let file = path.map(HostEventFile::open).transpose()?;
            Ok(Self { request_id, file })
        }

        fn emit(&self, body: serde_json::Value) {
            let message = body.get("message").and_then(|value| value.as_str());
            let line = json!({
                "schema": 1,
                "requestId": self.request_id,
                "event": body.get("event"),
                "gameState": body.get("gameState"),
                "bootStage": body.get("bootStage"),
                "progress": body.get("progress"),
                "code": body.get("code"),
                "message": message.map(sanitize_error_message),
            })
            .to_string();
            log::info!("HORIZON_HOST_EVENT {line}");
            if let Some(file) = &self.file
                && let Err(error) = file.append_line(&line)
            {
                log::error!("raw-vulkan: cannot append host event: {error}");
            }
        }

        fn flush(&self) {
            if let Some(file) = &self.file
                && let Err(error) = file.flush()
            {
                log::error!("raw-vulkan: cannot flush terminal host event: {error}");
            }
        }
    }

    #[derive(Default)]
    struct Gpu {
        started: bool,
        live: bool,
        paused: bool,
        pending_window: bool,
        stats: HorizonGpuStats,
        samples: Vec<f32>,
    }

    impl Gpu {
        fn attach(
            &mut self,
            window: NonNull<c_void>,
            width: u32,
            height: u32,
            present_mode: u32,
        ) -> Result<(), String> {
            let code = if self.started {
                host::resume(window, width, height, present_mode)
            } else {
                host::init(window, width, height, present_mode)
            };
            if code != 0 {
                let call = if self.started { "resume" } else { "init" };
                return Err(format!(
                    "horizon_gpu_{call} failed: code={code} {}",
                    host::last_error()
                ));
            }
            self.started = true;
            self.live = true;
            self.pending_window = false;
            Ok(())
        }

        /// Stops presenting and destroys swapchain/surface before the window
        /// reference is released. Idempotent: Pause and TerminateWindow both
        /// arrive for one window.
        fn detach(&mut self) {
            if !self.live {
                return;
            }
            let code = host::suspend();
            if code != 0 {
                log::warn!(
                    "raw-vulkan: suspend returned {code}: {}",
                    host::last_error()
                );
            }
            self.live = false;
        }

        fn resize(&mut self, width: u32, height: u32) {
            if !self.live {
                return;
            }
            match host::resize(width, height) {
                0 => {}
                1 => log::info!("raw-vulkan: swapchain recreated for {width}x{height}"),
                code if code < 0 => log::warn!(
                    "raw-vulkan: resize to {width}x{height} failed: code={code} {}",
                    host::last_error()
                ),
                _ => {}
            }
        }

        fn record_stats(&mut self) {
            let mut stats = HorizonGpuStats::default();
            if host::get_stats(&mut stats) == 0 {
                if stats.gpu_frame_us > 0.0 {
                    self.samples.push(stats.gpu_frame_us);
                }
                self.stats = stats;
            }
        }

        fn summary(&self) -> String {
            if self.samples.is_empty() {
                return format!(
                    "no GPU timestamps yet; present_calls={} present_hz={:.1}",
                    self.stats.present_queue_calls, self.stats.present_queue_hz
                );
            }
            let min = self.samples.iter().copied().fold(f32::INFINITY, f32::min);
            let max = self.samples.iter().copied().fold(0.0_f32, f32::max);
            let avg = self.samples.iter().sum::<f32>() / self.samples.len() as f32;
            format!(
                "gpu_frame_us min={min:.1} avg={avg:.1} max={max:.1} samples={} present_calls={} present_hz={:.1} cpu_frame_ms={:.2}",
                self.samples.len(),
                self.stats.present_queue_calls,
                self.stats.present_queue_hz,
                self.stats.cpu_frame_ms
            )
        }
    }

    fn present_mode(request: &LaunchRequest) -> u32 {
        use horizon_client::graphics::PresentMode;
        match request.settings.present.settings() {
            Some((_, PresentMode::Mailbox)) => 1,
            Some((_, PresentMode::Immediate)) => 2,
            _ => 0,
        }
    }

    pub fn run(
        app: &AndroidApp,
        request: LaunchRequest,
        request_id: String,
    ) -> Result<(), Box<dyn std::error::Error>> {
        let events = Events::new(request_id, request.event_file.as_deref())?;
        let present_mode = present_mode(&request);
        let abi = host::abi_version();
        log::info!(
            "raw-vulkan M2c test renderer: abi=0x{abi:08x} present_mode={present_mode} home={}",
            request.game_home.display()
        );
        if abi != ABI_VERSION {
            let message =
                format!("horizon_gpu ABI 0x{abi:08x} does not match expected 0x{ABI_VERSION:08x}");
            events.emit(json!({
                "event": "error",
                "gameState": "error",
                "bootStage": "ERROR",
                "code": "E_ENGINE",
                "message": message,
            }));
            events.flush();
            return Err(message.into());
        }
        events.emit(json!({
            "event": "state",
            "gameState": "accepted",
            "bootStage": "REQUEST_ACCEPTED",
            "progress": 0,
        }));
        events.emit(json!({"event": "stage", "bootStage": "ENGINE_STARTING"}));

        let mut gpu = Gpu::default();
        let mut first_frame = false;
        let mut failure: Option<String> = None;
        let mut quit = false;
        let mut needs_resize = false;
        let mut next_frame = Instant::now();
        let mut last_report = Instant::now();

        while !quit {
            if stop_requested(request.stop_file.as_deref()) {
                // Stop first: no more frames, then teardown below.
                log::info!("raw-vulkan: stop marker observed; leaving the frame loop");
                break;
            }
            let timeout = if gpu.live && !gpu.paused {
                next_frame
                    .saturating_duration_since(Instant::now())
                    .min(Duration::from_millis(50))
            } else {
                Duration::from_millis(50)
            };
            app.poll_events(Some(timeout), |event| {
                let PollEvent::Main(event) = event else {
                    return;
                };
                match event {
                    MainEvent::InitWindow { .. } => gpu.pending_window = true,
                    MainEvent::TerminateWindow { .. } => gpu.detach(),
                    MainEvent::WindowResized { .. } | MainEvent::RedrawNeeded { .. } => {
                        needs_resize = true;
                    }
                    MainEvent::Pause => {
                        gpu.detach();
                        gpu.paused = true;
                    }
                    MainEvent::Resume { .. } => {
                        gpu.paused = false;
                        gpu.pending_window = true;
                    }
                    MainEvent::Destroy => quit = true,
                    _ => {}
                }
            });
            if quit {
                break;
            }
            if gpu.pending_window && !gpu.paused {
                if let Some(window) = app.native_window() {
                    let pointer = window.ptr().cast::<c_void>();
                    let width = window.width().max(1) as u32;
                    let height = window.height().max(1) as u32;
                    if let Err(message) = gpu.attach(pointer, width, height, present_mode) {
                        failure = Some(message);
                        break;
                    }
                    log::info!("raw-vulkan: window attached {width}x{height}");
                    needs_resize = false;
                }
            }
            if needs_resize {
                needs_resize = false;
                if let Some(window) = app.native_window() {
                    let width = window.width().max(1) as u32;
                    let height = window.height().max(1) as u32;
                    gpu.resize(width, height);
                }
            }
            if gpu.live && !gpu.paused {
                match host::frame() {
                    0 => {
                        gpu.record_stats();
                        if !first_frame {
                            first_frame = true;
                            events.emit(json!({"event": "stage", "bootStage": "FIRST_FRAME"}));
                            events.emit(json!({
                                "event": "progress",
                                "bootStage": "FIRST_FRAME",
                                "progress": 100,
                            }));
                            events.emit(json!({
                                "event": "state",
                                "gameState": "running",
                                "bootStage": "RUNNING",
                            }));
                        }
                    }
                    1 => gpu.record_stats(),
                    // Surface lost or no drawable: the layer suspended itself.
                    2 => {
                        gpu.live = false;
                        gpu.pending_window = true;
                    }
                    code => {
                        failure = Some(format!(
                            "horizon_gpu_frame failed: code={code} {}",
                            host::last_error()
                        ));
                        break;
                    }
                }
                let now = Instant::now();
                next_frame += FRAME_INTERVAL;
                if next_frame < now {
                    next_frame = now;
                }
            }
            if last_report.elapsed() >= Duration::from_secs(2) {
                last_report = Instant::now();
                if gpu.live {
                    log::info!("raw-vulkan: {}", gpu.summary());
                }
            }
        }

        // Teardown order: frame loop already stopped, then swapchain/surface
        // and the window reference, then the whole Vulkan state.
        gpu.detach();
        let shutdown = host::shutdown();
        if shutdown != 0 {
            log::warn!(
                "raw-vulkan: shutdown returned {shutdown}: {}",
                host::last_error()
            );
        }
        log::info!("raw-vulkan: final {}", gpu.summary());
        if let Some(message) = failure {
            events.emit(json!({
                "event": "error",
                "gameState": "error",
                "bootStage": "ERROR",
                "code": "E_ENGINE",
                "message": message,
            }));
            events.flush();
            return Err(message.into());
        }
        events.emit(json!({"event": "state", "gameState": "done", "bootStage": "DONE"}));
        events.flush();
        Ok(())
    }
}

fn init_logging() {
    let trace_gles = !PUBLIC_BUILD && std::env::var_os("HORIZON_GLES_TRACE").is_some();
    let mut logger = android_logger::Config::default()
        .with_max_level(if trace_gles {
            log::LevelFilter::Trace
        } else {
            log::LevelFilter::Info
        })
        .with_tag("Horizon");
    if trace_gles {
        logger = logger.with_filter(
            android_logger::FilterBuilder::new()
                .parse("info,wgpu_hal::gles=trace,wgpu_core::device=debug")
                .build(),
        );
    }
    struct LocalLogger(android_logger::AndroidLogger);
    impl log::Log for LocalLogger {
        fn enabled(&self, metadata: &log::Metadata<'_>) -> bool {
            log::Log::enabled(&self.0, metadata)
        }
        fn log(&self, record: &log::Record<'_>) {
            if !self.enabled(record.metadata()) {
                return;
            }
            log::Log::log(&self.0, record);
            diagnostics::log_line(record.level(), record.target(), &record.args().to_string());
        }
        fn flush(&self) {
            diagnostics::request_flush();
        }
    }
    static LOGGER: std::sync::OnceLock<LocalLogger> = std::sync::OnceLock::new();
    let logger = LOGGER.get_or_init(|| LocalLogger(android_logger::AndroidLogger::new(logger)));
    if log::set_logger(logger).is_ok() {
        log::set_max_level(if trace_gles {
            log::LevelFilter::Trace
        } else {
            log::LevelFilter::Info
        });
    }
}

#[unsafe(no_mangle)]
fn android_main(app: AndroidApp) {
    horizon_client::mod_api::install_runtime_hooks(Default::default());
    use winit::platform::android::activity::input::Axis;
    for axis in [
        Axis::Vscroll,
        Axis::Hscroll,
        Axis::RelativeX,
        Axis::RelativeY,
    ] {
        app.enable_motion_axis(axis);
    }
    init_logging();
    if !ANDROID_MAIN_ENTERED.enter() {
        game_launch::emit_process_error(
            "engine process already used; one launch per :engine process",
        );
        return;
    }
    // The WebView shell owns updates and the live-count ping. Disable both
    // unconditionally, including the fallback launcher path without
    // REQUEST_V1.
    crate::updater::disable_for_integrated_host();
    horizon_client::heartbeat::disable_for_integrated_host();
    let Some(home) = app.internal_data_path() else {
        log::error!("Android supplied no application data directory");
        return;
    };
    backend::initialize(home.clone());
    horizon_client::logging::set_private_home(home.clone());
    if let Err(error) = diagnostics::initialize(&home, serde_json::json!({})) {
        log::error!("Cannot initialize local diagnostics: {error}");
    }
    if let Ok(vm) = unsafe { jni::JavaVM::from_raw(app.vm_as_ptr().cast()) } {
        secure_store::initialize(vm);
    }
    struct ProcessExitGuard;
    impl Drop for ProcessExitGuard {
        fn drop(&mut self) {
            diagnostics::finish();
            platform::finish();
            APP.with(|slot| *slot.borrow_mut() = None);
            std::process::exit(0);
        }
    }
    let _exit_guard = ProcessExitGuard;
    if let Err(error) = acquire_process_lock(&home) {
        log::error!("Horizon engine process lock: {error}");
        game_launch::emit_process_error(&error);
        return;
    }
    let engine_data = app.asset_manager().open(c"engine-data.zip");
    APP.with(|slot| *slot.borrow_mut() = Some(app.clone()));
    let Some(cache) = platform::cache_dir() else {
        log::error!("Android supplied no application cache directory");
        return;
    };
    horizon_client::android_runtime::configure_cache_dir(cache.clone());
    horizon_client::official_install::configure_download_cache_dir(cache);
    horizon_client::android_runtime::install_clipboard(
        horizon_client::android_runtime::ClipboardHooks {
            get: platform::clipboard_get,
            set: platform::clipboard_set,
        },
    );
    if let Err(error) =
        std::fs::create_dir_all(&home).and_then(|()| std::env::set_current_dir(&home))
    {
        log::error!("Cannot open {}: {error}", home.display());
        return;
    }
    #[cfg(debug_assertions)]
    if secure_store::development_probe() {
        std::process::exit(0);
    }
    horizon_client::crash::install(home.clone(), "client");
    exit_reports::install(&home);
    let _ = std::fs::remove_file(home.join("android-error.txt"));
    if let Some(mut data) = engine_data {
        let copied = (|| -> std::io::Result<()> {
            let mut file = std::fs::File::create(home.join("engine-data.partial"))?;
            std::io::copy(&mut data, &mut file)?;
            drop(file);
            std::fs::rename(
                home.join("engine-data.partial"),
                home.join("engine-data.zip"),
            )
        })();
        if let Err(error) = copied {
            log::error!("Cannot unpack engine data: {error}");
        }
    }
    let host_request = match game_launch::read_host_request(&app, &home) {
        Ok(request) => request,
        Err(error) => {
            game_launch::emit_rejected_request(&app, &home, &error);
            diagnostics::record_error(&error.message);
            return;
        }
    };
    let result = if let Some((request, request_id)) = host_request {
        if raw_vulkan_host::enabled() {
            raw_vulkan_host::run(&app, request, request_id)
        } else {
            game_launch::run_host(request, request_id)
        }
    } else if dev_launcher_enabled() {
        // Development only: the bare upstream launcher, without REQUEST_V1.
        let mut launcher = launcher::Launcher::new(home.clone());
        let result = android_event_loop()
            .map_err(|e| -> Box<dyn std::error::Error> { e.into() })
            .and_then(|events| events.run_app(&mut launcher).map_err(Into::into));
        drop(launcher);
        result
    } else {
        // The product path always launches through REQUEST_V1. Falling back
        // to the upstream launcher would bypass the validated host contract.
        let message = "no REQUEST_V1 launch request; set HORIZON_DEV_LAUNCHER=1 to run the development launcher";
        game_launch::emit_process_error(message);
        Err(Box::<dyn std::error::Error>::from(message))
    };
    if let Err(error) = result {
        log::error!("Horizon: {error}");
        diagnostics::record_error(&error.to_string());
        horizon_client::crash::report_error(&home, "client", &*error);
        let _ = std::fs::write(home.join("android-error.txt"), error.to_string());
    }
    // Winit permits one EventLoop per process. NativeActivity otherwise keeps
    // this process cached after Quit or unwind, making the next launch fail with
    // "The EventLoop can't be recreated".
    drop(_exit_guard);
}
