pub mod auth;
pub mod routes;

use auth::{CookieSecureMode, RateLimiter};
use axum::{
    body::Body,
    extract::{DefaultBodyLimit, Path, Request, State},
    http::{header, HeaderValue, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{any, get, post},
    Json, Router,
};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    path::{Component, Path as StdPath, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use tower_http::{
    cors::{Any, CorsLayer},
    services::{ServeDir, ServeFile},
    set_header::SetResponseHeaderLayer,
    trace::TraceLayer,
};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SolvedEntry {
    pub best_moves: u64,
    pub solved_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub best_time_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LevelAttemptStats {
    #[serde(default)]
    pub fails: u64,
    #[serde(default)]
    pub restarts: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SlotProgress {
    pub unlocked: bool,
    #[serde(default)]
    pub completed_count: u64,
    #[serde(default)]
    pub variation_index: usize,
    #[serde(default)]
    pub completed_variations: Vec<usize>,
}

fn default_settings() -> Value {
    json!({})
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProfilePayload {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub solved: BTreeMap<String, SolvedEntry>,
    #[serde(default = "default_settings")]
    pub settings: Value,
    #[serde(default)]
    pub in_progress: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slot_stats: Option<BTreeMap<String, LevelAttemptStats>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attempts: Option<BTreeMap<String, u64>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slot_progress: Option<BTreeMap<String, SlotProgress>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub schema_version: Option<u32>,
}

#[derive(Clone)]
pub struct AppState {
    pub db: Arc<Mutex<Connection>>,
    pub web_dir: PathBuf,
    pub cookie_secure: CookieSecureMode,
    pub auth_limiter: Arc<RateLimiter>,
}

impl AppState {
    pub fn new(db_path: impl AsRef<StdPath>, web_dir: impl Into<PathBuf>) -> Result<Self, String> {
        let cookie_secure = CookieSecureMode::from_env(std::env::var("COOKIE_SECURE").ok().as_deref());
        Self::new_with_options(db_path, web_dir, cookie_secure)
    }

    pub fn new_with_options(
        db_path: impl AsRef<StdPath>,
        web_dir: impl Into<PathBuf>,
        cookie_secure: CookieSecureMode,
    ) -> Result<Self, String> {
        let db_path = db_path.as_ref();
        if let Some(parent) = db_path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("failed to create db dir {}: {e}", parent.display()))?;
            }
        }
        let conn = Connection::open(db_path)
            .map_err(|e| format!("failed to open sqlite db {}: {e}", db_path.display()))?;
        init_db(&conn)?;
        Ok(Self {
            db: Arc::new(Mutex::new(conn)),
            web_dir: web_dir.into(),
            cookie_secure,
            auth_limiter: Arc::new(RateLimiter::new(Duration::from_secs(60), 25)),
        })
    }

    pub fn in_memory(web_dir: impl Into<PathBuf>) -> Result<Self, String> {
        let conn = Connection::open_in_memory()
            .map_err(|e| format!("failed to open in-memory sqlite db: {e}"))?;
        init_db(&conn)?;
        Ok(Self {
            db: Arc::new(Mutex::new(conn)),
            web_dir: web_dir.into(),
            cookie_secure: CookieSecureMode::Auto,
            auth_limiter: Arc::new(RateLimiter::new(Duration::from_secs(60), 25)),
        })
    }
}

fn init_db(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA foreign_keys = ON;
         PRAGMA busy_timeout = 5000;
         CREATE TABLE IF NOT EXISTS profiles (
             name TEXT PRIMARY KEY,
             payload_json TEXT NOT NULL,
             updated_at TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS users (
             id TEXT PRIMARY KEY,
             username_lower TEXT NOT NULL UNIQUE,
             display_name TEXT NOT NULL,
             pin_salt TEXT NOT NULL,
             pin_hash TEXT NOT NULL,
             created_at TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS sessions (
             token_hash TEXT PRIMARY KEY,
             user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
             created_at TEXT NOT NULL,
             expires_at TEXT NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
         CREATE TABLE IF NOT EXISTS user_profiles (
             user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
             payload_json TEXT NOT NULL,
             updated_at TEXT NOT NULL
         );",
    )
    .map_err(|e| format!("failed to initialize sqlite schema: {e}"))
}

pub fn is_valid_profile_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// Parses an ISO-8601 / RFC-3339 timestamp string into UTC epoch milliseconds.
pub fn parse_iso_timestamp_ms(input: &str) -> Option<i128> {
    let s = input.trim();
    if s.len() < 19 {
        return None;
    }
    let bytes = s.as_bytes();
    let year: i64 = s.get(0..4)?.parse().ok()?;
    if bytes.get(4) != Some(&b'-') {
        return None;
    }
    let month: u32 = s.get(5..7)?.parse().ok()?;
    if bytes.get(7) != Some(&b'-') {
        return None;
    }
    let day: u32 = s.get(8..10)?.parse().ok()?;
    if !matches!(bytes.get(10), Some(b'T' | b't' | b' ')) {
        return None;
    }
    let hour: i64 = s.get(11..13)?.parse().ok()?;
    if bytes.get(13) != Some(&b':') {
        return None;
    }
    let minute: i64 = s.get(14..16)?.parse().ok()?;
    if bytes.get(16) != Some(&b':') {
        return None;
    }
    let second: i64 = s.get(17..19)?.parse().ok()?;

    if !(1..=12).contains(&month)
        || !(1..=31).contains(&day)
        || !(0..=23).contains(&hour)
        || !(0..=59).contains(&minute)
        || !(0..=60).contains(&second)
    {
        return None;
    }

    let mut idx = 19;
    let mut millis: i64 = 0;
    if bytes.get(idx) == Some(&b'.') {
        idx += 1;
        let frac_start = idx;
        while idx < bytes.len() && bytes[idx].is_ascii_digit() {
            idx += 1;
        }
        if idx == frac_start {
            return None;
        }
        let frac = &s[frac_start..idx];
        let mut digits = [0i64; 3];
        for (i, ch) in frac.bytes().take(3).enumerate() {
            digits[i] = (ch - b'0') as i64;
        }
        millis = digits[0] * 100 + digits[1] * 10 + digits[2];
    }

    let mut offset_ms: i64 = 0;
    if idx < bytes.len() {
        match bytes[idx] {
            b'Z' | b'z' => {
                if idx + 1 != bytes.len() {
                    return None;
                }
            }
            b'+' | b'-' => {
                let sign = if bytes[idx] == b'+' { 1 } else { -1 };
                let rest = &s[idx + 1..];
                let (off_h, off_m) = if rest.len() == 5 && rest.as_bytes()[2] == b':' {
                    (
                        rest[0..2].parse::<i64>().ok()?,
                        rest[3..5].parse::<i64>().ok()?,
                    )
                } else if rest.len() == 4 {
                    (
                        rest[0..2].parse::<i64>().ok()?,
                        rest[2..4].parse::<i64>().ok()?,
                    )
                } else {
                    return None;
                };
                if !(0..=23).contains(&off_h) || !(0..=59).contains(&off_m) {
                    return None;
                }
                offset_ms = sign * (off_h * 3_600_000 + off_m * 60_000);
            }
            _ => return None,
        }
    }

    let days = days_from_civil(year, month, day) as i128;
    let sod_ms = (hour * 3_600 + minute * 60 + second) as i128 * 1_000 + millis as i128;
    Some(days * 86_400_000 + sod_ms - offset_ms as i128)
}

fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = y - if m <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let m = m as i64;
    let d = d as i64;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn earlier_timestamp(a: &str, b: &str) -> String {
    if a.is_empty() {
        return b.to_string();
    }
    if b.is_empty() {
        return a.to_string();
    }
    match (parse_iso_timestamp_ms(a), parse_iso_timestamp_ms(b)) {
        (Some(ta), Some(tb)) => {
            if ta <= tb {
                a.to_string()
            } else {
                b.to_string()
            }
        }
        (Some(_), None) => a.to_string(),
        (None, Some(_)) => b.to_string(),
        (None, None) => {
            if a <= b {
                a.to_string()
            } else {
                b.to_string()
            }
        }
    }
}

fn compare_updated_at(existing: &str, incoming: &str) -> std::cmp::Ordering {
    match (
        parse_iso_timestamp_ms(existing),
        parse_iso_timestamp_ms(incoming),
    ) {
        (Some(te), Some(ti)) => te.cmp(&ti),
        (None, Some(_)) => std::cmp::Ordering::Less,
        (Some(_), None) => std::cmp::Ordering::Greater,
        (None, None) => existing.cmp(incoming),
    }
}

fn normalize_settings(settings: Value, name: &str) -> Value {
    match settings {
        Value::Object(mut map) => {
            let needs_name = match map.get("profileName").and_then(|v| v.as_str()) {
                Some(s) => s.trim().is_empty(),
                None => map.contains_key("profileName"),
            };
            if needs_name {
                map.insert("profileName".to_string(), Value::String(name.to_string()));
            }
            Value::Object(map)
        }
        _ => json!({}),
    }
}

fn normalize_slot_progress(mut slot: SlotProgress) -> SlotProgress {
    slot.completed_variations.sort_unstable();
    slot.completed_variations.dedup();
    slot.completed_count = slot
        .completed_count
        .max(slot.completed_variations.len() as u64);
    slot
}

pub fn merge_profiles(
    name: &str,
    existing: Option<ProfilePayload>,
    incoming: ProfilePayload,
) -> ProfilePayload {
    let Some(existing) = existing else {
        let updated_at = if incoming.updated_at.trim().is_empty() {
            "1970-01-01T00:00:00.000Z".to_string()
        } else {
            incoming.updated_at
        };
        let slot_progress = incoming.slot_progress.map(|map| {
            map.into_iter()
                .map(|(k, v)| (k, normalize_slot_progress(v)))
                .collect()
        });
        return ProfilePayload {
            name: name.to_string(),
            updated_at,
            solved: incoming.solved,
            settings: normalize_settings(incoming.settings, name),
            in_progress: incoming.in_progress,
            slot_stats: incoming.slot_stats,
            attempts: incoming.attempts,
            slot_progress,
            schema_version: incoming.schema_version,
        };
    };

    let updated_order = compare_updated_at(&existing.updated_at, &incoming.updated_at);

    // Monotonic union of solved levels: lowest bestMoves, lowest bestTimeMs, earliest solvedAt.
    let mut solved = existing.solved;
    for (level_id, inc_entry) in incoming.solved {
        match solved.get_mut(&level_id) {
            Some(cur) => {
                cur.best_moves = cur.best_moves.min(inc_entry.best_moves);
                cur.best_time_ms = match (cur.best_time_ms, inc_entry.best_time_ms) {
                    (Some(a), Some(b)) => Some(a.min(b)),
                    (Some(a), None) => Some(a),
                    (None, Some(b)) => Some(b),
                    (None, None) => None,
                };
                cur.solved_at = earlier_timestamp(&cur.solved_at, &inc_entry.solved_at);
            }
            None => {
                solved.insert(level_id, inc_entry);
            }
        }
    }

    // Monotonic max for slotStats (used by web client: { fails, restarts }).
    let slot_stats = match (existing.slot_stats, incoming.slot_stats) {
        (None, None) => None,
        (Some(e), None) => Some(e),
        (None, Some(i)) => Some(i),
        (Some(mut e), Some(i)) => {
            for (slot, inc_stat) in i {
                match e.get_mut(&slot) {
                    Some(cur) => {
                        cur.fails = cur.fails.max(inc_stat.fails);
                        cur.restarts = cur.restarts.max(inc_stat.restarts);
                    }
                    None => {
                        e.insert(slot, inc_stat);
                    }
                }
            }
            Some(e)
        }
    };

    // Monotonic max for attempts (if provided by any client/test).
    let attempts = match (existing.attempts, incoming.attempts) {
        (None, None) => None,
        (Some(e), None) => Some(e),
        (None, Some(i)) => Some(i),
        (Some(mut e), Some(i)) => {
            for (k, v) in i {
                e.entry(k).and_modify(|cur| *cur = (*cur).max(v)).or_insert(v);
            }
            Some(e)
        }
    };

    // Monotonic union/max for slotProgress, newest updatedAt wins for variationIndex.
    let slot_progress = match (existing.slot_progress, incoming.slot_progress) {
        (None, None) => None,
        (Some(e), None) => Some(
            e.into_iter()
                .map(|(k, v)| (k, normalize_slot_progress(v)))
                .collect(),
        ),
        (None, Some(i)) => Some(
            i.into_iter()
                .map(|(k, v)| (k, normalize_slot_progress(v)))
                .collect(),
        ),
        (Some(e), Some(i)) => {
            let mut merged: BTreeMap<String, SlotProgress> = e
                .into_iter()
                .map(|(k, v)| (k, normalize_slot_progress(v)))
                .collect();
            for (slot_key, inc_raw) in i {
                let inc = normalize_slot_progress(inc_raw);
                match merged.get_mut(&slot_key) {
                    Some(cur) => {
                        cur.unlocked = cur.unlocked || inc.unlocked;
                        cur.completed_variations.extend(inc.completed_variations);
                        cur.completed_variations.sort_unstable();
                        cur.completed_variations.dedup();
                        cur.completed_count = cur
                            .completed_count
                            .max(inc.completed_count)
                            .max(cur.completed_variations.len() as u64);
                        cur.variation_index = match updated_order {
                            std::cmp::Ordering::Less | std::cmp::Ordering::Equal => {
                                inc.variation_index
                            }
                            std::cmp::Ordering::Greater => cur.variation_index,
                        };
                    }
                    None => {
                        merged.insert(slot_key, inc);
                    }
                }
            }
            Some(merged)
        }
    };

    let schema_version = Some(
        existing
            .schema_version
            .unwrap_or(1)
            .max(incoming.schema_version.unwrap_or(1)),
    );

    // Newer updatedAt wins for settings and inProgress.
    let (updated_at, settings, in_progress) = match updated_order {
        std::cmp::Ordering::Less => (incoming.updated_at, incoming.settings, incoming.in_progress),
        std::cmp::Ordering::Greater => {
            (existing.updated_at, existing.settings, existing.in_progress)
        }
        std::cmp::Ordering::Equal => {
            let settings = match &incoming.settings {
                Value::Object(m) if !m.is_empty() => incoming.settings,
                _ => existing.settings,
            };
            let in_progress = incoming.in_progress.or(existing.in_progress);
            let updated_at = if !incoming.updated_at.trim().is_empty() {
                incoming.updated_at
            } else {
                existing.updated_at
            };
            (updated_at, settings, in_progress)
        }
    };

    ProfilePayload {
        name: name.to_string(),
        updated_at,
        solved,
        settings: normalize_settings(settings, name),
        in_progress,
        slot_stats,
        attempts,
        slot_progress,
        schema_version,
    }
}

pub fn build_router(state: AppState) -> Router {
    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any);

    let web_dir = state.web_dir.clone();
    let index_html = web_dir.join("index.html");
    let static_service = ServeDir::new(&web_dir).fallback(ServeFile::new(index_html));
    let web_dir_for_mw = web_dir.clone();

    Router::new()
        .route("/api/v1/health", get(health_handler))
        .route("/api/v1/auth/register", post(routes::auth_register))
        .route("/api/v1/auth/login", post(routes::auth_login))
        .route("/api/v1/auth/me", get(routes::auth_me))
        .route("/api/v1/auth/pin", post(routes::auth_change_pin))
        .route("/api/v1/auth/logout", post(routes::auth_logout))
        .route(
            "/api/v1/progress",
            get(routes::progress_get).put(routes::progress_put),
        )
        .route(
            "/api/v1/profile/{name}",
            get(get_profile_handler).put(put_profile_handler),
        )
        .route("/api/{*rest}", any(api_not_found_handler))
        .fallback_service(static_service)
        .layer(middleware::from_fn(move |req, next| {
            static_headers_middleware(web_dir_for_mw.clone(), req, next)
        }))
        .layer(DefaultBodyLimit::max(2 * 1024 * 1024))
        .layer(SetResponseHeaderLayer::if_not_present(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ))
        .layer(SetResponseHeaderLayer::if_not_present(
            header::X_FRAME_OPTIONS,
            HeaderValue::from_static("DENY"),
        ))
        .layer(SetResponseHeaderLayer::if_not_present(
            header::REFERRER_POLICY,
            HeaderValue::from_static("same-origin"),
        ))
        .layer(cors)
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

async fn health_handler() -> impl IntoResponse {
    (
        StatusCode::OK,
        [(header::CACHE_CONTROL, "no-store")],
        Json(json!({
            "status": "ok",
            "service": "sort-server",
            "version": env!("CARGO_PKG_VERSION"),
        })),
    )
}

async fn api_not_found_handler() -> impl IntoResponse {
    (
        StatusCode::NOT_FOUND,
        [(header::CACHE_CONTROL, "no-store")],
        Json(json!({ "error": "Not found" })),
    )
}

fn bad_profile_name_response() -> Response {
    (
        StatusCode::BAD_REQUEST,
        [(header::CACHE_CONTROL, "no-store")],
        Json(json!({
            "error": "Invalid profile name. Use 1-64 characters: ASCII letters, numbers, '_' or '-'."
        })),
    )
        .into_response()
}

fn internal_error_response(msg: impl std::fmt::Display) -> Response {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        [(header::CACHE_CONTROL, "no-store")],
        Json(json!({ "error": msg.to_string() })),
    )
        .into_response()
}

async fn get_profile_handler(
    State(state): State<AppState>,
    Path(name): Path<String>,
) -> Response {
    if !is_valid_profile_name(&name) {
        return bad_profile_name_response();
    }

    let db = state.db.clone();
    let name_clone = name.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<Option<String>, String> {
        let conn = db
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        conn.query_row(
            "SELECT payload_json FROM profiles WHERE name = ?1",
            params![name_clone],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|e| format!("sqlite query failed: {e}"))
    })
    .await;

    match res {
        Ok(Ok(Some(json_str))) => match serde_json::from_str::<ProfilePayload>(&json_str) {
            Ok(payload) => (
                StatusCode::OK,
                [(header::CACHE_CONTROL, "no-store")],
                Json(payload),
            )
                .into_response(),
            Err(e) => internal_error_response(format!("stored profile JSON corrupt: {e}")),
        },
        Ok(Ok(None)) => (
            StatusCode::NOT_FOUND,
            [(header::CACHE_CONTROL, "no-store")],
            Json(json!({ "error": "Profile not found" })),
        )
            .into_response(),
        Ok(Err(e)) => internal_error_response(e),
        Err(e) => internal_error_response(format!("task join failed: {e}")),
    }
}

async fn put_profile_handler(
    State(state): State<AppState>,
    Path(name): Path<String>,
    Json(incoming): Json<ProfilePayload>,
) -> Response {
    if !is_valid_profile_name(&name) {
        return bad_profile_name_response();
    }

    let db = state.db.clone();
    let name_clone = name.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<ProfilePayload, String> {
        let mut conn = db
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| format!("failed to start sqlite transaction: {e}"))?;

        let existing_json: Option<String> = tx
            .query_row(
                "SELECT payload_json FROM profiles WHERE name = ?1",
                params![&name_clone],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| format!("sqlite read failed: {e}"))?;

        let existing: Option<ProfilePayload> = match existing_json {
            Some(raw) => Some(
                serde_json::from_str(&raw)
                    .map_err(|e| format!("stored profile JSON corrupt: {e}"))?,
            ),
            None => None,
        };

        let merged = merge_profiles(&name_clone, existing, incoming);
        let serialized = serde_json::to_string(&merged)
            .map_err(|e| format!("failed to serialize merged profile: {e}"))?;

        tx.execute(
            "INSERT INTO profiles (name, payload_json, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(name) DO UPDATE SET
               payload_json = excluded.payload_json,
               updated_at = excluded.updated_at",
            params![&name_clone, &serialized, &merged.updated_at],
        )
        .map_err(|e| format!("sqlite upsert failed: {e}"))?;

        tx.commit()
            .map_err(|e| format!("sqlite commit failed: {e}"))?;

        Ok(merged)
    })
    .await;

    match res {
        Ok(Ok(merged)) => (
            StatusCode::OK,
            [(header::CACHE_CONTROL, "no-store")],
            Json(merged),
        )
            .into_response(),
        Ok(Err(e)) => internal_error_response(e),
        Err(e) => internal_error_response(format!("task join failed: {e}")),
    }
}

fn safe_rel_path(uri_path: &str) -> Option<PathBuf> {
    let trimmed = uri_path.trim_start_matches('/');
    if trimmed.is_empty() {
        return Some(PathBuf::from("index.html"));
    }
    let mut out = PathBuf::new();
    for comp in StdPath::new(trimmed).components() {
        match comp {
            Component::Normal(part) => out.push(part),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    Some(out)
}

fn mime_for_path(path: &StdPath) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    match ext.as_str() {
        "html" | "htm" => Some("text/html; charset=utf-8"),
        "js" | "mjs" => Some("application/javascript; charset=utf-8"),
        "css" => Some("text/css; charset=utf-8"),
        "wasm" => Some("application/wasm"),
        "svg" => Some("image/svg+xml"),
        "webp" => Some("image/webp"),
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "json" => Some("application/json; charset=utf-8"),
        "webmanifest" => Some("application/manifest+json; charset=utf-8"),
        "ico" => Some("image/x-icon"),
        "wav" => Some("audio/wav"),
        "txt" => Some("text/plain; charset=utf-8"),
        _ => None,
    }
}

async fn static_headers_middleware(
    web_dir: PathBuf,
    req: Request<Body>,
    next: Next,
) -> Response {
    let path = req.uri().path().to_string();
    if path.starts_with("/api/") {
        return next.run(req).await;
    }

    let rel = match safe_rel_path(&path) {
        Some(r) => r,
        None => return StatusCode::BAD_REQUEST.into_response(),
    };

    let candidate = web_dir.join(&rel);
    let file_exists = candidate.is_file();

    // Never fall back to index.html for missing static assets, audio, or level JSON files.
    if !file_exists
        && (path.starts_with("/assets/")
            || path.starts_with("/data/")
            || path.starts_with("/art/")
            || path.starts_with("/audio/"))
    {
        return (StatusCode::NOT_FOUND, "Not Found").into_response();
    }

    let mut res = next.run(req).await;

    if res.status().is_success() {
        let is_spa_fallback = !file_exists || path == "/" || path == "/index.html";
        let headers = res.headers_mut();

        if is_spa_fallback {
            headers.insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("text/html; charset=utf-8"),
            );
            headers.insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static("no-cache"),
            );
        } else {
            if let Some(mime) = mime_for_path(&candidate) {
                if let Ok(val) = HeaderValue::from_str(mime) {
                    headers.insert(header::CONTENT_TYPE, val);
                }
            }
            let cache_control = if path == "/sw.js" || path == "/manifest.webmanifest" {
                "no-cache"
            } else if path.starts_with("/assets/") {
                "public, max-age=31536000, immutable"
            } else {
                "public, max-age=3600"
            };
            headers.insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static(cache_control),
            );
        }
    }

    res
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::Method;
    use http_body_util::BodyExt;
    use std::time::{SystemTime, UNIX_EPOCH};
    use tower::ServiceExt;

    fn temp_test_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "bottles_server_test_{tag}_{}_{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    async fn json_body(res: Response) -> Value {
        let bytes = res
            .into_body()
            .collect()
            .await
            .expect("collect body")
            .to_bytes();
        serde_json::from_slice(&bytes).expect("parse json body")
    }

    #[test]
    fn validates_profile_names() {
        assert!(is_valid_profile_name("alice"));
        assert!(is_valid_profile_name("Wife_iPhone-15"));
        assert!(is_valid_profile_name(&"a".repeat(64)));

        assert!(!is_valid_profile_name(""));
        assert!(!is_valid_profile_name(&"a".repeat(65)));
        assert!(!is_valid_profile_name("alice bob"));
        assert!(!is_valid_profile_name("alice.bob"));
        assert!(!is_valid_profile_name("../etc"));
        assert!(!is_valid_profile_name("alice/1"));
    }

    #[test]
    fn parses_iso_timestamps_accurately() {
        assert_eq!(parse_iso_timestamp_ms("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(
            parse_iso_timestamp_ms("1970-01-01T00:00:00.500Z"),
            Some(500)
        );
        assert_eq!(
            parse_iso_timestamp_ms("2026-03-01T02:00:00+02:00"),
            parse_iso_timestamp_ms("2026-03-01T00:00:00Z")
        );
        assert!(
            parse_iso_timestamp_ms("2026-03-01T00:00:01Z")
                > parse_iso_timestamp_ms("2026-03-01T00:00:00.999Z")
        );
    }

    #[tokio::test]
    async fn health_endpoint_returns_ok() {
        let state = AppState::in_memory("nonexistent").expect("state");
        let app = build_router(state);

        let res = app
            .oneshot(
                Request::builder()
                    .uri("/api/v1/health")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(
            json_body(res).await,
            json!({
                "status": "ok",
                "service": "sort-server",
                "version": env!("CARGO_PKG_VERSION"),
            })
        );
    }

    #[tokio::test]
    async fn get_missing_profile_returns_404_and_invalid_name_returns_400() {
        let dir = temp_test_dir("missing_invalid");
        let db_path = dir.join("nested").join("bottles.db");
        let state = AppState::new(&db_path, &dir).expect("state");
        let app = build_router(state);

        let res_404 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/profile/nazuko")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res_404.status(), StatusCode::NOT_FOUND);

        let res_400_get = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/profile/bad%20name!")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res_400_get.status(), StatusCode::BAD_REQUEST);

        let res_400_put = app
            .oneshot(
                Request::builder()
                    .method(Method::PUT)
                    .uri("/api/v1/profile/bad.name")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"name":"bad.name","updatedAt":"2026-01-01T00:00:00Z","solved":{},"settings":{}}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res_400_put.status(), StatusCode::BAD_REQUEST);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn put_creates_and_get_returns_profile_across_restart() {
        let dir = temp_test_dir("put_get");
        let db_path = dir.join("runtime").join("bottles.db");

        let payload = json!({
            "name": "wife",
            "updatedAt": "2026-05-01T10:00:00.000Z",
            "solved": {
                "earlyflow_earlyflow1_difficulty1-1": {
                    "bestMoves": 12,
                    "solvedAt": "2026-05-01T09:59:00.000Z",
                    "bestTimeMs": 18500
                }
            },
            "settings": {
                "sfxEnabled": true,
                "sfxVolume": 0.75,
                "musicEnabled": false,
                "musicVolume": 0.35,
                "includeVariants": true,
                "dailyTimer": false,
                "colorSymbols": true,
                "reducedMotion": false,
                "haptics": true,
                "profileName": "wife"
            },
            "inProgress": {
                "levelId": "earlyflow_earlyflow2_difficulty1-1",
                "mode": "journey",
                "actions": [{"type": "pour", "from": 0, "to": 1}],
                "startedAt": "2026-05-01T09:59:30.000Z",
                "elapsedMs": 4200
            },
            "slotStats": {
                "slot:2": { "fails": 1, "restarts": 2 }
            }
        });

        {
            let state = AppState::new(&db_path, &dir).expect("state");
            let app = build_router(state);

            let res_put = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(Method::PUT)
                        .uri("/api/v1/profile/wife")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(payload.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(res_put.status(), StatusCode::OK);
            let body = json_body(res_put).await;
            assert_eq!(body["name"], "wife");
            assert_eq!(body["solved"]["earlyflow_earlyflow1_difficulty1-1"]["bestMoves"], 12);
        }

        // Re-open SQLite WAL database to verify persistence.
        let state2 = AppState::new(&db_path, &dir).expect("reopen");
        let app2 = build_router(state2);
        let res_get = app2
            .oneshot(
                Request::builder()
                    .uri("/api/v1/profile/wife")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res_get.status(), StatusCode::OK);
        let body2 = json_body(res_get).await;
        assert_eq!(body2["settings"]["colorSymbols"], true);
        assert_eq!(body2["slotStats"]["slot:2"]["restarts"], 2);
        assert_eq!(
            body2["inProgress"]["levelId"],
            "earlyflow_earlyflow2_difficulty1-1"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn put_merges_monotonically_across_conflicting_updates() {
        let dir = temp_test_dir("monotonic_merge");
        let db_path = dir.join("bottles.db");
        let state = AppState::new(&db_path, &dir).expect("state");
        let app = build_router(state);

        // Device A pushes newer settings & inProgress, higher move count on level_1, plus level_2.
        let update_newer = json!({
            "name": "player1",
            "updatedAt": "2026-06-01T12:00:00.000Z",
            "solved": {
                "level_1": {
                    "bestMoves": 15,
                    "solvedAt": "2026-06-01T11:55:00.000Z",
                    "bestTimeMs": 20000
                },
                "level_2": {
                    "bestMoves": 10,
                    "solvedAt": "2026-06-01T11:58:00.000Z"
                }
            },
            "settings": {
                "sfxEnabled": false,
                "musicEnabled": true,
                "profileName": "player1"
            },
            "inProgress": {
                "levelId": "level_4",
                "mode": "journey",
                "actions": [],
                "startedAt": "2026-06-01T11:59:00.000Z"
            },
            "slotStats": {
                "slot:4": { "fails": 1, "restarts": 4 }
            },
            "attempts": {
                "level_4": 2,
                "level_5": 1
            }
        });

        let res1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::PUT)
                    .uri("/api/v1/profile/player1")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(update_newer.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res1.status(), StatusCode::OK);

        // Device B comes online later with an OLDER updatedAt, but better bestMoves on level_1,
        // earlier solvedAt, new level_3, higher fails on slot:4, and higher attempts on level_4.
        let update_older = json!({
            "name": "player1",
            "updatedAt": "2026-06-01T11:00:00.000Z",
            "solved": {
                "level_1": {
                    "bestMoves": 11,
                    "solvedAt": "2026-05-30T08:00:00.000Z",
                    "bestTimeMs": 25000
                },
                "level_3": {
                    "bestMoves": 8,
                    "solvedAt": "2026-06-01T10:30:00.000Z"
                }
            },
            "settings": {
                "sfxEnabled": true,
                "musicEnabled": false,
                "profileName": "player1"
            },
            "inProgress": {
                "levelId": "level_1",
                "mode": "journey",
                "actions": [],
                "startedAt": "2026-06-01T10:00:00.000Z"
            },
            "slotStats": {
                "slot:4": { "fails": 3, "restarts": 1 },
                "slot:6": { "fails": 2, "restarts": 0 }
            },
            "attempts": {
                "level_4": 5,
                "level_6": 3
            }
        });

        let res2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::PUT)
                    .uri("/api/v1/profile/player1")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(update_older.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res2.status(), StatusCode::OK);
        let merged = json_body(res2).await;

        // Union of solved: level_1, level_2, level_3 all preserved.
        assert_eq!(merged["solved"]["level_1"]["bestMoves"], 11);
        assert_eq!(
            merged["solved"]["level_1"]["solvedAt"],
            "2026-05-30T08:00:00.000Z"
        );
        assert_eq!(merged["solved"]["level_1"]["bestTimeMs"], 20000);
        assert_eq!(merged["solved"]["level_2"]["bestMoves"], 10);
        assert_eq!(merged["solved"]["level_3"]["bestMoves"], 8);

        // Monotonic max on slotStats and attempts.
        assert_eq!(merged["slotStats"]["slot:4"]["fails"], 3);
        assert_eq!(merged["slotStats"]["slot:4"]["restarts"], 4);
        assert_eq!(merged["slotStats"]["slot:6"]["fails"], 2);
        assert_eq!(merged["attempts"]["level_4"], 5);
        assert_eq!(merged["attempts"]["level_5"], 1);
        assert_eq!(merged["attempts"]["level_6"], 3);

        // Newer updatedAt wins for settings, inProgress, and updatedAt.
        assert_eq!(merged["updatedAt"], "2026-06-01T12:00:00.000Z");
        assert_eq!(merged["settings"]["sfxEnabled"], false);
        assert_eq!(merged["settings"]["musicEnabled"], true);
        assert_eq!(merged["inProgress"]["levelId"], "level_4");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn serves_static_files_mime_types_cache_headers_and_spa_fallback() {
        let dir = temp_test_dir("static_files");
        let web_dir = dir.join("dist");
        std::fs::create_dir_all(web_dir.join("assets")).unwrap();
        std::fs::create_dir_all(web_dir.join("art")).unwrap();
        std::fs::create_dir_all(web_dir.join("data/levels")).unwrap();

        std::fs::write(web_dir.join("index.html"), "<!doctype html><title>Bottles</title>")
            .unwrap();
        std::fs::write(web_dir.join("sw.js"), "// sw").unwrap();
        std::fs::write(web_dir.join("manifest.webmanifest"), "{}").unwrap();
        std::fs::write(web_dir.join("assets/engine.wasm"), b"\0asm\x01\0\0\0").unwrap();
        std::fs::write(web_dir.join("art/bg.webp"), b"RIFF....WEBP").unwrap();
        std::fs::write(web_dir.join("art/icon.svg"), "<svg/>").unwrap();

        let state = AppState::in_memory(&web_dir).expect("state");
        let app = build_router(state);

        // 1. WASM MIME + immutable cache
        let wasm_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/assets/engine.wasm")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(wasm_res.status(), StatusCode::OK);
        assert_eq!(
            wasm_res.headers().get(header::CONTENT_TYPE).unwrap(),
            "application/wasm"
        );
        assert_eq!(
            wasm_res.headers().get(header::CACHE_CONTROL).unwrap(),
            "public, max-age=31536000, immutable"
        );

        // 2. WebP + SVG MIME
        let webp_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/art/bg.webp")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(webp_res.status(), StatusCode::OK);
        assert_eq!(
            webp_res.headers().get(header::CONTENT_TYPE).unwrap(),
            "image/webp"
        );

        let svg_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/art/icon.svg")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(svg_res.status(), StatusCode::OK);
        assert_eq!(
            svg_res.headers().get(header::CONTENT_TYPE).unwrap(),
            "image/svg+xml"
        );

        // 3. Service worker no-cache
        let sw_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/sw.js")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(sw_res.status(), StatusCode::OK);
        assert_eq!(sw_res.headers().get(header::CACHE_CONTROL).unwrap(), "no-cache");

        // 4. SPA fallback to index.html for unknown client routes
        let spa_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/journey/42")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(spa_res.status(), StatusCode::OK);
        assert_eq!(
            spa_res.headers().get(header::CONTENT_TYPE).unwrap(),
            "text/html; charset=utf-8"
        );
        assert_eq!(spa_res.headers().get(header::CACHE_CONTROL).unwrap(), "no-cache");

        // 5. Missing /data/* or /api/* returns 404, not SPA index.html
        let missing_data = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/data/levels/by-id/deferred_level.json")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(missing_data.status(), StatusCode::NOT_FOUND);

        let missing_api = app
            .oneshot(
                Request::builder()
                    .uri("/api/v1/unknown")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(missing_api.status(), StatusCode::NOT_FOUND);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn put_and_get_round_trips_slot_progress_schema_version_and_in_progress_slot_index() {
        let dir = temp_test_dir("slot_progress_roundtrip");
        let db_path = dir.join("bottles.db");

        let payload = json!({
            "name": "alice",
            "updatedAt": "2026-07-01T10:00:00.000Z",
            "schemaVersion": 2,
            "solved": {},
            "settings": { "profileName": "alice" },
            "inProgress": {
                "levelId": "paywallms_paywallms59_difficulty5-29",
                "mode": "journey",
                "slotIndex": 264,
                "actions": [
                    {"type": "pour", "from": 0, "to": 1},
                    {"type": "shuffle", "bottle": 2},
                    {"type": "undo"}
                ],
                "startedAt": "2026-07-01T09:58:00.000Z"
            },
            "slotProgress": {
                "1": {
                    "unlocked": true,
                    "completedCount": 1,
                    "variationIndex": 1,
                    "completedVariations": [0]
                },
                "264": {
                    "unlocked": true,
                    "completedCount": 2,
                    "variationIndex": 3,
                    "completedVariations": [2, 0, 2]
                }
            }
        });

        {
            let state = AppState::new(&db_path, &dir).expect("state");
            let app = build_router(state);
            let res_put = app
                .oneshot(
                    Request::builder()
                        .method(Method::PUT)
                        .uri("/api/v1/profile/alice")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(payload.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(res_put.status(), StatusCode::OK);
            let put_body = json_body(res_put).await;
            assert_eq!(put_body["schemaVersion"], 2);
            assert_eq!(put_body["slotProgress"]["264"]["completedVariations"], json!([0, 2]));
            assert_eq!(put_body["inProgress"]["slotIndex"], 264);
        }

        let state2 = AppState::new(&db_path, &dir).expect("reopen");
        let app2 = build_router(state2);
        let res_get = app2
            .oneshot(
                Request::builder()
                    .uri("/api/v1/profile/alice")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res_get.status(), StatusCode::OK);
        let get_body = json_body(res_get).await;
        assert_eq!(get_body["schemaVersion"], 2);
        assert_eq!(get_body["slotProgress"]["264"]["unlocked"], true);
        assert_eq!(get_body["slotProgress"]["264"]["completedCount"], 2);
        assert_eq!(get_body["slotProgress"]["264"]["variationIndex"], 3);
        assert_eq!(get_body["slotProgress"]["264"]["completedVariations"], json!([0, 2]));
        assert_eq!(get_body["inProgress"]["slotIndex"], 264);
        assert_eq!(get_body["inProgress"]["actions"][1]["type"], "shuffle");
        assert_eq!(get_body["inProgress"]["actions"][2]["type"], "undo");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn merge_profiles_merges_slot_progress_and_schema_version() {
        let older_payload: ProfilePayload = serde_json::from_value(json!({
            "name": "wife",
            "updatedAt": "2026-07-01T10:00:00.000Z",
            "solved": {},
            "settings": { "profileName": "wife" },
            "slotProgress": {
                "5": {
                    "unlocked": false,
                    "completedCount": 1,
                    "variationIndex": 1,
                    "completedVariations": [2, 0]
                },
                "6": {
                    "unlocked": true,
                    "completedCount": 1,
                    "variationIndex": 0,
                    "completedVariations": [0]
                },
                "7": {
                    "unlocked": true,
                    "completedCount": 0,
                    "variationIndex": 2,
                    "completedVariations": []
                }
            }
        }))
        .unwrap();

        let newer_payload: ProfilePayload = serde_json::from_value(json!({
            "name": "wife",
            "updatedAt": "2026-07-01T12:00:00.000Z",
            "schemaVersion": 2,
            "solved": {},
            "settings": { "profileName": "wife" },
            "slotProgress": {
                "5": {
                    "unlocked": true,
                    "completedCount": 2,
                    "variationIndex": 4,
                    "completedVariations": [1, 2]
                },
                "6": {
                    "unlocked": false,
                    "completedCount": 5,
                    "variationIndex": 3,
                    "completedVariations": [1]
                },
                "8": {
                    "unlocked": true,
                    "completedCount": 1,
                    "variationIndex": 1,
                    "completedVariations": [0]
                }
            }
        }))
        .unwrap();

        // Case A: older existing + newer incoming
        let merged_a = merge_profiles("wife", Some(older_payload.clone()), newer_payload.clone());
        assert_eq!(merged_a.schema_version, Some(2));
        let sp_a = merged_a.slot_progress.as_ref().unwrap();
        // Slot 5: unlocked = false || true -> true; variations = [0, 1, 2]; completed_count = max(1, 2, 3) = 3; variation_index = 4 (newer)
        assert_eq!(
            sp_a.get("5"),
            Some(&SlotProgress {
                unlocked: true,
                completed_count: 3,
                variation_index: 4,
                completed_variations: vec![0, 1, 2],
            })
        );
        // Slot 6: unlocked = true || false -> true; variations = [0, 1]; completed_count = max(1, 5, 2) = 5; variation_index = 3 (newer)
        assert_eq!(
            sp_a.get("6"),
            Some(&SlotProgress {
                unlocked: true,
                completed_count: 5,
                variation_index: 3,
                completed_variations: vec![0, 1],
            })
        );
        assert!(sp_a.contains_key("7"));
        assert!(sp_a.contains_key("8"));

        // Case B: newer existing + older incoming -> variationIndex from newer existing wins!
        let merged_b = merge_profiles("wife", Some(newer_payload), older_payload);
        assert_eq!(merged_b.schema_version, Some(2));
        let sp_b = merged_b.slot_progress.as_ref().unwrap();
        assert_eq!(sp_b.get("5").unwrap().variation_index, 4);
        assert_eq!(sp_b.get("5").unwrap().completed_variations, vec![0, 1, 2]);
        assert_eq!(sp_b.get("5").unwrap().completed_count, 3);
        assert_eq!(sp_b.get("6").unwrap().unlocked, true);
        assert_eq!(sp_b.get("6").unwrap().variation_index, 3);
        assert_eq!(sp_b.get("6").unwrap().completed_count, 5);
    }
}
