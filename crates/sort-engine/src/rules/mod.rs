pub mod mechanics;

use std::borrow::Cow;

use crate::rules::mechanics::{active_mechanics, MechanicHooks};
use crate::state::{BoardState, BottleRuntime};
use crate::types::{CanonicalCell, EngineEvent, Move};

#[derive(Clone)]
pub struct RuleSet {
    pub mechanics: Cow<'static, [&'static dyn MechanicHooks]>,
}

impl RuleSet {
    pub fn default_rules() -> Self {
        Self {
            mechanics: Cow::Borrowed(active_mechanics()),
        }
    }

    pub fn with_mechanics(mechanics: &[&'static dyn MechanicHooks]) -> Self {
        Self {
            mechanics: Cow::Owned(mechanics.to_vec()),
        }
    }
}

pub fn init_board(board: &mut BoardState, rules: &RuleSet) {
    for mech in rules.mechanics.iter() {
        mech.on_board_init(board);
    }
    sync_hides_contents(board, rules);
}

pub fn sync_hides_contents(board: &mut BoardState, rules: &RuleSet) {
    for idx in 0..board.bottles.len() {
        board.bottles[idx].hides_contents = rules
            .mechanics
            .iter()
            .any(|m| m.hides_contents(board, idx));
    }
}

#[inline]
pub fn is_cell_hidden(cell: &CanonicalCell, rules: &RuleSet) -> bool {
    rules.mechanics.iter().any(|m| m.is_cell_hidden(cell))
}

/// Returns `(top_color, top_is_hidden, run_height)` for the contiguous top run
/// sharing `(color, is_cell_hidden)`.
pub fn top_run(bottle: &BottleRuntime, rules: &RuleSet) -> Option<(i32, bool, usize)> {
    let len = bottle.filled_count();
    if len == 0 {
        return None;
    }
    let top = bottle.cells[len - 1]?;
    let top_hidden = is_cell_hidden(&top, rules);
    let mut run = 1usize;
    for i in (0..len - 1).rev() {
        if let Some(cell) = bottle.cells[i] {
            if cell.color == top.color && is_cell_hidden(&cell, rules) == top_hidden {
                run += 1;
            } else {
                break;
            }
        } else {
            break;
        }
    }
    Some((top.color, top_hidden, run))
}

pub fn allows_origin(board: &BoardState, origin_idx: usize, rules: &RuleSet) -> bool {
    let b = &board.bottles[origin_idx];
    if b.is_empty() || b.completed {
        return false;
    }
    rules.mechanics.iter().all(|m| m.allows_origin(board, origin_idx))
}

pub fn allows_target(
    board: &BoardState,
    origin_idx: usize,
    target_idx: usize,
    origin_top_color: i32,
    rules: &RuleSet,
) -> bool {
    if origin_idx == target_idx {
        return false;
    }
    let target = &board.bottles[target_idx];
    if target.completed || target.is_full() {
        return false;
    }
    if let Some(target_color) = target.top_color() {
        if target_color != origin_top_color {
            return false;
        }
    }
    rules
        .mechanics
        .iter()
        .all(|m| m.allows_target(board, origin_idx, target_idx, origin_top_color))
}

pub fn legal_moves(board: &BoardState, rules: &RuleSet) -> Vec<Move> {
    let mut moves = Vec::new();
    let n = board.bottles.len();
    for from in 0..n {
        if !allows_origin(board, from, rules) {
            continue;
        }
        let Some((top_color, _top_hidden, run_len)) = top_run(&board.bottles[from], rules) else {
            continue;
        };
        for to in 0..n {
            if !allows_target(board, from, to, top_color, rules) {
                continue;
            }
            let amount = run_len.min(board.bottles[to].empty_count());
            if amount > 0 {
                moves.push(Move { from, to, amount });
            }
        }
    }
    moves
}

pub fn can_pour(
    board: &BoardState,
    from: usize,
    to: usize,
    rules: &RuleSet,
) -> Result<usize, String> {
    let n = board.bottles.len();
    if from >= n || to >= n {
        return Err(format!("Bottle index out of bounds (from={from}, to={to}, count={n})"));
    }
    if from == to {
        return Err("Cannot pour a bottle into itself".to_string());
    }
    if is_won(board, rules) {
        return Err("Level is already won".to_string());
    }
    if !allows_origin(board, from, rules) {
        return Err(format!("Bottle {from} cannot be selected as pour origin"));
    }
    let Some((top_color, _top_hidden, run_len)) = top_run(&board.bottles[from], rules) else {
        return Err(format!("Bottle {from} is empty"));
    };
    if !allows_target(board, from, to, top_color, rules) {
        return Err(format!("Bottle {to} cannot receive color {top_color} from bottle {from}"));
    }
    let amount = run_len.min(board.bottles[to].empty_count());
    if amount == 0 {
        return Err(format!("Bottle {to} is full"));
    }
    Ok(amount)
}

pub fn should_complete(board: &BoardState, bottle_idx: usize, rules: &RuleSet) -> Option<i32> {
    let b = &board.bottles[bottle_idx];
    if b.completed || b.is_empty() {
        return None;
    }
    let (top_color, top_hidden, run_len) = top_run(b, rules)?;
    if top_hidden || run_len != b.capacity || !b.all_cells_visible() {
        return None;
    }
    if !rules
        .mechanics
        .iter()
        .all(|m| m.allows_complete(board, bottle_idx, run_len, top_color))
    {
        return None;
    }
    Some(top_color)
}

pub fn apply_pour(
    board: &mut BoardState,
    from: usize,
    to: usize,
    rules: &RuleSet,
) -> Result<(usize, Vec<EngineEvent>), String> {
    let amount = can_pour(board, from, to, rules)?;
    let from_len = board.bottles[from].filled_count();
    let to_len = board.bottles[to].filled_count();
    let color = board.bottles[from].cells[from_len - 1]
        .expect("validated non-empty origin")
        .color;

    for i in 0..amount {
        board.bottles[from].cells[from_len - 1 - i] = None;
        board.bottles[to].cells[to_len + i] = Some(CanonicalCell {
            color,
            hidden: false,
            kind: 1,
        });
    }

    board.moves += 1;

    let from_top_after = board.bottles[from].filled_count();
    let to_top_after = board.bottles[to].filled_count();

    let mut events = Vec::with_capacity(4);
    events.push(EngineEvent::Poured {
        from,
        to,
        color,
        amount,
        from_top_after,
        to_top_after,
    });

    for mech in rules.mechanics.iter() {
        mech.on_after_pour(board, from, to, &mut events);
    }

    if let Some(completed_color) = should_complete(board, to, rules) {
        board.bottles[to].completed = true;
        events.push(EngineEvent::BottleCompleted {
            bottle: to,
            color: completed_color,
        });
        for mech in rules.mechanics.iter() {
            mech.on_bottle_completed(board, to, completed_color, &mut events);
        }
        sync_hides_contents(board, rules);
    }

    let won = is_won(board, rules);
    if won {
        events.push(EngineEvent::Won { moves: board.moves });
    } else if legal_moves(board, rules).is_empty() {
        events.push(EngineEvent::Stuck);
    }

    Ok((amount, events))
}

pub fn is_won(board: &BoardState, rules: &RuleSet) -> bool {
    let bottles_clear = board.bottles.iter().all(|b| {
        b.obstacles.is_empty()
            && (b.is_empty()
                || (b.completed
                    && b.all_cells_visible()
                    && b.is_monochromatic()
                    && b.cells
                        .iter()
                        .flatten()
                        .all(|c| !is_cell_hidden(c, rules))))
    });
    if !bottles_clear {
        return false;
    }
    rules.mechanics.iter().all(|m| m.is_won_extra_check(board))
}

pub fn is_stuck(board: &BoardState, rules: &RuleSet) -> bool {
    !is_won(board, rules) && legal_moves(board, rules).is_empty()
}

pub fn apply_shuffle(
    board: &mut BoardState,
    bottle_idx: usize,
    rules: &RuleSet,
) -> Result<(i32, usize, Vec<EngineEvent>), String> {
    let n = board.bottles.len();
    if bottle_idx >= n {
        return Err(format!(
            "Bottle index out of bounds (bottle={bottle_idx}, count={n})"
        ));
    }
    if is_won(board, rules) {
        return Err("Level is already won".to_string());
    }

    let (color, run_len, filled) = {
        let b = &board.bottles[bottle_idx];
        if b.is_empty() {
            return Err(format!("Bottle {bottle_idx} is empty"));
        }
        if b.completed {
            return Err(format!("Bottle {bottle_idx} is already completed"));
        }
        if !b.obstacles.is_empty() {
            return Err(format!("Bottle {bottle_idx} is blocked by an obstacle"));
        }
        if b.is_monochromatic() {
            return Err(format!("Bottle {bottle_idx} is monochromatic"));
        }

        let filled = b.filled_count();
        let first = b.cells[0].expect("validated non-empty bottle has cell at 0");
        let first_hidden = is_cell_hidden(&first, rules);
        let mut run_len = 1usize;
        while run_len < filled {
            if let Some(cell) = b.cells[run_len] {
                if cell.color == first.color && is_cell_hidden(&cell, rules) == first_hidden {
                    run_len += 1;
                    continue;
                }
            }
            break;
        }
        (first.color, run_len, filled)
    };

    board.bottles[bottle_idx].cells[..filled].rotate_left(run_len);

    let mut events = Vec::with_capacity(3);
    events.push(EngineEvent::Shuffled {
        bottle: bottle_idx,
        color,
        amount: run_len,
    });

    for mech in rules.mechanics.iter() {
        mech.on_after_shuffle(board, bottle_idx, &mut events);
    }

    if is_stuck(board, rules) {
        events.push(EngineEvent::Stuck);
    }

    Ok((color, run_len, events))
}
