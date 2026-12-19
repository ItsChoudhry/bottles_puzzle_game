use crate::rules::mechanics::MechanicHooks;
use crate::state::BoardState;
use crate::types::{CanonicalCell, EngineEvent, Move};

/// Implements `01-hidden-layers.md` (`BIM.Id = 2`, `?` mystery cells).
///
/// - `is_cell_hidden`: treats `kind == 2 || hidden` as concealed so contiguous
///   identical-colour `?` cells share a run while separating from visible cells
///   of the same colour above or below.
/// - `on_after_pour`: after pouring from `origin_idx`, if the newly exposed top
///   cell is hidden, flips the entire contiguous top `?` run of that colour to
///   visible (`hidden = false, kind = 1`) and emits a single `EngineEvent::Revealed`.
/// - `move_priority_hint`: slightly prioritizes moves that uncover a `?` cell.
pub struct HiddenLayerMechanic;

pub static HIDDEN_MECHANIC: HiddenLayerMechanic = HiddenLayerMechanic;

impl HiddenLayerMechanic {
    fn reveal_top_hidden(
        &self,
        board: &mut BoardState,
        bottle_idx: usize,
        events: &mut Vec<EngineEvent>,
    ) {
        let Some(bottle) = board.bottles.get_mut(bottle_idx) else {
            return;
        };

        let len = bottle.filled_count();
        if len == 0 {
            return;
        }

        let Some(top) = bottle.cells[len - 1] else {
            return;
        };
        if !self.is_cell_hidden(&top) {
            return;
        }

        let mut start = len - 1;
        while start > 0 {
            if let Some(below) = bottle.cells[start - 1] {
                if below.color == top.color && self.is_cell_hidden(&below) {
                    start -= 1;
                    continue;
                }
            }
            break;
        }

        let mut revealed_cells = Vec::with_capacity(len - start);
        for slot in start..len {
            if let Some(cell) = bottle.cells[slot].as_mut() {
                cell.hidden = false;
                cell.kind = 1;
                revealed_cells.push(slot);
            }
        }

        if !revealed_cells.is_empty() {
            events.push(EngineEvent::Revealed {
                bottle: bottle_idx,
                cells: revealed_cells,
                color: top.color,
            });
        }
    }
}

impl MechanicHooks for HiddenLayerMechanic {
    fn name(&self) -> &'static str {
        "hidden"
    }

    fn is_cell_hidden(&self, cell: &CanonicalCell) -> bool {
        cell.kind == 2 || cell.hidden
    }

    fn on_after_pour(
        &self,
        board: &mut BoardState,
        origin_idx: usize,
        _target_idx: usize,
        events: &mut Vec<EngineEvent>,
    ) {
        self.reveal_top_hidden(board, origin_idx, events);
    }

    fn on_after_shuffle(
        &self,
        board: &mut BoardState,
        bottle_idx: usize,
        events: &mut Vec<EngineEvent>,
    ) {
        self.reveal_top_hidden(board, bottle_idx, events);
    }

    fn move_priority_hint(&self, board: &BoardState, m: Move) -> i32 {
        let Some(origin) = board.bottles.get(m.from) else {
            return 0;
        };
        let filled = origin.filled_count();
        if filled > m.amount {
            if let Some(next_top) = origin.cells[filled - m.amount - 1] {
                if self.is_cell_hidden(&next_top) {
                    return 8;
                }
            }
        }
        0
    }
}
