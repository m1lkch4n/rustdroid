use horizon_client::android_host::{
    HOST_ERROR_MESSAGE_MAX_CHARS, HOST_REQUEST_MAX_BYTES, HOST_UNCAPPED_MAX_FPS, HostLaunchRequest,
    OneShot, PresentChoice, ProcessLock, TelemetryBackend, TelemetrySample, performance_seed,
    rejected_request_event_file, sanitize_error_message,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    cell::RefCell,
    fs,
    io::{Cursor, Read, Write},
    net::TcpListener,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    thread::{self, JoinHandle},
    time::Duration,
};
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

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

fn private_root(name: &str) -> PathBuf {
    let root = PathBuf::from("/tmp/opencode");
    fs::create_dir_all(&root).unwrap();
    let unique = format!(
        "horizon-host-{name}-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    );
    let path = root.join(unique);
    fs::create_dir_all(&path).unwrap();
    path
}

fn payload_for_root(root: &Path, update: impl FnOnce(&mut Value)) -> String {
    payload(|value| {
        value["resources"] = root
            .join(".local/horizon-client/26.3")
            .to_string_lossy()
            .into_owned()
            .into();
        value["gameHome"] = root
            .join("profiles/offline")
            .to_string_lossy()
            .into_owned()
            .into();
        update(value);
    })
}

fn resource_archive() -> Vec<u8> {
    let mut archive = ZipWriter::new(Cursor::new(Vec::new()));
    archive
        .start_file("horizon-resources.json", SimpleFileOptions::default())
        .unwrap();
    archive.write_all(b"{}").unwrap();

    let mut data = vec![0u8; 256 * 1024];
    let mut state = 0x9e37_79b9u32;
    for byte in &mut data {
        state ^= state << 13;
        state ^= state >> 17;
        state ^= state << 5;
        *byte = state as u8;
    }
    archive
        .start_file(
            "assets/test-payload.bin",
            SimpleFileOptions::default().compression_method(CompressionMethod::Stored),
        )
        .unwrap();
    archive.write_all(&data).unwrap();
    archive.finish().unwrap().into_inner()
}

/// The resource policy admits HTTP only on loopback port 8123 (the
/// `adb reverse` test server), so these tests share that port and this guard
/// serializes them.
static RESOURCE_TEST_PORT: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Binds the shared test port with `SO_REUSEADDR`, so a later test can rebind
/// while an earlier connection is still in `TIME_WAIT`.
fn bind_resource_test_port() -> TcpListener {
    #[cfg(unix)]
    {
        use std::os::fd::{FromRawFd, IntoRawFd};
        let socket = rustix::net::socket(
            rustix::net::AddressFamily::INET,
            rustix::net::SocketType::STREAM,
            None,
        )
        .unwrap();
        rustix::net::sockopt::set_socket_reuseaddr(&socket, true).unwrap();
        rustix::net::bind(&socket, &std::net::SocketAddr::from(([127, 0, 0, 1], 8123))).unwrap();
        rustix::net::listen(&socket, 16).unwrap();
        unsafe { TcpListener::from_raw_fd(socket.into_raw_fd()) }
    }
    #[cfg(not(unix))]
    {
        TcpListener::bind("127.0.0.1:8123").unwrap()
    }
}

fn serve_bundle(bytes: Vec<u8>) -> (Value, JoinHandle<()>, std::sync::MutexGuard<'static, ()>) {
    let port = RESOURCE_TEST_PORT
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    let listener = bind_resource_test_port();
    let url = "http://127.0.0.1:8123/26.3.zip".to_owned();
    let bundle = json!({
        "url": url,
        "sha256": format!("{:x}", Sha256::digest(&bytes)),
        "size": bytes.len()
    });
    let worker = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        stream
            .set_read_timeout(Some(std::time::Duration::from_secs(5)))
            .unwrap();
        let mut request = Vec::new();
        loop {
            let mut chunk = [0u8; 1024];
            let count = stream.read(&mut chunk).unwrap();
            if count == 0 {
                break;
            }
            request.extend_from_slice(&chunk[..count]);
            if request.windows(4).any(|window| window == b"\r\n\r\n") {
                break;
            }
        }
        write!(
            stream,
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            bytes.len()
        )
        .unwrap();
        stream.write_all(&bytes).unwrap();
        // Let the client close first: the tests reuse port 8123, and a server
        // that closes first would leave that port in TIME_WAIT.
        let mut sink = [0u8; 1024];
        while stream.read(&mut sink).is_ok_and(|count| count > 0) {}
    });
    (bundle, worker, port)
}

#[test]
fn maps_backend_mode_and_present_choices() {
    let request = HostLaunchRequest::parse(&payload(|_| {})).unwrap();
    let settings = request.settings();
    assert_eq!(settings.backend.graphics_api().name(), "vulkan");
    assert!(settings.mode.gpu_batching());
    assert_eq!(settings.present.settings(), None);

    let request = HostLaunchRequest::parse(&payload(|value| {
        value["backend"] = "WGPU".into();
        value["mode"] = "COMPAT".into();
        value["present"] = "FIFO".into();
    }))
    .unwrap();
    let settings = request.settings();
    assert_eq!(settings.backend.graphics_api().name(), "auto");
    assert!(!settings.mode.gpu_batching());
    assert!(matches!(
        settings.present.settings(),
        Some((true, horizon_client::graphics::PresentMode::Fifo))
    ));

    let request = HostLaunchRequest::parse(&payload(|value| {
        value["present"] = "IMMEDIATE".into();
    }))
    .unwrap();
    assert!(matches!(
        request.settings().present.settings(),
        Some((false, horizon_client::graphics::PresentMode::Immediate))
    ));
}

#[test]
fn rejects_unsupported_options_and_unknown_fields() {
    for (field, value) in [
        ("msaa", json!("2X")),
        ("msaa", json!("4X")),
        ("shaderCache", json!(true)),
        ("validation", json!(true)),
    ] {
        let error = HostLaunchRequest::parse(&payload(|payload| {
            payload[field] = value.clone();
        }))
        .unwrap_err();
        assert_eq!(error.code, "E_UNSUPPORTED", "{field}={value}");
    }

    let error = HostLaunchRequest::parse(&payload(|value| {
        value["extraArguments"] = json!(["--server", "attacker.invalid"]);
    }))
    .unwrap_err();
    assert_eq!(error.code, "E_INVALID_REQUEST");
}

#[test]
fn enforces_payload_and_identity_limits() {
    let error = HostLaunchRequest::parse("").unwrap_err();
    assert_eq!(error.code, "E_INVALID_REQUEST");

    let error = HostLaunchRequest::parse(&" ".repeat(HOST_REQUEST_MAX_BYTES + 1)).unwrap_err();
    assert_eq!(error.code, "E_INVALID_REQUEST");

    let error = HostLaunchRequest::parse(&payload(|value| {
        value["protocolVersion"] = json!(2);
    }))
    .unwrap_err();
    assert_eq!(error.code, "E_INVALID_REQUEST");

    let error = HostLaunchRequest::parse(&payload(|value| {
        value["offlineName"] = "this-name-is-far-too-long".into();
    }))
    .unwrap_err();
    assert_eq!(error.code, "E_INVALID_REQUEST");
}

#[test]
fn validates_resource_bundle_scheme_digest_and_size() {
    for url in [
        "http://127.0.0.1:8123/26.3.zip",
        "http://localhost:8123/26.3.zip",
        "http://[::1]:8123/26.3.zip",
        "https://downloads.example.invalid/26.3.zip",
    ] {
        let request = HostLaunchRequest::parse(&payload(|value| {
            value["resourceBundle"] = json!({
                "url": url,
                "sha256": "a".repeat(64),
                "size": 52695462
            });
        }))
        .unwrap();
        assert_eq!(
            request.resource_bundle().unwrap().version,
            horizon_core::VANILLA_VERSION
        );
    }

    for bundle in [
        json!({"url":"http://downloads.example.invalid/26.3.zip","sha256":"a".repeat(64),"size":10}),
        json!({"url":"http://127.0.0.1:9999/26.3.zip","sha256":"a".repeat(64),"size":10}),
        json!({"url":"http://127.0.0.1/26.3.zip","sha256":"a".repeat(64),"size":10}),
        json!({"url":"https://","sha256":"a".repeat(64),"size":10}),
        json!({"url":"https://user:secret@example.invalid/26.3.zip","sha256":"a".repeat(64),"size":10}),
        json!({"url":"http://127.0.0.1:8123/26.3.zip","sha256":"bad","size":10}),
        json!({"url":"http://127.0.0.1:8123/26.3.zip","sha256":"a".repeat(64),"size":0}),
        json!({"url":"http://127.0.0.1:8123/26.3.zip","sha256":"a".repeat(64),"size":10,"version":"1.21"}),
    ] {
        let error = HostLaunchRequest::parse(&payload(|value| {
            value["resourceBundle"] = bundle;
        }))
        .unwrap_err();
        assert_eq!(error.code, "E_INVALID_REQUEST");
    }
}

#[test]
fn validates_private_paths_and_rejects_parent_escape_and_symlinks() {
    let root = private_root("paths");
    fs::create_dir_all(root.join("profiles/offline")).unwrap();
    fs::create_dir_all(root.join("engine-ipc/req-1")).unwrap();

    let request = HostLaunchRequest::parse(&payload_for_root(&root, |value| {
        value["resourceBundle"] = json!({
            "url": "https://downloads.example.invalid/26.3.zip",
            "sha256": "a".repeat(64),
            "size": 52695462
        });
        value["eventFile"] = root
            .join("engine-ipc/req-1/events.jsonl")
            .to_string_lossy()
            .into_owned()
            .into();
        value["stopFile"] = root
            .join("engine-ipc/req-1/stop")
            .to_string_lossy()
            .into_owned()
            .into();
    }))
    .unwrap();
    let paths = request.validate_paths(&root).unwrap();
    assert!(!paths.resources.exists());
    assert!(paths.game_home.is_dir());
    assert_eq!(
        paths.event_file,
        Some(root.join("engine-ipc/req-1/events.jsonl"))
    );
    assert_eq!(paths.stop_file, Some(root.join("engine-ipc/req-1/stop")));

    let custom_resources = root.join("custom-resources");
    fs::create_dir_all(&custom_resources).unwrap();
    fs::create_dir_all(root.join("sessions")).unwrap();
    let session_file = root.join("sessions/short-lived.json");
    fs::write(&session_file, b"{\"uuid\":\"test\"}").unwrap();
    let custom_request = HostLaunchRequest::parse(&payload_for_root(&root, |value| {
        value["resources"] = custom_resources.to_string_lossy().into_owned().into();
    }))
    .unwrap();
    assert_eq!(
        custom_request.validate_paths(&root).unwrap().resources,
        custom_resources
    );

    let custom_with_bundle = HostLaunchRequest::parse(&payload_for_root(&root, |value| {
        value["resources"] = custom_resources.to_string_lossy().into_owned().into();
        value["resourceBundle"] = json!({
            "url": "https://downloads.example.invalid/26.3.zip",
            "sha256": "a".repeat(64),
            "size": 52695462
        });
    }))
    .unwrap();
    assert_eq!(
        custom_with_bundle.validate_paths(&root).unwrap_err().code,
        "E_INVALID_REQUEST"
    );
    for ipc_field in ["eventFile", "stopFile"] {
        let conflicting_request = HostLaunchRequest::parse(&payload_for_root(&root, |value| {
            value["sessionFile"] = session_file.to_string_lossy().into_owned().into();
            value[ipc_field] = session_file.to_string_lossy().into_owned().into();
        }))
        .unwrap();
        assert_eq!(
            conflicting_request.validate_paths(&root).unwrap_err().code,
            "E_INVALID_REQUEST",
            "{ipc_field} must not alias sessionFile"
        );
    }

    for invalid in [
        payload_for_root(&root, |value| {
            value["eventFile"] = "relative/events.jsonl".into();
        }),
        payload_for_root(&root, |value| {
            value["eventFile"] = root
                .join("../outside/events.jsonl")
                .to_string_lossy()
                .into_owned()
                .into();
        }),
        payload_for_root(&root, |value| {
            value["stopFile"] = root
                .join("..")
                .join("outside/stop")
                .to_string_lossy()
                .into_owned()
                .into();
        }),
        payload_for_root(&root, |value| {
            let stop = root.join("ipc/stop").to_string_lossy().into_owned();
            value["eventFile"] = stop.clone().into();
            value["stopFile"] = stop.into();
        }),
        payload_for_root(&root, |value| {
            value["eventFile"] = root
                .join("missing/events.jsonl")
                .to_string_lossy()
                .into_owned()
                .into();
        }),
    ] {
        let request = HostLaunchRequest::parse(&invalid).unwrap();
        assert_eq!(
            request.validate_paths(&root).unwrap_err().code,
            "E_INVALID_REQUEST"
        );
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        let outside = private_root("outside");
        fs::write(outside.join("events.jsonl"), b"").unwrap();
        symlink(
            outside.join("events.jsonl"),
            root.join("engine-ipc/event-link"),
        )
        .unwrap();
        symlink(&outside, root.join("engine-ipc/directory-link")).unwrap();

        for invalid in [
            payload_for_root(&root, |value| {
                value["eventFile"] = root
                    .join("engine-ipc/event-link")
                    .to_string_lossy()
                    .into_owned()
                    .into();
            }),
            payload_for_root(&root, |value| {
                value["stopFile"] = root
                    .join("engine-ipc/directory-link/stop")
                    .to_string_lossy()
                    .into_owned()
                    .into();
            }),
        ] {
            let request = HostLaunchRequest::parse(&invalid).unwrap();
            assert_eq!(
                request.validate_paths(&root).unwrap_err().code,
                "E_INVALID_REQUEST"
            );
        }
        assert!(
            horizon_client::android_host::HostEventFile::open(&root.join("engine-ipc/event-link"))
                .is_err()
        );
    }

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn event_file_appends_the_exact_json_line_and_flushes() {
    let root = private_root("event-file");
    let path = root.join("events.jsonl");
    let writer = horizon_client::android_host::HostEventFile::open(&path).unwrap();
    let event = json!({
        "schema": 1,
        "requestId": "req-1",
        "event": "state",
        "gameState": "accepted",
        "bootStage": "REQUEST_ACCEPTED",
        "progress": 0,
        "code": null,
        "message": null
    });
    let line = event.to_string();
    writer.append_line(&line).unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), format!("{line}\n"));
    drop(writer);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn event_file_rejects_an_unterminated_existing_record() {
    let root = private_root("event-file-truncated");
    let path = root.join("events.jsonl");
    let partial = b"{\"schema\":1,\"event\":\"state\"";
    fs::write(&path, partial).unwrap();

    let error = horizon_client::android_host::HostEventFile::open(&path)
        .err()
        .expect("unterminated JSONL must not be appended to");
    assert_eq!(error.kind(), std::io::ErrorKind::InvalidData);
    assert_eq!(fs::read(&path).unwrap(), partial);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn installs_loopback_bundle_and_reports_monotonic_progress() {
    let root = private_root("bundle-install");
    let (bundle_json, server, _port) = serve_bundle(resource_archive());
    let request = HostLaunchRequest::parse(&payload(|value| {
        value["resourceBundle"] = bundle_json;
    }))
    .unwrap();
    let bundle = request.resource_bundle().unwrap();
    assert!(!horizon_client::resource_install::ready(&root));

    let progress = RefCell::new(Vec::new());
    let resources =
        horizon_client::android_host::ensure_resources(&root, Some(&bundle), |done, total| {
            progress
                .borrow_mut()
                .push((done.saturating_mul(100) / total) as u8);
        })
        .unwrap();
    server.join().unwrap();

    let percentages = progress.into_inner();
    assert!(percentages.len() >= 2, "{percentages:?}");
    assert!(percentages.windows(2).all(|pair| pair[0] <= pair[1]));
    assert_eq!(percentages.last(), Some(&100));
    assert!(horizon_client::resource_install::ready(&root));
    assert_eq!(
        fs::read(resources.join("assets/test-payload.bin"))
            .unwrap()
            .len(),
        256 * 1024
    );
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn bundle_install_replaces_an_incomplete_version_directory() {
    let root = private_root("bundle-repair");
    let target = root
        .join(".local/horizon-client")
        .join(horizon_core::VANILLA_VERSION);
    fs::create_dir_all(&target).unwrap();
    fs::write(target.join("partial-old-file"), b"incomplete").unwrap();
    assert!(!horizon_client::resource_install::ready(&root));

    let (bundle_json, server, _port) = serve_bundle(resource_archive());
    let request = HostLaunchRequest::parse(&payload(|value| {
        value["resourceBundle"] = bundle_json;
    }))
    .unwrap();
    let resources = horizon_client::android_host::ensure_resources(
        &root,
        Some(&request.resource_bundle().unwrap()),
        |_, _| {},
    )
    .unwrap();
    server.join().unwrap();

    assert!(horizon_client::resource_install::ready(&root));
    assert!(resources.join("horizon-resources.json").is_file());
    assert!(!resources.join("partial-old-file").exists());
    fs::remove_dir_all(root).unwrap();
}

#[cfg(unix)]
#[test]
fn bundle_install_replaces_a_version_directory_with_a_symlink_manifest() {
    use std::os::unix::fs::symlink;

    let root = private_root("bundle-repair-symlink");
    let target = root
        .join(".local/horizon-client")
        .join(horizon_core::VANILLA_VERSION);
    fs::create_dir_all(&target).unwrap();
    let outside_manifest = root.join("outside-manifest.json");
    fs::write(&outside_manifest, b"{}").unwrap();
    symlink(outside_manifest, target.join("horizon-resources.json")).unwrap();
    assert!(!horizon_client::resource_install::ready(&root));

    let (bundle_json, server, _port) = serve_bundle(resource_archive());
    let request = HostLaunchRequest::parse(&payload(|value| {
        value["resourceBundle"] = bundle_json;
    }))
    .unwrap();
    let resources = horizon_client::android_host::ensure_resources(
        &root,
        Some(&request.resource_bundle().unwrap()),
        |_, _| {},
    )
    .unwrap();
    server.join().unwrap();

    assert!(horizon_client::resource_install::ready(&root));
    assert!(resources.join("horizon-resources.json").is_file());
    assert!(
        !resources
            .join("horizon-resources.json")
            .symlink_metadata()
            .unwrap()
            .file_type()
            .is_symlink()
    );
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn stop_request_cancels_bundle_install_and_removes_partial_files() {
    let root = private_root("bundle-cancel");
    let (bundle_json, server, _port) = serve_bundle(resource_archive());
    let request = HostLaunchRequest::parse(&payload(|value| {
        value["resourceBundle"] = bundle_json;
    }))
    .unwrap();
    let bundle = request.resource_bundle().unwrap();
    let cancelled = AtomicBool::new(false);

    let result = horizon_client::android_host::ensure_resources_cancellable(
        &root,
        Some(&bundle),
        |done, _| {
            if done > 0 {
                cancelled.store(true, Ordering::Release);
            }
        },
        || cancelled.load(Ordering::Acquire),
    );
    server.join().unwrap();

    assert_eq!(result.unwrap_err().code, "E_ENGINE");
    assert!(!horizon_client::resource_install::ready(&root));
    let versions = root.join(".local/horizon-client");
    assert!(!versions.join("download.partial").exists());
    assert!(!versions.join("install.partial").exists());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn one_shot_gate_admits_exactly_one_entrant() {
    let gate = OneShot::new();
    assert!(!gate.entered());
    assert!(gate.enter());
    assert!(gate.entered());
    assert!(!gate.enter(), "a second :engine entry must be refused");
}

/// Child half of `process_lock_is_exclusive_until_the_holder_drops`.
///
/// `ProcessLock` uses the same `fcntl(F_SETLK)` byte-range lock as Java's
/// `FileChannel.tryLock()` (what the Android shell probes with). `fcntl` locks
/// belong to the process, so a second acquisition in one process would
/// succeed; only a second *process* proves exclusivity, as it does for Java.
#[test]
#[ignore = "helper process for process_lock_is_exclusive_until_the_holder_drops"]
fn process_lock_child_holds() {
    let Some(path) = std::env::var_os("HORIZON_PROCESS_LOCK_CHILD") else {
        return;
    };
    let path = PathBuf::from(path);
    let _lock = ProcessLock::try_acquire(&path).unwrap();
    fs::write(path.with_extension("ready"), b"ready").unwrap();
    thread::sleep(Duration::from_secs(60));
}

#[test]
fn process_lock_is_exclusive_until_the_holder_drops() {
    let root = private_root("process-lock");
    let path = root.join("process.lock");
    let ready = path.with_extension("ready");
    let mut child = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "process_lock_child_holds",
            "--exact",
            "--ignored",
            "--nocapture",
        ])
        .env("HORIZON_PROCESS_LOCK_CHILD", &path)
        .spawn()
        .unwrap();
    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    while !ready.exists() {
        assert!(
            std::time::Instant::now() < deadline,
            "child process did not take the lock"
        );
        thread::sleep(Duration::from_millis(25));
    }

    let second = ProcessLock::try_acquire(&path);
    assert_eq!(
        second.err().map(|error| error.kind()),
        Some(std::io::ErrorKind::WouldBlock)
    );

    child.kill().unwrap();
    child.wait().unwrap();
    ProcessLock::try_acquire(&path).unwrap();
    fs::remove_dir_all(root).unwrap();
}

/// A rejected request is reported to its own `eventFile` even though the
/// normal event writer is not initialized yet: the raw extra is re-read, and
/// only the exact per-request IPC path below the private root is accepted.
#[test]
fn rejected_request_event_file_only_accepts_the_per_request_ipc_path() {
    let root = private_root("rejected-event");
    fs::create_dir_all(root.join("engine-ipc/req-1")).unwrap();
    let root = root.canonicalize().unwrap();
    let event = root.join("engine-ipc/req-1/events.jsonl");
    let payload = |event: &Path, request_id: &str| {
        json!({"requestId": request_id, "eventFile": event}).to_string()
    };

    assert_eq!(
        rejected_request_event_file(&root, &payload(&event, "req-1")),
        Some(event.clone())
    );
    // The directory must be named after this request id.
    assert_eq!(
        rejected_request_event_file(&root, &payload(&event, "req-2")),
        None
    );
    // Safe names only: no traversal, no alternate file.
    assert_eq!(
        rejected_request_event_file(&root, &payload(&event, "..")),
        None
    );
    assert_eq!(
        rejected_request_event_file(
            &root,
            &payload(&root.join("engine-ipc/req-1/stop"), "req-1")
        ),
        None
    );
    // Outside the private root, invalid JSON and oversized payloads are ignored.
    assert_eq!(
        rejected_request_event_file(
            &root,
            &payload(
                Path::new("/data/other/engine-ipc/req-1/events.jsonl"),
                "req-1"
            )
        ),
        None
    );
    assert_eq!(rejected_request_event_file(&root, "not json"), None);
    assert_eq!(
        rejected_request_event_file(&root, &" ".repeat(HOST_REQUEST_MAX_BYTES + 1)),
        None
    );

    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(root.join("engine-ipc/req-1"), root.join("engine-ipc/req-3"))
            .unwrap();
        assert_eq!(
            rejected_request_event_file(
                &root,
                &payload(&root.join("engine-ipc/req-3/events.jsonl"), "req-3")
            ),
            None
        );
    }
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn error_messages_are_one_bounded_line_without_paths_or_urls() {
    let raw = format!(
        "install failed at https://downloads.example.invalid/26.3.zip from /data/user/0/dev.horizon/files/.local/26.3: {}\nsecond line",
        "x".repeat(300)
    );
    let clean = sanitize_error_message(&raw);
    assert!(clean.chars().count() <= HOST_ERROR_MESSAGE_MAX_CHARS);
    assert!(!clean.contains("https://"));
    assert!(!clean.contains("/data/user"));
    assert!(!clean.contains('\n'));
    assert!(clean.ends_with('…'));

    assert_eq!(sanitize_error_message(""), "engine error");
    assert_eq!(
        sanitize_error_message("plain failure (os error 2)"),
        "plain failure (os error 2)"
    );
}

#[test]
fn enforces_the_v13_per_request_ipc_scheme() {
    let root = private_root("ipc-scheme");
    fs::create_dir_all(root.join("profiles/offline")).unwrap();
    fs::create_dir_all(root.join(".local/horizon-client/26.3")).unwrap();
    fs::create_dir_all(root.join("engine-ipc/req-1")).unwrap();
    fs::create_dir_all(root.join("engine-ipc/other")).unwrap();

    let valid = HostLaunchRequest::parse(&payload_for_root(&root, |value| {
        value["eventFile"] = root
            .join("engine-ipc/req-1/events.jsonl")
            .to_string_lossy()
            .into_owned()
            .into();
        value["stopFile"] = root
            .join("engine-ipc/req-1/stop")
            .to_string_lossy()
            .into_owned()
            .into();
    }))
    .unwrap();
    valid.validate_paths(&root).unwrap();

    for (event, stop) in [
        (Some(root.join("engine-ipc/other/events.jsonl")), None),
        (Some(root.join("engine-ipc/req-1/stop.jsonl")), None),
        (None, Some(root.join("engine-ipc/req-1/events.jsonl"))),
        (Some(root.join("engine-ipc/req-1.jsonl")), None),
    ] {
        let request = HostLaunchRequest::parse(&payload_for_root(&root, |value| {
            if let Some(event) = &event {
                value["eventFile"] = event.to_string_lossy().into_owned().into();
            }
            if let Some(stop) = &stop {
                value["stopFile"] = stop.to_string_lossy().into_owned().into();
            }
        }))
        .unwrap();
        assert_eq!(
            request.validate_paths(&root).unwrap_err().code,
            "E_INVALID_REQUEST",
            "event={event:?} stop={stop:?}"
        );
    }

    let error = HostLaunchRequest::parse(&payload(|value| {
        value["requestId"] = "..".into();
    }))
    .unwrap_err();
    assert_eq!(error.code, "E_INVALID_REQUEST");

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn seeds_frame_pacing_for_a_fresh_profile_from_present() {
    use horizon_client::graphics::PresentMode;

    let auto = performance_seed(None, false, PresentChoice::Auto);
    assert_eq!(auto.max_fps, Some(HOST_UNCAPPED_MAX_FPS));
    assert_eq!(auto.vsync, Some(false));
    assert_eq!(auto.present, Some(PresentMode::Immediate));
    assert!(auto.mark_migrated);

    let fifo = performance_seed(None, false, PresentChoice::Fifo);
    assert_eq!(fifo.max_fps, None, "FIFO stays on the default cap");
    assert_eq!(fifo.vsync, Some(true));
    assert_eq!(fifo.present, Some(PresentMode::Fifo));
    assert!(fifo.mark_migrated);

    let immediate = performance_seed(None, false, PresentChoice::Immediate);
    assert_eq!(immediate.max_fps, Some(HOST_UNCAPPED_MAX_FPS));
    assert_eq!(immediate.vsync, Some(false));
    assert_eq!(immediate.present, Some(PresentMode::Immediate));
}

#[test]
fn migrates_a_legacy_profile_once_then_keeps_player_values() {
    use horizon_client::graphics::PresentMode;

    // A pre-v14 profile: vanilla defaults plus no marker.
    let legacy = "version:4189\nmaxFps:120\nenableVsync:true\n";
    let seed = performance_seed(Some(legacy), false, PresentChoice::Auto);
    assert_eq!(seed.max_fps, Some(HOST_UNCAPPED_MAX_FPS));
    assert_eq!(seed.vsync, Some(false));
    assert_eq!(seed.present, Some(PresentMode::Immediate));
    assert!(seed.mark_migrated);

    let mut settings = horizon_client::settings::Settings::parse(legacy);
    assert!(seed.apply(&mut settings));
    let migrated = settings.serialize();
    assert!(
        migrated.lines().any(|line| line == "maxFps:260"),
        "{migrated}"
    );
    assert!(
        migrated.lines().any(|line| line == "enableVsync:false"),
        "{migrated}"
    );

    // The marker now exists: the player's 60/true must survive.
    let player = "version:4189\nmaxFps:60\nenableVsync:true\n";
    let seed = performance_seed(Some(player), true, PresentChoice::Auto);
    assert!(seed.is_empty(), "{seed:?}");
    let mut settings = horizon_client::settings::Settings::parse(player);
    assert!(!seed.apply(&mut settings));
    let kept = settings.serialize();
    assert!(kept.lines().any(|line| line == "maxFps:60"), "{kept}");
    assert!(
        kept.lines().any(|line| line == "enableVsync:true"),
        "{kept}"
    );
}

#[test]
fn fifo_migration_keeps_the_frame_cap() {
    use horizon_client::graphics::PresentMode;

    let legacy = "maxFps:120\nenableVsync:false\n";
    let seed = performance_seed(Some(legacy), false, PresentChoice::Fifo);
    assert_eq!(seed.max_fps, None, "FIFO must not touch maxFps");
    assert_eq!(seed.vsync, Some(true));
    assert_eq!(seed.present, Some(PresentMode::Fifo));
    assert!(seed.mark_migrated);

    let mut settings = horizon_client::settings::Settings::parse(legacy);
    assert!(seed.apply(&mut settings));
    assert_eq!(settings.max_fps, 120);
    assert!(settings.vsync);
}

#[test]
fn migration_is_idempotent_after_the_marker_exists() {
    let migrated = "version:4189\nmaxFps:260\nenableVsync:false\n";
    let again = performance_seed(Some(migrated), true, PresentChoice::Auto);
    assert!(again.is_empty(), "{again:?}");
    let mut settings = horizon_client::settings::Settings::parse(migrated);
    assert!(!again.apply(&mut settings));
    assert_eq!(settings.max_fps, 260);
    assert!(!settings.vsync);
}

#[test]
fn telemetry_event_serializes_the_contract_fields() {
    let line = TelemetrySample {
        fps: 118.5,
        frame_ms: 8.44,
        display_hz: Some(120.0),
        backend: TelemetryBackend::Vulkan,
    }
    .to_json_line("req-1");
    let value: Value = serde_json::from_str(&line).unwrap();
    assert_eq!(value["schema"], 1);
    assert_eq!(value["requestId"], "req-1");
    assert_eq!(value["event"], "telemetry");
    assert_eq!(value["fps"], 118.5);
    assert_eq!(value["frameMs"], 8.44);
    assert_eq!(value["displayHz"], 120.0);
    assert_eq!(value["backend"], "VULKAN");
    assert!(value["gameState"].is_null());
    for key in ["bootStage", "progress", "code", "message"] {
        assert!(value[key].is_null(), "{key}");
    }

    let line = TelemetrySample {
        fps: f32::NAN,
        frame_ms: -4.0,
        display_hz: Some(f32::INFINITY),
        backend: TelemetryBackend::Wgpu,
    }
    .to_json_line("req-2");
    let value: Value = serde_json::from_str(&line).unwrap();
    assert_eq!(value["fps"], 0.0);
    assert_eq!(value["frameMs"], 0.0);
    assert!(value["displayHz"].is_null());
    assert_eq!(value["backend"], "WGPU");
}
