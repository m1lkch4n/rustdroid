//! SRV through Android's system resolver, including VPN, IPv6/NAT64, and Private DNS.
//! Resolve API-29 symbols dynamically so API-28 devices can still load the game.
use std::ffi::{CString, c_char, c_int, c_void};

const RTLD_NOW: c_int = 2;
/// `NETWORK_UNSPECIFIED`: selects the calling app's current default network,
/// following active VPNs, IPv6/DNS64, and Private DNS (DoT/DoH).
const NETWORK_UNSPECIFIED: u64 = 0;
const NS_C_IN: c_int = 1;
const NS_T_SRV: c_int = 33;
const POLLIN: i16 = 0x0001;
const POLLNVAL: i16 = 0x0020;
const DNS_HEADER_LEN: usize = 12;
const MAX_DNS_MESSAGE_LEN: usize = 65535;
const QUERY_TIMEOUT_MS: u64 = 5000;

#[repr(C)]
struct PollFd {
    fd: c_int,
    events: i16,
    revents: i16,
}

#[link(name = "dl")]
unsafe extern "C" {
    fn dlopen(name: *const c_char, flags: c_int) -> *mut c_void;
    fn dlclose(handle: *mut c_void) -> c_int;
    fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
    fn poll(fds: *mut PollFd, count: usize, timeout: c_int) -> c_int;
}

struct Library(*mut c_void);
impl Drop for Library {
    fn drop(&mut self) {
        // This guard outlives all calls through symbols from the library.
        unsafe {
            dlclose(self.0);
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PollDecision {
    Ready,
    Retry,
    Abort,
}

/// Validates an SRV query name before passing it across FFI to `android_res_nquery`.
fn validate_srv_qname(name: &str) -> Option<&str> {
    if name.is_empty() || name.bytes().any(|b| b == 0) {
        return None;
    }
    let trimmed = name.strip_suffix('.').unwrap_or(name);
    if trimmed.is_empty() || trimmed.len() > 253 {
        return None;
    }
    for label in trimmed.split('.') {
        if label.is_empty() || label.len() > 63 {
            return None;
        }
    }
    Some(name)
}

/// Classifies a single `poll(2)` return value for `android_res_nquery`'s descriptor.
fn classify_poll_result(rc: c_int, revents: i16, interrupted: bool) -> PollDecision {
    if rc > 0 {
        if (revents & POLLIN) != 0 && (revents & POLLNVAL) == 0 {
            PollDecision::Ready
        } else {
            PollDecision::Abort
        }
    } else if rc == 0 {
        PollDecision::Abort
    } else if interrupted {
        PollDecision::Retry
    } else {
        PollDecision::Abort
    }
}

/// Validates `android_res_nresult`'s rcode, length, and DNS header flags before
/// handing the raw DNS message to `horizon-protocol`'s SRV parser.
fn validate_dns_response(rcode: c_int, len: c_int, buf: &[u8]) -> Option<Vec<u8>> {
    if rcode != 0 || len < DNS_HEADER_LEN as c_int {
        return None;
    }
    let len = len as usize;
    if len > buf.len() {
        return None;
    }
    let flags_hi = buf[2];
    let flags_lo = buf[3];
    let is_response = (flags_hi & 0x80) != 0;
    let is_truncated = (flags_hi & 0x02) != 0;
    let header_rcode = flags_lo & 0x0F;
    if !is_response || is_truncated || header_rcode != 0 {
        return None;
    }
    Some(buf[..len].to_vec())
}

/// Complete DNS message, parsed and checked by horizon-protocol's SRV decoder.
pub fn query_srv(name: &str) -> Option<Vec<u8>> {
    type Query = unsafe extern "C" fn(u64, *const c_char, c_int, c_int, u32) -> c_int;
    type Result = unsafe extern "C" fn(c_int, *mut c_int, *mut u8, usize) -> c_int;
    type Cancel = unsafe extern "C" fn(c_int);
    let name = CString::new(validate_srv_qname(name)?).ok()?;
    // Opening the public NDK library works on both 32-bit and 64-bit Bionic
    // (their RTLD_DEFAULT constants differ), without an API-29 load dependency.
    // Every signature matches android/multinetwork.h in the NDK.
    unsafe {
        let handle = dlopen(c"libandroid.so".as_ptr(), RTLD_NOW);
        if handle.is_null() {
            return None;
        }
        let _library = Library(handle);
        let query = dlsym(handle, c"android_res_nquery".as_ptr());
        let result = dlsym(handle, c"android_res_nresult".as_ptr());
        let cancel = dlsym(handle, c"android_res_cancel".as_ptr());
        if query.is_null() || result.is_null() || cancel.is_null() {
            return None;
        }
        let query: Query = std::mem::transmute(query);
        let result: Result = std::mem::transmute(result);
        let cancel: Cancel = std::mem::transmute(cancel);
        let fd = query(NETWORK_UNSPECIFIED, name.as_ptr(), NS_C_IN, NS_T_SRV, 0);
        if fd < 0 {
            return None;
        }
        let deadline =
            std::time::Instant::now() + std::time::Duration::from_millis(QUERY_TIMEOUT_MS);
        let mut ready = PollFd {
            fd,
            events: POLLIN,
            revents: 0,
        };
        let poll_ok = loop {
            let remaining = deadline
                .saturating_duration_since(std::time::Instant::now())
                .as_millis()
                .min(QUERY_TIMEOUT_MS as u128) as c_int;
            if remaining <= 0 {
                break false;
            }
            ready.revents = 0;
            let rc = poll(&mut ready, 1, remaining);
            let interrupted = rc < 0
                && std::io::Error::last_os_error().kind() == std::io::ErrorKind::Interrupted;
            match classify_poll_result(rc, ready.revents, interrupted) {
                PollDecision::Ready => break true,
                PollDecision::Retry => continue,
                PollDecision::Abort => break false,
            }
        };
        if !poll_ok {
            // Both cancel and result consume/close the descriptor; exactly one
            // must run, including timeout and interrupted-poll paths.
            cancel(fd);
            return None;
        }
        let mut response = vec![0u8; MAX_DNS_MESSAGE_LEN];
        let mut rcode = -1;
        let len = result(fd, &mut rcode, response.as_mut_ptr(), response.len());
        validate_dns_response(rcode, len, &response)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_dns_response(flags_hi: u8, flags_lo: u8) -> Vec<u8> {
        let mut msg = vec![0u8; 20];
        msg[0] = 0x12;
        msg[1] = 0x34;
        msg[2] = flags_hi;
        msg[3] = flags_lo;
        msg[5] = 1; // QDCOUNT = 1
        msg
    }

    #[test]
    fn srv_qname_validation_accepts_fqdn_and_rejects_malformed() {
        assert_eq!(
            validate_srv_qname("_minecraft._tcp.play.example.org."),
            Some("_minecraft._tcp.play.example.org.")
        );
        assert_eq!(
            validate_srv_qname("_minecraft._tcp.play.example.org"),
            Some("_minecraft._tcp.play.example.org")
        );
        assert_eq!(validate_srv_qname(""), None);
        assert_eq!(validate_srv_qname("."), None);
        assert_eq!(validate_srv_qname("_minecraft..example.org"), None);
        assert_eq!(validate_srv_qname("_minecraft._tcp.\0bad.org"), None);
        let overlong_label = format!("{}.example.org", "a".repeat(64));
        assert_eq!(validate_srv_qname(&overlong_label), None);
        let overlong_name = format!(
            "{}.{}.{}.{}.org",
            "a".repeat(63),
            "b".repeat(63),
            "c".repeat(63),
            "d".repeat(63)
        );
        assert_eq!(validate_srv_qname(&overlong_name), None);
    }

    #[test]
    fn poll_classification_handles_eintr_timeout_and_revents() {
        const POLLERR: i16 = 0x0008;
        const POLLHUP: i16 = 0x0010;

        assert_eq!(classify_poll_result(1, POLLIN, false), PollDecision::Ready);
        assert_eq!(
            classify_poll_result(1, POLLIN | POLLHUP, false),
            PollDecision::Ready
        );
        assert_eq!(classify_poll_result(1, POLLERR, false), PollDecision::Abort);
        assert_eq!(classify_poll_result(1, POLLHUP, false), PollDecision::Abort);
        assert_eq!(
            classify_poll_result(1, POLLIN | POLLNVAL, false),
            PollDecision::Abort
        );
        assert_eq!(classify_poll_result(0, 0, false), PollDecision::Abort);
        assert_eq!(classify_poll_result(-1, 0, true), PollDecision::Retry);
        assert_eq!(classify_poll_result(-1, 0, false), PollDecision::Abort);
    }

    #[test]
    fn dns_response_validation_handles_rcode_errno_and_header_flags() {
        let valid = sample_dns_response(0x81, 0x80); // QR=1, RD=1, RA=1, RCODE=0
        let out = validate_dns_response(0, valid.len() as c_int, &valid).unwrap();
        assert_eq!(out, valid);

        // Non-zero rcode from android_res_nresult (NXDOMAIN=3, SERVFAIL=2, error=-1)
        assert_eq!(validate_dns_response(3, valid.len() as c_int, &valid), None);
        assert_eq!(validate_dns_response(2, valid.len() as c_int, &valid), None);
        assert_eq!(validate_dns_response(-1, valid.len() as c_int, &valid), None);

        // Negative errno or truncated/oversized length
        assert_eq!(validate_dns_response(0, -110, &valid), None);
        assert_eq!(validate_dns_response(0, 11, &valid), None);
        assert_eq!(
            validate_dns_response(0, (valid.len() + 1) as c_int, &valid),
            None
        );

        // Header QR=0 (not a response), TC=1 (truncated), or header RCODE != 0
        let query_pkt = sample_dns_response(0x01, 0x00);
        assert_eq!(
            validate_dns_response(0, query_pkt.len() as c_int, &query_pkt),
            None
        );
        let truncated_pkt = sample_dns_response(0x83, 0x80);
        assert_eq!(
            validate_dns_response(0, truncated_pkt.len() as c_int, &truncated_pkt),
            None
        );
        let header_nxdomain = sample_dns_response(0x81, 0x83);
        assert_eq!(
            validate_dns_response(0, header_nxdomain.len() as c_int, &header_nxdomain),
            None
        );
    }
}
