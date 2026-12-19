use crate::state::{BoardState, BottleRuntime};
use crate::types::{CanonicalCell, EngineEvent, Move};

/// Extensible mechanic hook interface for Release 1 (and future) mechanics.
///
/// Phase 3 workers implement `hidden.rs`, `tall.rs`, and `blockers.rs` behind
/// this trait without needing to modify `rules/mod.rs`, `state.rs`, or `solver.rs`.
pub trait MechanicHooks: Send + Sync {
    /// Human-readable mechanic identifier.
    fn name(&self) -> &'static str;

    /// Called once when a board is initialized or restarted.
    fn on_board_init(&self, _board: &mut BoardState) {}

    /// Whether `cell` should be treated as a hidden `?` layer for run-grouping.
    fn is_cell_hidden(&self, _cell: &CanonicalCell) -> bool {
        false
    }

    /// Whether `bottle_idx` currently hides its internal liquid contents from the player.
    fn hides_contents(&self, _board: &BoardState, _bottle_idx: usize) -> bool {
        false
    }

    /// Whether `origin_idx` is allowed to be poured FROM.
    fn allows_origin(&self, _board: &BoardState, _origin_idx: usize) -> bool {
        true
    }

    /// Whether `target_idx` is allowed to receive a pour of `origin_top_color` from `origin_idx`.
    fn allows_target(
        &self,
        _board: &BoardState,
        _origin_idx: usize,
        _target_idx: usize,
        _origin_top_color: i32,
    ) -> bool {
        true
    }

    /// Additional completion guard when `bottle_idx` has a full monochromatic visible run.
    fn allows_complete(
        &self,
        _board: &BoardState,
        _bottle_idx: usize,
        _top_run_len: usize,
        _top_color: i32,
    ) -> bool {
        true
    }

    /// Called immediately after liquid is poured from `origin_idx` to `target_idx`
    /// and `EngineEvent::Poured` has been emitted, BEFORE checking bottle completion.
    fn on_after_pour(
        &self,
        _board: &mut BoardState,
        _origin_idx: usize,
        _target_idx: usize,
        _events: &mut Vec<EngineEvent>,
    ) {
    }

    /// Called immediately after `bottle_idx` is shuffled and `EngineEvent::Shuffled`
    /// has been emitted.
    fn on_after_shuffle(
        &self,
        _board: &mut BoardState,
        _bottle_idx: usize,
        _events: &mut Vec<EngineEvent>,
    ) {
    }

    /// Called when `completed_idx` completes with `color`, after `BottleCompleted` is emitted.
    fn on_bottle_completed(
        &self,
        _board: &mut BoardState,
        _completed_idx: usize,
        _color: i32,
        _events: &mut Vec<EngineEvent>,
    ) {
    }

    /// Extra board-level win check beyond core monochromatic/visible rules.
    fn is_won_extra_check(&self, _board: &BoardState) -> bool {
        true
    }

    /// Solver hook: whether pruning a monochromatic unblocked `origin_idx` -> empty `target_idx`
    /// pour is safe. Return `false` if emptying `origin_idx` can still be strategically needed
    /// (e.g., `origin_idx` is adjacent to active Plaster).
    fn allow_mono_to_empty_prune(
        &self,
        _board: &BoardState,
        _origin_idx: usize,
        _target_idx: usize,
    ) -> bool {
        true
    }

    /// Solver hook: optional per-bottle canonical identity tag.
    /// Returning `Some(tag)` prevents the solver from treating `bottle_idx` as symmetric with
    /// other bottles of identical contents (e.g., bottles coupled to active Plaster neighbours).
    fn bottle_hash_tag(&self, _board: &BoardState, _bottle_idx: usize) -> Option<u64> {
        None
    }

    /// Solver hook: extra board-level state hash contribution.
    fn state_hash_extra(&self, _board: &BoardState) -> u64 {
        0
    }

    /// Solver hook: heuristic move-ordering adjustment (higher = prioritized earlier).
    fn move_priority_hint(&self, _board: &BoardState, _m: Move) -> i32 {
        0
    }
}

/// Computes immediate horizontal neighbours `(left, right)` for every bottle index
/// according to `05-obim-7-plaster.md`:
/// - Exclude extra bottles (`is_extra == true`).
/// - Group bottles by `pos.y` ascending (`|y1 - y2| < 0.05` epsilon).
/// - Sort within each row by `pos.x` ascending.
/// - Wire only adjacent bottles in the same row (`row[col - 1]` <-> `row[col + 1]`).
pub fn horizontal_neighbors(bottles: &[BottleRuntime]) -> Vec<(Option<usize>, Option<usize>)> {
    let mut neighbors = vec![(None, None); bottles.len()];
    let mut entries: Vec<(usize, f32, f32)> = bottles
        .iter()
        .filter(|b| !b.is_extra)
        .map(|b| (b.index, b.pos.x, b.pos.y))
        .collect();

    if entries.is_empty() {
        return neighbors;
    }

    entries.sort_by(|a, b| {
        a.2.total_cmp(&b.2)
            .then_with(|| a.1.total_cmp(&b.1))
            .then_with(|| a.0.cmp(&b.0))
    });

    let mut rows: Vec<Vec<(usize, f32, f32)>> = Vec::new();
    for item in entries {
        if let Some(last_row) = rows.last_mut() {
            if (item.2 - last_row[0].2).abs() < 0.05 {
                last_row.push(item);
                continue;
            }
        }
        rows.push(vec![item]);
    }

    for row in &mut rows {
        row.sort_by(|a, b| a.1.total_cmp(&b.1).then_with(|| a.0.cmp(&b.0)));
        for col in 0..row.len() {
            let idx = row[col].0;
            let left = if col > 0 { Some(row[col - 1].0) } else { None };
            let right = if col + 1 < row.len() {
                Some(row[col + 1].0)
            } else {
                None
            };
            neighbors[idx] = (left, right);
        }
    }

    neighbors
}

pub mod blockers;
pub mod hidden;
pub mod tall;

static DEFAULT_MECHANICS: [&dyn MechanicHooks; 3] = [
    &hidden::HIDDEN_MECHANIC,
    &tall::TALL_MECHANIC,
    &blockers::BLOCKERS_MECHANIC,
];

/// Returns the active mechanic hooks registered for the engine.
pub fn active_mechanics() -> &'static [&'static dyn MechanicHooks] {
    &DEFAULT_MECHANICS
}
