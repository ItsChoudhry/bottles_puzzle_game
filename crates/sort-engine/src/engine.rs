use crate::level::{ensure_level_supported, parse_and_validate_level};
use crate::rules::mechanics::MechanicHooks;
use crate::rules::{self, RuleSet};
use crate::solver;
use crate::state::BoardState;
use crate::types::{
    CanonicalLevel, EngineAction, EngineError, GameState, Issue, Move, PourResult, ShuffleResult,
    SolveReport, UndoResult, ADD_BOTTLE_LIMIT, SHUFFLE_LIMIT, UNDO_LIMIT,
};
use crate::undo::UndoHistory;
use crate::validator;

/// Stateful game session for a single `CanonicalLevel`.
#[derive(Clone)]
pub struct Game {
    initial_level: CanonicalLevel,
    board: BoardState,
    history: UndoHistory,
    undo_remaining: u8,
    shuffle_remaining: u8,
    add_bottle_remaining: u8,
    rules: RuleSet,
}

impl Game {
    /// Creates a new `Game` from a validated `CanonicalLevel` using default active mechanics.
    pub fn from_level(level: CanonicalLevel) -> Result<Self, EngineError> {
        Self::from_level_with_mechanics(level, &RuleSet::default_rules().mechanics)
    }

    /// Creates a new `Game` from a `CanonicalLevel` with an explicit mechanic slice.
    pub fn from_level_with_mechanics(
        level: CanonicalLevel,
        mechanics: &[&'static dyn MechanicHooks],
    ) -> Result<Self, EngineError> {
        ensure_level_supported(&level)?;
        let rules = RuleSet::with_mechanics(mechanics);
        let mut board = BoardState::from_level(&level);
        rules::init_board(&mut board, &rules);
        Ok(Self {
            initial_level: level,
            board,
            history: UndoHistory::new(),
            undo_remaining: UNDO_LIMIT,
            shuffle_remaining: SHUFFLE_LIMIT,
            add_bottle_remaining: ADD_BOTTLE_LIMIT,
            rules,
        })
    }

    /// Parses and validates `level_json` and constructs a new `Game`.
    pub fn from_json(level_json: &str) -> Result<Self, EngineError> {
        let level = parse_and_validate_level(level_json)?;
        Self::from_level(level)
    }

    /// Replays a sequence of `EngineAction`s deterministically from the initial level state.
    pub fn replay(level: CanonicalLevel, actions: &[EngineAction]) -> Result<Self, EngineError> {
        Self::replay_with_mechanics(level, actions, &RuleSet::default_rules().mechanics)
    }

    /// Replays a sequence of `EngineAction`s with an explicit mechanic slice.
    pub fn replay_with_mechanics(
        level: CanonicalLevel,
        actions: &[EngineAction],
        mechanics: &[&'static dyn MechanicHooks],
    ) -> Result<Self, EngineError> {
        let mut game = Self::from_level_with_mechanics(level, mechanics)?;
        for (step, action) in actions.iter().enumerate() {
            match *action {
                EngineAction::Pour { from, to } => {
                    let res = game.try_pour(from, to);
                    if !res.ok {
                        return Err(EngineError::new(
                            "INVALID_REPLAY_ACTION",
                            format!(
                                "Replay failed at action {step} (pour {from} -> {to}): {}",
                                res.reason.unwrap_or_else(|| "illegal pour".to_string())
                            ),
                        ));
                    }
                }
                EngineAction::Shuffle { bottle } => {
                    let res = game.shuffle(bottle);
                    if !res.ok {
                        return Err(EngineError::new(
                            "INVALID_REPLAY_ACTION",
                            format!(
                                "Replay failed at action {step} (shuffle {bottle}): {}",
                                res.reason.unwrap_or_else(|| "illegal shuffle".to_string())
                            ),
                        ));
                    }
                }
                EngineAction::Extra { capacity } => {
                    if rules::is_won(&game.board, &game.rules) {
                        return Err(EngineError::new(
                            "INVALID_REPLAY_ACTION",
                            format!("Replay failed at action {step} (extra): level is already won"),
                        ));
                    }
                    if game.add_bottle_remaining == 0 {
                        return Err(EngineError::new(
                            "INVALID_REPLAY_ACTION",
                            format!(
                                "Replay failed at action {step} (extra): no add-bottle uses remaining"
                            ),
                        ));
                    }
                    game.add_extra_bottle(capacity.unwrap_or(0));
                }
                EngineAction::Undo => {
                    let res = game.undo();
                    if !res.ok {
                        return Err(EngineError::new(
                            "INVALID_REPLAY_ACTION",
                            format!("Replay failed at action {step} (undo): undo is not available"),
                        ));
                    }
                }
            }
        }
        Ok(game)
    }

    pub fn state(&self) -> GameState {
        let won = rules::is_won(&self.board, &self.rules);
        let stuck = !won && rules::legal_moves(&self.board, &self.rules).is_empty();
        self.board.to_game_state(
            self.history.can_undo(self.undo_remaining),
            self.undo_remaining,
            self.shuffle_remaining,
            self.add_bottle_remaining,
            won,
            stuck,
        )
    }

    pub fn legal_moves(&self) -> Vec<Move> {
        if rules::is_won(&self.board, &self.rules) {
            return Vec::new();
        }
        rules::legal_moves(&self.board, &self.rules)
    }

    pub fn try_pour(&mut self, from: usize, to: usize) -> PourResult {
        if let Err(reason) = rules::can_pour(&self.board, from, to, &self.rules) {
            return PourResult {
                ok: false,
                reason: Some(reason),
                amount: 0,
                events: Vec::new(),
                state: self.state(),
            };
        }

        let snapshot = self.board.clone();
        match rules::apply_pour(&mut self.board, from, to, &self.rules) {
            Ok((amount, events)) => {
                self.history.record_pour(snapshot);
                PourResult {
                    ok: true,
                    reason: None,
                    amount,
                    events,
                    state: self.state(),
                }
            }
            Err(reason) => {
                self.board = snapshot;
                PourResult {
                    ok: false,
                    reason: Some(reason),
                    amount: 0,
                    events: Vec::new(),
                    state: self.state(),
                }
            }
        }
    }

    pub fn shuffle(&mut self, bottle: usize) -> ShuffleResult {
        if rules::is_won(&self.board, &self.rules) {
            return ShuffleResult {
                ok: false,
                reason: Some("Level is already won".to_string()),
                events: Vec::new(),
                state: self.state(),
            };
        }
        if bottle >= self.board.bottles.len() {
            return ShuffleResult {
                ok: false,
                reason: Some(format!(
                    "Bottle index out of bounds (bottle={bottle}, count={})",
                    self.board.bottles.len()
                )),
                events: Vec::new(),
                state: self.state(),
            };
        }
        if self.shuffle_remaining == 0 {
            return ShuffleResult {
                ok: false,
                reason: Some("No shuffle uses remaining".to_string()),
                events: Vec::new(),
                state: self.state(),
            };
        }

        match rules::apply_shuffle(&mut self.board, bottle, &self.rules) {
            Ok((_color, _amount, events)) => {
                self.shuffle_remaining -= 1;
                self.history.record_shuffle();
                ShuffleResult {
                    ok: true,
                    reason: None,
                    events,
                    state: self.state(),
                }
            }
            Err(reason) => ShuffleResult {
                ok: false,
                reason: Some(reason),
                events: Vec::new(),
                state: self.state(),
            },
        }
    }

    pub fn undo(&mut self) -> UndoResult {
        match self.history.take_pour_snapshot(self.undo_remaining) {
            Some(prev) => {
                self.board = prev;
                self.undo_remaining = self.undo_remaining.saturating_sub(1);
                UndoResult {
                    ok: true,
                    state: self.state(),
                }
            }
            None => UndoResult {
                ok: false,
                state: self.state(),
            },
        }
    }

    pub fn restart(&mut self) -> GameState {
        self.history.clear();
        self.undo_remaining = UNDO_LIMIT;
        self.shuffle_remaining = SHUFFLE_LIMIT;
        self.add_bottle_remaining = ADD_BOTTLE_LIMIT;
        let mut board = BoardState::from_level(&self.initial_level);
        rules::init_board(&mut board, &self.rules);
        self.board = board;
        self.state()
    }

    pub fn add_extra_bottle(&mut self, capacity: usize) -> GameState {
        if rules::is_won(&self.board, &self.rules) || self.add_bottle_remaining == 0 {
            return self.state();
        }
        self.add_bottle_remaining -= 1;
        self.history.record_extra_bottle();
        self.board.add_extra_bottle(capacity);
        self.state()
    }

    pub fn hint(&self, budget: usize) -> Option<Move> {
        let report = solver::solve_board(&self.board, budget, &self.rules);
        if report.solved {
            report.moves.first().copied()
        } else {
            None
        }
    }

    pub fn board(&self) -> &BoardState {
        &self.board
    }
}

/// Statelessly solves a `CanonicalLevel` from its initial state without helpers.
pub fn solve_level(level: &CanonicalLevel, budget: usize) -> SolveReport {
    solve_level_with_mechanics(level, budget, &RuleSet::default_rules().mechanics)
}

/// Statelessly solves a `CanonicalLevel` with an explicit mechanic slice.
pub fn solve_level_with_mechanics(
    level: &CanonicalLevel,
    budget: usize,
    mechanics: &[&'static dyn MechanicHooks],
) -> SolveReport {
    if let Err(err) = ensure_level_supported(level) {
        return SolveReport {
            solved: false,
            moves: Vec::new(),
            nodes_explored: 0,
            timed_out: false,
            reason: Some(err.to_string()),
        };
    }
    let rules = RuleSet::with_mechanics(mechanics);
    let mut board = BoardState::from_level(level);
    rules::init_board(&mut board, &rules);
    solver::solve_board(&board, budget, &rules)
}

/// Statelessly parses, validates, and solves a `CanonicalLevel` JSON string.
/// Never panics or returns an error; failures are recorded in `SolveReport`.
pub fn solve_json(level_json: &str, budget: usize) -> SolveReport {
    match parse_and_validate_level(level_json) {
        Ok(level) => solve_level(&level, budget),
        Err(err) => SolveReport {
            solved: false,
            moves: Vec::new(),
            nodes_explored: 0,
            timed_out: false,
            reason: Some(err.to_string()),
        },
    }
}

/// Validates a `CanonicalLevel` JSON string.
pub fn validate_json(level_json: &str) -> Vec<Issue> {
    validator::validate_json(level_json)
}
