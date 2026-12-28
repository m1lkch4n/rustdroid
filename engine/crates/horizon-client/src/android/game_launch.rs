//! Android game launch parameters and the host Activity's narrow JSON/JNI seam.
use std::{
    cell::Cell,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, Ordering},
    },
    thread::{self, JoinHandle},
    time::Duration,
};

use horizon_client::android_host::{
    EngineBackend, EngineSettings, HostEventFile, HostLaunchRequest, HostRequestError,
};
use jni::{
    JavaVM,
    objects::{JObject, JString, JValue},
};
use serde_json::json;

const HOST_REQUEST_EXTRA: &str = "dev.horizon.launcher.engine.REQUEST_V1";

#[derive(Clone)]
pub(crate) struct LaunchRequest {
    pub private_root: PathBuf,
    pub resources: PathBuf,
    pub game_home: PathBuf,
    pub session_file: Option<PathBuf>,
    pub resource_bundle: Option<horizon_client::resource_install::Bundle>,
    pub event_file: Option<PathBuf>,
    pub stop_file: Option<PathBuf>,
    pub offline_name: String,
    pub server: String,
    pub control_socket: Option<PathBuf>,
    pub extra_arguments: Vec<String>,
    pub settings: EngineSettings,
}
impl LaunchRequest {
    pub fn arguments(&self) -> Vec<String> {
        let mut args = vec![
            "--resources".into(),
            self.resources.to_string_lossy().into_owned(),
            "--game-dir".into(),
            self.game_home.to_string_lossy().into_owned(),
        ];
        if let Some(socket) = &self.control_socket {
            args.extend([
                "--control-socket".into(),
                socket.to_string_lossy().into_owned(),
            ]);
        }
        if let Some(session) = &self.session_file {
            args.extend([
                "--session-file".into(),
                session.to_string_lossy().into_owned(),
            ]);
        } else if !self.offline_name.is_empty() {
            args.extend(["--name".into(), self.offline_name.clone()]);
        }
        if !self.server.is_empty() {
            args.extend(["--server".into(), self.server.clone()]);
        }
        args.extend(self.extra_arguments.iter().cloned());
        args
    }
}
/// The native host owns the window lifecycle; a future frontend supplies this request.
#[cfg(target_os = "android")]
pub(crate) fn start(
    request: LaunchRequest,
) -> horizon_client::Result<Box<dyn winit::application::ApplicationHandler>> {
    if !request.game_home.is_absolute() || !request.resources.is_absolute() {
        return Err("Game and resource directories must be absolute".into());
    }
    let previous = std::env::current_dir()?;
    std::env::set_current_dir(&request.game_home)?;
    match request.settings.backend {
        EngineBackend::OpenGl => horizon_client::android_runtime::configure_graphics(true),
        EngineBackend::Vulkan => {
            horizon_client::android_runtime::configure_graphics(false);
            horizon_client::android_runtime::set_prefer_vulkan(true);
        }
        EngineBackend::WgpuAuto => {
            horizon_client::android_runtime::configure_graphics(false);
            horizon_client::android_runtime::set_prefer_vulkan(false);
        }
    }
    horizon_client::android_runtime::configure_gpu(request.settings.mode.gpu_batching());
    crate::game::android_reset_bundled_mods();
    let result = crate::game::android_game(request.arguments(), Some(request.settings.present));
    if result.is_err() {
        let _ = std::env::set_current_dir(previous);
    }
    result
}

/// The raw `REQUEST_V1` string extra, before any parsing: `None` when the
/// Intent has no such extra.
#[cfg(target_os = "android")]
fn host_request_payload(
    app: &winit::platform::android::activity::AndroidApp,
) -> std::result::Result<Option<String>, HostRequestError> {
    let vm = unsafe { JavaVM::from_raw(app.vm_as_ptr().cast()) }
        .map_err(|_| HostRequestError::invalid("Android VM is unavailable"))?;
    let mut env = vm
        .attach_current_thread()
        .map_err(|_| HostRequestError::invalid("Android JNI environment is unavailable"))?;
    let payload = env
        .with_local_frame(16, |env| -> jni::errors::Result<Option<String>> {
            let activity = unsafe { JObject::from_raw(app.activity_as_ptr().cast()) };
            let intent = env
                .call_method(&activity, "getIntent", "()Landroid/content/Intent;", &[])?
                .l()?;
            if intent.is_null() {
                return Ok(None);
            }
            let key = JObject::from(env.new_string(HOST_REQUEST_EXTRA)?);
            if !env
                .call_method(
                    &intent,
                    "hasExtra",
                    "(Ljava/lang/String;)Z",
                    &[JValue::Object(&key)],
                )?
                .z()?
            {
                return Ok(None);
            }
            let value = env
                .call_method(
                    &intent,
                    "getStringExtra",
                    "(Ljava/lang/String;)Ljava/lang/String;",
                    &[JValue::Object(&key)],
                )?
                .l()?;
            if value.is_null() {
                return Ok(Some(String::new()));
            }
            let value = JString::from(value);
            let payload: String = env.get_string(&value)?.into();
            Ok(Some(payload))
        })
        .map_err(|error| {
            let _ = env.exception_clear();
            HostRequestError::invalid(format!("could not read Android launch extra: {error}"))
        })?;
    Ok(payload)
}

#[cfg(target_os = "android")]
pub(crate) fn read_host_request(
    app: &winit::platform::android::activity::AndroidApp,
    private_home: &std::path::Path,
) -> std::result::Result<Option<(LaunchRequest, String)>, HostRequestError> {
    let Some(payload) = host_request_payload(app)? else {
        return Ok(None);
    };
    let message = HostLaunchRequest::parse(&payload)?;
    let paths = message.validate_paths(private_home)?;
    let settings = message.settings();
    Ok(Some((
        LaunchRequest {
            private_root: paths.private_root,
            resources: paths.resources,
            game_home: paths.game_home,
            session_file: paths.session_file,
            resource_bundle: message.resource_bundle(),
            event_file: paths.event_file,
            stop_file: paths.stop_file,
            offline_name: message.offline_name,
            server: message.server,
            control_socket: None,
            extra_arguments: Vec::new(),
            settings,
        },
        message.request_id,
    )))
}

#[cfg(target_os = "android")]
static HOST_REQUEST_ID: OnceLock<String> = OnceLock::new();

#[cfg(target_os = "android")]
static HOST_FIRST_FRAME: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[cfg(target_os = "android")]
static HOST_MODE: AtomicBool = AtomicBool::new(false);

#[cfg(target_os = "android")]
static HOST_EVENT_FILE: OnceLock<HostEventFile> = OnceLock::new();

/// The launch request's backend, for telemetry events.
#[cfg(target_os = "android")]
static HOST_BACKEND: OnceLock<horizon_client::android_host::TelemetryBackend> = OnceLock::new();

/// Requested display refresh rate. 120 Hz is the panel maximum on the target
/// phone; the backend Activity picks the best mode it supports, and a missing
/// method is ignored.
#[cfg(target_os = "android")]
const HOST_REFRESH_HZ: u16 = 120;

/// Set by the stop-file watcher; the event-loop user event reads it before
/// starting the normal save-and-close path.
#[cfg(target_os = "android")]
static STOP_REQUESTED: AtomicBool = AtomicBool::new(false);

/// First fatal error seen while the host event loop was running. It turns a
/// clean winit return into an `ERROR` terminal event instead of `DONE`.
#[cfg(target_os = "android")]
static HOST_FAILURE: Mutex<Option<(String, String)>> = Mutex::new(None);

#[cfg(target_os = "android")]
pub(crate) fn integrated_host_active() -> bool {
    HOST_MODE.load(Ordering::Acquire)
}

#[cfg(target_os = "android")]
pub(crate) fn stop_requested() -> bool {
    STOP_REQUESTED.load(Ordering::Acquire)
}

/// Records a fatal host error for the terminal event. The first error wins.
#[cfg(target_os = "android")]
pub(crate) fn note_host_failure(code: &str, message: &str) {
    let mut slot = HOST_FAILURE
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    if slot.is_none() {
        *slot = Some((
            code.to_owned(),
            horizon_client::android_host::sanitize_error_message(message),
        ));
    }
}

#[cfg(target_os = "android")]
fn take_host_failure() -> Option<(String, String)> {
    HOST_FAILURE
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .take()
}

#[cfg(target_os = "android")]
fn initialize_event_file(path: Option<&Path>) -> Result<(), HostRequestError> {
    let Some(path) = path else {
        return Ok(());
    };
    let writer = HostEventFile::open(path)
        .map_err(|_| HostRequestError::engine("could not initialize eventFile"))?;
    HOST_EVENT_FILE
        .set(writer)
        .map_err(|_| HostRequestError::engine("eventFile was already initialized"))
}

#[cfg(target_os = "android")]
fn host_event(request_id: &str, body: serde_json::Value) {
    let message = body.get("message").and_then(|value| value.as_str());
    let line = json!({
        "schema": 1,
        "requestId": request_id,
        "event": body.get("event"),
        "gameState": body.get("gameState"),
        "bootStage": body.get("bootStage"),
        "progress": body.get("progress"),
        "code": body.get("code"),
        "message": message.map(horizon_client::android_host::sanitize_error_message),
    })
    .to_string();
    log::info!("HORIZON_HOST_EVENT {line}");
    if let Some(writer) = HOST_EVENT_FILE.get()
        && let Err(error) = writer.append_line(&line)
    {
        log::error!("Could not append host event: {error}");
    }
}

/// Writes an error for a request that never reached the initialized event
/// file (for example a second host entry in the same process).
#[cfg(target_os = "android")]
fn emit_request_error(request_id: &str, event_file: Option<&Path>, code: &str, message: &str) {
    let line = json!({
        "schema": 1,
        "requestId": request_id,
        "event": "error",
        "gameState": "error",
        "bootStage": "ERROR",
        "progress": null,
        "code": code,
        "message": horizon_client::android_host::sanitize_error_message(message),
    })
    .to_string();
    log::error!("HORIZON_HOST_EVENT {line}");
    let Some(path) = event_file else {
        return;
    };
    match HostEventFile::open(path) {
        Ok(writer) => {
            if let Err(error) = writer.append_line(&line) {
                log::error!("Could not append host error: {error}");
            }
        }
        Err(error) => log::error!("Could not open eventFile for host error: {error}"),
    }
}

/// Logcat-only error with no request identity, used before a request is read.
#[cfg(target_os = "android")]
pub(crate) fn emit_process_error(message: &str) {
    let line = json!({
        "schema": 1,
        "requestId": "unknown",
        "event": "error",
        "gameState": "error",
        "bootStage": "ERROR",
        "progress": null,
        "code": "E_ENGINE",
        "message": horizon_client::android_host::sanitize_error_message(message),
    })
    .to_string();
    log::error!("HORIZON_HOST_EVENT {line}");
}

/// Reports a request that failed parsing or validation. The event file is not
/// initialized yet at this point, so the error goes to logcat and, when the raw
/// extra still carries a valid per-request `eventFile`, to that JSONL file
/// too: the shell would otherwise wait for its timeout.
#[cfg(target_os = "android")]
pub(crate) fn emit_rejected_request(
    app: &winit::platform::android::activity::AndroidApp,
    private_home: &std::path::Path,
    error: &HostRequestError,
) {
    host_event(
        "unknown",
        json!({
            "event": "error",
            "gameState": "error",
            "bootStage": "ERROR",
            "code": error.code,
            "message": error.message,
        }),
    );
    let Ok(Some(payload)) = host_request_payload(app) else {
        return;
    };
    let Some(event_file) =
        horizon_client::android_host::rejected_request_event_file(private_home, &payload)
    else {
        return;
    };
    emit_request_error("unknown", Some(&event_file), error.code, &error.message);
}

#[cfg(target_os = "android")]
pub(crate) fn notify_first_frame() {
    let Some(request_id) = HOST_REQUEST_ID.get() else {
        return;
    };
    if HOST_FIRST_FRAME.swap(true, std::sync::atomic::Ordering::AcqRel) {
        return;
    }
    host_event(
        request_id,
        json!({"event": "stage", "bootStage": "FIRST_FRAME"}),
    );
    host_event(
        request_id,
        json!({"event": "progress", "bootStage": "FIRST_FRAME", "progress": 100}),
    );
    host_event(
        request_id,
        json!({"event": "state", "gameState": "running", "bootStage": "RUNNING"}),
    );
}

/// Emits one periodic `telemetry` event while the game is running. Called
/// from the frame loop once per second with the real measured frame rate.
#[cfg(target_os = "android")]
pub(crate) fn telemetry_tick(fps: f32, frame_ms: f32) {
    let Some(request_id) = HOST_REQUEST_ID.get() else {
        return;
    };
    if !HOST_FIRST_FRAME.load(Ordering::Acquire) {
        return;
    }
    let backend = HOST_BACKEND
        .get()
        .copied()
        .unwrap_or(horizon_client::android_host::TelemetryBackend::Wgpu);
    let display_hz = crate::platform::display_refresh_rate();
    let line = horizon_client::android_host::TelemetrySample {
        fps,
        frame_ms,
        display_hz: (display_hz > 0.0).then_some(display_hz),
        backend,
    }
    .to_json_line(request_id);
    log::info!("HORIZON_HOST_EVENT {line}");
    if let Some(writer) = HOST_EVENT_FILE.get()
        && let Err(error) = writer.append_line(&line)
    {
        log::error!("Could not append telemetry event: {error}");
    }
}

/// Seeds the profile's frame-pacing options before the game reads them.
/// Fresh profiles get the launcher's present request; a value the player has
/// already saved is kept.
#[cfg(target_os = "android")]
fn seed_profile_performance(request: &LaunchRequest) {
    let options_path = request.game_home.join("options.txt");
    let marker_path = request
        .game_home
        .join(horizon_client::android_host::FRAME_PACING_MARKER);
    let migrated = std::fs::symlink_metadata(&marker_path).is_ok();
    let text = std::fs::read(&options_path)
        .ok()
        .map(|bytes| String::from_utf8_lossy(&bytes).into_owned());
    let seed = horizon_client::android_host::performance_seed(
        text.as_deref(),
        migrated,
        request.settings.present,
    );
    if seed.is_empty() {
        return;
    }
    let mut settings = horizon_client::settings::Settings::load(&options_path);
    if seed.apply(&mut settings) {
        if let Err(error) = std::fs::write(&options_path, settings.serialize()) {
            log::warn!("Cannot seed {}: {error}", options_path.display());
            return;
        }
        if seed.present.is_some() {
            settings.horizon.save(&request.game_home);
        }
    }
    if seed.mark_migrated {
        let marker = format!(
            "schema=1\nmaxFps={}\nenableVsync={}\npresentMode={}\n",
            settings.max_fps,
            settings.vsync,
            settings.horizon.present_mode.name(),
        );
        if let Err(error) = std::fs::write(&marker_path, marker) {
            log::warn!("Cannot write {}: {error}", marker_path.display());
        }
    }
    log::info!(
        "Seeded profile frame pacing: maxFps={:?} vsync={:?} present={:?} migrated={}",
        seed.max_fps,
        seed.vsync,
        seed.present
            .map(horizon_client::graphics::PresentMode::name),
        seed.mark_migrated,
    );
}

#[cfg(target_os = "android")]
pub(crate) fn run_host(
    mut request: LaunchRequest,
    request_id: String,
) -> Result<(), Box<dyn std::error::Error>> {
    // One launch per process: winit allows one EventLoop per process and the
    // host statics below are bound to this launch.
    if HOST_REQUEST_ID.set(request_id.clone()).is_err() {
        let error =
            HostRequestError::engine("engine process already used; one launch per :engine process");
        emit_request_error(
            &request_id,
            request.event_file.as_deref(),
            error.code,
            &error.message,
        );
        return Err(Box::new(error));
    }
    HOST_MODE.store(true, Ordering::Release);
    let _ = HOST_BACKEND.set(request.settings.backend.telemetry_backend());
    // The Activity may start on a 60 Hz mode; ask for the fast one before the
    // renderer creates its surface. The backend method is optional, so this
    // is a no-op (with one warning) on a shell that does not implement it.
    crate::platform::apply_high_refresh_rate(HOST_REFRESH_HZ);
    crate::updater::disable_for_integrated_host();
    horizon_client::heartbeat::disable_for_integrated_host();
    if let Err(error) = initialize_event_file(request.event_file.as_deref()) {
        host_event(
            &request_id,
            json!({
                "event": "error",
                "gameState": "error",
                "bootStage": "ERROR",
                "code": error.code,
                "message": error.message,
            }),
        );
        return Err(Box::new(error));
    }
    host_event(
        &request_id,
        json!({
            "event": "state",
            "gameState": "accepted",
            "bootStage": "REQUEST_ACCEPTED",
            "progress": 0,
        }),
    );
    let mut stop_watcher = None;
    let result: Result<(), Box<dyn std::error::Error>> = (|| {
        let events = crate::android_event_loop()?;
        stop_watcher = request
            .stop_file
            .clone()
            .map(|path| StopWatcher::start(path, events.create_proxy()))
            .transpose()?;
        if stop_watcher.as_ref().is_some_and(StopWatcher::requested) {
            return Ok(());
        }

        if !horizon_client::resource_install::ready(&request.private_root) {
            host_event(
                &request_id,
                json!({"event": "stage", "bootStage": "LOADING ASSETS"}),
            );
            host_event(
                &request_id,
                json!({"event": "progress", "bootStage": "LOADING ASSETS", "progress": 0}),
            );
            let mut installed: Option<PathBuf> = None;
            if let Some(bundle) = request.resource_bundle.as_ref() {
                let last_percent = Cell::new(Some(0u8));
                let bundled = horizon_client::android_host::ensure_resources_cancellable(
                    &request.private_root,
                    Some(bundle),
                    |done, total| {
                        let percent = if total == 0 {
                            0
                        } else {
                            (done.saturating_mul(100) / total).min(99) as u8
                        };
                        if last_percent.get() != Some(percent) {
                            host_event(
                                &request_id,
                                json!({
                                    "event": "progress",
                                    "bootStage": "LOADING ASSETS",
                                    "progress": percent,
                                }),
                            );
                            last_percent.set(Some(percent));
                        }
                    },
                    || stop_watcher.as_ref().is_some_and(StopWatcher::requested),
                );
                match bundled {
                    Ok(resources) => installed = Some(resources),
                    Err(_) if stop_watcher.as_ref().is_some_and(StopWatcher::requested) => {
                        return Ok(());
                    }
                    Err(error) => {
                        // A release APK carries a placeholder loopback bootstrap; on a
                        // clean phone that server is absent. Fall back to the engine's
                        // own Mojang HTTPS installer (no Java, no LAN server).
                        log::warn!(
                            "bundled resource bootstrap unavailable ({error}); installing from Mojang"
                        );
                    }
                }
            }
            if installed.is_none() {
                let last_percent = std::sync::atomic::AtomicU8::new(255);
                let result = horizon_client::official_install::install_with_progress(
                    &request.private_root,
                    |update| {
                        let percent = if update.total == 0 {
                            0
                        } else {
                            (update.done.saturating_mul(100) / update.total).min(99) as u8
                        };
                        if last_percent.swap(percent, std::sync::atomic::Ordering::Relaxed) != percent
                        {
                            host_event(
                                &request_id,
                                json!({
                                    "event": "progress",
                                    "bootStage": "LOADING ASSETS",
                                    "progress": percent,
                                }),
                            );
                        }
                    },
                );
                if let Err(error) = result {
                    log::warn!("official Minecraft resource installation failed: {error}");
                    return Err(Box::new(horizon_client::android_host::HostRequestError::engine(
                        "Minecraft resource installation failed (official download)",
                    )) as Box<dyn std::error::Error>);
                }
                if stop_watcher.as_ref().is_some_and(StopWatcher::requested) {
                    return Ok(());
                }
                if !horizon_client::resource_install::ready(&request.private_root) {
                    return Err(Box::new(horizon_client::android_host::HostRequestError::engine(
                        "Minecraft resources are missing after installation",
                    )) as Box<dyn std::error::Error>);
                }
                installed = Some(request.resources.canonicalize().map_err(|_| {
                    horizon_client::android_host::HostRequestError::engine(
                        "Minecraft resource directory is unavailable",
                    )
                })?);
            }
            request.resources = installed.expect("resource path installed");
        }

        if stop_watcher.as_ref().is_some_and(StopWatcher::requested) {
            return Ok(());
        }
        seed_profile_performance(&request);
        host_event(
            &request_id,
            json!({"event": "stage", "bootStage": "ENGINE_STARTING"}),
        );
        let mut game = start(request)?;
        events.run_app(&mut game)?;
        Ok::<(), Box<dyn std::error::Error>>(())
    })();
    drop(stop_watcher);
    let result = match take_host_failure() {
        Some((code, message)) => {
            let code = match code.as_str() {
                "E_INVALID_REQUEST" => "E_INVALID_REQUEST",
                "E_UNSUPPORTED" => "E_UNSUPPORTED",
                _ => "E_ENGINE",
            };
            Err(Box::new(HostRequestError { code, message }) as Box<dyn std::error::Error>)
        }
        None => result,
    };
    match result {
        Ok(()) => {
            host_event(
                &request_id,
                json!({"event": "state", "gameState": "done", "bootStage": "DONE"}),
            );
            flush_terminal_event();
            Ok(())
        }
        Err(error) => {
            let (code, message) = error.downcast_ref::<HostRequestError>().map_or_else(
                || ("E_ENGINE", error.to_string()),
                |request_error| (request_error.code, request_error.message.clone()),
            );
            host_event(
                &request_id,
                json!({
                    "event": "error",
                    "gameState": "error",
                    "bootStage": "ERROR",
                    "code": code,
                    "message": message,
                }),
            );
            flush_terminal_event();
            Err(error)
        }
    }
}

/// The terminal event must reach the event file before `ProcessExitGuard`
/// calls `std::process::exit`.
#[cfg(target_os = "android")]
fn flush_terminal_event() {
    if let Some(writer) = HOST_EVENT_FILE.get()
        && let Err(error) = writer.flush()
    {
        log::error!("Could not flush the terminal host event: {error}");
    }
}

#[cfg(target_os = "android")]
struct StopWatcher {
    stopping: Arc<AtomicBool>,
    requested: Arc<AtomicBool>,
    worker: Option<JoinHandle<()>>,
}

#[cfg(target_os = "android")]
impl StopWatcher {
    fn start(path: PathBuf, proxy: winit::event_loop::EventLoopProxy<()>) -> std::io::Result<Self> {
        let stopping = Arc::new(AtomicBool::new(false));
        let requested = Arc::new(AtomicBool::new(false));
        let watcher_stopping = Arc::clone(&stopping);
        let watcher_requested = Arc::clone(&requested);
        let worker = thread::Builder::new()
            .name("horizon-host-stop-file".into())
            .spawn(move || {
                while !watcher_stopping.load(Ordering::Acquire) {
                    if std::fs::symlink_metadata(&path).is_ok_and(|metadata| {
                        metadata.is_file() && !metadata.file_type().is_symlink()
                    }) {
                        watcher_requested.store(true, Ordering::Release);
                        STOP_REQUESTED.store(true, Ordering::Release);
                        let _ = proxy.send_event(());
                        break;
                    }
                    thread::sleep(Duration::from_millis(175));
                }
            })?;
        Ok(Self {
            stopping,
            requested,
            worker: Some(worker),
        })
    }

    fn requested(&self) -> bool {
        self.requested.load(Ordering::Acquire)
    }
}

#[cfg(target_os = "android")]
impl Drop for StopWatcher {
    fn drop(&mut self) {
        self.stopping.store(true, Ordering::Release);
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn request() -> LaunchRequest {
        LaunchRequest {
            private_root: "private".into(),
            resources: "resources with spaces".into(),
            game_home: "profile".into(),
            session_file: None,
            resource_bundle: None,
            event_file: None,
            stop_file: None,
            offline_name: "Offline".into(),
            server: "example.test".into(),
            control_socket: None,
            extra_arguments: vec![],
            settings: EngineSettings::legacy(
                EngineBackend::Vulkan,
                horizon_client::android_host::RenderMode::Compat,
            ),
        }
    }
    #[test]
    fn session_identity_wins_over_offline_name() {
        let mut r = request();
        r.session_file = Some("private/session.json".into());
        let args = r.arguments();
        assert!(!args.iter().any(|a| a == "--name"));
        assert!(
            args.windows(2)
                .any(|a| a == ["--session-file", "private/session.json"])
        );
    }
    #[test]
    fn paths_are_arguments_not_shell_text_and_snapshot_is_independent() {
        let mut r = request();
        let snapshot = r.arguments();
        r.offline_name = "Changed".into();
        assert_eq!(snapshot[1], "resources with spaces");
        assert!(snapshot.windows(2).any(|a| a == ["--name", "Offline"]));
        assert!(snapshot.windows(2).any(|a| a == ["--game-dir", "profile"]));
        assert!(
            snapshot
                .windows(2)
                .any(|a| a == ["--server", "example.test"])
        );
    }
}
