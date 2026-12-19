use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fmt;

// ---------------------------------------------------------------------------
// Canonical Level Format (mirrors docs/contracts/level-format.md)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanonicalLevel {
    pub id: String,
    pub pool: String,
    pub family: Option<u32>,
    pub difficulty: Option<[u32; 2]>,
    pub color_count: u8,
    pub hidden_color_count: u8,
    pub muc: Option<i32>,
    pub bottles: Vec<CanonicalBottle>,
    #[serde(default)]
    pub raw: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanonicalBottle {
    pub index: usize,
    pub pos: GridPos,
    pub capacity: usize,
    pub cells: Vec<Option<CanonicalCell>>,
    #[serde(default)]
    pub cell_overlays: Vec<CellOverlay>,
    #[serde(default)]
    pub obstacles: Vec<BottleObstacle>,
    #[serde(default)]
    pub overlay: Option<BottleOverlay>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub struct GridPos {
    pub x: f32,
    pub y: f32,
    #[serde(default)]
    pub z: f32,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
pub struct CanonicalCell {
    pub color: i32,
    pub hidden: bool,
    pub kind: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CellOverlay {
    pub slot: usize,
    pub data: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BottleObstacle {
    #[serde(rename = "type")]
    pub kind: u16,
    pub color: i32,
    #[serde(default)]
    pub params: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BottleOverlay {
    #[serde(rename = "type")]
    pub kind: u16,
    #[serde(default)]
    pub params: Value,
}

// ---------------------------------------------------------------------------
// Engine API Payloads (mirrors docs/contracts/engine-api.md)
// ---------------------------------------------------------------------------

pub const UNDO_LIMIT: u8 = 1;
pub const SHUFFLE_LIMIT: u8 = 3;
pub const ADD_BOTTLE_LIMIT: u8 = 1;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
pub struct Move {
    pub from: usize,
    pub to: usize,
    pub amount: usize,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum EngineAction {
    Pour {
        from: usize,
        to: usize,
    },
    Shuffle {
        bottle: usize,
    },
    Extra {
        #[serde(default)]
        capacity: Option<usize>,
    },
    Undo,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
pub enum BlockerKind {
    Curtain,
    Clay,
    Plaster,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GameState {
    pub level_id: String,
    pub moves: usize,
    pub can_undo: bool,
    pub undo_remaining: u8,
    pub shuffle_remaining: u8,
    pub add_bottle_remaining: u8,
    pub won: bool,
    pub stuck: bool,
    pub extra_bottles_added: usize,
    pub has_long_bottles: bool,
    pub bottles: Vec<BottleState>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UndoResult {
    pub ok: bool,
    pub state: GameState,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BottleObstacleState {
    #[serde(rename = "type")]
    pub obstacle_type: u16,
    pub kind: BlockerKind,
    pub color: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub objective_color: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hp: Option<u32>,
    pub state: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CellOverlayState {
    pub slot: usize,
    pub kind: String,
    pub state: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BottleOverlayState {
    #[serde(rename = "type")]
    pub overlay_type: u16,
    pub state: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BottleState {
    pub index: usize,
    pub pos: GridPos,
    pub capacity: usize,
    pub is_extra: bool,
    pub is_long_bottle: bool,
    pub completed: bool,
    pub hides_contents: bool,
    pub cells: Vec<Option<CanonicalCell>>,
    pub cell_overlays: Vec<CellOverlayState>,
    pub obstacles: Vec<BottleObstacleState>,
    pub overlay: Option<BottleOverlayState>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "type")]
pub enum EngineEvent {
    #[serde(rename_all = "camelCase")]
    Poured {
        from: usize,
        to: usize,
        color: i32,
        amount: usize,
        from_top_after: usize,
        to_top_after: usize,
    },
    #[serde(rename_all = "camelCase")]
    Shuffled {
        bottle: usize,
        color: i32,
        amount: usize,
    },
    #[serde(rename_all = "camelCase")]
    Revealed {
        bottle: usize,
        cells: Vec<usize>,
        color: i32,
    },
    #[serde(rename_all = "camelCase")]
    BottleCompleted { bottle: usize, color: i32 },
    #[serde(rename_all = "camelCase")]
    ObstacleHit {
        bottle: usize,
        obstacle_type: u16,
        kind: BlockerKind,
        #[serde(skip_serializing_if = "Option::is_none")]
        remaining: Option<u32>,
    },
    #[serde(rename_all = "camelCase")]
    ObstacleBroken {
        bottle: usize,
        obstacle_type: u16,
        kind: BlockerKind,
        #[serde(skip_serializing_if = "Option::is_none")]
        color: Option<i32>,
    },
    #[serde(rename_all = "camelCase")]
    Unlocked {
        bottle: usize,
        #[serde(skip_serializing_if = "Option::is_none")]
        key_type: Option<u16>,
    },
    #[serde(rename_all = "camelCase")]
    Charged {
        bottle: usize,
        current: u32,
        target: u32,
        triggered: bool,
    },
    #[serde(rename_all = "camelCase")]
    Won { moves: usize },
    Stuck,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PourResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub amount: usize,
    pub events: Vec<EngineEvent>,
    pub state: GameState,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ShuffleResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub events: Vec<EngineEvent>,
    pub state: GameState,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SolveReport {
    pub solved: bool,
    pub moves: Vec<Move>,
    pub nodes_explored: usize,
    pub timed_out: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum IssueSeverity {
    Error,
    Warning,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Issue {
    pub severity: IssueSeverity,
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bottle: Option<usize>,
}

// ---------------------------------------------------------------------------
// Structured Engine Error
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EngineError {
    pub code: String,
    pub message: String,
}

impl EngineError {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }

    pub fn to_json_string(&self) -> String {
        serde_json::to_string(self).unwrap_or_else(|_| {
            format!(
                "{{\"code\":\"{}\",\"message\":\"{}\"}}",
                self.code,
                self.message.replace('"', "\\\"")
            )
        })
    }
}

impl fmt::Display for EngineError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "[{}] {}", self.code, self.message)
    }
}

impl std::error::Error for EngineError {}
