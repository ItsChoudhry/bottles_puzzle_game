use std::cell::RefCell;
use std::collections::BTreeMap;

use wasm_bindgen::prelude::*;

use crate::engine::{solve_json, validate_json, Game};
use crate::level::parse_and_validate_level;
use crate::types::{EngineAction, EngineError};

struct HandleStore {
    next_id: i32,
    games: BTreeMap<i32, Game>,
}

impl HandleStore {
    fn new() -> Self {
        Self {
            next_id: 0,
            games: BTreeMap::new(),
        }
    }

    fn insert(&mut self, game: Game) -> i32 {
        let id = self.next_id;
        self.next_id = self.next_id.wrapping_add(1);
        if self.next_id < 0 {
            self.next_id = 0;
        }
        self.games.insert(id, game);
        id
    }
}

thread_local! {
    static STORE: RefCell<HandleStore> = RefCell::new(HandleStore::new());
}

fn err_js(err: EngineError) -> JsValue {
    JsValue::from_str(&err.to_json_string())
}

fn with_game<R>(handle: i32, f: impl FnOnce(&Game) -> R) -> Result<R, JsValue> {
    STORE.with(|store| {
        let borrow = store.borrow();
        let game = borrow.games.get(&handle).ok_or_else(|| {
            err_js(EngineError::new(
                "INVALID_HANDLE",
                format!("No active game for handle {handle}"),
            ))
        })?;
        Ok(f(game))
    })
}

fn with_game_mut<R>(handle: i32, f: impl FnOnce(&mut Game) -> R) -> Result<R, JsValue> {
    STORE.with(|store| {
        let mut borrow = store.borrow_mut();
        let game = borrow.games.get_mut(&handle).ok_or_else(|| {
            err_js(EngineError::new(
                "INVALID_HANDLE",
                format!("No active game for handle {handle}"),
            ))
        })?;
        Ok(f(game))
    })
}

fn to_json<T: serde::Serialize>(val: &T) -> Result<String, JsValue> {
    serde_json::to_string(val).map_err(|e| {
        err_js(EngineError::new(
            "SERIALIZE_ERROR",
            format!("Failed to serialize response: {e}"),
        ))
    })
}

#[wasm_bindgen]
pub fn engine_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[wasm_bindgen]
pub fn new_game(level_json: &str) -> Result<i32, JsValue> {
    let game = Game::from_json(level_json).map_err(err_js)?;
    Ok(STORE.with(|store| store.borrow_mut().insert(game)))
}

#[wasm_bindgen]
pub fn replay_game(level_json: &str, actions_json: &str) -> Result<i32, JsValue> {
    let level = parse_and_validate_level(level_json).map_err(err_js)?;
    let actions: Vec<EngineAction> = serde_json::from_str(actions_json).map_err(|e| {
        err_js(EngineError::new(
            "INVALID_ACTIONS_JSON",
            format!("Failed to parse actions JSON: {e}"),
        ))
    })?;
    let game = Game::replay(level, &actions).map_err(err_js)?;
    Ok(STORE.with(|store| store.borrow_mut().insert(game)))
}

#[wasm_bindgen]
pub fn free_game(handle: i32) {
    STORE.with(|store| {
        store.borrow_mut().games.remove(&handle);
    });
}

#[wasm_bindgen]
pub fn state(handle: i32) -> Result<String, JsValue> {
    let s = with_game(handle, Game::state)?;
    to_json(&s)
}

#[wasm_bindgen]
pub fn legal_moves(handle: i32) -> Result<String, JsValue> {
    let moves = with_game(handle, Game::legal_moves)?;
    to_json(&moves)
}

#[wasm_bindgen]
pub fn try_pour(handle: i32, from: usize, to: usize) -> Result<String, JsValue> {
    let res = with_game_mut(handle, |g| g.try_pour(from, to))?;
    to_json(&res)
}

#[wasm_bindgen]
pub fn shuffle(handle: i32, bottle: usize) -> Result<String, JsValue> {
    let res = with_game_mut(handle, |g| g.shuffle(bottle))?;
    to_json(&res)
}

#[wasm_bindgen]
pub fn undo(handle: i32) -> Result<String, JsValue> {
    let res = with_game_mut(handle, Game::undo)?;
    to_json(&res)
}

#[wasm_bindgen]
pub fn restart(handle: i32) -> Result<String, JsValue> {
    let s = with_game_mut(handle, Game::restart)?;
    to_json(&s)
}

#[wasm_bindgen]
pub fn add_extra_bottle(handle: i32, capacity: usize) -> Result<String, JsValue> {
    let s = with_game_mut(handle, |g| g.add_extra_bottle(capacity))?;
    to_json(&s)
}

#[wasm_bindgen]
pub fn hint(handle: i32, budget: usize) -> Result<String, JsValue> {
    let mv = with_game(handle, |g| g.hint(budget))?;
    to_json(&mv)
}

#[wasm_bindgen]
pub fn hint_after_actions(
    level_json: &str,
    actions_json: &str,
    budget: usize,
) -> Result<String, JsValue> {
    let level = parse_and_validate_level(level_json).map_err(err_js)?;
    let actions: Vec<EngineAction> = serde_json::from_str(actions_json).map_err(|e| {
        err_js(EngineError::new(
            "INVALID_ACTIONS_JSON",
            format!("Failed to parse actions JSON: {e}"),
        ))
    })?;
    let game = Game::replay(level, &actions).map_err(err_js)?;
    let mv = game.hint(budget);
    to_json(&mv)
}

#[wasm_bindgen]
pub fn solve(level_json: &str, budget: usize) -> String {
    let report = solve_json(level_json, budget);
    serde_json::to_string(&report).unwrap_or_else(|e| {
        format!(
            "{{\"solved\":false,\"moves\":[],\"nodesExplored\":0,\"timedOut\":false,\"reason\":\"{}\"}}",
            e.to_string().replace('"', "\\\"")
        )
    })
}

#[wasm_bindgen]
pub fn validate(level_json: &str) -> String {
    let issues = validate_json(level_json);
    serde_json::to_string(&issues).unwrap_or_else(|_| "[]".to_string())
}
