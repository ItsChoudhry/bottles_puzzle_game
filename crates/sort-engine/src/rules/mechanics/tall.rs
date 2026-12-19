use crate::rules::mechanics::MechanicHooks;
use crate::state::BoardState;

/// Tall Bottles mechanic (`capacity = 12`, Daily mode).
///
/// Spec: `docs/mechanics/02-tall-bottles.md`.
/// Enforces `BottleItem.ShouldComplete()` when `board.has_long_bottles` is true:
/// a `capacity = 4` bottle (such as an Extra Bottle) holding 4 units of a 12-unit
/// colour MUST NOT complete/lock unless it is itself a long bottle or the total
/// count of `top_color` across the board equals `bottle.capacity`.
pub struct TallBottleMechanic;

pub static TALL_MECHANIC: TallBottleMechanic = TallBottleMechanic;

impl MechanicHooks for TallBottleMechanic {
    fn name(&self) -> &'static str {
        "tall"
    }

    fn allows_complete(
        &self,
        board: &BoardState,
        bottle_idx: usize,
        _top_run_len: usize,
        top_color: i32,
    ) -> bool {
        if !board.has_long_bottles {
            return true;
        }
        let bottle = &board.bottles[bottle_idx];
        bottle.is_long_bottle || board.total_color_count(top_color) == bottle.capacity
    }
}
