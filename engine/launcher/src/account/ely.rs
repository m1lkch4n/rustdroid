//! Ely.by's documented Yggdrasil API. Passwords are used for one request only;
//! the existing SecretStore holds the access token and launcher client token.
//! https://docs.ely.by/en/minecraft-auth.html
use super::*;

const AUTH: &str = "https://authserver.ely.by";
const SKINS: &str = "https://skinsystem.ely.by";
/// Fallback access-token lifetime when the token is not a JWT with an `exp` claim.
/// Must exceed `RENEW_BEFORE` (3600s) so a fresh sign-in or refresh is `State::Ready`.
const DEFAULT_TOKEN_TTL: u64 = 86_400;
const MAX_TOKEN_TTL: u64 = 30 * 86_400;

pub(super) const REFUSED: &str =
    "Ely.by sign-in was refused. Check your credentials or sign in again.";

fn is_two_factor_error(value: &Value) -> bool {
    value["errorMessage"].as_str().is_some_and(|message| {
        let lower = message.to_ascii_lowercase();
        lower.contains("two factor") || lower.contains("two-factor") || lower.contains("2fa")
    })
}

fn exchange(endpoint: &str, body: Value, otp_supplied: bool) -> Result<Value, String> {
    // `super::send` already retries transient network errors, 429, and 5xx up to 3 attempts.
    match send(request_to("POST", endpoint), Some(Body::Json(body)), "Ely.by") {
        Ok((200, value)) => Ok(value),
        Ok((401 | 403, value)) if is_two_factor_error(&value) => {
            if otp_supplied {
                Err(
                    "Your Ely.by two-factor code was rejected or expired. Enter a fresh six-digit code and try again."
                        .into(),
                )
            } else {
                Err("Enter your Ely.by two-factor code and try again.".into())
            }
        }
        Ok((400 | 401 | 403, _)) => Err(REFUSED.into()),
        Ok((429, _)) => Err("Ely.by is receiving too many requests. Try again later.".into()),
        Ok((500..=599, _)) => {
            Err("Ely.by is temporarily unavailable. Try again later.".into())
        }
        Ok(_) => Err("Ely.by is unavailable. Try again later.".into()),
        Err(err) => Err(err),
    }
}

fn decode_base64url(input: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity((input.len() * 3) / 4);
    let mut buf: u32 = 0;
    let mut bits: u32 = 0;
    for byte in input.bytes() {
        let val = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'-' | b'+' => 62,
            b'_' | b'/' => 63,
            b'=' => continue,
            _ => return None,
        };
        buf = (buf << 6) | u32::from(val);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xff) as u8);
        }
    }
    Some(out)
}

fn token_expiry(token: &str, issued_at: u64) -> u64 {
    let fallback = issued_at.saturating_add(DEFAULT_TOKEN_TTL);
    let mut parts = token.split('.');
    let (Some(_header), Some(payload), Some(_sig), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return fallback;
    };
    let Some(bytes) = decode_base64url(payload) else {
        return fallback;
    };
    let Ok(claims) = serde_json::from_slice::<Value>(&bytes) else {
        return fallback;
    };
    let Some(exp) = claims.get("exp").and_then(Value::as_u64) else {
        return fallback;
    };
    if exp <= issued_at {
        return fallback;
    }
    exp.min(issued_at.saturating_add(MAX_TOKEN_TTL))
}

fn sanitize_texture_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let rest = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))?;
    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    if authority.is_empty()
        || authority.contains('@')
        || authority.contains(':')
        || rest.bytes().any(|b| b.is_ascii_control() || b.is_ascii_whitespace())
    {
        return None;
    }
    let allowed = authority.eq_ignore_ascii_case("textures.minecraft.net")
        || authority.eq_ignore_ascii_case("ely.by")
        || authority.eq_ignore_ascii_case("skinsystem.ely.by");
    if !allowed || rest.as_bytes().get(authority_end) != Some(&b'/') || rest.len() <= authority_end + 1 {
        return None;
    }
    Some(format!("https://{rest}"))
}

fn decode(value: &Value, client: &str) -> Result<(Account, Secrets), String> {
    let profile = &value["selectedProfile"];
    let uuid = str_field(profile, "id")
        .unwrap_or_default()
        .replace('-', "")
        .to_lowercase();
    let name = str_field(profile, "name").unwrap_or_default();
    if uuid.len() != 32
        || !uuid.bytes().all(|b| b.is_ascii_hexdigit())
        || !(1..=16).contains(&name.len())
        || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return Err("Ely.by returned an invalid Minecraft profile.".into());
    }
    let token = str_field(value, "accessToken")
        .filter(|t| !t.is_empty())
        .ok_or("Ely.by returned no game session.")?;
    if value
        .get("clientToken")
        .and_then(Value::as_str)
        .is_some_and(|t| t != client)
    {
        return Err("Ely.by returned a different launcher identity.".into());
    }
    let expires_at = token_expiry(&token, now());
    Ok((
        Account {
            provider: Provider::Ely,
            uuid,
            name,
            skin: None,
            cape: None,
        },
        Secrets {
            provider: Provider::Ely,
            refresh_token: client.into(),
            sign_in_required: false,
            minecraft_token: token,
            minecraft_expires_at: expires_at,
            xuid: None,
            owns: false,
        },
    ))
}

/// Direct login supports Ely.by's documented password:OTP convention. Neither
/// password nor OTP is persisted, included in errors, or passed to the game.
pub fn authenticate(
    username: &str,
    password: &str,
    otp: &str,
) -> Result<(Account, Secrets), String> {
    let (mut account, secrets) = authenticate_with(AUTH, username, password, otp)?;
    update_textures(&mut account);
    Ok((account, secrets))
}
fn authenticate_with(
    base: &str,
    username: &str,
    password: &str,
    otp: &str,
) -> Result<(Account, Secrets), String> {
    if username.trim().is_empty() || password.is_empty() {
        return Err("Enter your Ely.by username and password.".into());
    }
    let normalized_otp: String = otp
        .chars()
        .filter(|c| !c.is_ascii_whitespace() && *c != '-')
        .collect();
    if !normalized_otp.is_empty()
        && (normalized_otp.len() != 6 || !normalized_otp.bytes().all(|b| b.is_ascii_digit()))
    {
        return Err("The two-factor code must contain six digits.".into());
    }
    let mut random = [0u8; 16];
    getrandom::fill(&mut random).map_err(|_| "Could not create a launcher identity.")?;
    let client: String = random.iter().map(|b| format!("{b:02x}")).collect();
    let password = if normalized_otp.is_empty() {
        password.to_owned()
    } else {
        format!("{password}:{normalized_otp}")
    };
    let value = exchange(
        &format!("{base}/auth/authenticate"),
        json!({
            "username": username.trim(),
            "password": password,
            "clientToken": client,
            "requestUser": true,
        }),
        !normalized_otp.is_empty(),
    )?;
    decode(&value, &client)
}

pub(super) fn refresh(account: &Account, secrets: &Secrets) -> Result<(Account, Secrets), String> {
    let (mut account, secrets) = refresh_with(AUTH, account, secrets)?;
    update_textures(&mut account);
    Ok((account, secrets))
}
fn refresh_with(
    base: &str,
    account: &Account,
    secrets: &Secrets,
) -> Result<(Account, Secrets), String> {
    if account.provider != Provider::Ely || secrets.provider != Provider::Ely {
        return Err("Account and session providers do not match.".into());
    }
    if secrets.minecraft_token.is_empty() || secrets.refresh_token.is_empty() {
        return Err(REFUSED.into());
    }
    let value = exchange(
        &format!("{base}/auth/refresh"),
        json!({
            "accessToken": secrets.minecraft_token,
            "clientToken": secrets.refresh_token,
            "selectedProfile": {"id": account.uuid, "name": account.name},
        }),
        false,
    )?;
    let (mut renewed, secrets) = decode(&value, &secrets.refresh_token)?;
    if renewed.uuid != account.uuid {
        return Err("Ely.by returned another profile. Sign in again.".into());
    }
    if renewed.name == account.name {
        renewed.skin = account.skin.clone();
        renewed.cape = account.cape.clone();
    }
    Ok((renewed, secrets))
}

fn update_textures(account: &mut Account) {
    update_textures_with(SKINS, account);
}
fn update_textures_with(base: &str, account: &mut Account) {
    let url = format!("{base}/textures/{}", account.name);
    match send(request_to("GET", &url), None, "Ely.by skins") {
        Ok((200, value)) => {
            account.skin = str_field(&value["SKIN"], "url")
                .and_then(|url| sanitize_texture_url(&url))
                .map(|url| {
                    let model = if value["SKIN"]["metadata"]["model"] == "slim" {
                        "slim"
                    } else {
                        "classic"
                    };
                    (url, model.into())
                });
            account.cape = str_field(&value["CAPE"], "url")
                .and_then(|url| sanitize_texture_url(&url));
        }
        Ok((204, _)) => {
            account.skin = None;
            account.cape = None;
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn serve_responses(
        responses: Vec<(u16, String)>,
    ) -> (String, std::thread::JoinHandle<()>) {
        use std::io::{BufRead, BufReader, Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let handle = std::thread::spawn(move || {
            for (status, body) in responses {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                let mut length = 0;
                loop {
                    let mut header = String::new();
                    reader.read_line(&mut header).unwrap();
                    if header == "\r\n" {
                        break;
                    }
                    if let Some((name, value)) = header.split_once(':') {
                        if name.eq_ignore_ascii_case("content-length") {
                            length = value.trim().parse::<usize>().unwrap();
                        }
                    }
                }
                if length > 0 {
                    let mut bytes = vec![0; length];
                    reader.read_exact(&mut bytes).unwrap();
                }
                write!(
                    stream,
                    "HTTP/1.1 {status} Result\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                )
                .unwrap();
            }
        });
        (base, handle)
    }

    fn base64url_encode(input: &[u8]) -> String {
        const TABLE: &[u8; 64] =
            b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
        let mut out = String::new();
        for chunk in input.chunks(3) {
            let b0 = chunk[0];
            let b1 = *chunk.get(1).unwrap_or(&0);
            let b2 = *chunk.get(2).unwrap_or(&0);
            let n = (u32::from(b0) << 16) | (u32::from(b1) << 8) | u32::from(b2);
            out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
            out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
            if chunk.len() > 1 {
                out.push(TABLE[((n >> 6) & 0x3f) as usize] as char);
            }
            if chunk.len() > 2 {
                out.push(TABLE[(n & 0x3f) as usize] as char);
            }
        }
        out
    }

    fn make_jwt_with_exp(exp: u64) -> String {
        let header = base64url_encode(br#"{"alg":"HS256","typ":"JWT"}"#);
        let payload = base64url_encode(format!(r#"{{"exp":{exp}}}"#).as_bytes());
        format!("{header}.{payload}.sig")
    }

    #[test]
    fn authenticate_two_factor_and_refresh_use_only_the_ely_protocol() {
        use std::io::{BufRead, BufReader, Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            for index in 0..4 {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                assert!(line.starts_with(if index < 2 {
                    "POST /auth/authenticate "
                } else {
                    "POST /auth/refresh "
                }));
                let mut length = 0;
                loop {
                    let mut header = String::new();
                    reader.read_line(&mut header).unwrap();
                    if header == "\r\n" {
                        break;
                    }
                    assert!(!header.to_ascii_lowercase().starts_with("authorization:"));
                    if let Some((name, value)) = header.split_once(':') {
                        if name.eq_ignore_ascii_case("content-length") {
                            length = value.trim().parse::<usize>().unwrap();
                        }
                    }
                }
                let mut bytes = vec![0; length];
                reader.read_exact(&mut bytes).unwrap();
                let request: Value = serde_json::from_slice(&bytes).unwrap();
                let (status, value) = if index == 0 {
                    assert_eq!(request["password"], "secret");
                    (
                        401,
                        json!({"errorMessage":"Account protected with two factor auth."}),
                    )
                } else if index == 3 {
                    (
                        401,
                        json!({"errorMessage":"Token expired. private-server-text"}),
                    )
                } else {
                    if index == 1 {
                        assert_eq!(request["password"], "secret:123456");
                        assert_eq!(request["username"], "Player");
                    } else {
                        assert_eq!(request["accessToken"], "access-1");
                        assert!(request.get("password").is_none());
                    }
                    (
                        200,
                        json!({"clientToken":request["clientToken"],"accessToken":format!("access-{index}"),"selectedProfile":{"id":"0123456789abcdef0123456789abcdef","name":"Player"}}),
                    )
                };
                let body = value.to_string();
                write!(stream,"HTTP/1.1 {status} Result\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).unwrap();
            }
        });
        assert!(authenticate_with(&base, "Player", "secret", "")
            .unwrap_err()
            .contains("two-factor"));
        let (account, secrets) = authenticate_with(&base, "Player", "secret", "123456").unwrap();
        let (_, renewed) = refresh_with(&base, &account, &secrets).unwrap();
        assert_eq!(renewed.game_token(), "access-2");
        assert_eq!(
            refresh_with(&base, &account, &renewed).unwrap_err(),
            REFUSED
        );
        server.join().unwrap();
    }

    #[test]
    fn provider_identity_is_distinct_and_secrets_are_redacted() {
        let value = json!({"accessToken":"private-access", "clientToken":"private-client",
            "selectedProfile":{"id":"0123456789abcdef0123456789abcdef", "name":"Player"}});
        let (ely, secrets) = decode(&value, "private-client").unwrap();
        let mut microsoft = ely.clone();
        microsoft.provider = Provider::Microsoft;
        assert_ne!(ely.key(), microsoft.key());
        assert!(!secrets.owns);
        assert!(!format!("{secrets:?}").contains("private"));
        assert!(!serde_json::to_string(&ely).unwrap().contains("private"));
        assert!(decode(&value, "another-client").is_err());
        assert!(decode(
            &json!({"accessToken":"x","selectedProfile":{"id":"../bad","name":"Player"}}),
            "c"
        )
        .is_err());
    }

    #[test]
    fn both_providers_keep_distinct_credentials_and_ely_never_grants_ownership() {
        let value = json!({"accessToken":"ely-token","clientToken":"client",
            "selectedProfile":{"id":"0123456789abcdef0123456789abcdef","name":"Player"}});
        let (ely, ely_secrets) = decode(&value, "client").unwrap();
        let mut microsoft = ely.clone();
        microsoft.provider = Provider::Microsoft;
        let microsoft_secrets = Secrets {
            provider: Provider::Microsoft,
            refresh_token: "ms-refresh".into(),
            minecraft_token: "ms-token".into(),
            minecraft_expires_at: now() + 7200,
            sign_in_required: false,
            xuid: None,
            owns: true,
        };
        let store = MemoryStore::default();
        assert!(fresh(
            &Endpoints::live(),
            "unused",
            &microsoft,
            ely_secrets.clone()
        )
        .is_err());
        assert!(fresh(
            &Endpoints::live(),
            "unused",
            &ely,
            microsoft_secrets.clone()
        )
        .is_err());
        let mut accounts = Accounts::default();
        accounts.add(&store, ely.clone(), &ely_secrets).unwrap();
        assert_eq!(accounts.selected(), Some(&ely));
        assert!(!accounts.has_owner(&store));
        // Freshly authenticated Ely.by session is Ready (not permanently NeedsRefresh).
        assert_eq!(
            session::status(&store, &ely.key()).state,
            session::State::Ready
        );
        // `fresh()` reuses the still-valid Ely.by token without making a network request.
        let (reused_acc, reused_sec) =
            fresh(&Endpoints::live(), "unused", &ely, ely_secrets.clone()).unwrap();
        assert_eq!(reused_acc.key(), ely.key());
        assert_eq!(reused_sec.game_token(), "ely-token");

        accounts
            .add(&store, microsoft.clone(), &microsoft_secrets)
            .unwrap();
        assert_eq!(accounts.accounts.len(), 2);
        assert_eq!(
            accounts.find(&microsoft.key()).unwrap().provider,
            Provider::Microsoft
        );
        assert_eq!(accounts.find(&ely.key()).unwrap().provider, Provider::Ely);
        assert!(accounts.has_owner(&store));
        assert!(store
            .get(&ely.key())
            .unwrap()
            .unwrap()
            .contains("ely-token"));
        assert!(store
            .get(&microsoft.key())
            .unwrap()
            .unwrap()
            .contains("ms-token"));
        accounts.remove(&store, &ely.key()).unwrap();
        assert_eq!(accounts.selected(), Some(&microsoft));
        assert!(store.get(&ely.key()).unwrap().is_none());
        assert!(store.get(&microsoft.key()).unwrap().is_some());
    }

    #[test]
    fn otp_validation_normalization_and_rejected_two_factor_error() {
        // Missing credentials are caught locally without network calls.
        assert!(authenticate_with("http://127.0.0.1:1", "   ", "secret", "")
            .unwrap_err()
            .contains("username and password"));
        assert!(authenticate_with("http://127.0.0.1:1", "Player", "", "")
            .unwrap_err()
            .contains("username and password"));
        // Invalid OTP formats are rejected locally.
        assert!(authenticate_with("http://127.0.0.1:1", "Player", "secret", "12345")
            .unwrap_err()
            .contains("six digits"));
        assert!(authenticate_with("http://127.0.0.1:1", "Player", "secret", "12a456")
            .unwrap_err()
            .contains("six digits"));

        // Spaced/hyphenated OTP is normalized and rejected 2FA returns a clear OTP-specific error.
        let (base, server) = serve_responses(vec![(
            401,
            json!({"errorMessage": "Account protected with two factor auth."}).to_string(),
        )]);
        let err = authenticate_with(&base, "Player", "secret", " 123-456 ").unwrap_err();
        assert!(err.contains("rejected or expired"));
        assert!(!err.contains("secret"));
        assert!(!err.contains("123456"));
        server.join().unwrap();
    }

    #[test]
    fn jwt_expiry_drives_ready_needs_refresh_and_sign_in_required_states() {
        let store = MemoryStore::default();
        let soon_jwt = make_jwt_with_exp(now() + 600);
        let far_jwt = make_jwt_with_exp(now() + 7200);

        let (ely, soon_secrets) = decode(
            &json!({
                "accessToken": soon_jwt,
                "clientToken": "client-1",
                "selectedProfile": {"id": "abcdef0123456789abcdef0123456789", "name": "Steve"}
            }),
            "client-1",
        )
        .unwrap();
        let mut accounts = Accounts::default();
        accounts.add(&store, ely.clone(), &soon_secrets).unwrap();
        assert_eq!(
            session::status(&store, &ely.key()).state,
            session::State::NeedsRefresh
        );

        let (_, far_secrets) = decode(
            &json!({
                "accessToken": far_jwt,
                "clientToken": "client-1",
                "selectedProfile": {"id": "abcdef0123456789abcdef0123456789", "name": "Steve"}
            }),
            "client-1",
        )
        .unwrap();
        accounts.add(&store, ely.clone(), &far_secrets).unwrap();
        assert_eq!(
            session::status(&store, &ely.key()).state,
            session::State::Ready
        );

        let mut revoked = far_secrets;
        revoked.sign_in_required = true;
        accounts.add(&store, ely.clone(), &revoked).unwrap();
        assert_eq!(
            session::status(&store, &ely.key()).state,
            session::State::SignInRequired
        );
        assert!(fresh(&Endpoints::live(), "unused", &ely, revoked).is_err());
    }

    #[test]
    fn error_states_cover_rate_limit_outage_network_and_refresh_guards() {
        // 429 rate-limited (note: send() retries 429 up to 3 times if Retry-After <= 30,
        // so return Retry-After: 60 to verify immediate 429 handling without sleeping).
        {
            use std::io::{BufRead, BufReader, Read, Write};
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let base = format!("http://{}", listener.local_addr().unwrap());
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                let mut len = 0;
                loop {
                    let mut h = String::new();
                    reader.read_line(&mut h).unwrap();
                    if h == "\r\n" {
                        break;
                    }
                    if let Some((k, v)) = h.split_once(':') {
                        if k.eq_ignore_ascii_case("content-length") {
                            len = v.trim().parse().unwrap();
                        }
                    }
                }
                let mut buf = vec![0; len];
                reader.read_exact(&mut buf).unwrap();
                write!(
                    stream,
                    "HTTP/1.1 429 Too Many Requests\r\nRetry-After: 60\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}"
                )
                .unwrap();
            });
            let err = authenticate_with(&base, "Player", "secret", "").unwrap_err();
            assert!(err.contains("too many requests"));
            server.join().unwrap();
        }

        // Unreachable local port surfaces a clean network error without leaking credentials.
        let unused = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let closed_base = format!("http://{}", unused.local_addr().unwrap());
        drop(unused);
        let net_err = authenticate_with(&closed_base, "Player", "topsecret", "").unwrap_err();
        assert!(net_err.contains("Could not reach Ely.by"));
        assert!(!net_err.contains("topsecret"));

        // Refresh guards: empty credentials refuse immediately without hitting network;
        // mismatched profile UUID from server is rejected.
        let (account, mut secrets) = decode(
            &json!({
                "accessToken": "tok-1",
                "clientToken": "cli-1",
                "selectedProfile": {"id": "0123456789abcdef0123456789abcdef", "name": "Player"}
            }),
            "cli-1",
        )
        .unwrap();
        secrets.minecraft_token.clear();
        assert_eq!(
            refresh_with("http://127.0.0.1:1", &account, &secrets).unwrap_err(),
            REFUSED
        );

        let (_, valid_secrets) = decode(
            &json!({
                "accessToken": "tok-1",
                "clientToken": "cli-1",
                "selectedProfile": {"id": "0123456789abcdef0123456789abcdef", "name": "Player"}
            }),
            "cli-1",
        )
        .unwrap();
        let (base, server) = serve_responses(vec![(
            200,
            json!({
                "accessToken": "tok-2",
                "clientToken": "cli-1",
                "selectedProfile": {"id": "ffffffffffffffffffffffffffffffff", "name": "Other"}
            })
            .to_string(),
        )]);
        let err = refresh_with(&base, &account, &valid_secrets).unwrap_err();
        assert!(err.contains("another profile"));
        server.join().unwrap();
    }

    #[test]
    fn textures_resolution_sanitizes_urls_and_preserves_cache_on_outage() {
        assert_eq!(
            sanitize_texture_url("http://ely.by/storage/skins/a.png").as_deref(),
            Some("https://ely.by/storage/skins/a.png")
        );
        assert_eq!(
            sanitize_texture_url("https://skinsystem.ely.by/textures/a.png").as_deref(),
            Some("https://skinsystem.ely.by/textures/a.png")
        );
        assert!(sanitize_texture_url("https://evil.example/skin.png").is_none());
        assert!(sanitize_texture_url("https://user@ely.by/skin.png").is_none());
        assert!(sanitize_texture_url("https://ely.by:8443/skin.png").is_none());

        let (mut account, secrets) = decode(
            &json!({
                "accessToken": "tok-1",
                "clientToken": "cli-1",
                "selectedProfile": {"id": "0123456789abcdef0123456789abcdef", "name": "Alex"}
            }),
            "cli-1",
        )
        .unwrap();

        let (base, server) = serve_responses(vec![
            (
                200,
                json!({
                    "SKIN": {"url": "http://ely.by/storage/skins/alex.png", "metadata": {"model": "slim"}},
                    "CAPE": {"url": "http://skinsystem.ely.by/capes/alex.png"}
                })
                .to_string(),
            ),
            (204, String::new()),
        ]);
        update_textures_with(&base, &mut account);
        assert_eq!(
            account.skin,
            Some(("https://ely.by/storage/skins/alex.png".into(), "slim".into()))
        );
        assert_eq!(
            account.cape,
            Some("https://skinsystem.ely.by/capes/alex.png".into())
        );

        // Refresh preserves cached skin/cape when username is unchanged (before texture fetch).
        let (refresh_base, refresh_server) = serve_responses(vec![(
            200,
            json!({
                "accessToken": "tok-2",
                "clientToken": "cli-1",
                "selectedProfile": {"id": "0123456789abcdef0123456789abcdef", "name": "Alex"}
            })
            .to_string(),
        )]);
        let (mut refreshed, _) = refresh_with(&refresh_base, &account, &secrets).unwrap();
        assert_eq!(refreshed.skin, account.skin);
        assert_eq!(refreshed.cape, account.cape);
        refresh_server.join().unwrap();

        // 204 No Content clears textures.
        update_textures_with(&base, &mut refreshed);
        assert_eq!(refreshed.skin, None);
        assert_eq!(refreshed.cape, None);
        server.join().unwrap();
    }

    #[test]
    fn multi_account_switching_offline_mode_and_session_file_handoff() {
        let store = MemoryStore::default();
        let (ely_a, sec_a) = decode(
            &json!({
                "accessToken": "ely-tok-a",
                "clientToken": "cli-a",
                "selectedProfile": {"id": "11111111111111111111111111111111", "name": "ElyOne"}
            }),
            "cli-a",
        )
        .unwrap();
        let (ely_b, sec_b) = decode(
            &json!({
                "accessToken": "ely-tok-b",
                "clientToken": "cli-b",
                "selectedProfile": {"id": "22222222222222222222222222222222", "name": "ElyTwo"}
            }),
            "cli-b",
        )
        .unwrap();

        let mut accounts = Accounts::default();
        accounts.add(&store, ely_a.clone(), &sec_a).unwrap();
        accounts.add(&store, ely_b.clone(), &sec_b).unwrap();
        assert_eq!(accounts.selected(), Some(&ely_b));

        // Switch between two Ely.by accounts and an offline name.
        accounts
            .play_as_with(&store, Player::Microsoft(ely_a.key()), true)
            .unwrap();
        assert_eq!(accounts.selected(), Some(&ely_a));
        accounts
            .play_as_with(&store, Player::Offline("LocalPlayer".into()), true)
            .unwrap();
        assert_eq!(accounts.selected(), None);
        assert_eq!(accounts.name_arg(), Some("LocalPlayer"));
        accounts
            .play_as_with(&store, Player::Microsoft(ely_b.key()), true)
            .unwrap();
        assert_eq!(accounts.selected(), Some(&ely_b));

        // Logout removes only the target Ely.by account and its secret.
        accounts.remove(&store, &ely_b.key()).unwrap();
        assert!(store.get(&ely_b.key()).unwrap().is_none());
        assert!(store.get(&ely_a.key()).unwrap().is_some());
        assert_eq!(accounts.accounts.len(), 1);

        // Session file writes `"user_type": "ely"` and rejects provider mismatch.
        let dir = std::env::temp_dir().join(format!("horizon-ely-session-{}", now()));
        let path = write_session_file(&dir, &ely_a, &sec_a).unwrap();
        let body: Value =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(body["user_type"], "ely");
        assert_eq!(body["name"], "ElyOne");
        assert_eq!(body["uuid"], "11111111111111111111111111111111");
        assert_eq!(body["access_token"], "ely-tok-a");
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_dir(&dir);

        let mut ms_acc = ely_a.clone();
        ms_acc.provider = Provider::Microsoft;
        assert!(write_session_file(&dir, &ms_acc, &sec_a).is_err());
    }
}
