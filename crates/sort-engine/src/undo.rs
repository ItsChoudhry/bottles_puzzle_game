use crate::state::BoardState;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LastAction {
    Pour,
    Shuffle,
    ExtraBottle,
}

#[derive(Debug, Clone, Default)]
pub struct UndoHistory {
    last_action: Option<LastAction>,
    last_pour_snapshot: Option<BoardState>,
}

impl UndoHistory {
    pub fn new() -> Self {
        Self {
            last_action: None,
            last_pour_snapshot: None,
        }
    }

    pub fn record_pour(&mut self, snapshot: BoardState) {
        self.last_action = Some(LastAction::Pour);
        self.last_pour_snapshot = Some(snapshot);
    }

    pub fn record_shuffle(&mut self) {
        self.last_action = Some(LastAction::Shuffle);
        self.last_pour_snapshot = None;
    }

    pub fn record_extra_bottle(&mut self) {
        self.last_action = Some(LastAction::ExtraBottle);
        self.last_pour_snapshot = None;
    }

    pub fn can_undo(&self, undo_remaining: u8) -> bool {
        undo_remaining > 0
            && self.last_action == Some(LastAction::Pour)
            && self.last_pour_snapshot.is_some()
    }

    pub fn take_pour_snapshot(&mut self, undo_remaining: u8) -> Option<BoardState> {
        if !self.can_undo(undo_remaining) {
            return None;
        }
        self.last_action = None;
        self.last_pour_snapshot.take()
    }

    pub fn clear(&mut self) {
        self.last_action = None;
        self.last_pour_snapshot = None;
    }

    pub fn last_action(&self) -> Option<LastAction> {
        self.last_action
    }
}
