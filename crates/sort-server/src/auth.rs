use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use http::HeaderMap;
use rand::rngs::OsRng;
use rand::RngCore;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, VecDeque};
use std::net::IpAddr;
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub const SESSION_COOKIE_NAME: &str = "bottles_session";
pub const SESSION_TTL_SECS: i64 = 60 * 60 * 24 * 365; // 1 year
const PIN_HASH_ROUNDS: u32 = 100_000;

/// Generate a cryptographically random 256-bit URL-safe session token.
pub fn generate_token() -> String {
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

/// Generate a 16-byte random hex salt for PIN hashing.
pub fn generate_salt() -> String {
    let mut bytes = [0u8; 16];
    OsRng.fill_bytes(&mut bytes);
    hex::encode(bytes)
}

/// Generate a short random user identifier (`usr_<24 hex chars>`).
pub fn generate_user_id() -> String {
    let mut bytes = [0u8; 12];
    OsRng.fill_bytes(&mut bytes);
    format!("usr_{}", hex::encode(bytes))
}

/// Hash a session token with SHA-256 hex for storage at rest.
pub fn hash_token(token: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(token.as_bytes());
    hex::encode(hasher.finalize())
}

/// Stretch a user PIN with a per-user random salt using iterated SHA-256.
pub fn hash_pin(pin: &str, salt: &str) -> String {
    let mut buf = [0u8; 32];
    let mut hasher = Sha256::new();
    hasher.update(salt.as_bytes());
    hasher.update(b":");
    hasher.update(pin.as_bytes());
    buf.copy_from_slice(&hasher.finalize());

    for _ in 1..PIN_HASH_ROUNDS {
        let mut h = Sha256::new();
        h.update(buf);
        h.update(salt.as_bytes());
        buf.copy_from_slice(&h.finalize());
    }
    hex::encode(buf)
}

/// Constant-time byte comparison to prevent timing leaks.
pub fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// Extract the `bottles_session` cookie value from HTTP `Cookie` headers.
pub fn extract_session_cookie(headers: &HeaderMap) -> Option<String> {
    for val in headers.get_all(http::header::COOKIE) {
        let Ok(raw) = val.to_str() else { continue };
        for part in raw.split(';') {
            let trimmed = part.trim();
            if let Some(rest) = trimmed.strip_prefix(SESSION_COOKIE_NAME) {
                if let Some(eq_val) = rest.trim_start().strip_prefix('=') {
                    let token = eq_val.trim();
                    if !token.is_empty() && token.len() <= 256 {
                        return Some(token.to_string());
                    }
                }
            }
        }
    }
    None
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CookieSecureMode {
    Always,
    Never,
    Auto,
}

impl CookieSecureMode {
    pub fn from_env(raw: Option<&str>) -> Self {
        match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
            Some("true" | "1" | "always" | "yes") => Self::Always,
            Some("false" | "0" | "never" | "no") => Self::Never,
            _ => Self::Auto,
        }
    }

    pub fn should_set_secure(self, headers: &HeaderMap) -> bool {
        match self {
            Self::Always => true,
            Self::Never => false,
            Self::Auto => headers
                .get("x-forwarded-proto")
                .and_then(|v| v.to_str().ok())
                .is_some_and(|p| p.eq_ignore_ascii_case("https")),
        }
    }
}

pub fn build_session_cookie(token: &str, max_age_secs: i64, secure: bool) -> String {
    if secure {
        format!(
            "{SESSION_COOKIE_NAME}={token}; HttpOnly; SameSite=Lax; Path=/; Max-Age={max_age_secs}; Secure"
        )
    } else {
        format!(
            "{SESSION_COOKIE_NAME}={token}; HttpOnly; SameSite=Lax; Path=/; Max-Age={max_age_secs}"
        )
    }
}

pub fn build_clear_session_cookie(secure: bool) -> String {
    build_session_cookie("", 0, secure)
}

/// Sliding-window per-IP rate limiter for login/register endpoints.
pub struct RateLimiter {
    window: Duration,
    max_requests: usize,
    buckets: Mutex<HashMap<String, VecDeque<Instant>>>,
}

impl RateLimiter {
    pub fn new(window: Duration, max_requests: usize) -> Self {
        Self {
            window,
            max_requests,
            buckets: Mutex::new(HashMap::new()),
        }
    }

    pub fn check(&self, key: &str) -> bool {
        let now = Instant::now();
        let Ok(mut map) = self.buckets.lock() else {
            return true;
        };
        let queue = map.entry(key.to_string()).or_default();
        while let Some(&front) = queue.front() {
            if now.duration_since(front) > self.window {
                queue.pop_front();
            } else {
                break;
            }
        }
        if queue.len() >= self.max_requests {
            return false;
        }
        queue.push_back(now);
        true
    }
}

pub fn client_rate_key(headers: &HeaderMap, peer_ip: Option<IpAddr>) -> String {
    if let Some(xff) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
        if let Some(first) = xff.split(',').next().map(str::trim) {
            if !first.is_empty() {
                return first.to_string();
            }
        }
    }
    if let Some(real) = headers.get("x-real-ip").and_then(|v| v.to_str().ok()) {
        let trimmed = real.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    peer_ip
        .map(|ip| ip.to_string())
        .unwrap_or_else(|| "local".to_string())
}

pub fn validate_name(raw: &str) -> Result<(String, String), &'static str> {
    let display: String = raw.trim().chars().filter(|c| !c.is_control()).collect();
    let len = display.chars().count();
    if len < 2 {
        return Err("Name must be at least 2 characters");
    }
    if len > 24 {
        return Err("Name must be 24 characters or fewer");
    }
    let lower = display.to_lowercase();
    Ok((display, lower))
}

pub fn validate_pin(raw: &str) -> Result<String, &'static str> {
    let trimmed = raw.trim();
    let len = trimmed.chars().count();
    if len < 4 {
        return Err("PIN must be at least 4 characters");
    }
    if len > 32 {
        return Err("PIN must be 32 characters or fewer");
    }
    Ok(trimmed.to_string())
}
