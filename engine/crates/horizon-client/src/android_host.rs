//! Validated launch contract for an Android host that embeds the engine.
use serde::Deserialize;
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Component, Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
};

pub const HOST_REQUEST_MAX_BYTES: usize = 16 * 1024;

/// Longest error message written to an event file or logcat.
pub const HOST_ERROR_MESSAGE_MAX_CHARS: usize = 160;

/// A process-wide one-shot gate. The `:engine` process hosts exactly one
/// launch, so a second entry must fail instead of creating a second winit
/// `EventLoop` or reusing process statics.
#[derive(Debug, Default)]
pub struct OneShot(AtomicBool);

impl OneShot {
    pub const fn new() -> Self {
        Self(AtomicBool::new(false))
    }

    /// `true` for the first caller only.
    pub fn enter(&self) -> bool {
        self.0
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
    }

    pub fn entered(&self) -> bool {
        self.0.load(Ordering::Acquire)
    }
}

/// An exclusive advisory lock held for the life of the `:engine` process.
///
/// The Android shell probes this file with Java's `FileChannel.tryLock()`,
/// which is a POSIX `fcntl(F_SETLK)` byte-range lock. On Linux `flock()` and
/// `fcntl()` locks are independent, so an engine holding only an `flock`
/// would look dead to the shell while it is alive (and the shell could delete
/// its IPC files). Every Unix build therefore takes the same `fcntl` lock;
/// Java sees it as held, and the engine sees Java's probe as held.
pub struct ProcessLock(File);

impl ProcessLock {
    /// Takes the lock without blocking. `WouldBlock` means a live engine
    /// process already owns it.
    pub fn try_acquire(path: &Path) -> io::Result<Self> {
        if let Ok(metadata) = fs::symlink_metadata(path)
            && (metadata.file_type().is_symlink() || !metadata.is_file())
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "process lock must be a regular non-symlink file",
            ));
        }
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(path)?;
        #[cfg(unix)]
        match rustix::fs::fcntl_lock(&file, rustix::fs::FlockOperation::NonBlockingLockExclusive) {
            Ok(()) => {}
            Err(error) if matches!(error, rustix::io::Errno::AGAIN | rustix::io::Errno::ACCESS) => {
                return Err(io::Error::new(
                    io::ErrorKind::WouldBlock,
                    "engine process lock is held",
                ));
            }
            Err(error) => return Err(io::Error::from_raw_os_error(error.raw_os_error())),
        }
        #[cfg(not(unix))]
        match file.try_lock() {
            Ok(()) => {}
            Err(fs::TryLockError::WouldBlock) => {
                return Err(io::Error::new(
                    io::ErrorKind::WouldBlock,
                    "engine process lock is held",
                ));
            }
            Err(fs::TryLockError::Error(error)) => return Err(error),
        }
        Ok(Self(file))
    }
}

/// One bounded line for `eventFile`/logcat: control characters removed,
/// URLs and path-like tokens redacted, at most
/// [`HOST_ERROR_MESSAGE_MAX_CHARS`] characters.
pub fn sanitize_error_message(message: &str) -> String {
    let line = message.lines().next().unwrap_or_default();
    let mut cleaned = String::with_capacity(line.len().min(HOST_ERROR_MESSAGE_MAX_CHARS));
    for (index, token) in line.split_whitespace().enumerate() {
        if index > 0 {
            cleaned.push(' ');
        }
        if looks_sensitive(token) {
            cleaned.push_str("[redacted]");
        } else {
            cleaned.extend(token.chars().filter(|c| !c.is_control()));
        }
    }
    if cleaned.is_empty() {
        cleaned.push_str("engine error");
    }
    if cleaned.chars().count() > HOST_ERROR_MESSAGE_MAX_CHARS {
        cleaned = cleaned
            .chars()
            .take(HOST_ERROR_MESSAGE_MAX_CHARS - 1)
            .collect();
        cleaned.push('…');
    }
    cleaned
}

fn looks_sensitive(token: &str) -> bool {
    token.contains("://")
        || token.contains('/')
        || token.contains('\\')
        || token.contains("=/")
        || token.starts_with("file:")
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HostRequestError {
    pub code: &'static str,
    pub message: String,
}

impl HostRequestError {
    pub fn invalid(message: impl Into<String>) -> Self {
        Self {
            code: "E_INVALID_REQUEST",
            message: message.into(),
        }
    }

    pub fn unsupported(message: impl Into<String>) -> Self {
        Self {
            code: "E_UNSUPPORTED",
            message: message.into(),
        }
    }

    pub fn engine(message: impl Into<String>) -> Self {
        Self {
            code: "E_ENGINE",
            message: message.into(),
        }
    }
}

impl std::fmt::Display for HostRequestError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for HostRequestError {}

/// Resource bundle details accepted from the launcher. The engine version is
/// pinned locally rather than supplied by the caller.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HostResourceBundle {
    pub url: String,
    pub sha256: String,
    pub size: u64,
}

impl HostResourceBundle {
    fn install_bundle(&self) -> crate::resource_install::Bundle {
        crate::resource_install::Bundle {
            version: horizon_core::VANILLA_VERSION.to_owned(),
            url: self.url.clone(),
            sha256: self.sha256.clone(),
            size: self.size,
        }
    }

    fn validate(&self) -> Result<(), HostRequestError> {
        self.install_bundle().validate().map_err(|_| {
            HostRequestError::invalid(
                "resourceBundle is invalid; require HTTPS or HTTP loopback and a valid size/SHA-256",
            )
        })
    }
}

/// Canonical paths derived from a validated launch request.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ValidatedHostPaths {
    pub private_root: PathBuf,
    pub resources: PathBuf,
    pub game_home: PathBuf,
    pub session_file: Option<PathBuf>,
    pub event_file: Option<PathBuf>,
    pub stop_file: Option<PathBuf>,
}

/// Append-only JSONL output for the host's structured lifecycle events.
pub struct HostEventFile(Mutex<File>);

impl HostEventFile {
    pub fn open(path: &Path) -> io::Result<Self> {
        match fs::symlink_metadata(path) {
            Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_file() => {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "eventFile must be a regular non-symlink file",
                ));
            }
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .read(true)
            .open(path)?;
        if !file.metadata()?.is_file() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "eventFile must be a regular file",
            ));
        }
        if file.metadata()?.len() > 0 {
            file.seek(SeekFrom::End(-1))?;
            let mut last_byte = [0];
            file.read_exact(&mut last_byte)?;
            if last_byte[0] != b'\n' {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "eventFile ends with an incomplete JSONL record",
                ));
            }
        }
        Ok(Self(Mutex::new(file)))
    }

    pub fn append_line(&self, json_line: &str) -> io::Result<()> {
        let mut file = self.0.lock().unwrap_or_else(|error| error.into_inner());
        let mut record = Vec::with_capacity(json_line.len() + 1);
        record.extend_from_slice(json_line.as_bytes());
        record.push(b'\n');
        file.write_all(&record)?;
        file.flush()
    }

    /// Makes the terminal event durable before the process exits.
    pub fn flush(&self) -> io::Result<()> {
        self.0
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .flush()
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum BackendChoice {
    Vulkan,
    Wgpu,
}

impl BackendChoice {
    pub fn graphics_api(self) -> crate::graphics::GraphicsApi {
        match self {
            Self::Vulkan => crate::graphics::GraphicsApi::Vulkan,
            Self::Wgpu => crate::graphics::GraphicsApi::Auto,
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum RenderMode {
    Batched,
    Compat,
}

impl RenderMode {
    pub fn gpu_batching(self) -> bool {
        self == Self::Batched
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum PresentChoice {
    Auto,
    Fifo,
    Immediate,
}

impl PresentChoice {
    /// `None` means retain the profile's VSync/present configuration.
    pub fn settings(self) -> Option<(bool, crate::graphics::PresentMode)> {
        use crate::graphics::PresentMode;
        match self {
            Self::Auto => None,
            Self::Fifo => Some((true, PresentMode::Fifo)),
            Self::Immediate => Some((false, PresentMode::Immediate)),
        }
    }
}

/// The `maxFps` slider's "unlimited" value (the game clamps to 260).
pub const HOST_UNCAPPED_MAX_FPS: u32 = 260;

/// One-time marker in `gameHome`: once it exists, the profile's frame pacing
/// belongs to the player and is never migrated again.
pub const FRAME_PACING_MARKER: &str = ".horizon-frame-pacing-v14";

/// Frame-pacing values the host seeds into a profile before launch.
///
/// Each field is `Some` only when it should be written; a key the player has
/// already saved in `options.txt` is never overwritten.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct PerformanceSeed {
    pub max_fps: Option<u32>,
    pub vsync: Option<bool>,
    pub present: Option<crate::graphics::PresentMode>,
    /// Write [`FRAME_PACING_MARKER`] after applying this seed.
    pub mark_migrated: bool,
}

impl PerformanceSeed {
    pub fn is_empty(&self) -> bool {
        self.max_fps.is_none()
            && self.vsync.is_none()
            && self.present.is_none()
            && !self.mark_migrated
    }

    /// Writes the seed into `settings`, returning whether anything changed.
    pub fn apply(&self, settings: &mut crate::settings::Settings) -> bool {
        let mut changed = false;
        if let Some(max_fps) = self.max_fps
            && settings.max_fps != max_fps
        {
            settings.max_fps = max_fps;
            changed = true;
        }
        if let Some(vsync) = self.vsync
            && settings.vsync != vsync
        {
            settings.vsync = vsync;
            changed = true;
        }
        if let Some(present) = self.present
            && settings.horizon.present_mode != present
        {
            settings.horizon.present_mode = present;
            changed = true;
        }
        changed
    }
}

/// The frame-pacing values to seed, given the current `options.txt` text
/// (`None` when the file does not exist), whether [`FRAME_PACING_MARKER`]
/// already exists, and the launcher's `present` request.
///
/// Before the marker exists, this is a one-time migration: a legacy profile's
/// `maxFps:120`/`enableVsync:true` defaults must not pin the game to 60 FPS.
/// - `AUTO` and `IMMEDIATE`: `maxFps=260`, VSync off, Immediate present.
/// - `FIFO`: VSync on; `maxFps` is left as it is.
///
/// After the marker exists the profile belongs to the player: saved values
/// (even 60/true) are kept, and only a missing key is filled in. The present
/// mode lives in `horizon-graphics.txt`, so it is only written by the
/// migration itself.
pub fn performance_seed(
    options_text: Option<&str>,
    migrated: bool,
    present: PresentChoice,
) -> PerformanceSeed {
    use crate::graphics::PresentMode;
    let text = options_text.unwrap_or_default();
    let saved = |key: &str| {
        text.lines().any(|line| {
            line.split_once(':')
                .is_some_and(|(name, _)| name.trim() == key)
        })
    };
    let (max_fps, vsync, present_mode) = match present {
        PresentChoice::Fifo => (None, Some(true), Some(PresentMode::Fifo)),
        PresentChoice::Immediate | PresentChoice::Auto => (
            Some(HOST_UNCAPPED_MAX_FPS),
            Some(false),
            Some(PresentMode::Immediate),
        ),
    };
    if !migrated {
        return PerformanceSeed {
            max_fps,
            vsync,
            present: present_mode,
            mark_migrated: true,
        };
    }
    PerformanceSeed {
        max_fps: (!saved("maxFps")).then_some(max_fps).flatten(),
        vsync: (!saved("enableVsync")).then_some(vsync).flatten(),
        present: None,
        mark_migrated: false,
    }
}

/// Which renderer backend a telemetry sample describes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TelemetryBackend {
    Vulkan,
    Wgpu,
}

impl TelemetryBackend {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Vulkan => "VULKAN",
            Self::Wgpu => "WGPU",
        }
    }
}

/// One periodic frame sample from the running game, emitted as a
/// `telemetry` HOST-IPC event.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TelemetrySample {
    pub fps: f32,
    pub frame_ms: f32,
    /// The display's current refresh rate, when Android reports it.
    pub display_hz: Option<f32>,
    pub backend: TelemetryBackend,
}

impl TelemetrySample {
    /// The exact schema-1 JSONL line for this sample: the common envelope
    /// (`schema`, `requestId`, `event`, and the nullable lifecycle fields)
    /// plus `fps`, `frameMs`, `displayHz` and `backend`.
    pub fn to_json_line(self, request_id: &str) -> String {
        // Two decimals in f64: enough for a frame rate, and stable JSON for
        // the shell (an f32 such as 8.44 would print as 8.4399995…).
        fn finite(value: f32) -> f64 {
            if value.is_finite() {
                let value = f64::from(value.max(0.0));
                (value * 100.0).round() / 100.0
            } else {
                0.0
            }
        }
        serde_json::json!({
            "schema": 1,
            "requestId": request_id,
            "event": "telemetry",
            "fps": finite(self.fps),
            "frameMs": finite(self.frame_ms),
            "displayHz": self
                .display_hz
                .filter(|hz| hz.is_finite() && *hz > 0.0)
                .map(finite),
            "backend": self.backend.as_str(),
            "gameState": serde_json::Value::Null,
            "bootStage": serde_json::Value::Null,
            "progress": serde_json::Value::Null,
            "code": serde_json::Value::Null,
            "message": serde_json::Value::Null,
        })
        .to_string()
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
pub enum MsaaChoice {
    #[serde(rename = "OFF")]
    Off,
    #[serde(rename = "2X")]
    TwoX,
    #[serde(rename = "4X")]
    FourX,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EngineBackend {
    Vulkan,
    WgpuAuto,
    OpenGl,
}

impl EngineBackend {
    pub fn graphics_api(self) -> crate::graphics::GraphicsApi {
        match self {
            Self::Vulkan => crate::graphics::GraphicsApi::Vulkan,
            Self::WgpuAuto => crate::graphics::GraphicsApi::Auto,
            Self::OpenGl => crate::graphics::GraphicsApi::OpenGl,
        }
    }

    /// The `backend` field of a telemetry event: the launch request's API
    /// choice, with any non-Vulkan path reported as `WGPU`.
    pub fn telemetry_backend(self) -> TelemetryBackend {
        match self {
            Self::Vulkan => TelemetryBackend::Vulkan,
            Self::WgpuAuto | Self::OpenGl => TelemetryBackend::Wgpu,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct EngineSettings {
    pub backend: EngineBackend,
    pub mode: RenderMode,
    pub present: PresentChoice,
    pub msaa: MsaaChoice,
    pub shader_cache: bool,
    pub validation: bool,
}

impl EngineSettings {
    pub fn legacy(backend: EngineBackend, mode: RenderMode) -> Self {
        Self {
            backend,
            mode,
            present: PresentChoice::Auto,
            msaa: MsaaChoice::Off,
            shader_cache: false,
            validation: false,
        }
    }
}

/// One JSON string extra on the explicit, non-exported Android engine Activity.
/// It deliberately has no arbitrary argv field and no credential/token fields.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HostLaunchRequest {
    pub protocol_version: u32,
    pub request_id: String,
    pub resources: PathBuf,
    pub game_home: PathBuf,
    #[serde(default)]
    pub session_file: Option<PathBuf>,
    #[serde(default)]
    pub resource_bundle: Option<HostResourceBundle>,
    #[serde(default)]
    pub event_file: Option<PathBuf>,
    #[serde(default)]
    pub stop_file: Option<PathBuf>,
    pub offline_name: String,
    pub server: String,
    pub backend: BackendChoice,
    pub mode: RenderMode,
    pub present: PresentChoice,
    pub msaa: MsaaChoice,
    pub shader_cache: bool,
    pub validation: bool,
}

impl HostLaunchRequest {
    pub fn parse(payload: &str) -> Result<Self, HostRequestError> {
        if payload.is_empty() || payload.len() > HOST_REQUEST_MAX_BYTES {
            return Err(HostRequestError::invalid(
                "request payload must be between 1 byte and 16 KiB",
            ));
        }
        let request: Self = serde_json::from_str(payload)
            .map_err(|_| HostRequestError::invalid("request payload is not valid schema-1 JSON"))?;
        request.validate()?;
        Ok(request)
    }

    fn validate(&self) -> Result<(), HostRequestError> {
        if self.protocol_version != 1 {
            return Err(HostRequestError::invalid("protocolVersion must be 1"));
        }
        if !is_valid_request_id(&self.request_id) {
            return Err(HostRequestError::invalid(
                "requestId must be 1-64 ASCII letters, digits, dot, underscore or hyphen and not a path component",
            ));
        }
        if self.offline_name.len() > 64
            || self.offline_name.chars().any(char::is_control)
            || (self.session_file.is_none()
                && (self.offline_name.is_empty() || self.offline_name.encode_utf16().count() > 16))
        {
            return Err(HostRequestError::invalid(
                "offlineName must be a non-empty Minecraft name of at most 16 UTF-16 units when sessionFile is absent",
            ));
        }
        if self.server.len() > 255 || self.server.chars().any(char::is_control) {
            return Err(HostRequestError::invalid(
                "server must be at most 255 characters and contain no control characters",
            ));
        }
        if self.msaa != MsaaChoice::Off {
            return Err(HostRequestError::unsupported(
                "MSAA is not implemented; only msaa=OFF is supported",
            ));
        }
        if self.shader_cache {
            return Err(HostRequestError::unsupported(
                "runtime shaderCache=true is not implemented",
            ));
        }
        if self.validation {
            return Err(HostRequestError::unsupported(
                "runtime validation=true is not implemented; validation follows the engine build profile",
            ));
        }
        if let Some(bundle) = &self.resource_bundle {
            bundle.validate()?;
        }
        Ok(())
    }

    /// Validate paths against the Android app-private root. The expected
    /// resources directory may not exist yet when an install bundle is sent.
    pub fn validate_paths(
        &self,
        private_root: &Path,
    ) -> Result<ValidatedHostPaths, HostRequestError> {
        let private_root = private_root.canonicalize().map_err(|_| {
            HostRequestError::invalid("application private data directory is unavailable")
        })?;
        if !private_root.is_dir() {
            return Err(HostRequestError::invalid(
                "application private data root must be a directory",
            ));
        }

        let game_home = validate_private_path(
            &self.game_home,
            &private_root,
            ExpectedPath::Directory,
            MissingPath::Never,
        )?;
        let resources = validate_private_path(
            &self.resources,
            &private_root,
            ExpectedPath::Directory,
            if self.resource_bundle.is_some() {
                MissingPath::Any
            } else {
                MissingPath::Never
            },
        )?;
        let expected_resources = private_root
            .join(".local/horizon-client")
            .join(horizon_core::VANILLA_VERSION);
        if self.resource_bundle.is_some() && resources != expected_resources {
            return Err(HostRequestError::invalid(
                "resources must point to the app-private Minecraft 26.3 resource directory",
            ));
        }
        let session_file = self
            .session_file
            .as_deref()
            .map(|path| {
                validate_private_path(path, &private_root, ExpectedPath::File, MissingPath::Never)
            })
            .transpose()?;
        let event_file = self
            .event_file
            .as_deref()
            .map(|path| {
                validate_private_path(path, &private_root, ExpectedPath::File, MissingPath::Final)
            })
            .transpose()?;
        let stop_file = self
            .stop_file
            .as_deref()
            .map(|path| {
                validate_private_path(path, &private_root, ExpectedPath::File, MissingPath::Final)
            })
            .transpose()?;
        if event_file.is_some() && event_file == stop_file {
            return Err(HostRequestError::invalid(
                "eventFile and stopFile must be different paths",
            ));
        }
        if session_file.as_ref().is_some_and(|session| {
            event_file.as_ref() == Some(session) || stop_file.as_ref() == Some(session)
        }) {
            return Err(HostRequestError::invalid(
                "eventFile and stopFile must not overlap sessionFile",
            ));
        }

        // v13 owns one IPC directory per request: engine-ipc/<requestId>/
        // {events.jsonl,stop}. engine-ipc/process.lock is its sibling. A flat
        // legacy path is rejected explicitly rather than silently mixed with
        // another launch's files.
        let request_dir = private_root.join("engine-ipc").join(&self.request_id);
        if let Some(event) = &event_file
            && event != &request_dir.join("events.jsonl")
        {
            return Err(HostRequestError::invalid(
                "eventFile must be <private-root>/engine-ipc/<requestId>/events.jsonl",
            ));
        }
        if let Some(stop) = &stop_file
            && stop != &request_dir.join("stop")
        {
            return Err(HostRequestError::invalid(
                "stopFile must be <private-root>/engine-ipc/<requestId>/stop",
            ));
        }

        Ok(ValidatedHostPaths {
            private_root,
            resources,
            game_home,
            session_file,
            event_file,
            stop_file,
        })
    }

    pub fn resource_bundle(&self) -> Option<crate::resource_install::Bundle> {
        self.resource_bundle
            .as_ref()
            .map(HostResourceBundle::install_bundle)
    }

    pub fn settings(&self) -> EngineSettings {
        EngineSettings {
            backend: match self.backend {
                BackendChoice::Vulkan => EngineBackend::Vulkan,
                BackendChoice::Wgpu => EngineBackend::WgpuAuto,
            },
            mode: self.mode,
            present: self.present,
            msaa: self.msaa,
            shader_cache: self.shader_cache,
            validation: self.validation,
        }
    }
}

/// `requestId` doubles as a single IPC directory name, so it must be one safe
/// path component.
fn is_valid_request_id(request_id: &str) -> bool {
    !request_id.is_empty()
        && request_id.len() <= 64
        && request_id != "."
        && request_id != ".."
        && request_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
}

/// Best-effort event file for a request that failed parsing or validation.
///
/// The request identity may itself be invalid, so this reads only the raw
/// `eventFile` and `requestId` strings. A path is accepted only when it is
/// exactly `<private-root>/engine-ipc/<requestId>/events.jsonl`, below the
/// canonical private root, with a safe request id and no `..` or symlinked
/// component. Anything else is ignored: the shell may have sent an
/// untrusted path, and the error still reaches logcat.
pub fn rejected_request_event_file(private_root: &Path, payload: &str) -> Option<PathBuf> {
    if payload.is_empty() || payload.len() > HOST_REQUEST_MAX_BYTES {
        return None;
    }
    let value: serde_json::Value = serde_json::from_str(payload).ok()?;
    let request_id = value.get("requestId")?.as_str()?;
    if !is_valid_request_id(request_id) {
        return None;
    }
    let event_file = Path::new(value.get("eventFile")?.as_str()?);
    let root = private_root.canonicalize().ok()?;
    if !root.is_dir() {
        return None;
    }
    let resolved =
        validate_private_path(event_file, &root, ExpectedPath::File, MissingPath::Final).ok()?;
    (resolved
        == root
            .join("engine-ipc")
            .join(request_id)
            .join("events.jsonl"))
    .then_some(resolved)
}

#[derive(Clone, Copy)]
enum ExpectedPath {
    Directory,
    File,
}

#[derive(Clone, Copy)]
enum MissingPath {
    Never,
    Final,
    Any,
}

fn validate_private_path(
    path: &Path,
    private_root: &Path,
    expected: ExpectedPath,
    missing: MissingPath,
) -> Result<PathBuf, HostRequestError> {
    if !path.is_absolute()
        || path
            .components()
            .any(|component| component == Component::ParentDir)
    {
        return Err(HostRequestError::invalid(
            "request paths must be absolute and contain no '..' components",
        ));
    }
    if !path.starts_with(private_root) {
        return Err(HostRequestError::invalid(
            "request paths must remain inside application-private storage",
        ));
    }

    let relative = path.strip_prefix(private_root).map_err(|_| {
        HostRequestError::invalid("request paths must remain inside application-private storage")
    })?;
    let components: Vec<_> = relative.components().collect();
    if components.is_empty() && !matches!(expected, ExpectedPath::Directory) {
        return Err(HostRequestError::invalid(
            "eventFile and stopFile must name files below the private root",
        ));
    }

    let mut resolved = private_root.to_path_buf();
    let mut missing_component = false;
    for (index, component) in components.iter().enumerate() {
        let Component::Normal(name) = component else {
            return Err(HostRequestError::invalid(
                "request path contains an invalid component",
            ));
        };
        resolved.push(name);
        let is_final = index + 1 == components.len();
        if missing_component {
            if matches!(missing, MissingPath::Any) {
                continue;
            }
            return Err(HostRequestError::invalid(
                "request path parent directories must already exist",
            ));
        }
        match fs::symlink_metadata(&resolved) {
            Ok(metadata) => {
                if metadata.file_type().is_symlink() {
                    return Err(HostRequestError::invalid(
                        "request paths must not traverse symbolic links",
                    ));
                }
                if !is_final && !metadata.is_dir() {
                    return Err(HostRequestError::invalid(
                        "request path parent components must be directories",
                    ));
                }
                if is_final {
                    match expected {
                        ExpectedPath::Directory if !metadata.is_dir() => {
                            return Err(HostRequestError::invalid(
                                "gameHome and resources must be directories",
                            ));
                        }
                        ExpectedPath::File if !metadata.is_file() => {
                            return Err(HostRequestError::invalid(
                                "sessionFile, eventFile and stopFile must be regular files",
                            ));
                        }
                        _ => {}
                    }
                }
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                let allowed = match missing {
                    MissingPath::Never => false,
                    MissingPath::Final => is_final,
                    MissingPath::Any => true,
                };
                if !allowed {
                    return Err(HostRequestError::invalid("request path does not exist"));
                }
                missing_component = true;
            }
            Err(_) => {
                return Err(HostRequestError::invalid(
                    "could not inspect request path under private storage",
                ));
            }
        }
    }
    Ok(resolved)
}

/// Return an existing, canonical resource directory, installing the verified
/// bundle only when this app-private root is not already ready.
pub fn ensure_resources(
    private_root: &Path,
    bundle: Option<&crate::resource_install::Bundle>,
    progress: impl Fn(u64, u64),
) -> Result<PathBuf, HostRequestError> {
    ensure_resources_cancellable(private_root, bundle, progress, || false)
}

/// As `ensure_resources`, but allows a host stop request to cancel download or
/// extraction work before the resource directory becomes ready.
pub fn ensure_resources_cancellable(
    private_root: &Path,
    bundle: Option<&crate::resource_install::Bundle>,
    progress: impl Fn(u64, u64),
    cancelled: impl Fn() -> bool,
) -> Result<PathBuf, HostRequestError> {
    if !crate::resource_install::ready(private_root) {
        let Some(bundle) = bundle else {
            return Err(HostRequestError::engine("resources missing"));
        };
        bundle
            .validate()
            .map_err(|_| HostRequestError::engine("resource bundle validation failed"))?;
        crate::resource_install::install_cancellable(bundle, private_root, progress, cancelled)
            .map_err(|_| HostRequestError::engine("resource bundle installation failed"))?;
    }
    if !crate::resource_install::ready(private_root) {
        return Err(HostRequestError::engine(
            "resource installation completed without a ready manifest",
        ));
    }

    let root = private_root.canonicalize().map_err(|_| {
        HostRequestError::engine("application private data directory is unavailable")
    })?;
    let resources = root
        .join(".local/horizon-client")
        .join(horizon_core::VANILLA_VERSION);
    let resources = validate_private_path(
        &resources,
        &root,
        ExpectedPath::Directory,
        MissingPath::Never,
    )
    .map_err(|_| HostRequestError::engine("installed resources are outside private storage"))?;
    let manifest = resources.join("horizon-resources.json");
    let metadata = fs::symlink_metadata(&manifest)
        .map_err(|_| HostRequestError::engine("resources missing"))?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Err(HostRequestError::engine(
            "resource manifest must be a regular private file",
        ));
    }
    Ok(resources)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn payload(update: impl FnOnce(&mut Value)) -> String {
        let mut value = json!({
            "protocolVersion": 1,
            "requestId": "req-1",
            "resources": "/data/resources",
            "gameHome": "/data/game",
            "offlineName": "Player",
            "server": "example.test",
            "backend": "VULKAN",
            "mode": "BATCHED",
            "present": "AUTO",
            "msaa": "OFF",
            "shaderCache": false,
            "validation": false
        });
        update(&mut value);
        value.to_string()
    }

    #[test]
    fn maps_ui_backend_mode_and_present_values_to_engine_settings() {
        let request = HostLaunchRequest::parse(&payload(|_| {})).unwrap();
        let settings = request.settings();
        assert_eq!(
            settings.backend.graphics_api(),
            crate::graphics::GraphicsApi::Vulkan
        );
        assert!(settings.mode.gpu_batching());
        assert_eq!(settings.present.settings(), None);

        let wgpu = HostLaunchRequest::parse(&payload(|value| {
            value["backend"] = "WGPU".into();
            value["mode"] = "COMPAT".into();
            value["present"] = "FIFO".into();
        }))
        .unwrap()
        .settings();
        assert_eq!(
            wgpu.backend.graphics_api(),
            crate::graphics::GraphicsApi::Auto
        );
        assert!(!wgpu.mode.gpu_batching());
        assert_eq!(
            wgpu.present.settings(),
            Some((true, crate::graphics::PresentMode::Fifo))
        );

        let immediate = HostLaunchRequest::parse(&payload(|value| {
            value["present"] = "IMMEDIATE".into();
        }))
        .unwrap()
        .settings();
        assert_eq!(
            immediate.present.settings(),
            Some((false, crate::graphics::PresentMode::Immediate))
        );
    }

    #[test]
    fn rejects_options_the_renderer_does_not_implement() {
        for (field, value) in [
            ("msaa", json!("2X")),
            ("msaa", json!("4X")),
            ("shaderCache", json!(true)),
            ("validation", json!(true)),
        ] {
            let shown_value = value.to_string();
            let error = HostLaunchRequest::parse(&payload(|payload| {
                payload[field] = value.clone();
            }))
            .unwrap_err();
            assert_eq!(error.code, "E_UNSUPPORTED", "{field}={shown_value}");
        }
    }

    #[test]
    fn rejects_unknown_shell_argument_fields_and_invalid_names() {
        let error = HostLaunchRequest::parse(&payload(|value| {
            value["extraArguments"] = json!(["--server"]);
        }))
        .unwrap_err();
        assert_eq!(error.code, "E_INVALID_REQUEST");

        let error = HostLaunchRequest::parse(&payload(|value| {
            value["offlineName"] = "this-name-is-far-too-long".into();
        }))
        .unwrap_err();
        assert_eq!(error.code, "E_INVALID_REQUEST");
    }
}
