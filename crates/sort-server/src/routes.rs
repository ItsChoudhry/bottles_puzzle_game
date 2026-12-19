use crate::auth::{
    build_clear_session_cookie, build_session_cookie, client_rate_key, constant_time_eq,
    extract_session_cookie, generate_salt, generate_token, generate_user_id, hash_pin, hash_token,
    validate_name, validate_pin, SESSION_TTL_SECS,
};
use crate::{merge_profiles, AppState, ProfilePayload};
use axum::extract::{Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::Deserialize;
use serde_json::{json, Value};
use time::format_description::well_known::Rfc3339;
use time::OffsetDateTime;

#[derive(Debug, Clone)]
pub struct UserRecord {
    pub id: String,
    pub display_name: String,
}

#[derive(Debug, Clone)]
pub struct UserAuthRecord {
    pub id: String,
    pub display_name: String,
    pub pin_salt: String,
    pub pin_hash: String,
}

pub fn now_rfc3339() -> String {
    OffsetDateTime::now_utc()
        .format(&Rfc3339)
        .unwrap_or_else(|_| "2026-01-01T00:00:00Z".to_string())
}

pub fn future_rfc3339(offset_secs: i64) -> String {
    (OffsetDateTime::now_utc() + time::Duration::seconds(offset_secs))
        .format(&Rfc3339)
        .unwrap_or_else(|_| "2027-01-01T00:00:00Z".to_string())
}

pub fn find_user_by_name(
    conn: &Connection,
    username_lower: &str,
) -> rusqlite::Result<Option<UserAuthRecord>> {
    conn.query_row(
        "SELECT id, display_name, pin_salt, pin_hash FROM users WHERE username_lower = ?1",
        params![username_lower],
        |row| {
            Ok(UserAuthRecord {
                id: row.get(0)?,
                display_name: row.get(1)?,
                pin_salt: row.get(2)?,
                pin_hash: row.get(3)?,
            })
        },
    )
    .optional()
}

pub fn find_user_by_id(
    conn: &Connection,
    user_id: &str,
) -> rusqlite::Result<Option<UserAuthRecord>> {
    conn.query_row(
        "SELECT id, display_name, pin_salt, pin_hash FROM users WHERE id = ?1",
        params![user_id],
        |row| {
            Ok(UserAuthRecord {
                id: row.get(0)?,
                display_name: row.get(1)?,
                pin_salt: row.get(2)?,
                pin_hash: row.get(3)?,
            })
        },
    )
    .optional()
}

pub fn update_user_pin(
    conn: &Connection,
    user_id: &str,
    pin_salt: &str,
    pin_hash: &str,
) -> rusqlite::Result<bool> {
    let changed = conn.execute(
        "UPDATE users SET pin_salt = ?1, pin_hash = ?2 WHERE id = ?3",
        params![pin_salt, pin_hash, user_id],
    )?;
    Ok(changed > 0)
}

fn create_user(
    conn: &Connection,
    id: &str,
    username_lower: &str,
    display_name: &str,
    pin_salt: &str,
    pin_hash: &str,
) -> rusqlite::Result<UserRecord> {
    let now = now_rfc3339();
    conn.execute(
        "INSERT INTO users (id, username_lower, display_name, pin_salt, pin_hash, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![id, username_lower, display_name, pin_salt, pin_hash, now],
    )?;
    Ok(UserRecord {
        id: id.to_string(),
        display_name: display_name.to_string(),
    })
}

fn create_session(
    conn: &Connection,
    token_hash: &str,
    user_id: &str,
    ttl_secs: i64,
) -> rusqlite::Result<()> {
    let now = now_rfc3339();
    let expires_at = future_rfc3339(ttl_secs);
    conn.execute(
        "INSERT INTO sessions (token_hash, user_id, created_at, expires_at)
         VALUES (?1, ?2, ?3, ?4)",
        params![token_hash, user_id, now, expires_at],
    )?;
    Ok(())
}

fn lookup_session_user(
    conn: &Connection,
    token_hash: &str,
) -> rusqlite::Result<Option<UserRecord>> {
    let now = now_rfc3339();
    conn.query_row(
        "SELECT u.id, u.display_name
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ?1 AND s.expires_at > ?2",
        params![token_hash, now],
        |row| {
            Ok(UserRecord {
                id: row.get(0)?,
                display_name: row.get(1)?,
            })
        },
    )
    .optional()
}

fn delete_session(conn: &Connection, token_hash: &str) -> rusqlite::Result<()> {
    conn.execute(
        "DELETE FROM sessions WHERE token_hash = ?1",
        params![token_hash],
    )?;
    Ok(())
}

type ApiResult<T = Response> = Result<T, (StatusCode, Json<Value>)>;

fn err(status: StatusCode, message: impl Into<String>) -> (StatusCode, Json<Value>) {
    (status, Json(json!({ "error": message.into() })))
}

async fn require_user(state: &AppState, headers: &HeaderMap) -> ApiResult<UserRecord> {
    let Some(token) = extract_session_cookie(headers) else {
        return Err(err(StatusCode::UNAUTHORIZED, "Not signed in"));
    };
    let token_hash = hash_token(&token);
    let db = state.db.clone();
    let user = tokio::task::spawn_blocking(move || {
        let conn = db.lock().map_err(|_| rusqlite::Error::InvalidQuery)?;
        lookup_session_user(&conn, &token_hash)
    })
    .await
    .map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "Worker join error"))?
    .map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "Database error"))?;

    user.ok_or_else(|| err(StatusCode::UNAUTHORIZED, "Session expired or invalid"))
}

fn check_auth_rate_limit(state: &AppState, headers: &HeaderMap) -> ApiResult<()> {
    let key = client_rate_key(headers, None);
    if !state.auth_limiter.check(&key) {
        return Err(err(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many attempts; please wait a minute",
        ));
    }
    Ok(())
}

fn with_cookie(status: StatusCode, cookie: String, body: Value) -> Response {
    let mut res = (status, Json(body)).into_response();
    if let Ok(val) = HeaderValue::from_str(&cookie) {
        res.headers_mut().append(header::SET_COOKIE, val);
    }
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    res
}

#[derive(Debug, Deserialize)]
pub struct CredentialsRequest {
    pub name: String,
    pub pin: String,
}

pub async fn auth_register(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<CredentialsRequest>,
) -> ApiResult {
    check_auth_rate_limit(&state, &headers)?;
    let (display_name, username_lower) =
        validate_name(&payload.name).map_err(|m| err(StatusCode::BAD_REQUEST, m))?;
    let pin = validate_pin(&payload.pin).map_err(|m| err(StatusCode::BAD_REQUEST, m))?;

    let user_id = generate_user_id();
    let salt = generate_salt();
    let session_token = generate_token();
    let session_hash = hash_token(&session_token);
    let secure = state.cookie_secure.should_set_secure(&headers);
    let db = state.db.clone();
    let display_for_err = display_name.clone();

    let created = tokio::task::spawn_blocking(move || -> Result<UserRecord, &'static str> {
        let conn = db.lock().map_err(|_| "db")?;
        if find_user_by_name(&conn, &username_lower)
            .map_err(|_| "db")?
            .is_some()
        {
            return Err("taken");
        }
        let pin_hash = hash_pin(&pin, &salt);
        let user = create_user(
            &conn,
            &user_id,
            &username_lower,
            &display_name,
            &salt,
            &pin_hash,
        )
        .map_err(|_| "db")?;
        create_session(&conn, &session_hash, &user.id, SESSION_TTL_SECS).map_err(|_| "db")?;
        Ok(user)
    })
    .await
    .map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "Worker join error"))?;

    let user = match created {
        Ok(u) => u,
        Err("taken") => {
            return Err(err(
                StatusCode::CONFLICT,
                format!("'{display_for_err}' is already taken — tap Sign In instead"),
            ));
        }
        Err(_) => return Err(err(StatusCode::INTERNAL_SERVER_ERROR, "Database error")),
    };

    let cookie = build_session_cookie(&session_token, SESSION_TTL_SECS, secure);
    Ok(with_cookie(
        StatusCode::CREATED,
        cookie,
        json!({
            "authenticated": true,
            "userId": user.id,
            "displayName": user.display_name,
        }),
    ))
}

pub async fn auth_login(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<CredentialsRequest>,
) -> ApiResult {
    check_auth_rate_limit(&state, &headers)?;
    let (display_name, username_lower) =
        validate_name(&payload.name).map_err(|m| err(StatusCode::BAD_REQUEST, m))?;
    let pin = validate_pin(&payload.pin).map_err(|m| err(StatusCode::BAD_REQUEST, m))?;

    let session_token = generate_token();
    let session_hash = hash_token(&session_token);
    let secure = state.cookie_secure.should_set_secure(&headers);
    let db = state.db.clone();
    let display_for_err = display_name.clone();

    let result = tokio::task::spawn_blocking(move || -> Result<UserRecord, &'static str> {
        let conn = db.lock().map_err(|_| "db")?;
        let Some(record) = find_user_by_name(&conn, &username_lower).map_err(|_| "db")? else {
            return Err("not_found");
        };
        let candidate = hash_pin(&pin, &record.pin_salt);
        if !constant_time_eq(&candidate, &record.pin_hash) {
            return Err("bad_pin");
        }
        create_session(&conn, &session_hash, &record.id, SESSION_TTL_SECS).map_err(|_| "db")?;
        Ok(UserRecord {
            id: record.id,
            display_name: record.display_name,
        })
    })
    .await
    .map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "Worker join error"))?;

    let user = match result {
        Ok(u) => u,
        Err("not_found") => {
            return Err(err(
                StatusCode::UNAUTHORIZED,
                format!("No account named '{display_for_err}' — tap Create instead"),
            ));
        }
        Err("bad_pin") => {
            return Err(err(StatusCode::UNAUTHORIZED, "Wrong PIN — try again"));
        }
        Err(_) => return Err(err(StatusCode::INTERNAL_SERVER_ERROR, "Database error")),
    };

    let cookie = build_session_cookie(&session_token, SESSION_TTL_SECS, secure);
    Ok(with_cookie(
        StatusCode::OK,
        cookie,
        json!({
            "authenticated": true,
            "userId": user.id,
            "displayName": user.display_name,
        }),
    ))
}

pub async fn auth_me(State(state): State<AppState>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    let user = require_user(&state, &headers).await?;
    Ok(Json(json!({
        "authenticated": true,
        "userId": user.id,
        "displayName": user.display_name,
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangePinRequest {
    pub current_pin: String,
    pub new_pin: String,
}

pub async fn auth_change_pin(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<ChangePinRequest>,
) -> ApiResult<Json<Value>> {
    check_auth_rate_limit(&state, &headers)?;
    let user = require_user(&state, &headers).await?;
    let current_pin = payload.current_pin.trim().to_string();
    if current_pin.is_empty() {
        return Err(err(StatusCode::BAD_REQUEST, "Enter your current PIN"));
    }
    let new_pin = validate_pin(&payload.new_pin).map_err(|m| err(StatusCode::BAD_REQUEST, m))?;
    let new_salt = generate_salt();
    let db = state.db.clone();
    let user_id = user.id.clone();

    let result = tokio::task::spawn_blocking(move || -> Result<(), &'static str> {
        let conn = db.lock().map_err(|_| "db")?;
        let Some(record) = find_user_by_id(&conn, &user_id).map_err(|_| "db")? else {
            return Err("missing");
        };
        let candidate = hash_pin(&current_pin, &record.pin_salt);
        if !constant_time_eq(&candidate, &record.pin_hash) {
            return Err("bad_pin");
        }
        let new_hash = hash_pin(&new_pin, &new_salt);
        update_user_pin(&conn, &user_id, &new_salt, &new_hash).map_err(|_| "db")?;
        Ok(())
    })
    .await
    .map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "Worker join error"))?;

    match result {
        Ok(()) => Ok(Json(json!({ "ok": true }))),
        Err("bad_pin") => Err(err(StatusCode::UNAUTHORIZED, "Current PIN is wrong")),
        Err("missing") => Err(err(StatusCode::NOT_FOUND, "Account not found")),
        Err(_) => Err(err(StatusCode::INTERNAL_SERVER_ERROR, "Database error")),
    }
}

pub async fn auth_logout(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    if let Some(token) = extract_session_cookie(&headers) {
        let token_hash = hash_token(&token);
        let db = state.db.clone();
        let _ = tokio::task::spawn_blocking(move || {
            if let Ok(conn) = db.lock() {
                let _ = delete_session(&conn, &token_hash);
            }
        })
        .await;
    }
    let secure = state.cookie_secure.should_set_secure(&headers);
    Ok(with_cookie(
        StatusCode::OK,
        build_clear_session_cookie(secure),
        json!({ "ok": true }),
    ))
}

pub async fn progress_get(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> ApiResult<Response> {
    let user = require_user(&state, &headers).await?;
    let db = state.db.clone();
    let user_id = user.id.clone();

    let data = tokio::task::spawn_blocking(move || -> rusqlite::Result<Option<String>> {
        let conn = db.lock().map_err(|_| rusqlite::Error::InvalidQuery)?;
        conn.query_row(
            "SELECT payload_json FROM user_profiles WHERE user_id = ?1",
            params![user_id],
            |row| row.get::<_, String>(0),
        )
        .optional()
    })
    .await
    .map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "Worker join error"))?
    .map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "Database error"))?;

    match data {
        Some(raw) => match serde_json::from_str::<Value>(&raw) {
            Ok(val) => Ok((
                StatusCode::OK,
                [(header::CACHE_CONTROL, "no-store")],
                Json(val),
            )
                .into_response()),
            Err(_) => Err(err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Stored profile JSON is corrupt",
            )),
        },
        None => Err(err(StatusCode::NOT_FOUND, "No saved progress yet")),
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct ProgressPutQuery {
    pub replace: Option<String>,
}

pub async fn progress_put(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<ProgressPutQuery>,
    Json(incoming): Json<ProfilePayload>,
) -> ApiResult<Response> {
    let user = require_user(&state, &headers).await?;
    let replace = matches!(query.replace.as_deref(), Some("1" | "true" | "yes"));
    let db = state.db.clone();
    let user_id = user.id.clone();
    let display_name = user.display_name.clone();

    let saved = tokio::task::spawn_blocking(move || -> Result<ProfilePayload, String> {
        let mut conn = db
            .lock()
            .map_err(|_| "database mutex poisoned".to_string())?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| format!("sqlite transaction failed: {e}"))?;

        let existing: Option<ProfilePayload> = if replace {
            None
        } else {
            tx.query_row(
                "SELECT payload_json FROM user_profiles WHERE user_id = ?1",
                params![&user_id],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| format!("sqlite query failed: {e}"))?
            .map(|raw| serde_json::from_str(&raw))
            .transpose()
            .map_err(|e| format!("stored profile JSON is corrupt: {e}"))?
        };

        let merged = merge_profiles(&display_name, existing, incoming);
        let serialized = serde_json::to_string(&merged)
            .map_err(|e| format!("failed to serialize profile: {e}"))?;

        tx.execute(
            "INSERT INTO user_profiles (user_id, payload_json, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(user_id) DO UPDATE SET
               payload_json = excluded.payload_json,
               updated_at = excluded.updated_at",
            params![&user_id, &serialized, &merged.updated_at],
        )
        .map_err(|e| format!("sqlite upsert failed: {e}"))?;

        tx.commit()
            .map_err(|e| format!("sqlite commit failed: {e}"))?;

        Ok(merged)
    })
    .await
    .map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "Worker join error"))?
    .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e))?;

    Ok((
        StatusCode::OK,
        [(header::CACHE_CONTROL, "no-store")],
        Json(saved),
    )
        .into_response())
}
