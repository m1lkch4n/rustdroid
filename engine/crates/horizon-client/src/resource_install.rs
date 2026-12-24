//! Installing the player's privately prepared resource bundle on a mobile device.
use crate::Result;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::Path,
};

#[derive(Clone, Deserialize, Serialize)]
pub struct Bundle {
    pub version: String,
    pub url: String,
    pub sha256: String,
    pub size: u64,
}

impl Bundle {
    pub fn validate(&self) -> Result<()> {
        if self.version != horizon_core::VANILLA_VERSION {
            return Err(format!(
                "This engine only implements Minecraft {}",
                horizon_core::VANILLA_VERSION
            )
            .into());
        }
        // One policy with the Android shell and scripts/build-engine-native.sh:
        // HTTPS with a hostname, or HTTP only on loopback port 8123 (the
        // `adb reverse` test server), never with credentials or a fragment.
        let url = url::Url::parse(&self.url)?;
        // `url` keeps IPv6 brackets; the other implementations compare the bare address.
        let host = url
            .host_str()
            .unwrap_or_default()
            .trim_matches(['[', ']'])
            .to_ascii_lowercase();
        let loopback = matches!(host.as_str(), "127.0.0.1" | "localhost" | "::1");
        let scheme_allowed = match url.scheme() {
            "https" => !host.is_empty(),
            "http" => loopback && url.port() == Some(8123),
            _ => false,
        };
        if !scheme_allowed
            || !url.username().is_empty()
            || url.password().is_some()
            || url.fragment().is_some()
        {
            return Err(
                "Resource URL must use HTTPS or HTTP loopback on port 8123, without credentials"
                    .into(),
            );
        }
        if self.sha256.len() != 64
            || !self.sha256.bytes().all(|c| c.is_ascii_hexdigit())
            || self.size == 0
            || self.size > 4 * 1024 * 1024 * 1024
        {
            return Err("Invalid resource size or SHA-256".into());
        }
        Ok(())
    }
}

pub fn ready(home: &Path) -> bool {
    let target = home
        .join(".local/horizon-client")
        .join(horizon_core::VANILLA_VERSION);
    let manifest = target.join("horizon-resources.json");
    let target_is_directory = fs::symlink_metadata(&target)
        .is_ok_and(|metadata| metadata.is_dir() && !metadata.file_type().is_symlink());
    let manifest_is_file = fs::symlink_metadata(manifest)
        .is_ok_and(|metadata| metadata.is_file() && !metadata.file_type().is_symlink());
    target_is_directory && manifest_is_file
}

pub fn install(bundle: &Bundle, home: &Path, progress: impl Fn(u64, u64)) -> Result<()> {
    install_cancellable(bundle, home, progress, || false)
}

/// Installs a verified bundle and checks `cancelled` between network reads and
/// archive entries so a host can stop the operation cooperatively.
pub fn install_cancellable(
    bundle: &Bundle,
    home: &Path,
    progress: impl Fn(u64, u64),
    cancelled: impl Fn() -> bool,
) -> Result<()> {
    bundle.validate()?;
    let versions = home.join(".local/horizon-client");
    fs::create_dir_all(&versions)?;
    let download = versions.join("download.partial");
    let staging = versions.join("install.partial");
    let result = (|| -> Result<()> {
        if cancelled() {
            return Err("Resource installation cancelled".into());
        }
        let agent = ureq::AgentBuilder::new()
            .timeout_connect(std::time::Duration::from_secs(30))
            .timeout_read(std::time::Duration::from_secs(120))
            .redirects(0)
            .build();
        let mut response = agent.get(&bundle.url).call()?.into_reader();
        if cancelled() {
            return Err("Resource installation cancelled".into());
        }
        let mut file = fs::File::create(&download)?;
        let mut digest = Sha256::new();
        let mut received = 0;
        let mut buffer = [0u8; 65536];
        loop {
            if cancelled() {
                return Err("Resource installation cancelled".into());
            }
            let count = response.read(&mut buffer)?;
            if count == 0 {
                break;
            }
            received += count as u64;
            if received > bundle.size {
                return Err("Resource download exceeds expected size".into());
            }
            file.write_all(&buffer[..count])?;
            digest.update(&buffer[..count]);
            progress(received, bundle.size);
        }
        if cancelled() {
            return Err("Resource installation cancelled".into());
        }
        file.sync_all()?;
        drop(file);
        let checksum = format!("{:x}", digest.finalize());
        if received != bundle.size || !checksum.eq_ignore_ascii_case(&bundle.sha256) {
            return Err("Resource download checksum or size mismatch".into());
        }
        if staging.exists() {
            fs::remove_dir_all(&staging)?;
        }
        fs::create_dir(&staging)?;
        extract_cancellable(&download, &staging, &cancelled)?;
        if cancelled() {
            return Err("Resource installation cancelled".into());
        }
        if !staging.join("horizon-resources.json").is_file() {
            return Err("Bundle has no Horizon resources manifest".into());
        }
        let target = versions.join(&bundle.version);
        match fs::symlink_metadata(&target) {
            Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => {
                fs::remove_dir_all(&target)?;
            }
            Ok(_) => {
                return Err("A non-directory resource target already exists".into());
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
        fs::rename(&staging, target)?;
        Ok(())
    })();
    let _ = fs::remove_file(download);
    if staging.exists() {
        let _ = fs::remove_dir_all(staging);
    }
    result
}

pub(crate) fn extract(archive: &Path, destination: &Path) -> Result<()> {
    extract_cancellable(archive, destination, || false)
}

fn extract_cancellable(
    archive: &Path,
    destination: &Path,
    cancelled: impl Fn() -> bool,
) -> Result<()> {
    let mut zip = zip::ZipArchive::new(fs::File::open(archive)?)?;
    let mut total = 0u64;
    for i in 0..zip.len() {
        if cancelled() {
            return Err("Resource installation cancelled".into());
        }
        let mut entry = zip.by_index(i)?;
        let path = entry
            .enclosed_name()
            .ok_or("Resource archive contains an unsafe path")?;
        if entry.is_symlink() {
            return Err("Resource archive contains a symbolic link".into());
        }
        total = total
            .checked_add(entry.size())
            .ok_or("Resource archive is too large")?;
        if total > 8 * 1024 * 1024 * 1024 {
            return Err("Expanded resource archive exceeds 8 GiB".into());
        }
        let path = destination.join(path);
        if entry.is_dir() {
            fs::create_dir_all(path)?;
        } else {
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent)?;
            }
            let mut file = fs::File::create(path)?;
            let mut buffer = [0u8; 65536];
            loop {
                if cancelled() {
                    return Err("Resource installation cancelled".into());
                }
                let count = entry.read(&mut buffer)?;
                if count == 0 {
                    break;
                }
                file.write_all(&buffer[..count])?;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::Cursor, net::TcpListener};

    fn fixture() -> Vec<u8> {
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        zip.start_file(
            "horizon-resources.json",
            zip::write::SimpleFileOptions::default(),
        )
        .unwrap();
        zip.write_all(b"{}").unwrap();
        zip.start_file(
            "assets/example.txt",
            zip::write::SimpleFileOptions::default(),
        )
        .unwrap();
        zip.write_all(b"private resource").unwrap();
        zip.finish().unwrap().into_inner()
    }

    /// The resource policy admits HTTP only on loopback port 8123, so the
    /// tests share that port; the guard serializes them.
    static RESOURCE_TEST_PORT: std::sync::Mutex<()> = std::sync::Mutex::new(());

    /// Binds the shared test port with `SO_REUSEADDR`, so a later test can
    /// rebind while an earlier connection is still in `TIME_WAIT`.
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
            rustix::net::bind(&socket, &std::net::SocketAddr::from(([127, 0, 0, 1], 8123)))
                .unwrap();
            rustix::net::listen(&socket, 16).unwrap();
            unsafe { TcpListener::from_raw_fd(socket.into_raw_fd()) }
        }
        #[cfg(not(unix))]
        {
            TcpListener::bind("127.0.0.1:8123").unwrap()
        }
    }

    fn serve(
        bytes: Vec<u8>,
    ) -> (
        Bundle,
        std::thread::JoinHandle<()>,
        std::sync::MutexGuard<'static, ()>,
    ) {
        let port = RESOURCE_TEST_PORT
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let server = bind_resource_test_port();
        let bundle = Bundle {
            version: horizon_core::VANILLA_VERSION.into(),
            url: "http://127.0.0.1:8123/resources.zip".into(),
            sha256: format!("{:x}", Sha256::digest(&bytes)),
            size: bytes.len() as u64,
        };
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = server.accept().unwrap();
            stream
                .set_read_timeout(Some(std::time::Duration::from_secs(5)))
                .unwrap();
            let mut request = [0; 4096];
            stream.read(&mut request).unwrap();
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                bytes.len()
            )
            .unwrap();
            stream.write_all(&bytes).unwrap();
            // Let the client close first: the tests reuse port 8123, and a
            // server that closes first would leave that port in TIME_WAIT.
            let mut sink = [0u8; 1024];
            while stream.read(&mut sink).is_ok_and(|count| count > 0) {}
        });
        (bundle, handle, port)
    }

    fn temporary(name: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!(
            "horizon-install-{name}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ))
    }

    #[test]
    fn download_is_verified_before_resources_become_ready() {
        let home = temporary("valid");
        let (bundle, server, _port) = serve(fixture());
        assert!(!ready(&home));
        install(&bundle, &home, |_, _| {}).unwrap();
        server.join().unwrap();
        assert!(ready(&home));
        assert_eq!(
            fs::read(
                home.join(".local/horizon-client")
                    .join(&bundle.version)
                    .join("assets/example.txt")
            )
            .unwrap(),
            b"private resource"
        );
        assert!(!home.join(".local/horizon-client/download.partial").exists());
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn a_corrupt_download_never_becomes_an_installed_version() {
        let home = temporary("corrupt");
        let (mut bundle, server, _port) = serve(fixture());
        bundle.sha256 = "0".repeat(64);
        assert!(install(&bundle, &home, |_, _| {}).is_err());
        server.join().unwrap();
        assert!(!ready(&home));
        assert!(!home.join(".local/horizon-client/download.partial").exists());
        fs::remove_dir_all(home).unwrap();
    }
    #[test]
    fn unsupported_versions_and_insecure_remote_urls_are_rejected() {
        let mut bundle = Bundle {
            version: "1.21".into(),
            url: "https://example.com/resources.zip".into(),
            sha256: "a".repeat(64),
            size: 100,
        };
        assert!(bundle.validate().is_err());
        bundle.version = horizon_core::VANILLA_VERSION.into();
        assert!(bundle.validate().is_ok());
        for url in [
            "https://downloads.example.invalid/26.3.zip",
            "http://127.0.0.1:8123/26.3.zip",
            "http://localhost:8123/26.3.zip",
            "http://[::1]:8123/26.3.zip",
        ] {
            bundle.url = url.into();
            assert!(bundle.validate().is_ok(), "{url} must be accepted");
        }
        for url in [
            "http://example.com/resources.zip",
            "http://127.0.0.1:9999/26.3.zip",
            "http://127.0.0.1/26.3.zip",
            "http://localhost:80@example.com/resources.zip",
            "https://",
            "https://user:secret@example.com/26.3.zip",
            "https://example.com/26.3.zip#fragment",
        ] {
            bundle.url = url.into();
            assert!(bundle.validate().is_err(), "{url} must be rejected");
        }
    }
}
