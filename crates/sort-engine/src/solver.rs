use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashSet};
use std::hash::{BuildHasherDefault, Hasher};

use crate::rules::{self, RuleSet};
use crate::state::{BoardState, BottleRuntime};
use crate::types::{Move, SolveReport};

/// Deterministic FNV-1a hasher for `HashSet<(u64, u64)>` (no `RandomState` nondeterminism).
#[derive(Default)]
struct DeterministicHasher(u64);

impl Hasher for DeterministicHasher {
    #[inline]
    fn finish(&self) -> u64 {
        self.0
    }

    #[inline]
    fn write(&mut self, bytes: &[u8]) {
        let mut h = if self.0 == 0 {
            0xcbf29ce484222325u64
        } else {
            self.0
        };
        for &b in bytes {
            h ^= u64::from(b);
            h = h.wrapping_mul(0x100000001b3);
        }
        self.0 = h;
    }

    #[inline]
    fn write_u64(&mut self, i: u64) {
        // SplitMix64 mixing step
        let mut x = self.0.wrapping_add(i).wrapping_add(0x9e3779b97f4a7c15);
        x = (x ^ (x >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
        x = (x ^ (x >> 27)).wrapping_mul(0x94d049bb133111eb);
        self.0 = x ^ (x >> 31);
    }
}

type FastHashSet<T> = HashSet<T, BuildHasherDefault<DeterministicHasher>>;

#[inline]
fn mix64(mut x: u64) -> u64 {
    x = x.wrapping_add(0x9e3779b97f4a7c15);
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d049bb133111eb);
    x ^ (x >> 31)
}

#[inline]
fn hash_pair_step(h: &mut (u64, u64), val: u64) {
    h.0 = mix64(h.0 ^ val);
    h.1 = mix64(h.1.wrapping_mul(0x9e3779b97f4a7c15) ^ val.rotate_left(17));
}

fn obstacle_signature(b: &BottleRuntime) -> (u64, u64) {
    let mut h = (0x243f6a8885a308d3u64, 0x13198a2e03707344u64);
    hash_pair_step(&mut h, b.obstacles.len() as u64);
    for obs in &b.obstacles {
        hash_pair_step(&mut h, u64::from(obs.obstacle_type));
        hash_pair_step(&mut h, obs.objective_color.unwrap_or(-1) as u64);
        hash_pair_step(&mut h, obs.hp.unwrap_or(0) as u64);
    }
    h
}

fn canonical_state_hash(board: &BoardState, rules: &RuleSet) -> (u64, u64) {
    let mut bottle_hashes: Vec<(u64, u64)> = Vec::with_capacity(board.bottles.len());

    for (idx, b) in board.bottles.iter().enumerate() {
        let mut h = (0x517cc1b727220a95u64, 0x9e3779b97f4a7c15u64);
        hash_pair_step(&mut h, b.capacity as u64);
        hash_pair_step(&mut h, u64::from(b.is_extra));
        hash_pair_step(&mut h, u64::from(b.is_long_bottle));
        hash_pair_step(&mut h, u64::from(b.completed));

        let filled = b.filled_count();
        hash_pair_step(&mut h, filled as u64);
        for slot in 0..filled {
            if let Some(cell) = b.cells[slot] {
                let hidden_bit = u64::from(rules::is_cell_hidden(&cell, rules));
                let packed = ((cell.color as u64) << 2) | (hidden_bit << 1) | u64::from(cell.hidden);
                hash_pair_step(&mut h, packed);
            }
        }

        let obs_sig = obstacle_signature(b);
        hash_pair_step(&mut h, obs_sig.0);
        hash_pair_step(&mut h, obs_sig.1);

        let tag = rules
            .mechanics
            .iter()
            .filter_map(|m| m.bottle_hash_tag(board, idx))
            .fold(None, |acc: Option<u64>, t| {
                Some(match acc {
                    None => t,
                    Some(prev) => mix64(prev ^ t),
                })
            });

        match tag {
            Some(t) => {
                hash_pair_step(&mut h, 1);
                hash_pair_step(&mut h, t);
            }
            None => {
                hash_pair_step(&mut h, 0);
            }
        }

        bottle_hashes.push(h);
    }

    bottle_hashes.sort_unstable();

    let mut state_hash = (0x6a09e667f3bcc908u64, 0xbb67ae8584caa73bu64);
    hash_pair_step(&mut state_hash, board.bottles.len() as u64);
    for (bh0, bh1) in bottle_hashes {
        hash_pair_step(&mut state_hash, bh0);
        hash_pair_step(&mut state_hash, bh1);
    }
    for mech in rules.mechanics.iter() {
        let extra = mech.state_hash_extra(board);
        if extra != 0 {
            hash_pair_step(&mut state_hash, extra);
        }
    }
    state_hash
}

fn heuristic_cost(board: &BoardState, rules: &RuleSet) -> i64 {
    let mut h: i64 = 0;

    for b in &board.bottles {
        if b.completed || b.is_empty() {
            continue;
        }
        let filled = b.filled_count();
        let mut segments = 0i64;
        let mut prev: Option<(i32, bool)> = None;
        let mut hidden_cells = 0i64;

        for slot in 0..filled {
            if let Some(cell) = b.cells[slot] {
                let is_hid = cell.hidden || rules::is_cell_hidden(&cell, rules);
                if is_hid {
                    hidden_cells += 1;
                }
                let key = (cell.color, is_hid);
                if prev != Some(key) {
                    segments += 1;
                    prev = Some(key);
                }
            }
        }

        if segments > 1 {
            h += (segments - 1) * 3;
        } else {
            // Single visible monochromatic run that isn't completed yet
            h += 1;
        }
        h += hidden_cells * 3;
        h += (b.obstacles.len() as i64) * 10;
    }

    h
}

struct ArenaNode {
    board: BoardState,
    parent: Option<usize>,
    move_taken: Option<Move>,
}

#[derive(Clone, Copy, Eq, PartialEq)]
struct HeapEntry {
    f: i64,
    g: u32,
    seq: usize,
    node_id: usize,
}

impl Ord for HeapEntry {
    fn cmp(&self, other: &Self) -> Ordering {
        // Min-heap by `f`, then prefer smaller `g` (or larger `g`? smaller `f`, then larger `g`
        // favors deeper progress on ties), then deterministic `seq` ascending.
        other
            .f
            .cmp(&self.f)
            .then_with(|| self.g.cmp(&other.g))
            .then_with(|| other.seq.cmp(&self.seq))
    }
}

impl PartialOrd for HeapEntry {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

fn candidate_moves(board: &BoardState, rules: &RuleSet) -> Vec<(Move, i32)> {
    let raw_moves = rules::legal_moves(board, rules);
    let mut filtered = Vec::with_capacity(raw_moves.len());
    // Track deduplicated empty targets per origin: (from, capacity, obs_sig, tag)
    let mut seen_empty: Vec<(usize, usize, (u64, u64), Option<u64>)> = Vec::new();

    for mv in raw_moves {
        let origin = &board.bottles[mv.from];
        let target = &board.bottles[mv.to];

        if target.is_empty() {
            // Safe mono -> unblocked empty prune (only when capacities match & mechanics allow)
            if target.obstacles.is_empty() && origin.capacity == target.capacity {
                if let Some((_col, _hid, run_len)) = rules::top_run(origin, rules) {
                    if run_len == origin.filled_count()
                        && rules
                            .mechanics
                            .iter()
                            .all(|m| m.allow_mono_to_empty_prune(board, mv.from, mv.to))
                    {
                        continue;
                    }
                }
            }

            let obs_sig = obstacle_signature(target);
            let tag = rules
                .mechanics
                .iter()
                .filter_map(|m| m.bottle_hash_tag(board, mv.to))
                .fold(None, |acc: Option<u64>, t| {
                    Some(match acc {
                        None => t,
                        Some(prev) => mix64(prev ^ t),
                    })
                });
            let key = (mv.from, target.capacity, obs_sig, tag);
            if seen_empty.contains(&key) {
                continue;
            }
            seen_empty.push(key);
        }

        // Move priority bonus
        let mut bonus: i32 = 0;
        let origin_filled = origin.filled_count();
        let target_filled = target.filled_count();

        if !target.is_empty() {
            bonus += 2;
            if target_filled + mv.amount == target.capacity
                && target.is_monochromatic()
                && target.all_cells_visible()
            {
                bonus += 12;
            }
        }
        if mv.amount == origin_filled {
            bonus += 3;
        }
        for mech in rules.mechanics.iter() {
            bonus += mech.move_priority_hint(board, mv);
        }

        filtered.push((mv, bonus));
    }

    filtered
}

pub fn solve_board(initial: &BoardState, budget: usize, rules: &RuleSet) -> SolveReport {
    if rules::is_won(initial, rules) {
        return SolveReport {
            solved: true,
            moves: Vec::new(),
            nodes_explored: 1,
            timed_out: false,
            reason: None,
        };
    }

    if budget == 0 {
        return SolveReport {
            solved: false,
            moves: Vec::new(),
            nodes_explored: 0,
            timed_out: true,
            reason: Some("Search budget exhausted".to_string()),
        };
    }

    let mut visited: FastHashSet<(u64, u64)> = FastHashSet::default();
    let init_hash = canonical_state_hash(initial, rules);
    visited.insert(init_hash);

    let mut arena: Vec<ArenaNode> = Vec::new();
    arena.push(ArenaNode {
        board: initial.clone(),
        parent: None,
        move_taken: None,
    });

    let mut heap: BinaryHeap<HeapEntry> = BinaryHeap::new();
    let init_h = heuristic_cost(initial, rules);
    heap.push(HeapEntry {
        f: 3 * init_h,
        g: 0,
        seq: 0,
        node_id: 0,
    });

    let mut seq = 1usize;
    let mut nodes_explored = 0usize;

    while let Some(entry) = heap.pop() {
        nodes_explored += 1;

        let moves = candidate_moves(&arena[entry.node_id].board, rules);
        for (mv, bonus) in moves {
            let mut next_board = arena[entry.node_id].board.clone();
            if rules::apply_pour(&mut next_board, mv.from, mv.to, rules).is_err() {
                continue;
            }

            if rules::is_won(&next_board, rules) {
                let mut path = vec![mv];
                let mut cur = entry.node_id;
                while let Some(parent) = arena[cur].parent {
                    if let Some(m) = arena[cur].move_taken {
                        path.push(m);
                    }
                    cur = parent;
                }
                path.reverse();
                return SolveReport {
                    solved: true,
                    moves: path,
                    nodes_explored,
                    timed_out: false,
                    reason: None,
                };
            }

            let h_key = canonical_state_hash(&next_board, rules);
            if !visited.insert(h_key) {
                continue;
            }

            let next_g = entry.g + 1;
            let next_h = heuristic_cost(&next_board, rules);
            let f = (next_g as i64) + 3 * next_h - i64::from(bonus);

            let child_id = arena.len();
            arena.push(ArenaNode {
                board: next_board,
                parent: Some(entry.node_id),
                move_taken: Some(mv),
            });
            heap.push(HeapEntry {
                f,
                g: next_g,
                seq,
                node_id: child_id,
            });
            seq += 1;
        }

        if nodes_explored >= budget {
            return SolveReport {
                solved: false,
                moves: Vec::new(),
                nodes_explored,
                timed_out: true,
                reason: Some(format!("Search budget ({budget}) exhausted")),
            };
        }
    }

    SolveReport {
        solved: false,
        moves: Vec::new(),
        nodes_explored,
        timed_out: false,
        reason: Some("No solution exists from this state".to_string()),
    }
}
