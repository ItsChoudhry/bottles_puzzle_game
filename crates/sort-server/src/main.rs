use sort_server::auth::{generate_salt, hash_pin, validate_name, validate_pin, CookieSecureMode};
use sort_server::{build_router, routes, AppState};
use std::net::SocketAddr;
use std::process::ExitCode;
use tokio::net::TcpListener;
use tracing::info;
use tracing_subscriber::EnvFilter;

fn env_non_empty(keys: &[&str], default: &str) -> String {
    for key in keys {
        if let Ok(val) = std::env::var(key) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
    }
    default.to_string()
}

fn resolve_db_path() -> String {
    env_non_empty(&["DATABASE_PATH", "BOTTLES_DB_PATH"], "./data/runtime/bottles.db")
}

fn resolve_web_dir() -> String {
    env_non_empty(&["STATIC_DIR", "BOTTLES_WEB_DIR"], "web/dist")
}

fn resolve_bind_addr() -> String {
    env_non_empty(&["BIND_ADDR", "BOTTLES_ADDR"], "0.0.0.0:8080")
}

fn run_reset_pin(args: &[String]) -> ExitCode {
    if args.len() != 2 {
        eprintln!("Usage: sort-server reset-pin <name> <new-pin>");
        return ExitCode::from(2);
    }
    let (_, username_lower) = match validate_name(&args[0]) {
        Ok(v) => v,
        Err(msg) => {
            eprintln!("Error: {msg}");
            return ExitCode::FAILURE;
        }
    };
    let new_pin = match validate_pin(&args[1]) {
        Ok(v) => v,
        Err(msg) => {
            eprintln!("Error: {msg}");
            return ExitCode::FAILURE;
        }
    };

    let db_path = resolve_db_path();
    let web_dir = resolve_web_dir();
    let state = match AppState::new(&db_path, &web_dir) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("Error opening database at {db_path}: {e}");
            return ExitCode::FAILURE;
        }
    };
    let conn = match state.db.lock() {
        Ok(c) => c,
        Err(_) => {
            eprintln!("Database lock error");
            return ExitCode::FAILURE;
        }
    };
    let Some(user) = (match routes::find_user_by_name(&conn, &username_lower) {
        Ok(u) => u,
        Err(e) => {
            eprintln!("Database error: {e}");
            return ExitCode::FAILURE;
        }
    }) else {
        eprintln!("No user found named '{}'.", args[0].trim());
        return ExitCode::FAILURE;
    };

    let salt = generate_salt();
    let hash = hash_pin(&new_pin, &salt);
    if let Err(e) = routes::update_user_pin(&conn, &user.id, &salt, &hash) {
        eprintln!("Failed to update PIN: {e}");
        return ExitCode::FAILURE;
    }
    println!("PIN reset for '{}'.", user.display_name);
    ExitCode::SUCCESS
}

#[tokio::main]
async fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str) == Some("reset-pin") {
        return run_reset_pin(&args[1..]);
    }

    let filter = EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| EnvFilter::new("sort_server=info,tower_http=info"));
    tracing_subscriber::fmt().with_env_filter(filter).init();

    let db_path = resolve_db_path();
    let web_dir = resolve_web_dir();
    let bind_addr = resolve_bind_addr();
    let cookie_secure = CookieSecureMode::from_env(std::env::var("COOKIE_SECURE").ok().as_deref());

    let addr: SocketAddr = match bind_addr.parse() {
        Ok(a) => a,
        Err(e) => {
            eprintln!("invalid bind address '{bind_addr}': {e}");
            return ExitCode::FAILURE;
        }
    };

    let state = match AppState::new_with_options(&db_path, &web_dir, cookie_secure) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("failed to initialize sort-server state: {e}");
            return ExitCode::FAILURE;
        }
    };
    info!(db = %db_path, static_dir = %web_dir, ?cookie_secure, "initialized sort-server");

    let app = build_router(state);

    let listener = match TcpListener::bind(addr).await {
        Ok(l) => l,
        Err(e) => {
            eprintln!("failed to bind {addr}: {e}");
            return ExitCode::FAILURE;
        }
    };
    info!(%addr, "listening");

    if let Err(e) = axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
    {
        eprintln!("sort-server exited with error: {e}");
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sig.recv().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
    info!("shutdown signal received, draining connections");
}
