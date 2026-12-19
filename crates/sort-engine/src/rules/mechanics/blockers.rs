use crate::rules::mechanics::{horizontal_neighbors, MechanicHooks};
use crate::state::BoardState;
use crate::types::{BlockerKind, EngineEvent, Move};

/// Mechanic hook implementation for Release 1 bottle obstacles:
/// - `OBIM.Id = 4` (`Curtain`): conceals contents, blocks origin & target, unlocks globally on matching `Obj.CI` completion.
/// - `OBIM.Id = 6` (`Clay`): keeps contents visible, blocks origin, allows target with Two-Clay Guard, breaks on self-completion.
/// - `OBIM.Id = 7` (`Plaster`): conceals contents, blocks origin & target, breaks when either immediate horizontal neighbour completes.
pub struct BlockersMechanic;

pub static BLOCKERS_MECHANIC: BlockersMechanic = BlockersMechanic;

fn has_any_plaster(board: &BoardState) -> bool {
    board
        .bottles
        .iter()
        .any(|b| b.has_blocker(BlockerKind::Plaster))
}

fn has_adjacent_plaster(board: &BoardState, bottle_idx: usize) -> bool {
    if !has_any_plaster(board) {
        return false;
    }
    let neighbors = horizontal_neighbors(&board.bottles);
    let (left, right) = neighbors[bottle_idx];
    left.is_some_and(|i| board.bottles[i].has_blocker(BlockerKind::Plaster))
        || right.is_some_and(|i| board.bottles[i].has_blocker(BlockerKind::Plaster))
}

impl MechanicHooks for BlockersMechanic {
    fn name(&self) -> &'static str {
        "blockers"
    }

    fn hides_contents(&self, board: &BoardState, bottle_idx: usize) -> bool {
        let bottle = &board.bottles[bottle_idx];
        bottle.has_blocker(BlockerKind::Curtain) || bottle.has_blocker(BlockerKind::Plaster)
    }

    fn allows_origin(&self, board: &BoardState, origin_idx: usize) -> bool {
        let bottle = &board.bottles[origin_idx];
        !(bottle.has_blocker(BlockerKind::Curtain)
            || bottle.has_blocker(BlockerKind::Clay)
            || bottle.has_blocker(BlockerKind::Plaster))
    }

    fn allows_target(
        &self,
        board: &BoardState,
        origin_idx: usize,
        target_idx: usize,
        origin_top_color: i32,
    ) -> bool {
        let target = &board.bottles[target_idx];
        if target.has_blocker(BlockerKind::Curtain) || target.has_blocker(BlockerKind::Plaster) {
            return false;
        }
        if target.has_blocker(BlockerKind::Clay) {
            // Two-Clay Guard (`HasDifferentBottleWithClayAndSameColor`):
            // Block pouring into a Clay bottle if any third bottle `other`
            // (`other != origin && other != target`) has active Clay, is non-empty,
            // and has `other.top_color() == Some(origin_top_color)`.
            let conflict = board.bottles.iter().any(|other| {
                other.index != origin_idx
                    && other.index != target_idx
                    && other.has_blocker(BlockerKind::Clay)
                    && !other.is_empty()
                    && other.top_color() == Some(origin_top_color)
            });
            if conflict {
                return false;
            }
        }
        true
    }

    fn on_bottle_completed(
        &self,
        board: &mut BoardState,
        completed_idx: usize,
        color: i32,
        events: &mut Vec<EngineEvent>,
    ) {
        // 1. Self-completion breaks Clay (`OBIM = 6`) on `completed_idx`.
        if board.bottles[completed_idx].has_blocker(BlockerKind::Clay) {
            board.bottles[completed_idx]
                .obstacles
                .retain(|o| o.kind != BlockerKind::Clay);
            events.push(EngineEvent::ObstacleBroken {
                bottle: completed_idx,
                obstacle_type: 6,
                kind: BlockerKind::Clay,
                color: None,
            });
        }

        // 2. Completing a bottle of `color` unlocks every Curtain (`OBIM = 4`)
        //    on the board whose `objective_color == Some(color)`.
        for i in 0..board.bottles.len() {
            let matches_curtain = board.bottles[i]
                .obstacles
                .iter()
                .any(|o| o.kind == BlockerKind::Curtain && o.objective_color == Some(color));
            if matches_curtain {
                board.bottles[i]
                    .obstacles
                    .retain(|o| !(o.kind == BlockerKind::Curtain && o.objective_color == Some(color)));
                events.push(EngineEvent::ObstacleBroken {
                    bottle: i,
                    obstacle_type: 4,
                    kind: BlockerKind::Curtain,
                    color: Some(color),
                });
            }
        }

        // 3. Completing `completed_idx` breaks Plaster (`OBIM = 7`) on its immediate
        //    horizontal neighbours in the same row (`|y1 - y2| < 0.05`, `x` ascending,
        //    non-extra bottles only).
        if has_any_plaster(board) {
            let neighbors = horizontal_neighbors(&board.bottles);
            let (left, right) = neighbors[completed_idx];
            for n in [left, right].into_iter().flatten() {
                if board.bottles[n].has_blocker(BlockerKind::Plaster) {
                    board.bottles[n]
                        .obstacles
                        .retain(|o| o.kind != BlockerKind::Plaster);
                    events.push(EngineEvent::ObstacleBroken {
                        bottle: n,
                        obstacle_type: 7,
                        kind: BlockerKind::Plaster,
                        color: None,
                    });
                }
            }
        }
    }

    fn is_won_extra_check(&self, board: &BoardState) -> bool {
        !board.bottles.iter().any(|b| {
            b.has_blocker(BlockerKind::Curtain)
                || b.has_blocker(BlockerKind::Clay)
                || b.has_blocker(BlockerKind::Plaster)
        })
    }

    fn allow_mono_to_empty_prune(
        &self,
        board: &BoardState,
        origin_idx: usize,
        _target_idx: usize,
    ) -> bool {
        // Emptying `origin_idx` can be required to free it for completing a 4-unit
        // colour inside `origin_idx` and thereby break an adjacent Plaster bottle.
        !has_adjacent_plaster(board, origin_idx)
    }

    fn bottle_hash_tag(&self, board: &BoardState, bottle_idx: usize) -> Option<u64> {
        let bottle = &board.bottles[bottle_idx];
        if bottle.has_blocker(BlockerKind::Plaster) || has_adjacent_plaster(board, bottle_idx) {
            Some(bottle_idx as u64)
        } else {
            None
        }
    }

    fn move_priority_hint(&self, board: &BoardState, m: Move) -> i32 {
        let origin = &board.bottles[m.from];
        let target = &board.bottles[m.to];
        let Some(color) = origin.top_color() else {
            return 0;
        };

        let mut bonus = 0i32;

        if target.has_blocker(BlockerKind::Clay) {
            bonus += 4;
        }

        let completes_target = target.filled_count() + m.amount == target.capacity
            && target.is_monochromatic()
            && target.all_cells_visible()
            && (!board.has_long_bottles
                || target.is_long_bottle
                || board.total_color_count(color) == target.capacity);

        if completes_target {
            if target.has_blocker(BlockerKind::Clay) {
                bonus += 24;
            }
            let matching_curtains = board
                .bottles
                .iter()
                .filter(|b| {
                    b.obstacles
                        .iter()
                        .any(|o| o.kind == BlockerKind::Curtain && o.objective_color == Some(color))
                })
                .count();
            bonus += (matching_curtains as i32) * 28;

            if has_any_plaster(board) {
                let neighbors = horizontal_neighbors(&board.bottles);
                let (left, right) = neighbors[m.to];
                if left.is_some_and(|i| board.bottles[i].has_blocker(BlockerKind::Plaster)) {
                    bonus += 28;
                }
                if right.is_some_and(|i| board.bottles[i].has_blocker(BlockerKind::Plaster)) {
                    bonus += 28;
                }
            }
        }

        bonus
    }
}
