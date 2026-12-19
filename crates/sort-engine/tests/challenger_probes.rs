use std::fs;
use std::path::Path;

use serde::Deserialize;
use serde_json::json;
use sort_engine::level::parse_level;
use sort_engine::{
    solve_json, solve_level, validate_json, BlockerKind, BottleObstacle, CanonicalBottle,
    CanonicalCell, CanonicalLevel, EngineAction, EngineEvent, Game, GridPos, IssueSeverity,
};

fn repo_root() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .parent()
        .unwrap()
}

fn load_real_level(id: &str) -> String {
    let path = repo_root()
        .join("data/levels/by-id")
        .join(format!("{id}.json"));
    fs::read_to_string(&path).unwrap_or_else(|e| panic!("Failed to read {}: {e}", path.display()))
}

fn cell(color: i32) -> Option<CanonicalCell> {
    Some(CanonicalCell {
        color,
        hidden: false,
        kind: 1,
    })
}

fn hidden_cell(color: i32) -> Option<CanonicalCell> {
    Some(CanonicalCell {
        color,
        hidden: true,
        kind: 2,
    })
}

fn curtain(obj_ci: i32) -> BottleObstacle {
    BottleObstacle {
        kind: 4,
        color: 0,
        params: json!({ "Obj": { "Id": 0, "CI": obj_ci, "TA": 4 } }),
    }
}

fn clay() -> BottleObstacle {
    BottleObstacle {
        kind: 6,
        color: -1,
        params: json!({}),
    }
}

fn plaster() -> BottleObstacle {
    BottleObstacle {
        kind: 7,
        color: 0,
        params: json!({}),
    }
}

fn make_bottle(
    index: usize,
    x: f32,
    y: f32,
    cells: Vec<Option<CanonicalCell>>,
    obstacles: Vec<BottleObstacle>,
) -> CanonicalBottle {
    let capacity = cells.len();
    CanonicalBottle {
        index,
        pos: GridPos { x, y, z: 0.0 },
        capacity,
        cells,
        cell_overlays: Vec::new(),
        obstacles,
        overlay: None,
    }
}

fn make_level(id: &str, color_count: u8, bottles: Vec<CanonicalBottle>) -> CanonicalLevel {
    CanonicalLevel {
        id: id.to_string(),
        pool: "test".to_string(),
        family: Some(1),
        difficulty: Some([1, 1]),
        color_count,
        hidden_color_count: 0,
        muc: None,
        bottles,
        raw: json!({}),
    }
}

/// Probe 1: Extra bottle used + two partial monochromatic bottles of the same colour
/// (`[Red, Red, null, null]` + `[Red, Red, null, null]`).
/// Every bottle must be completed or empty to win: does NOT prematurely win, does NOT lock/stuck, and allows merging to win.
#[test]
fn extra_bottle_two_partial_monochromatic_same_color_does_not_stuck_and_wins_on_merge() {
    let level = make_level(
        "partial_mono_extra",
        2,
        vec![
            make_bottle(0, 0.0, 0.0, vec![cell(1), cell(1), cell(2), cell(2)], vec![]),
            make_bottle(1, 2.0, 0.0, vec![cell(2), cell(2), cell(1), cell(1)], vec![]),
            make_bottle(2, 4.0, 0.0, vec![None, None, None, None], vec![]),
        ],
    );

    let mut game = Game::from_level(level).unwrap();
    let s_extra = game.add_extra_bottle(0);
    assert_eq!(s_extra.extra_bottles_added, 1);

    // Move Red(1) from bottle 1 -> empty bottle 2: [1, 1, null, null]
    assert!(game.try_pour(1, 2).ok);
    // Complete Blue(2) from bottle 0 -> bottle 1: bottle 1 becomes [2,2,2,2] (completed)
    let blue_done = game.try_pour(0, 1);
    assert!(blue_done.ok);
    assert!(blue_done.state.bottles[1].completed);

    // Pour Red(1) from bottle 0 -> extra bottle 3: [1, 1, null, null]
    let split = game.try_pour(0, 3);
    assert!(split.ok);
    // Now bottle 0 is empty, bottle 1 is completed, bottle 2 is [1, 1, null, null],
    // bottle 3 (extra) is [1, 1, null, null].
    assert!(!split.state.won, "Two partial [1,1,-,-] bottles are not completed yet");
    assert!(!split.state.stuck, "Player must be able to merge partial monochromatic bottles");
    assert!(
        game.legal_moves()
            .iter()
            .any(|m| (m.from == 2 && m.to == 3) || (m.from == 3 && m.to == 2)),
        "Legal moves must include merging partial monochromatic bottles"
    );

    // Merge bottle 3 -> bottle 2 -> completes bottle 2 and wins!
    let merged = game.try_pour(3, 2);
    assert!(merged.ok);
    assert!(merged.state.bottles[2].completed);
    assert!(merged.state.won);
    assert!(merged
        .events
        .iter()
        .any(|e| matches!(e, EngineEvent::Won { .. })));
}

/// Probe 2: Determinism of solve(), hint(), and replay() across representative Release 1 levels.
#[test]
fn solve_hint_and_replay_are_strictly_deterministic() {
    let ids = [
        "magicsort_magicsort2_difficulty1-1",          // Core
        "v3magicsort_v3magicsort7_difficulty1-3",       // Hidden
        "v3magicsort_v3magicsort20_difficulty1-5",      // Curtain
        "v3magicsort_v3magicsort60_difficulty1-5",      // Clay
        "iapmagicsort_iapmagicsort110_difficulty1-4",   // Plaster + Clay
        "iapmagicsort_iapmagicsort71_difficulty1-5",    // Curtain + Clay + Hidden
        "daily_daily34_difficulty4-5",                  // Daily Tall + Hidden
    ];

    for id in ids {
        let raw = load_real_level(id);
        let level = parse_level(&raw).unwrap();

        let report_a = solve_level(&level, 300_000);
        let report_b = solve_level(&level, 300_000);
        assert!(report_a.solved, "Expected {id} to solve: {report_a:?}");
        assert_eq!(report_a.moves, report_b.moves, "solve() moves nondeterministic for {id}");
        assert_eq!(
            report_a.nodes_explored, report_b.nodes_explored,
            "solve() nodes_explored nondeterministic for {id}"
        );

        let g1 = Game::from_level(level.clone()).unwrap();
        let g2 = Game::from_level(level.clone()).unwrap();
        assert_eq!(g1.hint(300_000), g2.hint(300_000), "hint() nondeterministic for {id}");

        let actions: Vec<EngineAction> = report_a
            .moves
            .iter()
            .map(|m| EngineAction::Pour {
                from: m.from,
                to: m.to,
            })
            .collect();
        let r1 = Game::replay(level.clone(), &actions).unwrap();
        let r2 = Game::replay(level, &actions).unwrap();
        assert!(r1.state().won);
        assert_eq!(
            serde_json::to_string(&r1.state()).unwrap(),
            serde_json::to_string(&r2.state()).unwrap(),
            "replay() state nondeterministic for {id}"
        );
    }
}

#[derive(Deserialize)]
struct Coverage {
    #[serde(default)]
    deferred: Vec<String>,
}

/// Probe 3: Unsupported mechanic boundary (CBIM 22, OVBIM 21/26, OBIM 15/17/18/37,
/// capacity 1/10/11/16, CI 13/17..21, MUC) rejects cleanly without panicking.
#[test]
fn deferred_levels_never_panic_and_unsupported_mechanics_reject_cleanly() {
    let synthetic_unsupported: Vec<(&str, CanonicalLevel)> = vec![
        (
            "cap_1_and_obim_18",
            CanonicalLevel {
                id: "unsupported_cap1_obim18".to_string(),
                pool: "test".to_string(),
                family: None,
                difficulty: None,
                color_count: 1,
                hidden_color_count: 0,
                muc: None,
                bottles: vec![CanonicalBottle {
                    index: 0,
                    pos: GridPos { x: 0.0, y: 0.0, z: 0.0 },
                    capacity: 1,
                    cells: vec![cell(0)],
                    cell_overlays: vec![],
                    obstacles: vec![BottleObstacle { kind: 18, color: 0, params: json!({}) }],
                    overlay: None,
                }],
                raw: json!({}),
            },
        ),
        (
            "cap_10",
            CanonicalLevel {
                id: "unsupported_cap10".to_string(),
                pool: "test".to_string(),
                family: None,
                difficulty: None,
                color_count: 1,
                hidden_color_count: 0,
                muc: None,
                bottles: vec![CanonicalBottle {
                    index: 0,
                    pos: GridPos { x: 0.0, y: 0.0, z: 0.0 },
                    capacity: 10,
                    cells: vec![None; 10],
                    cell_overlays: vec![],
                    obstacles: vec![],
                    overlay: None,
                }],
                raw: json!({}),
            },
        ),
        (
            "cbim_22_ovbim_21_muc_ci_13",
            CanonicalLevel {
                id: "unsupported_overlays_muc_ci13".to_string(),
                pool: "test".to_string(),
                family: None,
                difficulty: None,
                color_count: 1,
                hidden_color_count: 0,
                muc: Some(0),
                bottles: vec![CanonicalBottle {
                    index: 0,
                    pos: GridPos { x: 0.0, y: 0.0, z: 0.0 },
                    capacity: 4,
                    cells: vec![cell(13), cell(13), cell(13), cell(13)],
                    cell_overlays: vec![sort_engine::CellOverlay {
                        slot: 0,
                        data: json!({ "Id": 22, "KLT": 1 }),
                    }],
                    obstacles: vec![],
                    overlay: Some(sort_engine::BottleOverlay {
                        kind: 21,
                        params: json!({ "KLT": 3 }),
                    }),
                }],
                raw: json!({}),
            },
        ),
        (
            "obim_15_17_37",
            CanonicalLevel {
                id: "unsupported_obim".to_string(),
                pool: "test".to_string(),
                family: None,
                difficulty: None,
                color_count: 1,
                hidden_color_count: 0,
                muc: None,
                bottles: vec![
                    make_bottle(
                        0,
                        0.0,
                        0.0,
                        vec![cell(0), cell(0), cell(0), cell(0)],
                        vec![BottleObstacle { kind: 15, color: 0, params: json!({}) }],
                    ),
                    make_bottle(
                        1,
                        2.0,
                        0.0,
                        vec![cell(0), cell(0), cell(0), cell(0)],
                        vec![BottleObstacle { kind: 17, color: 0, params: json!({}) }],
                    ),
                    make_bottle(
                        2,
                        4.0,
                        0.0,
                        vec![cell(0), cell(0), cell(0), cell(0)],
                        vec![BottleObstacle { kind: 37, color: 0, params: json!({}) }],
                    ),
                ],
                raw: json!({}),
            },
        ),
    ];

    for (tag, lvl) in synthetic_unsupported {
        let raw = serde_json::to_string(&lvl).unwrap();
        let issues = validate_json(&raw);
        assert!(
            issues.iter().any(|i| i.severity == IssueSeverity::Error),
            "Expected unsupported level ({tag}) to have error-level validation issue, got {issues:?}"
        );
        assert!(
            Game::from_json(&raw).is_err(),
            "Expected Game::from_json({tag}) to fail cleanly"
        );
        let report = solve_json(&raw, 1_000);
        assert!(!report.solved, "Expected solve_json({tag}) not to solve");
        assert!(report.reason.is_some());
    }

    // Also sweep any optional deferred levels present on disk
    let cov_path = repo_root().join("data/levels/coverage.json");
    if let Ok(cov_raw) = fs::read_to_string(&cov_path) {
        if let Ok(cov) = serde_json::from_str::<Coverage>(&cov_raw) {
            for lid in &cov.deferred {
                let path = repo_root()
                    .join("data/levels/by-id")
                    .join(format!("{lid}.json"));
                let Ok(raw) = fs::read_to_string(&path) else {
                    continue;
                };
                let issues = validate_json(&raw);
                let has_error = issues.iter().any(|i| i.severity == IssueSeverity::Error);
                let game_res = Game::from_json(&raw);
                if has_error {
                    assert!(game_res.is_err(), "Deferred {lid} had validation errors but loaded");
                    let report = solve_json(&raw, 100);
                    assert!(!report.solved);
                    assert!(report.reason.is_some());
                } else {
                    assert!(
                        game_res.is_ok(),
                        "Structurally valid deferred {lid} failed to load: {:?}",
                        game_res.err()
                    );
                }
            }
        }
    }
}

/// Probe 4: Undo / restart invariants across Plaster epsilon (|y1 - y2| < 0.05),
/// Curtain multi-unlock, Clay Two-Clay Guard, ? multi-cell reveal, and extra bottles.
#[test]
fn undo_and_restart_invariants_across_plaster_epsilon_curtain_clay_hidden_and_extra() {
    // Part A: Plaster epsilon boundary (`|4.00 - 4.04| = 0.04 < 0.05` breaks;
    // `|4.00 - 4.06| = 0.06 >= 0.05` does NOT break!)
    let epsilon_level = make_level(
        "plaster_epsilon_boundary",
        3,
        vec![
            // Row at y ~ 4.0: bottle 0 (y=4.00) and bottle 1 (y=4.04, Plaster) -> SAME ROW
            make_bottle(0, 0.0, 4.00, vec![cell(1), cell(1), cell(1), None], vec![]),
            make_bottle(
                1,
                2.0,
                4.04,
                vec![cell(2), cell(2), cell(2), cell(2)],
                vec![plaster()],
            ),
            // Different row at y = 4.06 (diff from 4.00 is 0.06 >= 0.05) -> NOT SAME ROW
            make_bottle(2, 4.0, 4.06, vec![cell(3), cell(3), cell(3), None], vec![]),
            make_bottle(
                3,
                6.0,
                4.06,
                vec![cell(2), cell(2), None, None],
                vec![plaster()],
            ),
            // Helpers at y = 0.0
            make_bottle(4, 0.0, 0.0, vec![cell(1), None, None, None], vec![]),
            make_bottle(5, 2.0, 0.0, vec![cell(3), None, None, None], vec![]),
        ],
    );

    let mut g_eps = Game::from_level(epsilon_level).unwrap();
    // Completing bottle 0 (y=4.00) breaks Plaster on bottle 1 (y=4.04, diff=0.04 < 0.05)
    let r1 = g_eps.try_pour(4, 0);
    assert!(r1.ok);
    assert!(!r1.state.bottles[1].hides_contents);
    assert!(r1.state.bottles[1].obstacles.is_empty());
    assert!(r1.events.contains(&EngineEvent::ObstacleBroken {
        bottle: 1,
        obstacle_type: 7,
        kind: BlockerKind::Plaster,
        color: None,
    }));

    // Undo restores Plaster on bottle 1
    let u1 = g_eps.undo();
    assert!(u1.ok);
    assert!(u1.state.bottles[1].hides_contents);
    assert_eq!(u1.state.bottles[1].obstacles.len(), 1);

    // Completing bottle 2 (y=4.06) breaks Plaster on bottle 3 (y=4.06), NOT bottle 1 (y=4.04? Wait: |4.06 - 4.04| = 0.02,
    // wait: rows group sequentially by min y: row0 starts at y=4.00 -> includes 4.04; row1 starts at y=4.06 -> includes 4.06;
    // in row1, bottle 2 is at col 0, bottle 3 is at col 1, so bottle 2 DOES NOT neighbor bottle 1!)
    let r2 = g_eps.try_pour(5, 2);
    assert!(r2.ok);
    assert!(
        r2.state.bottles[1].hides_contents,
        "Bottle 1 (row 0, y=4.04) must remain Plaster-locked when bottle 2 (row 1, y=4.06) completes"
    );
    assert!(
        !r2.state.bottles[3].hides_contents,
        "Bottle 3 (row 1, y=4.06) must unlock when bottle 2 (row 1, y=4.06) completes"
    );

    // Part B: Clay Two-Clay Guard + dynamic unlock + undo/restart
    // Bottle 0: [1, 1, -, -] (no Clay)
    // Bottle 1: [2, 2, 2, -] (Clay, top=2)
    // Bottle 2: [1, 1, -, -] (Clay, top=1)
    // Bottle 3: [3, 1, -, -] (Clay, top=1) -> blocks 0 -> 2 via Two-Clay Guard!
    // Bottle 4: [2, -, -, -] (no Clay)
    // Pouring 4 -> 1 completes Bottle 1 (Clay breaks), wait: we need Bottle 3 to break Clay so 0 -> 2 unblocks!
    // Setup: Bottle 3 = [1, 1, 1, -] (Clay, top=1), Bottle 2 = [1, -, -, -] (Clay, top=1), Bottle 0 = [1, 1, -, -] (no Clay), Bottle 4 = [1, -, -, -]?
    // Better: Bottle 0 = [1, 1, -, -], Bottle 1 = [2, 2, -, -] (Clay), Bottle 2 = [3, 2, -, -] (Clay), Bottle 4 = [2, 2, -, -]?
    // Actually: Bottle 0 = [3, 2, -, -] (no Clay), Bottle 1 = [2, 2, -, -] (Clay), Bottle 2 = [1, 1, 2, -] (Clay),
    // Wait: while both 1 and 2 have top=2 and Clay, 0 CANNOT pour 2 into 1 or 2!
    // Give Bottle 0 = [2, 3, -, -] (top=3), Bottle 1 = [3, 3, 3, -] (Clay, top=3), Bottle 2 = [2, 2, -, -] (Clay, top=2).
    // No, Two-Clay Guard triggers when ANOTHER Clay bottle shares origin.top_color:
    // Bottle 0 = [1, 2, -, -] (top=2), Bottle 1 = [2, 2, -, -] (Clay, top=2), Bottle 2 = [3, 2, -, -] (Clay, top=2) -> 0 -> 1 AND 0 -> 2 are BOTH blocked!
    // Give Bottle 3 = [1, 1, 1, -] (no Clay), wait: we also need a 3rd color 2 source: Bottle 0 = [2, 2, -, -], Bottle 4 = [3, 3, 3, -] ->
    // Wait: simpler! Give Bottle 1 = [1, 2, 2, -] (Clay? No, Clay can't pour out).
    // If Bottle 2 has [3, 3, 3, -] (Clay? No, if Bottle 2 has [2, 2, 2, -] Clay and Bottle 1 has [2, 2, -, -] Clay, how could one complete? From Bottle 0 = [2, 2, -, -]!)
    //Wait: if Bottle 0 has 2, Bottle 1 has Clay+top=2, Bottle 2 has Clay+top=2, neither 1 nor 2 can receive 2!
    // How CAN a Two-Clay Guard unblock dynamically? When Bottle 2 has [2, 3, 3, -] (top=3), wait: no, when Bottle 2 is [3, 2] -> receives something? No, it can't receive 2!
    // Wait: what if Bottle 0 has top=1 (can pour 1 into Bottle 2 which has Clay + [1, 1, 1]?), AND Bottle 1 has Clay + [1, 1, 1]?
    // Wait: if Bottle 1 has Clay + [2, 1] and Bottle 2 has Clay + [1, 1] -> neither can receive 1!
    // Wait: what if Bottle 4 pours into Bottle 2? No, ANY origin pouring color 1 into Bottle 2 is blocked while Bottle 1 has Clay + top=1!
    // Ah! What if Bottle 1 has Clay + [2, 2, 2, -] and Bottle 2 has Clay + [1, 2, -, -]? No, 1 also has top=2!
    // What if Bottle 1 has Clay + [1, 2, -, -] (top=2), Bottle 2 has Clay + [3, 3, 3, -] (top=3), and Bottle 3 pours 3 into Bottle 2 -> Bottle 2 completes -> now Bottle 2 is empty (or completed, Clay broken), Wait: before Bottle 2 completed, its top was 3, not 2!
    // Oh!! What if Bottle 0 has top=2, Bottle 1 has Clay + [2, 2], Bottle 2 has Clay + [2, 2] -> THAT IS A DEADLOCK unless you break Clay? No, Clay ONLY breaks on self-completion! So in solvable levels, Two-Clay Guard prevents creating a deadlock by pouring a color into a SECOND Clay bottle when a FIRST Clay bottle already has that color on top (e.g. Bottle 1 = Clay[2, 2], Bottle 2 = Clay[] empty! Pouring 2 into empty Clay Bottle 2 is blocked because Clay Bottle 1 already has top=2!).
    // YES! Empty Clay Bottle 2 is blocked for color 2 while Clay Bottle 1 has top=2; once Bottle 1 completes (breaks Clay), Bottle 2 (empty Clay) CAN receive color 2, and undo restores Clay on Bottle 1 & re-engages the guard!
    let clay_guard_level = make_level(
        "clay_guard_dynamic_undo",
        1,
        vec![
            make_bottle(0, 0.0, 0.0, vec![cell(2), cell(2), None, None], vec![]),
            make_bottle(1, 2.0, 0.0, vec![cell(2), cell(2), None, None], vec![clay()]),
            make_bottle(2, 4.0, 0.0, vec![None, None, None, None], vec![clay()]),
            make_bottle(3, 6.0, 0.0, vec![cell(2), cell(2), None, None], vec![]),
            make_bottle(4, 8.0, 0.0, vec![cell(2), cell(2), None, None], vec![]),
        ],
    );
    let mut g_clay = Game::from_level(clay_guard_level).unwrap();
    // Bottle 3 (top=2) CANNOT pour into empty Clay bottle 2 because Clay bottle 1 has top=2!
    assert!(!g_clay.try_pour(3, 2).ok);
    // Bottle 0 CAN pour 2 into Clay bottle 1 -> completes bottle 1 and breaks Clay on bottle 1!
    let c_res = g_clay.try_pour(0, 1);
    assert!(c_res.ok);
    assert!(c_res.state.bottles[1].completed);
    assert!(c_res.state.bottles[1].obstacles.is_empty());
    // Now bottle 3 (top=2) CAN pour into empty Clay bottle 2!
    assert!(g_clay.try_pour(3, 2).ok);
    // Undo restores the 3 -> 2 pour (single per-attempt undo); second undo is rejected
    let u = g_clay.undo();
    assert!(u.ok);
    assert_eq!(u.state.undo_remaining, 0);
    assert!(!u.state.can_undo);
    assert!(!g_clay.undo().ok);
    // Restart restores Clay on bottle 1 & re-engages Two-Clay Guard blocking 3 -> 2
    g_clay.restart();
    assert!(!g_clay.try_pour(3, 2).ok);

    // Part C: Combined Curtain multi-unlock + Clay break + ? multi-cell reveal + Extra Bottle + Undo/Restart

    let full_combo = make_level(
        "full_combo_invariants",
        3,
        vec![
            // 0: [1(?), 1(?), 2, 2]
            make_bottle(
                0,
                0.0,
                0.0,
                vec![hidden_cell(1), hidden_cell(1), cell(2), cell(2)],
                vec![],
            ),
            // 1: [2, 2, null, null] + Clay
            make_bottle(1, 2.0, 0.0, vec![cell(2), cell(2), None, None], vec![clay()]),
            // 2: [3, 3, null, null] + Curtain(Obj.CI = 2)
            make_bottle(
                2,
                4.0,
                0.0,
                vec![cell(3), cell(3), None, None],
                vec![curtain(2)],
            ),
            // 3: [3, 3, null, null] + Curtain(Obj.CI = 2)
            make_bottle(
                3,
                6.0,
                0.0,
                vec![cell(3), cell(3), None, None],
                vec![curtain(2)],
            ),
            // 4: [1, 1, null, null]
            make_bottle(4, 8.0, 0.0, vec![cell(1), cell(1), None, None], vec![]),
        ],
    );

    let mut game = Game::from_level(full_combo).unwrap();
    // Step 1: add extra bottle
    let s1 = game.add_extra_bottle(0);
    assert_eq!(s1.bottles.len(), 6);

    // Step 2: pour 0 -> 1:
    // - moves 2 units of color 2
    // - reveals [0, 1] of color 1 in bottle 0 simultaneously (multi-cell ? reveal)
    // - completes bottle 1 (color 2)
    // - breaks Clay on bottle 1
    // - unlocks BOTH Curtains on bottles 2 & 3 simultaneously (multi-unlock)
    let r = game.try_pour(0, 1);
    assert!(r.ok);
    assert!(r.events.contains(&EngineEvent::Revealed {
        bottle: 0,
        cells: vec![0, 1],
        color: 1,
    }));
    assert!(r.events.contains(&EngineEvent::ObstacleBroken {
        bottle: 1,
        obstacle_type: 6,
        kind: BlockerKind::Clay,
        color: None,
    }));
    assert!(r.events.contains(&EngineEvent::ObstacleBroken {
        bottle: 2,
        obstacle_type: 4,
        kind: BlockerKind::Curtain,
        color: Some(2),
    }));
    assert!(r.events.contains(&EngineEvent::ObstacleBroken {
        bottle: 3,
        obstacle_type: 4,
        kind: BlockerKind::Curtain,
        color: Some(2),
    }));
    assert!(!r.state.bottles[2].hides_contents);
    assert!(!r.state.bottles[3].hides_contents);
    assert_eq!(r.state.bottles[0].cells[0], cell(1));
    assert_eq!(r.state.bottles[0].cells[1], cell(1));

    // Verify replay with Extra + Pour matches state identically
    let replayed = Game::replay(
        make_level(
            "full_combo_invariants",
            3,
            vec![
                make_bottle(
                    0,
                    0.0,
                    0.0,
                    vec![hidden_cell(1), hidden_cell(1), cell(2), cell(2)],
                    vec![],
                ),
                make_bottle(1, 2.0, 0.0, vec![cell(2), cell(2), None, None], vec![clay()]),
                make_bottle(
                    2,
                    4.0,
                    0.0,
                    vec![cell(3), cell(3), None, None],
                    vec![curtain(2)],
                ),
                make_bottle(
                    3,
                    6.0,
                    0.0,
                    vec![cell(3), cell(3), None, None],
                    vec![curtain(2)],
                ),
                make_bottle(4, 8.0, 0.0, vec![cell(1), cell(1), None, None], vec![]),
            ],
        ),
        &[
            EngineAction::Extra { capacity: Some(0) },
            EngineAction::Pour { from: 0, to: 1 },
        ],
    )
    .unwrap();
    assert_eq!(
        serde_json::to_string(&replayed.state()).unwrap(),
        serde_json::to_string(&r.state).unwrap()
    );

    // Undo Step 2 (last pour): reverts ? reveal, completion, Clay break, AND both Curtain unlocks
    // (Extra bottle remains since Undo is pour-only and 1-use)
    let u2 = game.undo();
    assert!(u2.ok);
    assert_eq!(u2.state.undo_remaining, 0);
    assert!(!u2.state.can_undo);
    assert_eq!(u2.state.bottles[0].cells[0], hidden_cell(1));
    assert_eq!(u2.state.bottles[0].cells[1], hidden_cell(1));
    assert!(!u2.state.bottles[1].completed);
    assert_eq!(u2.state.bottles[1].obstacles.len(), 1);
    assert!(u2.state.bottles[2].hides_contents);
    assert!(u2.state.bottles[3].hides_contents);
    assert_eq!(u2.state.bottles[2].obstacles.len(), 1);
    assert_eq!(u2.state.bottles[3].obstacles.len(), 1);
    assert_eq!(u2.state.bottles.len(), 6);

    // Second undo is unavailable (extra bottle is not undoable & undo_remaining == 0)
    assert!(!game.undo().ok);

    // Re-apply pour and test restart() clears everything including helper counts
    assert!(game.try_pour(0, 1).ok);
    let restarted = game.restart();
    assert_eq!(restarted.moves, 0);
    assert_eq!(restarted.bottles.len(), 5);
    assert_eq!(restarted.extra_bottles_added, 0);
    assert_eq!(restarted.undo_remaining, 1);
    assert_eq!(restarted.shuffle_remaining, 3);
    assert_eq!(restarted.add_bottle_remaining, 1);
    assert!(!restarted.can_undo);
    assert_eq!(restarted.bottles[0].cells[0], hidden_cell(1));
    assert!(restarted.bottles[2].hides_contents);
    assert!(restarted.bottles[3].hides_contents);
    assert_eq!(restarted.bottles[1].obstacles.len(), 1);
}

/// Probe 5: Boundary error handling for out-of-bounds indices, invalid replay, and terminal hints.
#[test]
fn boundary_error_handling_never_panics() {
    let level = make_level(
        "bounds",
        1,
        vec![
            make_bottle(0, 0.0, 0.0, vec![cell(1), cell(1), cell(1), None], vec![]),
            make_bottle(1, 2.0, 0.0, vec![cell(1), None, None, None], vec![]),
        ],
    );
    let mut game = Game::from_level(level.clone()).unwrap();

    // Out-of-bounds indices
    assert!(!game.try_pour(99, 0).ok);
    assert!(!game.try_pour(0, 99).ok);
    assert!(!game.try_pour(0, 0).ok);

    // Win and verify hint() returns None and legal_moves() is empty
    assert!(game.try_pour(1, 0).ok);
    assert!(game.state().won);
    assert!(game.legal_moves().is_empty());
    assert_eq!(game.hint(100), None);
    assert!(!game.try_pour(0, 1).ok);

    // Invalid replay action fails cleanly
    let bad_replay = Game::replay(level, &[EngineAction::Pour { from: 0, to: 99 }]);
    assert!(bad_replay.is_err());
}
