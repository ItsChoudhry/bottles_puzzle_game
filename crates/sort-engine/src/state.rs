use std::sync::Arc;

use serde_json::Value;

use crate::level::extract_curtain_objective_color;
use crate::types::{
    BlockerKind, BottleObstacleState, BottleState, CanonicalCell, CanonicalLevel, GameState,
    GridPos,
};

#[derive(Debug, Clone)]
pub struct ObstacleRuntime {
    pub obstacle_type: u16,
    pub kind: BlockerKind,
    pub color: i32,
    pub objective_color: Option<i32>,
    pub hp: Option<u32>,
    pub state: Arc<Value>,
}

impl ObstacleRuntime {
    pub fn to_state(&self) -> BottleObstacleState {
        BottleObstacleState {
            obstacle_type: self.obstacle_type,
            kind: self.kind,
            color: self.color,
            objective_color: self.objective_color,
            hp: self.hp,
            state: (*self.state).clone(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct BottleRuntime {
    pub index: usize,
    pub pos: GridPos,
    pub capacity: usize,
    pub is_extra: bool,
    pub is_long_bottle: bool,
    pub completed: bool,
    pub hides_contents: bool,
    pub cells: Vec<Option<CanonicalCell>>,
    pub obstacles: Vec<ObstacleRuntime>,
}

impl BottleRuntime {
    pub fn filled_count(&self) -> usize {
        self.cells.iter().take_while(|c| c.is_some()).count()
    }

    pub fn empty_count(&self) -> usize {
        self.capacity.saturating_sub(self.filled_count())
    }

    pub fn is_empty(&self) -> bool {
        self.cells.first().is_none_or(|c| c.is_none())
    }

    pub fn is_full(&self) -> bool {
        self.filled_count() == self.capacity
    }

    pub fn top_cell(&self) -> Option<CanonicalCell> {
        let len = self.filled_count();
        if len == 0 {
            None
        } else {
            self.cells[len - 1]
        }
    }

    pub fn top_color(&self) -> Option<i32> {
        self.top_cell().map(|c| c.color)
    }

    pub fn all_cells_visible(&self) -> bool {
        self.cells.iter().flatten().all(|c| !c.hidden)
    }

    pub fn is_monochromatic(&self) -> bool {
        let mut first_color: Option<i32> = None;
        for cell in self.cells.iter().flatten() {
            match first_color {
                None => first_color = Some(cell.color),
                Some(c) if c != cell.color => return false,
                Some(_) => {}
            }
        }
        true
    }

    pub fn has_obstacle_type(&self, obstacle_type: u16) -> bool {
        self.obstacles
            .iter()
            .any(|o| o.obstacle_type == obstacle_type)
    }

    pub fn has_blocker(&self, kind: BlockerKind) -> bool {
        self.obstacles.iter().any(|o| o.kind == kind)
    }

    pub fn to_bottle_state(&self) -> BottleState {
        BottleState {
            index: self.index,
            pos: self.pos,
            capacity: self.capacity,
            is_extra: self.is_extra,
            is_long_bottle: self.is_long_bottle,
            completed: self.completed,
            hides_contents: self.hides_contents,
            cells: self.cells.clone(),
            cell_overlays: Vec::new(),
            obstacles: self.obstacles.iter().map(ObstacleRuntime::to_state).collect(),
            overlay: None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct BoardState {
    pub level_id: String,
    pub moves: usize,
    pub extra_bottles_added: usize,
    pub has_long_bottles: bool,
    pub bottles: Vec<BottleRuntime>,
}

impl BoardState {
    pub fn from_level(level: &CanonicalLevel) -> Self {
        let has_long_bottles = level.bottles.iter().any(|b| b.capacity == 12);
        let empty_obj = Arc::new(Value::Object(Default::default()));

        let bottles = level
            .bottles
            .iter()
            .enumerate()
            .map(|(idx, b)| {
                let cells = b
                    .cells
                    .iter()
                    .map(|opt| {
                        opt.map(|mut c| {
                            c.hidden = c.kind == 2;
                            c
                        })
                    })
                    .collect();

                let obstacles = b
                    .obstacles
                    .iter()
                    .filter_map(|obs| {
                        let (kind, objective_color) = match obs.kind {
                            4 => (BlockerKind::Curtain, extract_curtain_objective_color(obs)),
                            6 => (BlockerKind::Clay, None),
                            7 => (BlockerKind::Plaster, None),
                            _ => return None,
                        };
                        Some(ObstacleRuntime {
                            obstacle_type: obs.kind,
                            kind,
                            color: obs.color,
                            objective_color,
                            hp: None,
                            state: Arc::clone(&empty_obj),
                        })
                    })
                    .collect();

                BottleRuntime {
                    index: idx,
                    pos: b.pos,
                    capacity: b.capacity,
                    is_extra: false,
                    is_long_bottle: b.capacity == 12,
                    completed: false,
                    hides_contents: false,
                    cells,
                    obstacles,
                }
            })
            .collect();

        Self {
            level_id: level.id.clone(),
            moves: 0,
            extra_bottles_added: 0,
            has_long_bottles,
            bottles,
        }
    }

    pub fn total_color_count(&self, color: i32) -> usize {
        self.bottles
            .iter()
            .flat_map(|b| b.cells.iter().flatten())
            .filter(|c| c.color == color)
            .count()
    }

    pub fn add_extra_bottle(&mut self, capacity: usize) {
        let cap = if capacity == 0 { 4 } else { capacity };
        let index = self.bottles.len();
        self.bottles.push(BottleRuntime {
            index,
            pos: GridPos {
                x: 0.0,
                y: 0.0,
                z: 0.0,
            },
            capacity: cap,
            is_extra: true,
            is_long_bottle: false,
            completed: false,
            hides_contents: false,
            cells: vec![None; cap],
            obstacles: Vec::new(),
        });
        self.extra_bottles_added += 1;
    }

    pub fn to_game_state(
        &self,
        can_undo: bool,
        undo_remaining: u8,
        shuffle_remaining: u8,
        add_bottle_remaining: u8,
        won: bool,
        stuck: bool,
    ) -> GameState {
        GameState {
            level_id: self.level_id.clone(),
            moves: self.moves,
            can_undo,
            undo_remaining,
            shuffle_remaining,
            add_bottle_remaining,
            won,
            stuck,
            extra_bottles_added: self.extra_bottles_added,
            has_long_bottles: self.has_long_bottles,
            bottles: self
                .bottles
                .iter()
                .map(BottleRuntime::to_bottle_state)
                .collect(),
        }
    }
}
