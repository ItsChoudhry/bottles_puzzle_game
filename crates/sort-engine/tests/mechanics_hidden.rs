use std::fs;
use std::path::Path;

use serde_json::json;
use sort_engine::level::parse_level;
use sort_engine::rules::mechanics::hidden::HIDDEN_MECHANIC;
use sort_engine::rules::{apply_pour, legal_moves, should_complete, top_run, RuleSet};
use sort_engine::state::BoardState;
use sort_engine::{
    solve_level_with_mechanics, CanonicalBottle, CanonicalCell, CanonicalLevel, EngineAction,
    EngineEvent, Game, GridPos,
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
        family: Some(7),
        difficulty: Some([1, 1]),
        color_count,
        hidden_color_count: 1,
        muc: None,
        bottles,
        raw: json!({}),
    }
}

#[test]
fn same_color_hidden_under_visible_cap_splits_run_and_reveals_on_expose() {
    // 01-hidden-layers.md §8 Case 1:
    // Bottle 0: [Red(?), Red(vis), null, null]
    // Bottle 1: [null, null, null, null]
    // Bottle 2: [Red(vis), Red(vis), null, null]
    let red = 11;
    let level = make_level(
        "hidden_case_1",
        1,
        vec![
            make_bottle(0, 0.0, 0.0, vec![hidden_cell(red), cell(red), None, None]),
            make_bottle(1, 2.0, 0.0, vec![None, None, None, None]),
            make_bottle(2, 4.0, 0.0, vec![cell(red), cell(red), None, None]),
        ],
    );

    let rules = RuleSet::with_mechanics(&[&HIDDEN_MECHANIC]);
    let mut board = BoardState::from_level(&level);

    // Top run only includes the visible cap (1 unit), NOT the Red(?) beneath it.
    assert_eq!(top_run(&board.bottles[0], &rules), Some((red, false, 1)));

    let (amount, events) = apply_pour(&mut board, 0, 1, &rules).expect("pour should succeed");
    assert_eq!(amount, 1);
    assert_eq!(
        events,
        vec![
            EngineEvent::Poured {
                from: 0,
                to: 1,
                color: red,
                amount: 1,
                from_top_after: 1,
                to_top_after: 1,
            },
            EngineEvent::Revealed {
                bottle: 0,
                cells: vec![0],
                color: red,
            },
        ]
    );

    assert_eq!(board.bottles[0].cells[0], cell(red));
    assert_eq!(board.bottles[1].cells[0], cell(red));
}

#[test]
fn contiguous_same_color_hidden_cells_reveal_together_in_one_event() {
    // 01-hidden-layers.md §8 Case 2:
    // Bottle 0: [Red(?), Red(?), Blue(vis), null]
    // Pouring Blue(vis) exposes slot 1 (Red(?)), which shares a WaterItem with slot 0 (Red(?)).
    // Both [0, 1] reveal in a single Revealed event, and next pour moves 2 units of Red.
    let red = 11;
    let blue = 1;
    let level = make_level(
        "hidden_case_2",
        2,
        vec![
            make_bottle(
                0,
                0.0,
                0.0,
                vec![hidden_cell(red), hidden_cell(red), cell(blue), None],
            ),
            make_bottle(1, 2.0, 0.0, vec![None, None, None, None]),
            make_bottle(2, 4.0, 0.0, vec![None, None, None, None]),
            make_bottle(3, 6.0, 0.0, vec![None, None, None, None]),
        ],
    );

    let rules = RuleSet::with_mechanics(&[&HIDDEN_MECHANIC]);
    let mut board = BoardState::from_level(&level);

    let (amount, events) = apply_pour(&mut board, 0, 1, &rules).expect("pour Blue");
    assert_eq!(amount, 1);
    assert_eq!(
        events,
        vec![
            EngineEvent::Poured {
                from: 0,
                to: 1,
                color: blue,
                amount: 1,
                from_top_after: 2,
                to_top_after: 1,
            },
            EngineEvent::Revealed {
                bottle: 0,
                cells: vec![0, 1],
                color: red,
            },
        ]
    );

    assert_eq!(board.bottles[0].cells[0], cell(red));
    assert_eq!(board.bottles[0].cells[1], cell(red));
    assert_eq!(top_run(&board.bottles[0], &rules), Some((red, false, 2)));

    let (amount2, _events2) = apply_pour(&mut board, 0, 2, &rules).expect("pour both Red units");
    assert_eq!(amount2, 2);
    assert!(board.bottles[0].is_empty());
}

#[test]
fn different_color_hidden_cells_reveal_one_layer_at_a_time() {
    // 01-hidden-layers.md §8 Case 3:
    // Bottle 0: [Blue(?), Red(?), Green(vis), null]
    // Pouring Green(vis) reveals ONLY slot 1 (Red); slot 0 remains Blue(?).
    let blue = 1;
    let red = 11;
    let green = 4;
    let level = make_level(
        "hidden_case_3",
        3,
        vec![
            make_bottle(
                0,
                0.0,
                0.0,
                vec![hidden_cell(blue), hidden_cell(red), cell(green), None],
            ),
            make_bottle(1, 2.0, 0.0, vec![None, None, None, None]),
            make_bottle(2, 4.0, 0.0, vec![None, None, None, None]),
            make_bottle(3, 6.0, 0.0, vec![None, None, None, None]),
        ],
    );

    let rules = RuleSet::with_mechanics(&[&HIDDEN_MECHANIC]);
    let mut board = BoardState::from_level(&level);

    let (_amount, events) = apply_pour(&mut board, 0, 1, &rules).expect("pour Green");
    assert_eq!(
        events,
        vec![
            EngineEvent::Poured {
                from: 0,
                to: 1,
                color: green,
                amount: 1,
                from_top_after: 2,
                to_top_after: 1,
            },
            EngineEvent::Revealed {
                bottle: 0,
                cells: vec![1],
                color: red,
            },
        ]
    );
    assert_eq!(board.bottles[0].cells[1], cell(red));
    assert_eq!(board.bottles[0].cells[0], hidden_cell(blue));

    // Pouring Red reveals Blue(?) at slot 0
    let (_amount2, events2) = apply_pour(&mut board, 0, 2, &rules).expect("pour Red");
    assert_eq!(
        events2,
        vec![
            EngineEvent::Poured {
                from: 0,
                to: 2,
                color: red,
                amount: 1,
                from_top_after: 1,
                to_top_after: 1,
            },
            EngineEvent::Revealed {
                bottle: 0,
                cells: vec![0],
                color: blue,
            },
        ]
    );
    assert_eq!(board.bottles[0].cells[0], cell(blue));
}

#[test]
fn bottle_with_unrevealed_hidden_cells_cannot_complete_and_undo_restores_hidden() {
    let red = 11;
    let level = make_level(
        "hidden_no_complete_and_undo",
        1,
        vec![
            make_bottle(
                0,
                0.0,
                0.0,
                vec![hidden_cell(red), cell(red), cell(red), None],
            ),
            make_bottle(1, 2.0, 0.0, vec![cell(1), cell(red), None, None]),
            make_bottle(2, 4.0, 0.0, vec![None, None, None, None]),
        ],
    );

    let rules = RuleSet::with_mechanics(&[&HIDDEN_MECHANIC]);
    let mut board = BoardState::from_level(&level);
    // Pouring 1 Red into bottle 0 fills all 4 slots with color Red,
    // but slot 0 is still hidden -> must NOT complete!
    let res = apply_pour(&mut board, 1, 0, &rules).expect("pour into bottle 0");
    assert_eq!(res.0, 1);
    assert!(!board.bottles[0].completed);
    assert_eq!(should_complete(&board, 0, &rules), None);

    // Also test Game undo restoring hidden state after reveal
    let mut game = Game::from_level_with_mechanics(level, &[&HIDDEN_MECHANIC]).unwrap();
    assert!(!legal_moves(game.board(), &rules).is_empty());
    let pour = game.try_pour(0, 2);
    assert!(pour.ok);
    assert!(pour
        .events
        .iter()
        .any(|e| matches!(e, EngineEvent::Revealed { bottle: 0, .. })));
    assert_eq!(game.state().bottles[0].cells[0], cell(red));

    let undone = game.undo();
    assert!(undone.ok);
    assert_eq!(undone.state.bottles[0].cells[0], hidden_cell(red));
}

#[test]
fn real_hidden_layer_levels_solve_and_replay_cleanly() {
    let ids = [
        "v3magicsort_v3magicsort7_difficulty1-3",
        "v3magicsort_v3magicsort8_difficulty1-11",
    ];

    for id in ids {
        let raw = load_real_level(id);
        let level = parse_level(&raw).unwrap();
        let report = solve_level_with_mechanics(&level, 200_000, &[&HIDDEN_MECHANIC]);
        assert!(report.solved, "Expected {id} to solve: {report:?}");
        assert!(!report.moves.is_empty());

        let actions: Vec<EngineAction> = report
            .moves
            .iter()
            .map(|m| EngineAction::Pour {
                from: m.from,
                to: m.to,
            })
            .collect();
        let mut game = Game::from_level_with_mechanics(level.clone(), &[&HIDDEN_MECHANIC]).unwrap();
        let mut reveal_count = 0usize;
        for action in &actions {
            if let EngineAction::Pour { from, to } = *action {
                let res = game.try_pour(from, to);
                assert!(res.ok, "Replay move failed on {id}: {:?}", res.reason);
                reveal_count += res
                    .events
                    .iter()
                    .filter(|e| matches!(e, EngineEvent::Revealed { .. }))
                    .count();
            }
        }
        assert!(game.state().won, "{id} did not end in Won");
        assert!(reveal_count > 0, "{id} should emit Revealed events");

        let replayed = Game::replay_with_mechanics(level, &actions, &[&HIDDEN_MECHANIC]).unwrap();
        assert!(replayed.state().won);
    }
}
