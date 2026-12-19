use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use serde::Deserialize;
use serde_json::json;
use sort_engine::level::parse_level;
use sort_engine::{
    solve_json, solve_level, validate_json, BottleObstacle, BottleOverlay, CanonicalBottle,
    CanonicalCell, CanonicalLevel, CellOverlay, EngineAction, EngineEvent, Game, GridPos,
    IssueSeverity,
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

fn make_bottle(index: usize, x: f32, y: f32, cells: Vec<Option<CanonicalCell>>) -> CanonicalBottle {
    let capacity = cells.len();
    CanonicalBottle {
        index,
        pos: GridPos { x, y, z: 0.0 },
        capacity,
        cells,
        cell_overlays: Vec::new(),
        obstacles: Vec::new(),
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

#[test]
fn multi_unit_partial_pour_and_completion() {
    // Bottle 0: [1, 2, 2, 2] (top run = 3 of color 2)
    // Bottle 1: [2, 2, null, null] (2 empty)
    let level = make_level(
        "partial_pour",
        2,
        vec![
            make_bottle(0, 0.0, 0.0, vec![cell(1), cell(2), cell(2), cell(2)]),
            make_bottle(1, 2.0, 0.0, vec![cell(2), cell(2), None, None]),
            make_bottle(2, 4.0, 0.0, vec![cell(1), cell(1), cell(1), None]),
            make_bottle(3, 6.0, 0.0, vec![None, None, None, None]),
        ],
    );

    let mut game = Game::from_level(level).unwrap();
    let res = game.try_pour(0, 1);
    assert!(res.ok);
    assert_eq!(res.amount, 2);
    assert_eq!(res.state.moves, 1);
    assert!(res.state.bottles[1].completed);
    assert_eq!(
        res.state.bottles[0].cells,
        vec![cell(1), cell(2), None, None]
    );
    assert_eq!(
        res.state.bottles[1].cells,
        vec![cell(2), cell(2), cell(2), cell(2)]
    );

    assert_eq!(
        res.events,
        vec![
            EngineEvent::Poured {
                from: 0,
                to: 1,
                color: 2,
                amount: 2,
                from_top_after: 2,
                to_top_after: 4,
            },
            EngineEvent::BottleCompleted {
                bottle: 1,
                color: 2,
            },
        ]
    );
}

#[test]
fn mismatched_pour_rejected() {
    let level = make_level(
        "mismatch",
        3,
        vec![
            make_bottle(0, 0.0, 0.0, vec![cell(1), cell(2), None, None]),
            make_bottle(1, 2.0, 0.0, vec![cell(3), None, None, None]),
        ],
    );
    let mut game = Game::from_level(level).unwrap();
    let res = game.try_pour(0, 1);
    assert!(!res.ok);
    assert_eq!(res.amount, 0);
    assert!(res.events.is_empty());
    assert_eq!(res.state.moves, 0);
    assert!(!res.state.can_undo);
}

#[test]
fn completed_bottle_is_locked() {
    let level = make_level(
        "completed_lock",
        1,
        vec![
            make_bottle(0, 0.0, 0.0, vec![cell(5), cell(5), cell(5), None]),
            make_bottle(1, 2.0, 0.0, vec![cell(5), None, None, None]),
            make_bottle(2, 4.0, 0.0, vec![cell(2), cell(2), None, None]),
            make_bottle(3, 6.0, 0.0, vec![cell(2), cell(2), None, None]),
        ],
    );

    let mut game = Game::from_level(level).unwrap();
    let res = game.try_pour(1, 0);
    assert!(res.ok);
    assert!(res.state.bottles[0].completed);

    // Completed bottle cannot pour out into empty bottle 1
    let from_completed = game.try_pour(0, 1);
    assert!(!from_completed.ok);

    // Nothing can pour into completed bottle 0
    assert!(!game.legal_moves().iter().any(|m| m.from == 0 || m.to == 0));
}

#[test]
fn stuck_detection_and_extra_bottle_rescue() {
    let level = make_level(
        "stuck_board",
        2,
        vec![
            make_bottle(0, 0.0, 0.0, vec![cell(1), cell(2), cell(1), cell(2)]),
            make_bottle(1, 2.0, 0.0, vec![cell(2), cell(1), cell(2), cell(1)]),
        ],
    );

    let mut game = Game::from_level(level).unwrap();
    let s0 = game.state();
    assert!(!s0.won);
    assert!(s0.stuck);
    assert!(game.legal_moves().is_empty());

    // Add extra bottle (capacity 0 defaults to 4, isExtra=true, isLongBottle=false)
    let s1 = game.add_extra_bottle(0);
    assert_eq!(s1.extra_bottles_added, 1);
    assert_eq!(s1.add_bottle_remaining, 0);
    assert_eq!(s1.bottles.len(), 3);
    assert!(s1.bottles[2].is_extra);
    assert!(!s1.bottles[2].is_long_bottle);
    assert_eq!(s1.bottles[2].capacity, 4);
    assert!(!s1.stuck);
    assert!(!s1.can_undo, "Adding an extra bottle is not undoable");

    // Undo does NOT revert add_extra_bottle
    let undone = game.undo();
    assert!(!undone.ok);
    assert_eq!(undone.state.bottles.len(), 3);
    assert_eq!(undone.state.extra_bottles_added, 1);

    // Calling add_extra_bottle again when exhausted is a no-op
    let s2 = game.add_extra_bottle(0);
    assert_eq!(s2.bottles.len(), 3);
    assert_eq!(s2.extra_bottles_added, 1);
    assert_eq!(s2.add_bottle_remaining, 0);
}

#[test]
fn snapshot_undo_and_restart() {
    let level = make_level(
        "undo_restart",
        2,
        vec![
            make_bottle(0, 0.0, 0.0, vec![cell(1), cell(2), cell(2), cell(2)]),
            make_bottle(1, 2.0, 0.0, vec![cell(2), None, None, None]),
            make_bottle(2, 4.0, 0.0, vec![cell(1), cell(1), cell(1), None]),
        ],
    );

    let mut game = Game::from_level(level).unwrap();
    let init = game.state();
    assert_eq!(init.undo_remaining, 1);
    assert_eq!(init.shuffle_remaining, 3);
    assert_eq!(init.add_bottle_remaining, 1);
    assert!(!init.can_undo);

    let pour_res = game.try_pour(0, 1);
    assert!(pour_res.ok);
    assert!(pour_res.state.bottles[1].completed);
    assert_eq!(pour_res.state.moves, 1);
    assert!(pour_res.state.can_undo);
    assert_eq!(pour_res.state.undo_remaining, 1);

    // Undo pour (un-completes bottle 1!) and consumes the single per-attempt undo
    let u1 = game.undo();
    assert!(u1.ok);
    assert!(!u1.state.bottles[1].completed);
    assert_eq!(u1.state.moves, 0);
    assert_eq!(u1.state.undo_remaining, 0);
    assert!(!u1.state.can_undo);

    // Extra undo returns ok=false
    let u2 = game.undo();
    assert!(!u2.ok);

    // Subsequent pour cannot be undone once undo_remaining == 0
    let pour_again = game.try_pour(0, 1);
    assert!(pour_again.ok);
    assert!(!pour_again.state.can_undo);
    assert!(!game.undo().ok);

    // Add extra bottle consumes add_bottle_remaining and clears any undo state
    let extra_state = game.add_extra_bottle(0);
    assert_eq!(extra_state.bottles.len(), 4);
    assert_eq!(extra_state.extra_bottles_added, 1);
    assert_eq!(extra_state.add_bottle_remaining, 0);
    assert!(!extra_state.can_undo);

    // Restart restores board and all per-attempt helper counters
    let restarted = game.restart();
    assert_eq!(restarted.moves, 0);
    assert_eq!(restarted.bottles.len(), 3);
    assert_eq!(restarted.extra_bottles_added, 0);
    assert_eq!(restarted.undo_remaining, 1);
    assert_eq!(restarted.shuffle_remaining, 3);
    assert_eq!(restarted.add_bottle_remaining, 1);
    assert!(!restarted.can_undo);
    assert!(!restarted.bottles[1].completed);
}

#[test]
fn replay_game_and_hint() {
    let raw = load_real_level("magicsort_magicsort2_difficulty1-1");
    let level = parse_level(&raw).unwrap();
    let report = solve_level(&level, 10_000);
    assert!(report.solved);
    assert!(!report.moves.is_empty());

    let actions: Vec<EngineAction> = report
        .moves
        .iter()
        .map(|m| EngineAction::Pour {
            from: m.from,
            to: m.to,
        })
        .collect();
    let replayed = Game::replay(level.clone(), &actions).unwrap();
    assert!(replayed.state().won);

    // Verify hint from initial state
    let mut game = Game::from_level(level).unwrap();
    let first_hint = game.hint(10_000).expect("should find hint");
    assert!(game.try_pour(first_hint.from, first_hint.to).ok);
}

#[test]
fn validator_rejects_deferred_and_invalid_and_allows_uccc_mismatch() {
    // 1. Deferred MUC
    let mut muc_lvl = make_level("muc", 1, vec![make_bottle(0, 0.0, 0.0, vec![None; 4])]);
    muc_lvl.muc = Some(0);
    assert!(Game::from_level(muc_lvl.clone()).is_err());
    assert!(!solve_level(&muc_lvl, 100).solved);

    // 2. Deferred CBIM
    let mut cbim_lvl = make_level("cbim", 1, vec![make_bottle(0, 0.0, 0.0, vec![None; 4])]);
    cbim_lvl.bottles[0].cell_overlays.push(CellOverlay {
        slot: 0,
        data: json!({"Id": 22}),
    });
    assert!(Game::from_level(cbim_lvl).is_err());

    // 3. Deferred OVBIM
    let mut ovbim_lvl = make_level("ovbim", 1, vec![make_bottle(0, 0.0, 0.0, vec![None; 4])]);
    ovbim_lvl.bottles[0].overlay = Some(BottleOverlay {
        kind: 21,
        params: json!({}),
    });
    assert!(Game::from_level(ovbim_lvl).is_err());

    // 4. Unsupported OBIM (e.g., 15)
    let mut obim_lvl = make_level("obim15", 1, vec![make_bottle(0, 0.0, 0.0, vec![None; 4])]);
    obim_lvl.bottles[0].obstacles.push(BottleObstacle {
        kind: 15,
        color: 0,
        params: json!({}),
    });
    assert!(Game::from_level(obim_lvl).is_err());

    // 5. Unsupported capacity (e.g., 10)
    let cap10 = make_level("cap10", 1, vec![make_bottle(0, 0.0, 0.0, vec![None; 10])]);
    assert!(Game::from_level(cap10).is_err());

    // 6. Unsupported color (e.g., 13)
    let color13 = make_level(
        "color13",
        1,
        vec![make_bottle(
            0,
            0.0,
            0.0,
            vec![cell(13), cell(13), cell(13), cell(13)],
        )],
    );
    assert!(Game::from_level(color13).is_err());

    // 7. Invalid hidden != (kind == 2)
    let bad_hidden = make_level(
        "bad_hidden",
        1,
        vec![make_bottle(
            0,
            0.0,
            0.0,
            vec![
                Some(CanonicalCell {
                    color: 1,
                    hidden: false,
                    kind: 2,
                }),
                None,
                None,
                None,
            ],
        )],
    );
    assert!(Game::from_level(bad_hidden).is_err());

    // 8. Valid hiddenColorCount != distinct Curtain Obj.CI MUST NOT be rejected!
    let mut uccc_mismatch = make_level(
        "uccc_mismatch",
        1,
        vec![
            make_bottle(0, 0.0, 0.0, vec![cell(1), cell(1), cell(1), None]),
            make_bottle(1, 2.0, 0.0, vec![cell(1), None, None, None]),
            make_bottle(2, 4.0, 0.0, vec![hidden_cell(2), cell(2), cell(2), cell(2)]),
        ],
    );
    uccc_mismatch.hidden_color_count = 3; // differs from 0/1 Curtain Obj.CI
    uccc_mismatch.bottles[2].obstacles.push(BottleObstacle {
        kind: 4,
        color: 0,
        params: json!({"Obj": {"Id": 0, "CI": 1, "TA": 4}}),
    });
    let issues = sort_engine::validator::validate_level(&uccc_mismatch);
    assert!(
        !issues.iter().any(|i| i.severity == IssueSeverity::Error),
        "UCCC mismatch must not produce validation error: {issues:?}"
    );
    assert!(Game::from_level(uccc_mismatch).is_ok());

    // 9. Invalid JSON solve() returns SolveReport without panicking
    let bad_solve = solve_json("{not valid json", 100);
    assert!(!bad_solve.solved);
    assert!(bad_solve.reason.is_some());
}

#[test]
fn real_journey_core_levels_1_through_6_solve_and_replay() {
    let core_ids = [
        "magicsort_magicsort1_difficulty1-1",
        "magicsort_magicsort2_difficulty1-1",
        "magicsort_magicsort3_difficulty1-1",
        "magicsort_magicsort4_difficulty1-1",
        "v3magicsort_v3magicsort5_difficulty1-5",
        "v3magicsort_v3magicsort5_difficulty1-4",
        "v3magicsort_v3magicsort5_difficulty1-3",
        "v3magicsort_v3magicsort5_difficulty1-2",
        "v3magicsort_v3magicsort5_difficulty1-1",
        "v3magicsort_v3magicsort6_difficulty1-5",
        "v3magicsort_v3magicsort6_difficulty1-4",
        "v3magicsort_v3magicsort6_difficulty1-3",
        "v3magicsort_v3magicsort6_difficulty1-2",
        "v3magicsort_v3magicsort6_difficulty1-1",
    ];

    for id in core_ids {
        let raw = load_real_level(id);
        let issues = validate_json(&raw);
        assert!(
            issues.is_empty(),
            "Unexpected validation issues for {id}: {issues:?}"
        );
        let level = parse_level(&raw).unwrap();
        let report = solve_level(&level, 100_000);
        assert!(report.solved, "Expected {id} to solve: {report:?}");
        assert!(!report.moves.is_empty(), "Expected {id} to require >= 1 move");

        let actions: Vec<EngineAction> = report
            .moves
            .iter()
            .map(|m| EngineAction::Pour {
                from: m.from,
                to: m.to,
            })
            .collect();
        let replayed = Game::replay(level, &actions).unwrap();
        assert!(replayed.state().won, "Replay of {id} did not end in Won");
    }
}

#[derive(Deserialize)]
struct Coverage {
    #[serde(rename = "inScope")]
    in_scope: BTreeMap<String, serde_json::Value>,
    deferred: Vec<String>,
}

#[test]
fn validate_all_1390_in_scope_and_reject_sample_deferred() {
    let cov_raw = fs::read_to_string(repo_root().join("data/levels/coverage.json")).unwrap();
    let cov: Coverage = serde_json::from_str(&cov_raw).unwrap();
    assert_eq!(cov.in_scope.len(), 1390);

    for lid in cov.in_scope.keys() {
        let raw = load_real_level(lid);
        let issues = validate_json(&raw);
        assert!(
            issues.is_empty(),
            "In-scope level {lid} had validation issues: {issues:?}"
        );
    }

    // Check any deferred levels present on disk with unsupported features are cleanly rejected
    for lid in cov.deferred.iter().take(50) {
        let path = repo_root()
            .join("data/levels/by-id")
            .join(format!("{lid}.json"));
        let Ok(raw) = fs::read_to_string(&path) else {
            continue;
        };
        let issues = validate_json(&raw);
        let has_error = issues.iter().any(|i| i.severity == IssueSeverity::Error);
        if has_error {
            assert!(Game::from_json(&raw).is_err());
            assert!(!solve_json(&raw, 100).solved);
        }
    }
}
