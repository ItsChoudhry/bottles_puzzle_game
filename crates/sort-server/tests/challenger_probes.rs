use axum::{
    body::Body,
    http::{header, Method, Request, StatusCode},
};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use sort_server::{build_router, AppState};
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};
use tower::ServiceExt;

fn temp_test_dir(tag: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!(
        "bottles_challenger_{tag}_{}_{nanos}",
        std::process::id()
    ));
    std::fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

async fn read_json(res: axum::response::Response) -> Value {
    let bytes = res
        .into_body()
        .collect()
        .await
        .expect("collect body")
        .to_bytes();
    serde_json::from_slice(&bytes).expect("parse json")
}

#[tokio::test]
async fn concurrent_puts_preserve_monotonic_union_min_max_and_newest_settings() {
    let dir = temp_test_dir("concurrent_puts");
    let db_path = dir.join("bottles.db");
    let state = AppState::new(&db_path, &dir).expect("state");
    let app = build_router(state);

    let mut handles = Vec::new();
    for i in 0..16u64 {
        let app_clone = app.clone();
        handles.push(tokio::spawn(async move {
            // Task 15 has the strictly newest updatedAt, while lower tasks have better moves/times
            // on shared levels and unique disjoint levels.
            let sec = 10 + i;
            let best_moves_shared = 20 - (i % 10); // min across i=0..15 is 11 (at i=9)
            let best_time_shared = 5000 + ((15 - i) * 100); // min across i=0..15 is 5000 (at i=15)
            let solved_day = 28 - (i % 15); // earliest across i=0..15 is 14 (at i=14)
            let payload = json!({
                "name": "concurrent_wife",
                "updatedAt": format!("2026-07-01T12:00:{sec:02}.000Z"),
                "solved": {
                    "shared_level": {
                        "bestMoves": best_moves_shared,
                        "solvedAt": format!("2026-06-{solved_day:02}T10:00:00.000Z"),
                        "bestTimeMs": best_time_shared
                    },
                    format!("unique_level_{i}"): {
                        "bestMoves": 4 + i,
                        "solvedAt": "2026-06-20T00:00:00.000Z"
                    }
                },
                "settings": {
                    "winnerTask": i,
                    "profileName": "concurrent_wife"
                },
                "inProgress": {
                    "levelId": format!("wip_{i}"),
                    "mode": "journey"
                },
                "slotStats": {
                    "slot:1": { "fails": i, "restarts": 20 - i }
                },
                "attempts": {
                    "shared_level": i + 1
                }
            });

            let res = app_clone
                .oneshot(
                    Request::builder()
                        .method(Method::PUT)
                        .uri("/api/v1/profile/concurrent_wife")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(payload.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::OK);
        }));
    }

    for h in handles {
        h.await.expect("task should not panic");
    }

    let get_res = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/profile/concurrent_wife")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(get_res.status(), StatusCode::OK);
    let final_body = read_json(get_res).await;

    // All 16 unique levels + 1 shared level must be present
    let solved = final_body["solved"].as_object().unwrap();
    assert_eq!(solved.len(), 17);
    for i in 0..16u64 {
        assert!(solved.contains_key(&format!("unique_level_{i}")));
    }

    // Monotonic min/earliest on shared_level
    assert_eq!(solved["shared_level"]["bestMoves"], 11);
    assert_eq!(solved["shared_level"]["bestTimeMs"], 5000);
    assert_eq!(
        solved["shared_level"]["solvedAt"],
        "2026-06-14T10:00:00.000Z"
    );

    // Monotonic max on slotStats and attempts
    assert_eq!(final_body["slotStats"]["slot:1"]["fails"], 15);
    assert_eq!(final_body["slotStats"]["slot:1"]["restarts"], 20);
    assert_eq!(final_body["attempts"]["shared_level"], 16);

    // Strictly newest updatedAt (task 15) wins for settings and inProgress
    assert_eq!(final_body["updatedAt"], "2026-07-01T12:00:25.000Z");
    assert_eq!(final_body["settings"]["winnerTask"], 15);
    assert_eq!(final_body["inProgress"]["levelId"], "wip_15");

    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn rejects_path_traversal_oversized_names_and_returns_404_for_unknown_profiles() {
    let dir = temp_test_dir("traversal");
    let db_path = dir.join("bottles.db");
    let web_dir = dir.join("dist");
    std::fs::create_dir_all(&web_dir).unwrap();
    std::fs::write(web_dir.join("index.html"), "<!doctype html>").unwrap();
    // Place a secret file in parent of web_dir to verify static traversal cannot reach it
    std::fs::write(dir.join("secret.txt"), "TOP_SECRET").unwrap();

    let state = AppState::new(&db_path, &web_dir).expect("state");
    let app = build_router(state);

    // 1. Unknown 64-char valid profile -> 404
    let max_valid = "a".repeat(64);
    let r_404 = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/v1/profile/{max_valid}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(r_404.status(), StatusCode::NOT_FOUND);

    // 2. 65-char profile name -> 400
    let too_long = "a".repeat(65);
    let r_65 = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/v1/profile/{too_long}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(r_65.status(), StatusCode::BAD_REQUEST);

    // 3. Path traversal / encoded dots in profile name
    for bad_uri in [
        "/api/v1/profile/%2e%2e",
        "/api/v1/profile/%2e%2e%2fetc",
        "/api/v1/profile/..%5Cetc",
    ] {
        let r_get = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(bad_uri)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            r_get.status(),
            StatusCode::BAD_REQUEST,
            "Expected 400 for GET {bad_uri}"
        );

        let r_put = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::PUT)
                    .uri(bad_uri)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        r#"{"name":"x","updatedAt":"2026-01-01T00:00:00Z","solved":{},"settings":{}}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            r_put.status(),
            StatusCode::BAD_REQUEST,
            "Expected 400 for PUT {bad_uri}"
        );
    }

    // 4. Multi-segment `/api/v1/profile/../etc` hits `/api/{*rest}` -> 404
    let r_multi = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/profile/../etc")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(r_multi.status(), StatusCode::NOT_FOUND);

    // 5. Static path traversal must never leak `../secret.txt`
    for static_traversal in ["/../secret.txt", "/%2e%2e/secret.txt", "/assets/../secret.txt"] {
        let r_stat = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(static_traversal)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let body_bytes = r_stat.into_body().collect().await.unwrap().to_bytes();
        let text = String::from_utf8_lossy(&body_bytes);
        assert!(
            !text.contains("TOP_SECRET"),
            "Static traversal {static_traversal} leaked parent file!"
        );
    }

    let _ = std::fs::remove_dir_all(&dir);
}
