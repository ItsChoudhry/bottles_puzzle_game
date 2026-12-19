use serde_json::json;
use sort_engine::{
    BottleObstacle, CanonicalBottle, CanonicalCell, CanonicalLevel, EngineAction, EngineEvent,
    Game, GridPos,
};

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

#[test]
fn shuffle_moves_entire_bottom_run_to_top_and_preserves_empty_slots() {
    // Bottle 0: [1, 1, 2, null] -> bottom run is [1, 1] (amount = 2)
    // After shuffle: [2, 1, 1, null]
    let level = make_level(
        "shuffle_basic",
        2,
        vec![
            make_bottle(0, 0.0, 0.0, vec![cell(1), cell(1), cell(2), None], vec![]),
            make_bottle(1, 2.0, 0.0, vec![cell(2), cell(2), cell(1), None], vec![]),
            make_bottle(2, 4.0, 0.0, vec![cell(1), cell(2), None, None], vec![]),
        ],
    );

    let mut game = Game::from_level(level).unwrap();
    let res = game.shuffle(0);
    assert!(res.ok);
    assert_eq!(res.reason, None);
    assert_eq!(res.state.shuffle_remaining, 2);
    assert_eq!(res.state.moves, 0);
    assert!(!res.state.can_undo);
    assert_eq!(
        res.state.bottles[0].cells,
        vec![cell(2), cell(1), cell(1), None]
    );
    assert_eq!(
        res.events,
        vec![EngineEvent::Shuffled {
            bottle: 0,
            color: 1,
            amount: 2,
        }]
    );
}

#[test]
fn shuffle_rejects_invalid_bottles_without_consuming_uses_or_undo() {
    // 0: empty
    // 1: monochromatic [1, 1, None, None]
    // 2: single cell [2, None, None, None]
    // 3: Curtain [1, 2, None, None]
    // 4: Clay [1, 2, None, None]
    // 5: Plaster [1, 2, None, None]
    // 6: completed [3, 3, 3, None] + 7: [3, 4, None, None] (pouring 7->6? wait: 6 needs 1 more of 3, let's pour 7->6 to complete 6)
    // 8: valid pourable [4, 4, 4, None]
    let level = make_level(
        "shuffle_rejects",
        4,
        vec![
            make_bottle(0, 0.0, 0.0, vec![None, None, None, None], vec![]),
            make_bottle(1, 2.0, 0.0, vec![cell(1), cell(1), None, None], vec![]),
            make_bottle(2, 4.0, 0.0, vec![cell(2), None, None, None], vec![]),
            make_bottle(3, 0.0, -4.0, vec![cell(1), cell(2), None, None], vec![curtain(9)]),
            make_bottle(4, 2.0, -4.0, vec![cell(1), cell(2), None, None], vec![clay()]),
            make_bottle(5, 4.0, -4.0, vec![cell(1), cell(2), None, None], vec![plaster()]),
            make_bottle(6, 6.0, 0.0, vec![cell(3), cell(3), cell(3), None], vec![]),
            make_bottle(7, 8.0, 0.0, vec![cell(4), cell(3), None, None], vec![]),
        ],
    );

    let mut game = Game::from_level(level).unwrap();
    // Make a pour first so can_undo == true
    assert!(game.try_pour(7, 6).ok);
    assert!(game.state().bottles[6].completed);
    assert!(game.state().can_undo);

    // Out-of-bounds
    let r_oob = game.shuffle(99);
    assert!(!r_oob.ok);
    assert_eq!(r_oob.state.shuffle_remaining, 3);
    assert!(r_oob.state.can_undo);

    // Empty
    let r_empty = game.shuffle(0);
    assert!(!r_empty.ok);
    assert_eq!(r_empty.state.shuffle_remaining, 3);
    assert!(r_empty.state.can_undo);

    // Monochromatic (2 cells)
    let r_mono = game.shuffle(1);
    assert!(!r_mono.ok);
    assert_eq!(r_mono.state.shuffle_remaining, 3);
    assert!(r_mono.state.can_undo);

    // Single cell
    let r_single = game.shuffle(2);
    assert!(!r_single.ok);
    assert_eq!(r_single.state.shuffle_remaining, 3);
    assert!(r_single.state.can_undo);

    // Curtain
    let r_curtain = game.shuffle(3);
    assert!(!r_curtain.ok);
    assert_eq!(r_curtain.state.shuffle_remaining, 3);
    assert!(r_curtain.state.can_undo);

    // Clay
    let r_clay = game.shuffle(4);
    assert!(!r_clay.ok);
    assert_eq!(r_clay.state.shuffle_remaining, 3);
    assert!(r_clay.state.can_undo);

    // Plaster
    let r_plaster = game.shuffle(5);
    assert!(!r_plaster.ok);
    assert_eq!(r_plaster.state.shuffle_remaining, 3);
    assert!(r_plaster.state.can_undo);

    // Completed
    let r_completed = game.shuffle(6);
    assert!(!r_completed.ok);
    assert_eq!(r_completed.state.shuffle_remaining, 3);
    assert!(r_completed.state.can_undo);
}

#[test]
fn shuffle_enforces_limit_of_three_and_rejects_when_won() {
    let level = make_level(
        "shuffle_limit_and_won",
        2,
        vec![
            make_bottle(0, 0.0, 0.0, vec![cell(1), cell(2), cell(2), None], vec![]),
            make_bottle(1, 2.0, 0.0, vec![cell(1), cell(1), cell(1), None], vec![]),
            make_bottle(2, 4.0, 0.0, vec![cell(2), cell(2), None, None], vec![]),
        ],
    );

    let mut game = Game::from_level(level).unwrap();
    assert!(game.shuffle(0).ok); // 3 -> 2
    assert!(game.shuffle(0).ok); // 2 -> 1
    assert!(game.shuffle(0).ok); // 1 -> 0
    assert_eq!(game.state().shuffle_remaining, 0);

    let fourth = game.shuffle(0);
    assert!(!fourth.ok);
    assert_eq!(fourth.state.shuffle_remaining, 0);

    // Restart refills shuffle_remaining to 3, then win the level and verify shuffle rejects on won
    let restarted = game.restart();
    assert_eq!(restarted.shuffle_remaining, 3);

    // Bottle 0 is [1, 2, 2, null]; pour 2s from 0 -> 2, then 1 from 0 -> 1 to win!
    assert!(game.try_pour(0, 2).ok);
    let win = game.try_pour(0, 1);
    assert!(win.ok);
    assert!(win.state.won);

    let after_win = game.shuffle(1);
    assert!(!after_win.ok);
    assert_eq!(after_win.state.shuffle_remaining, 3);
}

#[test]
fn shuffle_hidden_cells_split_from_visible_and_reveal_contiguous_top_run() {
    // Case A: [5(?), 5(?), 3(vis), null] -> bottom run is both 5(?), moves to top, reveals [1, 2]
    let lvl_a = make_level(
        "shuffle_hidden_contiguous",
        2,
        vec![
            make_bottle(
                0,
                0.0,
                0.0,
                vec![hidden_cell(5), hidden_cell(5), cell(3), None],
                vec![],
            ),
            make_bottle(1, 2.0, 0.0, vec![cell(5), cell(5), None, None], vec![]),
            make_bottle(2, 4.0, 0.0, vec![cell(3), cell(3), cell(3), None], vec![]),
        ],
    );
    let mut game_a = Game::from_level(lvl_a).unwrap();
    let res_a = game_a.shuffle(0);
    assert!(res_a.ok);
    assert_eq!(
        res_a.events,
        vec![
            EngineEvent::Shuffled {
                bottle: 0,
                color: 5,
                amount: 2,
            },
            EngineEvent::Revealed {
                bottle: 0,
                cells: vec![1, 2],
                color: 5,
            },
        ]
    );
    assert_eq!(
        res_a.state.bottles[0].cells,
        vec![cell(3), cell(5), cell(5), None]
    );

    // Case B: [5(vis), 5(?), 3(vis), null] -> bottom visible 5 MUST NOT group with 5(?)
    // Only 1 unit moves: [5(?), 3(vis), 5(vis), null], no Revealed event
    let lvl_b = make_level(
        "shuffle_vis_hidden_split",
        2,
        vec![
            make_bottle(
                0,
                0.0,
                0.0,
                vec![cell(5), hidden_cell(5), cell(3), None],
                vec![],
            ),
            make_bottle(1, 2.0, 0.0, vec![cell(5), cell(5), None, None], vec![]),
            make_bottle(2, 4.0, 0.0, vec![cell(3), cell(3), cell(3), None], vec![]),
        ],
    );
    let mut game_b = Game::from_level(lvl_b).unwrap();
    let res_b = game_b.shuffle(0);
    assert!(res_b.ok);
    assert_eq!(
        res_b.events,
        vec![EngineEvent::Shuffled {
            bottle: 0,
            color: 5,
            amount: 1,
        }]
    );
    assert_eq!(
        res_b.state.bottles[0].cells,
        vec![hidden_cell(5), cell(3), cell(5), None]
    );

    // Case C: [5(?), 5(vis), 3(vis), null] -> bottom 5(?) MUST NOT group with 5(vis)
    // Only 1 unit moves: [5(vis), 3(vis), 5(?), null], then top 5(?) reveals [2]
    let lvl_c = make_level(
        "shuffle_hidden_vis_split",
        2,
        vec![
            make_bottle(
                0,
                0.0,
                0.0,
                vec![hidden_cell(5), cell(5), cell(3), None],
                vec![],
            ),
            make_bottle(1, 2.0, 0.0, vec![cell(5), cell(5), None, None], vec![]),
            make_bottle(2, 4.0, 0.0, vec![cell(3), cell(3), cell(3), None], vec![]),
        ],
    );
    let mut game_c = Game::from_level(lvl_c).unwrap();
    let res_c = game_c.shuffle(0);
    assert!(res_c.ok);
    assert_eq!(
        res_c.events,
        vec![
            EngineEvent::Shuffled {
                bottle: 0,
                color: 5,
                amount: 1,
            },
            EngineEvent::Revealed {
                bottle: 0,
                cells: vec![2],
                color: 5,
            },
        ]
    );
    assert_eq!(
        res_c.state.bottles[0].cells,
        vec![cell(5), cell(3), cell(5), None]
    );
}

#[test]
fn shuffle_emits_stuck_when_resulting_board_has_no_legal_moves() {
    // Bottle 0: [1, 2, 1, 2]
    // Bottle 1: [2, 1, 2, 1]
    // Initially stuck; shuffling bottle 0 -> [2, 1, 2, 1] (top 1 matches? No, bottle 1 top is 1, wait: both full!)
    // Since both bottles are full, legal_moves is empty both before and after shuffle!
    let level = make_level(
        "shuffle_stuck",
        2,
        vec![
            make_bottle(0, 0.0, 0.0, vec![cell(1), cell(2), cell(1), cell(2)], vec![]),
            make_bottle(1, 2.0, 0.0, vec![cell(2), cell(1), cell(2), cell(1)], vec![]),
        ],
    );
    let mut game = Game::from_level(level).unwrap();
    let res = game.shuffle(0);
    assert!(res.ok);
    assert!(res.state.stuck);
    assert_eq!(
        res.events,
        vec![
            EngineEvent::Shuffled {
                bottle: 0,
                color: 1,
                amount: 1,
            },
            EngineEvent::Stuck,
        ]
    );
}

#[test]
fn undo_is_pour_only_and_invalidated_by_shuffle_or_extra_bottle() {
    let level = make_level(
        "undo_invalidation",
        3,
        vec![
            make_bottle(0, 0.0, 0.0, vec![cell(1), cell(2), cell(3), None], vec![]),
            make_bottle(1, 2.0, 0.0, vec![cell(3), None, None, None], vec![]),
            make_bottle(2, 4.0, 0.0, vec![None, None, None, None], vec![]),
        ],
    );

    let mut game = Game::from_level(level).unwrap();
    // 1. Pour -> can_undo = true
    assert!(game.try_pour(0, 1).ok);
    assert!(game.state().can_undo);
    assert_eq!(game.state().undo_remaining, 1);

    // 2. Shuffle -> invalidates undo without consuming undo_remaining!
    let sh = game.shuffle(0);
    assert!(sh.ok);
    assert!(!sh.state.can_undo);
    assert_eq!(sh.state.undo_remaining, 1);
    assert!(!game.undo().ok);

    // 3. Another pour -> can_undo = true again
    assert!(game.try_pour(0, 2).ok);
    assert!(game.state().can_undo);

    // 4. Add extra bottle -> invalidates undo without consuming undo_remaining!
    let ex = game.add_extra_bottle(4);
    assert!(!ex.can_undo);
    assert_eq!(ex.undo_remaining, 1);
    assert_eq!(ex.add_bottle_remaining, 0);
    assert!(!game.undo().ok);

    // 5. Another pour -> can_undo = true, and undo() succeeds once & consumes undo_remaining
    assert!(game.try_pour(1, 3).ok);
    assert!(game.state().can_undo);
    let u = game.undo();
    assert!(u.ok);
    assert!(!u.state.can_undo);
    assert_eq!(u.state.undo_remaining, 0);

    // 6. Another pour when undo_remaining == 0 -> can_undo stays false
    assert!(game.try_pour(1, 3).ok);
    assert!(!game.state().can_undo);
    assert!(!game.undo().ok);
}

#[test]
fn replay_supports_pour_shuffle_extra_and_undo_and_rejects_exhausted_actions() {
    let level = make_level(
        "replay_actions",
        2,
        vec![
            make_bottle(0, 0.0, 0.0, vec![cell(1), cell(2), cell(2), None], vec![]),
            make_bottle(1, 2.0, 0.0, vec![cell(1), cell(1), None, None], vec![]),
            make_bottle(2, 4.0, 0.0, vec![cell(2), cell(2), None, None], vec![]),
            make_bottle(3, 6.0, 0.0, vec![cell(1), None, None, None], vec![]),
        ],
    );

    let actions = vec![
        EngineAction::Pour { from: 0, to: 2 },
        EngineAction::Undo,
        EngineAction::Shuffle { bottle: 0 },
        EngineAction::Extra { capacity: Some(4) },
        EngineAction::Pour { from: 0, to: 1 },
    ];

    let mut manual = Game::from_level(level.clone()).unwrap();
    assert!(manual.try_pour(0, 2).ok);
    assert!(manual.undo().ok);
    assert!(manual.shuffle(0).ok);
    manual.add_extra_bottle(4);
    assert!(manual.try_pour(0, 1).ok);

    let replayed = Game::replay(level.clone(), &actions).unwrap();
    assert_eq!(
        serde_json::to_string(&replayed.state()).unwrap(),
        serde_json::to_string(&manual.state()).unwrap()
    );
    assert_eq!(replayed.state().undo_remaining, 0);
    assert_eq!(replayed.state().shuffle_remaining, 2);
    assert_eq!(replayed.state().add_bottle_remaining, 0);
    assert!(!replayed.state().can_undo);

    // Exhausted Extra fails replay
    assert!(Game::replay(
        level.clone(),
        &[
            EngineAction::Extra { capacity: Some(4) },
            EngineAction::Extra { capacity: Some(4) },
        ],
    )
    .is_err());

    // Undo after Shuffle fails replay
    assert!(Game::replay(
        level.clone(),
        &[
            EngineAction::Pour { from: 0, to: 2 },
            EngineAction::Shuffle { bottle: 0 },
            EngineAction::Undo,
        ],
    )
    .is_err());

    // 4th Shuffle fails replay
    assert!(Game::replay(
        level,
        &[
            EngineAction::Shuffle { bottle: 0 },
            EngineAction::Shuffle { bottle: 0 },
            EngineAction::Shuffle { bottle: 0 },
            EngineAction::Shuffle { bottle: 0 },
        ],
    )
    .is_err());
}
