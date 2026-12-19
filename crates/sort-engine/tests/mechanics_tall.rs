use std::fs;
use std::path::Path;

use serde_json::json;
use sort_engine::level::parse_level;
use sort_engine::rules::mechanics::active_mechanics;
use sort_engine::rules::mechanics::tall::TALL_MECHANIC;
use sort_engine::{
    solve_level, solve_level_with_mechanics, CanonicalBottle, CanonicalCell, CanonicalLevel,
    EngineAction, EngineEvent, Game, GridPos,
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
        pool: "daily".to_string(),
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
fn extra_bottle_with_4_units_of_12_unit_color_does_not_complete() {
    // Spec 02-tall-bottles.md §8.2:
    // Board has 12 units of color 0 and 12 units of color 1 across tall bottles.
    // Pouring 4 units of color 1 into a capacity=4 extra bottle MUST NOT lock it.
    let mut b0 = vec![cell(0); 8];
    b0.extend(vec![cell(1); 4]);

    let mut b1 = vec![cell(1); 8];
    b1.extend(vec![cell(0); 4]);

    let level = make_level(
        "tall_extra_4_of_12",
        2,
        vec![
            make_bottle(0, 0.0, 1.0, b0),
            make_bottle(1, 3.0, 1.0, b1),
            make_bottle(2, 6.0, 1.0, vec![None; 12]),
        ],
    );

    let mut game = Game::from_level_with_mechanics(level, &[&TALL_MECHANIC]).unwrap();
    assert!(game.state().has_long_bottles);
    assert!(game.state().bottles[0].is_long_bottle);

    // Spawn Extra Bottle (capacity = 4, is_extra = true, is_long_bottle = false)
    let after_extra = game.add_extra_bottle(0);
    assert_eq!(after_extra.bottles.len(), 4);
    assert_eq!(after_extra.bottles[3].capacity, 4);
    assert!(after_extra.bottles[3].is_extra);
    assert!(!after_extra.bottles[3].is_long_bottle);

    // Pour 4 units of color 1 from bottle 0 into extra bottle 3
    let pour_to_extra = game.try_pour(0, 3);
    assert!(pour_to_extra.ok);
    assert_eq!(pour_to_extra.amount, 4);
    assert!(
        !pour_to_extra.state.bottles[3].completed,
        "Extra bottle holding 4 units of a 12-unit colour must NOT complete/lock"
    );
    assert!(
        !pour_to_extra
            .events
            .iter()
            .any(|e| matches!(e, EngineEvent::BottleCompleted { .. })),
        "No BottleCompleted event should be emitted for extra bottle"
    );

    // Extra bottle remains pourable as an origin!
    assert!(
        game.legal_moves().iter().any(|m| m.from == 3),
        "Extra bottle must remain pourable when holding 4 of 12 units"
    );

    // Move the 4 units of color 0 off bottle 1 into empty tall bottle 2
    let move_color0 = game.try_pour(1, 2);
    assert!(move_color0.ok);
    assert_eq!(move_color0.amount, 4);

    // Now pour the 4 units of color 1 OUT of extra bottle 3 into tall bottle 1 (reaching 12/12)
    let finish_color1 = game.try_pour(3, 1);
    assert!(finish_color1.ok);
    assert_eq!(finish_color1.amount, 4);
    assert!(finish_color1.state.bottles[1].completed);
    assert!(finish_color1.events.contains(&EngineEvent::BottleCompleted {
        bottle: 1,
        color: 1,
    }));

    // Finally pour the remaining 8 units of color 0 from bottle 0 into bottle 2 to win
    let finish_color0 = game.try_pour(0, 2);
    assert!(finish_color0.ok);
    assert_eq!(finish_color0.amount, 8);
    assert!(finish_color0.state.bottles[2].completed);
    assert!(finish_color0.state.won);
    assert!(finish_color0
        .events
        .iter()
        .any(|e| matches!(e, EngineEvent::Won { .. })));
}

#[test]
fn four_unit_color_on_tall_board_completes_four_unit_bottle() {
    // Spec 02-tall-bottles.md §8.3:
    // On a board with HasBoardLongBottles == true, if a colour has total count == 4,
    // filling a capacity=4 bottle with all 4 units of that colour DOES complete it.
    let mut b0 = vec![cell(0); 8];
    b0.extend(vec![cell(2); 4]); // color 2 has total count = 4 on the board

    let mut b1 = vec![cell(0); 4];
    b1.extend(vec![None; 8]);

    let level = make_level(
        "tall_4_unit_color",
        2,
        vec![
            make_bottle(0, 0.0, 1.0, b0),
            make_bottle(1, 3.0, 1.0, b1),
        ],
    );

    let mut game = Game::from_level_with_mechanics(level, &[&TALL_MECHANIC]).unwrap();
    game.add_extra_bottle(0); // bottle 2, capacity = 4

    let res = game.try_pour(0, 2);
    assert!(res.ok);
    assert_eq!(res.amount, 4);
    assert!(
        res.state.bottles[2].completed,
        "4-unit bottle filled with all 4 units of a 4-unit colour must complete"
    );
    assert!(res.events.contains(&EngineEvent::BottleCompleted {
        bottle: 2,
        color: 2,
    }));

    // Finish color 0 in bottle 0 -> 1 to win
    let win_res = game.try_pour(0, 1);
    assert!(win_res.ok);
    assert!(win_res.state.bottles[1].completed);
    assert!(win_res.state.won);
}

#[test]
fn tall_bottle_12_unit_pour_completion_and_undo() {
    // Spec 02-tall-bottles.md §8.1:
    // Tall bottle (cap=12) with 8 color 0 + 4 color 1 pours 4 color 1 into another tall bottle
    // holding 8 color 1 -> target reaches 12/12 and completes + locks.
    let mut b0 = vec![cell(0); 8];
    b0.extend(vec![cell(1); 4]);

    let mut b1 = vec![cell(1); 8];
    b1.extend(vec![None; 4]);

    let mut b2 = vec![cell(0); 4];
    b2.extend(vec![None; 8]);

    let level = make_level(
        "tall_12_complete",
        2,
        vec![
            make_bottle(0, 0.0, 1.0, b0),
            make_bottle(1, 3.0, 1.0, b1),
            make_bottle(2, 6.0, 1.0, b2),
            make_bottle(3, 9.0, 1.0, vec![None; 12]),
        ],
    );

    let mut game = Game::from_level_with_mechanics(level, &[&TALL_MECHANIC]).unwrap();
    let res = game.try_pour(0, 1);
    assert!(res.ok);
    assert_eq!(res.amount, 4);
    assert!(res.state.bottles[1].completed);
    assert!(res.events.contains(&EngineEvent::BottleCompleted {
        bottle: 1,
        color: 1,
    }));

    // Completed tall bottle 1 cannot pour out into empty tall bottle 3
    let locked = game.try_pour(1, 3);
    assert!(!locked.ok);

    // Undo un-completes bottle 1
    let undone = game.undo();
    assert!(undone.ok);
    assert!(!undone.state.bottles[1].completed);
}

#[test]
fn real_daily_tall_bottle_levels_solve_and_replay() {
    // Pure tall-bottle Daily levels (12-unit bottles, no hidden layers)
    let pure_tall_ids = [
        "daily_daily16_difficulty1-10",
        "daily_daily13_difficulty1-11",
        "daily_daily10_difficulty5-6",
    ];

    for id in pure_tall_ids {
        let raw = load_real_level(id);
        let level = parse_level(&raw).unwrap();
        let report = solve_level_with_mechanics(&level, 250_000, &[&TALL_MECHANIC]);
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
        let replayed = Game::replay_with_mechanics(level, &actions, &[&TALL_MECHANIC]).unwrap();
        let state = replayed.state();
        assert!(state.won, "Replay of {id} did not end in Won");
        assert!(state.has_long_bottles);
        assert!(state.bottles.iter().all(|b| b.is_long_bottle && b.capacity == 12));
    }

    // Mixed tall + hidden Daily levels (verified via default active_mechanics once hidden & tall are registered)
    let has_hidden = active_mechanics().iter().any(|m| m.name() == "hidden");
    let has_tall = active_mechanics().iter().any(|m| m.name() == "tall");
    if has_hidden && has_tall {
        let mixed_daily_ids = [
            "daily_daily102_difficulty4-1",
            "daily_daily108_difficulty4-1",
            "daily_daily34_difficulty4-5",
        ];
        for id in mixed_daily_ids {
            let raw = load_real_level(id);
            let level = parse_level(&raw).unwrap();
            let report = solve_level(&level, 500_000);
            assert!(report.solved, "Expected {id} to solve: {report:?}");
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
            assert!(replayed.state().has_long_bottles);
        }
    }
}
