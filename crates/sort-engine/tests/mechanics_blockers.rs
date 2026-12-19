use std::fs;
use std::path::Path;

use serde_json::json;
use sort_engine::level::parse_level;
use sort_engine::rules::mechanics::blockers::BLOCKERS_MECHANIC;
use sort_engine::rules::mechanics::MechanicHooks;
use sort_engine::state::BoardState;
use sort_engine::{
    solve_level_with_mechanics, BlockerKind, BottleObstacle, CanonicalBottle, CanonicalCell,
    CanonicalLevel, EngineAction, EngineEvent, Game, GridPos,
};

const BLOCKERS_ONLY: &[&dyn MechanicHooks] = &[&BLOCKERS_MECHANIC];

/// Minimal hidden-layer shim so mixed Curtain + Clay + Hidden levels (e.g. Journey #71)
/// can be verified end-to-end with `BLOCKERS_MECHANIC` in isolation.
struct HiddenRevealShim;

impl MechanicHooks for HiddenRevealShim {
    fn name(&self) -> &'static str {
        "hidden_shim"
    }

    fn is_cell_hidden(&self, cell: &CanonicalCell) -> bool {
        cell.hidden || cell.kind == 2
    }

    fn on_after_pour(
        &self,
        board: &mut BoardState,
        origin_idx: usize,
        _target_idx: usize,
        events: &mut Vec<EngineEvent>,
    ) {
        let len = board.bottles[origin_idx].filled_count();
        if len == 0 {
            return;
        }
        let Some(top) = board.bottles[origin_idx].cells[len - 1] else {
            return;
        };
        if !top.hidden {
            return;
        }
        let mut revealed = Vec::new();
        for i in (0..len).rev() {
            if let Some(c) = board.bottles[origin_idx].cells[i].as_mut() {
                if c.hidden && c.color == top.color {
                    c.hidden = false;
                    c.kind = 1;
                    revealed.push(i);
                } else {
                    break;
                }
            }
        }
        revealed.reverse();
        events.push(EngineEvent::Revealed {
            bottle: origin_idx,
            cells: revealed,
            color: top.color,
        });
    }
}

static HIDDEN_SHIM: HiddenRevealShim = HiddenRevealShim;
const BLOCKERS_AND_HIDDEN: &[&dyn MechanicHooks] = &[&HIDDEN_SHIM, &BLOCKERS_MECHANIC];

fn repo_root() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .parent()
        .unwrap()
}

fn load_real_level(id: &str) -> CanonicalLevel {
    let path = repo_root()
        .join("data/levels/by-id")
        .join(format!("{id}.json"));
    let raw = fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("Failed to read {}: {e}", path.display()));
    parse_level(&raw).unwrap_or_else(|e| panic!("Failed to parse {id}: {e}"))
}

fn cell(color: i32) -> Option<CanonicalCell> {
    Some(CanonicalCell {
        color,
        hidden: false,
        kind: 1,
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

// ---------------------------------------------------------------------------
// Curtain (OBIM.Id = 4) Tests — docs/mechanics/03-obim-4-curtain.md
// ---------------------------------------------------------------------------

#[test]
fn curtain_blocks_origin_and_target_and_hides_contents() {
    let level = make_level(
        "curtain_block",
        3,
        vec![
            make_bottle(0, 0.0, 0.0, vec![cell(3), cell(3), None, None], vec![]),
            make_bottle(
                1,
                2.0,
                0.0,
                vec![cell(3), cell(3), None, None],
                vec![curtain(3)],
            ),
            make_bottle(2, 4.0, 0.0, vec![None, None, None, None], vec![]),
        ],
    );

    let mut game = Game::from_level_with_mechanics(level, BLOCKERS_ONLY).unwrap();
    let st = game.state();
    assert!(!st.bottles[0].hides_contents);
    assert!(st.bottles[1].hides_contents);

    // Blocked as origin and as target
    assert!(!game.try_pour(1, 2).ok);
    assert!(!game.try_pour(0, 1).ok);
}

#[test]
fn curtain_mismatched_completion_does_not_unlock_and_matching_unlocks_multi() {
    // Bottle 0 & 1 complete color 5 (mismatch for Curtain Obj.CI = 1).
    // Bottle 2 & 3 complete color 1 (unlocks BOTH Curtain bottles 4 & 5 with Obj.CI = 1).
    let level = make_level(
        "curtain_multi_unlock",
        3,
        vec![
            make_bottle(0, 0.0, 0.0, vec![cell(5), cell(5), cell(5), None], vec![]),
            make_bottle(1, 2.0, 0.0, vec![cell(5), None, None, None], vec![]),
            make_bottle(2, 4.0, 0.0, vec![cell(1), cell(1), cell(1), None], vec![]),
            make_bottle(3, 6.0, 0.0, vec![cell(1), None, None, None], vec![]),
            make_bottle(
                4,
                0.0,
                -4.0,
                vec![cell(2), cell(2), None, None],
                vec![curtain(1)],
            ),
            make_bottle(
                5,
                2.0,
                -4.0,
                vec![cell(2), cell(2), None, None],
                vec![curtain(1)],
            ),
        ],
    );

    let mut game = Game::from_level_with_mechanics(level, BLOCKERS_ONLY).unwrap();

    // Completing color 5 must NOT unlock Curtains (Obj.CI = 1)
    let res_mismatch = game.try_pour(1, 0);
    assert!(res_mismatch.ok);
    assert!(res_mismatch.state.bottles[4].hides_contents);
    assert!(res_mismatch.state.bottles[5].hides_contents);
    assert!(!res_mismatch
        .events
        .iter()
        .any(|e| matches!(e, EngineEvent::ObstacleBroken { .. })));

    // Completing color 1 MUST unlock BOTH bottles 4 & 5 simultaneously
    let res_match = game.try_pour(3, 2);
    assert!(res_match.ok);
    assert!(!res_match.state.bottles[4].hides_contents);
    assert!(!res_match.state.bottles[5].hides_contents);
    assert!(res_match.state.bottles[4].obstacles.is_empty());
    assert!(res_match.state.bottles[5].obstacles.is_empty());
    assert!(res_match.events.contains(&EngineEvent::BottleCompleted {
        bottle: 2,
        color: 1,
    }));
    assert!(res_match.events.contains(&EngineEvent::ObstacleBroken {
        bottle: 4,
        obstacle_type: 4,
        kind: BlockerKind::Curtain,
        color: Some(1),
    }));
    assert!(res_match.events.contains(&EngineEvent::ObstacleBroken {
        bottle: 5,
        obstacle_type: 4,
        kind: BlockerKind::Curtain,
        color: Some(1),
    }));

    // Undo restores Curtain re-attached (1-use per attempt)
    let undone = game.undo();
    assert!(undone.ok);
    assert_eq!(undone.state.undo_remaining, 0);
    assert!(!undone.state.can_undo);
    assert!(undone.state.bottles[4].hides_contents);
    assert!(undone.state.bottles[5].hides_contents);
    assert_eq!(undone.state.bottles[4].obstacles.len(), 1);
    assert_eq!(undone.state.bottles[5].obstacles.len(), 1);
    assert!(!game.undo().ok);

    // Re-unlock and win!
    assert!(game.try_pour(3, 2).ok);
    let res_win = game.try_pour(4, 5);
    assert!(res_win.ok);
    assert!(res_win.state.won);
}

// ---------------------------------------------------------------------------
// Clay (OBIM.Id = 6) Tests — docs/mechanics/04-obim-6-clay.md
// ---------------------------------------------------------------------------

#[test]
fn clay_allows_target_blocks_origin_keeps_visible_and_breaks_on_completion() {
    let level = make_level(
        "clay_basic",
        1,
        vec![
            make_bottle(0, 0.0, 0.0, vec![cell(1), cell(2), cell(2), None], vec![]),
            make_bottle(
                1,
                2.0,
                0.0,
                vec![cell(2), cell(2), None, None],
                vec![clay()],
            ),
            make_bottle(2, 4.0, 0.0, vec![None, None, None, None], vec![]),
        ],
    );

    let mut game = Game::from_level_with_mechanics(level, BLOCKERS_ONLY).unwrap();
    // Clay has HidesWaterColors = false
    assert!(!game.state().bottles[1].hides_contents);
    // Origin blocked
    assert!(!game.try_pour(1, 2).ok);
    // Target allowed and completes Clay bottle
    let res = game.try_pour(0, 1);
    assert!(res.ok);
    assert_eq!(res.amount, 2);
    assert!(res.state.bottles[1].completed);
    assert!(res.state.bottles[1].obstacles.is_empty());
    assert!(res.events.contains(&EngineEvent::BottleCompleted {
        bottle: 1,
        color: 2,
    }));
    assert!(res.events.contains(&EngineEvent::ObstacleBroken {
        bottle: 1,
        obstacle_type: 6,
        kind: BlockerKind::Clay,
        color: None,
    }));

    // Undo restores Clay
    let undone = game.undo();
    assert!(undone.ok);
    assert!(!undone.state.bottles[1].completed);
    assert_eq!(undone.state.bottles[1].obstacles.len(), 1);
    assert_eq!(undone.state.bottles[1].obstacles[0].kind, BlockerKind::Clay);
}

#[test]
fn clay_two_clay_same_top_guard_enforced_and_empty_clay_allowed_when_unique() {
    // Test case 3 & 4 from 04-obim-6-clay.md:
    // A = [Red(1), Red(1), None, None] (no Clay)
    // C = [Red(1), Red(1), None, None] (Clay)
    // D = [Blue(2), Red(1), None, None] (Clay, top=Red) -> blocks A -> C
    let blocked_level = make_level(
        "two_clay_blocked",
        2,
        vec![
            make_bottle(0, 0.0, 0.0, vec![cell(1), cell(1), None, None], vec![]),
            make_bottle(
                1,
                2.0,
                0.0,
                vec![cell(1), cell(1), None, None],
                vec![clay()],
            ),
            make_bottle(
                2,
                4.0,
                0.0,
                vec![cell(2), cell(1), None, None],
                vec![clay()],
            ),
        ],
    );
    let mut g_blocked = Game::from_level_with_mechanics(blocked_level, BLOCKERS_ONLY).unwrap();
    assert!(!g_blocked.try_pour(0, 1).ok);

    // Same setup except D = [Red(1), Blue(2), None, None] (Clay, top=Blue != Red) -> A -> C allowed!
    let allowed_level = make_level(
        "two_clay_allowed",
        2,
        vec![
            make_bottle(0, 0.0, 0.0, vec![cell(1), cell(1), None, None], vec![]),
            make_bottle(
                1,
                2.0,
                0.0,
                vec![cell(1), cell(1), None, None],
                vec![clay()],
            ),
            make_bottle(
                2,
                4.0,
                0.0,
                vec![cell(1), cell(2), None, None],
                vec![clay()],
            ),
        ],
    );
    let mut g_allowed = Game::from_level_with_mechanics(allowed_level, BLOCKERS_ONLY).unwrap();
    assert!(g_allowed.try_pour(0, 1).ok);

    // Empty Clay bottle target: allowed when no OTHER Clay bottle has top == origin_top_color,
    // blocked when another Clay bottle DOES have top == origin_top_color.
    let empty_clay_level = make_level(
        "empty_clay_guard",
        2,
        vec![
            make_bottle(0, 0.0, 0.0, vec![cell(3), cell(1), None, None], vec![]),
            make_bottle(1, 2.0, 0.0, vec![None, None, None, None], vec![clay()]),
            make_bottle(
                2,
                4.0,
                0.0,
                vec![cell(1), cell(1), None, None],
                vec![clay()],
            ),
        ],
    );
    let mut g_empty = Game::from_level_with_mechanics(empty_clay_level, BLOCKERS_ONLY).unwrap();
    // Bottle 0 has top=1; Bottle 2 has Clay and top=1 -> cannot pour 0 into empty Clay bottle 1
    assert!(!g_empty.try_pour(0, 1).ok);
    // Pouring 0 into Clay bottle 2 IS allowed (Bottle 1 is empty, so !other.is_empty() is false)
    assert!(g_empty.try_pour(0, 2).ok);
    // Now Bottle 0 has top=3, and Bottle 2 has top=1 != 3 -> pouring 0 into empty Clay bottle 1 IS allowed
    assert!(g_empty.try_pour(0, 1).ok);
}

#[test]
fn clay_completion_triggers_curtain_unlock_and_plaster_break() {
    let level = make_level(
        "clay_triggers_curtain_and_plaster",
        2,
        vec![
            make_bottle(0, 0.0, 0.0, vec![cell(1), None, None, None], vec![]),
            make_bottle(
                1,
                2.0,
                0.0,
                vec![cell(1), cell(1), cell(1), None],
                vec![clay()],
            ),
            make_bottle(
                2,
                4.0,
                0.0,
                vec![cell(2), cell(2), cell(2), cell(2)],
                vec![plaster()],
            ),
            make_bottle(
                3,
                0.0,
                -4.0,
                vec![cell(2), cell(2), None, None],
                vec![curtain(1)],
            ),
        ],
    );

    let mut game = Game::from_level_with_mechanics(level, BLOCKERS_ONLY).unwrap();
    let res = game.try_pour(0, 1);
    assert!(res.ok);
    assert!(res.events.contains(&EngineEvent::ObstacleBroken {
        bottle: 1,
        obstacle_type: 6,
        kind: BlockerKind::Clay,
        color: None,
    }));
    assert!(res.events.contains(&EngineEvent::ObstacleBroken {
        bottle: 3,
        obstacle_type: 4,
        kind: BlockerKind::Curtain,
        color: Some(1),
    }));
    assert!(res.events.contains(&EngineEvent::ObstacleBroken {
        bottle: 2,
        obstacle_type: 7,
        kind: BlockerKind::Plaster,
        color: None,
    }));
    assert!(!res.state.bottles[2].hides_contents);
    assert!(!res.state.bottles[3].hides_contents);
}

// ---------------------------------------------------------------------------
// Plaster (OBIM.Id = 7) Tests — docs/mechanics/05-obim-7-plaster.md
// ---------------------------------------------------------------------------

#[test]
fn plaster_breaks_on_left_or_right_horizontal_neighbor_only() {
    // Row 0 (y = 4.0): [0(A), 1(B Plaster), 2(C)]
    // Row 1 (y = 0.0): [3(D), 4(E Plaster), 5(F)]
    // Note: 0 completes -> breaks 1 (left neighbor).
    //       5 completes -> breaks 4 (right neighbor).
    let level = make_level(
        "plaster_horizontal",
        4,
        vec![
            make_bottle(0, 0.0, 4.0, vec![cell(1), cell(1), cell(1), None], vec![]),
            make_bottle(
                1,
                2.0,
                4.0,
                vec![cell(3), cell(3), None, None],
                vec![plaster()],
            ),
            make_bottle(2, 4.0, 4.0, vec![cell(1), None, None, None], vec![]),
            make_bottle(3, 0.0, 0.0, vec![cell(2), None, None, None], vec![]),
            make_bottle(
                4,
                2.0,
                0.0,
                vec![cell(3), cell(3), None, None],
                vec![plaster()],
            ),
            make_bottle(5, 4.0, 0.0, vec![cell(2), cell(2), cell(2), None], vec![]),
        ],
    );

    let mut game = Game::from_level_with_mechanics(level, BLOCKERS_ONLY).unwrap();
    assert!(game.state().bottles[1].hides_contents);
    assert!(game.state().bottles[4].hides_contents);
    assert!(!game.try_pour(1, 4).ok);
    assert!(!game.try_pour(0, 1).ok);

    // Complete left neighbor 0 (pour 2 -> 0) -> breaks Plaster on 1
    let res_left = game.try_pour(2, 0);
    assert!(res_left.ok);
    assert!(res_left.events.contains(&EngineEvent::ObstacleBroken {
        bottle: 1,
        obstacle_type: 7,
        kind: BlockerKind::Plaster,
        color: None,
    }));
    assert!(!res_left.state.bottles[1].hides_contents);
    assert!(res_left.state.bottles[1].obstacles.is_empty());

    // Complete right neighbor 5 (pour 3 -> 5) -> breaks Plaster on 4
    let res_right = game.try_pour(3, 5);
    assert!(res_right.ok);
    assert!(res_right.events.contains(&EngineEvent::ObstacleBroken {
        bottle: 4,
        obstacle_type: 7,
        kind: BlockerKind::Plaster,
        color: None,
    }));
    assert!(!res_right.state.bottles[4].hides_contents);

    // Undo restores Plaster cleanly (1-use per attempt)
    let u = game.undo();
    assert!(u.ok);
    assert_eq!(u.state.undo_remaining, 0);
    assert!(u.state.bottles[4].hides_contents);
    assert_eq!(u.state.bottles[4].obstacles.len(), 1);
    assert!(!game.undo().ok);

    // Re-break Plaster on 4 and win
    assert!(game.try_pour(3, 5).ok);
    let res_win = game.try_pour(1, 4);
    assert!(res_win.ok);
    assert!(res_win.state.won);
}

#[test]
fn plaster_does_not_break_on_vertical_neighbor_or_row_wrap_or_extra_bottle() {
    // Row 0 (y = 4.0): [0(A at x=0), 1(B Plaster at x=2), 2(end at x=4)]
    // Row 1 (y = 0.0): [3(C Plaster at x=0), 6(spacer at x=1), 4(D at x=2, directly below B!), 5(helper at x=4)]
    // Also test within-epsilon row grouping: 4.02 and 4.0 are same row, 0.0 is different row.
    let level = make_level(
        "plaster_no_vertical_or_wrap",
        3,
        vec![
            make_bottle(0, 0.0, 4.0, vec![cell(1), None, None, None], vec![]),
            make_bottle(
                1,
                2.0,
                4.02,
                vec![cell(2), cell(2), cell(2), cell(2)],
                vec![plaster()],
            ),
            make_bottle(2, 4.0, 4.0, vec![cell(3), cell(3), cell(3), None], vec![]),
            make_bottle(
                3,
                0.0,
                0.0,
                vec![cell(1), cell(1), cell(1), None],
                vec![plaster()],
            ),
            make_bottle(4, 2.0, 0.0, vec![cell(1), cell(1), cell(1), None], vec![]),
            make_bottle(5, 4.0, 0.0, vec![cell(3), None, None, None], vec![]),
            make_bottle(6, 1.0, 0.0, vec![cell(2), None, None, None], vec![]),
        ],
    );

    let mut game = Game::from_level_with_mechanics(level, BLOCKERS_ONLY).unwrap();

    // 1. Vertical neighbor: complete 4 (at x=2, y=0) directly below 1 (at x=2, y=4.02)
    let res_vert = game.try_pour(0, 4);
    assert!(res_vert.ok);
    assert!(!res_vert
        .events
        .iter()
        .any(|e| matches!(e, EngineEvent::ObstacleBroken { bottle: 1, .. })));
    assert!(res_vert.state.bottles[1].hides_contents);

    // 2. Row wrap-around: complete 2 (rightmost of row 0) must NOT break 3 (leftmost of row 1)
    let res_wrap = game.try_pour(5, 2);
    assert!(res_wrap.ok);
    assert!(!res_wrap
        .events
        .iter()
        .any(|e| matches!(e, EngineEvent::ObstacleBroken { bottle: 3, .. })));
    assert!(res_wrap.state.bottles[3].hides_contents);

    // 3. Extra bottle added at runtime has pos=(0,0) and is_extra=true;
    //    completing it must NOT wire as a horizontal neighbor to break Plaster.
    let s_extra = game.add_extra_bottle(4);
    assert!(s_extra.bottles[7].is_extra);
    // Complete extra bottle 6 by pouring color 4 from two non-adjacent helper bottles (0 and 5).
    // (Note: set up a dedicated board for extra bottle completion check.)
    let extra_board = make_level(
        "extra_no_plaster_break",
        2,
        vec![
            make_bottle(0, 0.0, 4.0, vec![cell(4), cell(4), None, None], vec![]),
            make_bottle(1, 2.0, 4.0, vec![cell(4), cell(4), None, None], vec![]),
            make_bottle(
                2,
                0.0,
                0.0,
                vec![cell(1), cell(1), cell(1), cell(1)],
                vec![plaster()],
            ),
        ],
    );
    let mut g_extra = Game::from_level_with_mechanics(extra_board, BLOCKERS_ONLY).unwrap();
    let s1 = g_extra.add_extra_bottle(4);
    assert!(s1.bottles[3].is_extra);
    assert!(g_extra.try_pour(0, 3).ok);
    let res_extra_complete = g_extra.try_pour(1, 3);
    assert!(res_extra_complete.ok);
    assert!(res_extra_complete.state.bottles[3].completed);
    assert!(
        !res_extra_complete
            .events
            .iter()
            .any(|e| matches!(e, EngineEvent::ObstacleBroken { bottle: 2, .. })),
        "Completing an extra bottle must not break Plaster on any level bottle"
    );
    assert!(res_extra_complete.state.bottles[2].hides_contents);
}

#[test]
fn solver_empties_plaster_adjacent_mono_bottle_into_empty_bottle() {
    // Row 0: [0: [1, 1, -, -], 1: [2, 2, -, -] (Plaster), 2: [2, 2, -, -], 3: [1, 1, -, -]]
    // Wait: Bottle 0 is monochromatic [1, 1, -, -] and adjacent to Plaster bottle 1!
    // Bottle 3 is [1, 1, -, -] (NOT adjacent to Plaster).
    // Bottle 4 is empty [None; 4] (far away, y=-4).
    // To break Plaster on bottle 1, you can either complete bottle 0 (with 1s from bottle 3)
    // OR complete bottle 2 (with 2s, wait: bottle 2 has [2,2], only 2 units of 2 are free until 1 opens!).
    // Wait: let's make Bottle 0 [1, 1, -, -] (adjacent to Plaster 1),
    // Bottle 3 [3, 1, 1, -] (has 3 at bottom!), and Bottle 4 [3, 3, 3, -] -> no, even simpler:
    // Bottle 0 (x=0, y=4): [1, 1, -, -] (monochromatic! adjacent to Plaster 1!)
    // Bottle 1 (x=2, y=4): [2, 2, -, -] (Plaster!)
    // Bottle 2 (x=0, y=0): [2, 2, -, -] (not adjacent to Plaster 1)
    // Bottle 3 (x=2, y=0): [1, 1, -, -] (not adjacent to Plaster 1)
    // Wait: here 0 -> 3 completes 3 (does NOT break 1!), whereas 3 -> 0 completes 0 (DOES break 1!).
    // Now make a case where you MUST empty mono bottle 0 into empty bottle 4 so you can fill 0 with color 3:
    // Bottle 0 (x=0, y=4): [1, -, -, -] (mono! adjacent to Plaster 1!)
    // Bottle 1 (x=2, y=4): [2, 2, -, -] (Plaster!)
    // Bottle 2 (x=0, y=0): [3, 3, 3, -]
    // Bottle 3 (x=2, y=0): [1, 1, 1, 3]
    // Bottle 4 (x=4, y=0): [2, 2, -, -]
    // Bottle 5 (x=6, y=0): [None; 4] (empty!)
    // Look at the ONLY winning sequence:
    // 1. Pour mono bottle 0 [1] into empty bottle 5 (or bottle 3? bottle 3 has 3 on top, so 0 CANNOT pour into 3!
    //    Bottle 0 MUST pour its mono [1] into empty bottle 5!)
    // 2. Now bottle 0 is empty and adjacent to Plaster 1!
    // 3. Pour 3 from bottle 3 into empty bottle 0 (or bottle 2 -> 0), then pour 2 -> 0 (or 3 -> 2) to complete color 3 INSIDE bottle 0!
    // 4. Completing bottle 0 breaks Plaster on bottle 1!
    // 5. Then bottle 3's [1,1,1] + bottle 5's [1] complete, and bottle 1 + bottle 4 complete!
    // If `allow_mono_to_empty_prune` pruned `0 -> 5`, this board would be UNSOLVABLE!
    let level = make_level(
        "plaster_mono_to_empty_needed",
        3,
        vec![
            make_bottle(0, 0.0, 4.0, vec![cell(1), None, None, None], vec![]),
            make_bottle(
                1,
                2.0,
                4.0,
                vec![cell(2), cell(2), None, None],
                vec![plaster()],
            ),
            make_bottle(2, 0.0, 0.0, vec![cell(3), cell(3), cell(3), None], vec![]),
            make_bottle(
                3,
                2.0,
                0.0,
                vec![cell(1), cell(1), cell(1), cell(3)],
                vec![],
            ),
            make_bottle(4, 4.0, 0.0, vec![cell(2), cell(2), None, None], vec![]),
            make_bottle(5, 6.0, 0.0, vec![None, None, None, None], vec![]),
        ],
    );

    let report = solve_level_with_mechanics(&level, 50_000, BLOCKERS_ONLY);
    assert!(
        report.solved,
        "Solver must not prune mono->empty when origin is adjacent to active Plaster: {report:?}"
    );
    let actions: Vec<EngineAction> = report
        .moves
        .iter()
        .map(|m| EngineAction::Pour {
            from: m.from,
            to: m.to,
        })
        .collect();
    let replayed = Game::replay_with_mechanics(level, &actions, BLOCKERS_ONLY).unwrap();
    assert!(replayed.state().won);
}

// ---------------------------------------------------------------------------
// Real Release 1 Level Solve & Replay Integration Tests
// ---------------------------------------------------------------------------

#[test]
fn real_release_1_blocker_levels_solve_and_replay() {
    let blocker_only_ids = [
        "v3magicsort_v3magicsort20_difficulty1-5", // Curtain intro
        "v3magicsort_v3magicsort60_difficulty1-5", // Clay intro
        "iapmagicsort_iapmagicsort110_difficulty1-4", // Plaster + Clay intro
    ];

    for id in blocker_only_ids {
        let level = load_real_level(id);
        let report = solve_level_with_mechanics(&level, 250_000, BLOCKERS_ONLY);
        assert!(report.solved, "Expected {id} to solve cleanly: {report:?}");
        let actions: Vec<EngineAction> = report
            .moves
            .iter()
            .map(|m| EngineAction::Pour {
                from: m.from,
                to: m.to,
            })
            .collect();
        let replayed = Game::replay_with_mechanics(level, &actions, BLOCKERS_ONLY).unwrap();
        assert!(replayed.state().won, "Replay of {id} did not end in Won");
    }

    // Journey #71 combines Curtain + Clay + Hidden layers (BIM.Id == 2)
    let lvl71 = load_real_level("iapmagicsort_iapmagicsort71_difficulty1-5");
    let report71 = solve_level_with_mechanics(&lvl71, 250_000, BLOCKERS_AND_HIDDEN);
    assert!(
        report71.solved,
        "Expected iapmagicsort_iapmagicsort71_difficulty1-5 to solve cleanly: {report71:?}"
    );
    let actions71: Vec<EngineAction> = report71
        .moves
        .iter()
        .map(|m| EngineAction::Pour {
            from: m.from,
            to: m.to,
        })
        .collect();
    let replayed71 = Game::replay_with_mechanics(lvl71, &actions71, BLOCKERS_AND_HIDDEN).unwrap();
    assert!(replayed71.state().won);
}
