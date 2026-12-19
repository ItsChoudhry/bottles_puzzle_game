use std::collections::BTreeMap;
use std::env;
use std::fs;
use std::path::Path;
use std::process::ExitCode;

use serde::Deserialize;
use sort_engine::level::parse_level;
use sort_engine::{solve_level, validate_json, CanonicalLevel, IssueSeverity};

#[derive(Deserialize)]
struct CoverageFile {
    #[serde(rename = "inScope")]
    in_scope: BTreeMap<String, InScopeMeta>,
}

#[derive(Deserialize)]
struct InScopeMeta {
    mode: String,
    #[serde(default)]
    number: Option<String>,
}

#[derive(Default)]
struct Tally {
    total: usize,
    solved: usize,
    timed_out: usize,
    failed: usize,
    total_nodes: usize,
}

impl Tally {
    fn record(&mut self, solved: bool, timed_out: bool, nodes: usize) {
        self.total += 1;
        self.total_nodes += nodes;
        if solved {
            self.solved += 1;
        } else {
            self.failed += 1;
            if timed_out {
                self.timed_out += 1;
            }
        }
    }
}

fn classify_mechanics(level: &CanonicalLevel) -> Vec<&'static str> {
    let mut tags = Vec::new();
    let has_hidden = level
        .bottles
        .iter()
        .any(|b| b.cells.iter().flatten().any(|c| c.kind == 2 || c.hidden));
    let has_tall = level.bottles.iter().any(|b| b.capacity == 12);
    let has_curtain = level
        .bottles
        .iter()
        .any(|b| b.obstacles.iter().any(|o| o.kind == 4));
    let has_clay = level
        .bottles
        .iter()
        .any(|b| b.obstacles.iter().any(|o| o.kind == 6));
    let has_plaster = level
        .bottles
        .iter()
        .any(|b| b.obstacles.iter().any(|o| o.kind == 7));

    if !has_hidden && !has_tall && !has_curtain && !has_clay && !has_plaster {
        tags.push("pure_core");
    }
    if has_hidden {
        tags.push("hidden");
    }
    if has_tall {
        tags.push("tall");
    }
    if has_curtain {
        tags.push("curtain");
    }
    if has_clay {
        tags.push("clay");
    }
    if has_plaster {
        tags.push("plaster");
    }
    tags
}

fn main() -> ExitCode {
    let mut budget = 250_000usize;
    let mut core_only = false;

    let mut args = env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--core-only" => core_only = true,
            "--budget" => {
                if let Some(val) = args.next() {
                    budget = val.parse().expect("invalid --budget integer");
                }
            }
            other => {
                eprintln!("Unknown argument: {other}");
                return ExitCode::from(2);
            }
        }
    }

    let coverage_path = Path::new("data/levels/coverage.json");
    let coverage_raw = fs::read_to_string(coverage_path)
        .expect("Failed to read data/levels/coverage.json (run from repo root)");
    let coverage: CoverageFile =
        serde_json::from_str(&coverage_raw).expect("Failed to parse coverage.json");

    let mut by_mode: BTreeMap<String, Tally> = BTreeMap::new();
    let mut by_pool: BTreeMap<String, Tally> = BTreeMap::new();
    let mut by_mech: BTreeMap<&'static str, Tally> = BTreeMap::new();

    let mut overall = Tally::default();
    let mut validation_errors = 0usize;
    let mut validation_warnings = 0usize;
    let mut failures: Vec<(String, String)> = Vec::new();

    for (lid, meta) in &coverage.in_scope {
        let level_path = format!("data/levels/by-id/{lid}.json");
        let level_raw = fs::read_to_string(&level_path)
            .unwrap_or_else(|e| panic!("Failed to read {level_path}: {e}"));

        let issues = validate_json(&level_raw);
        for issue in &issues {
            match issue.severity {
                IssueSeverity::Error => validation_errors += 1,
                IssueSeverity::Warning => validation_warnings += 1,
            }
        }

        let level = parse_level(&level_raw)
            .unwrap_or_else(|e| panic!("Failed to parse {level_path}: {e}"));
        let mechs = classify_mechanics(&level);
        if core_only && !mechs.contains(&"pure_core") {
            continue;
        }

        let report = solve_level(&level, budget);
        overall.record(report.solved, report.timed_out, report.nodes_explored);
        by_mode
            .entry(meta.mode.clone())
            .or_default()
            .record(report.solved, report.timed_out, report.nodes_explored);
        by_pool
            .entry(level.pool.clone())
            .or_default()
            .record(report.solved, report.timed_out, report.nodes_explored);
        for tag in mechs {
            by_mech
                .entry(tag)
                .or_default()
                .record(report.solved, report.timed_out, report.nodes_explored);
        }

        if !report.solved {
            let label = match &meta.number {
                Some(n) => format!("{lid} (#{n})"),
                None => lid.clone(),
            };
            failures.push((
                label,
                report
                    .reason
                    .unwrap_or_else(|| "unsolved".to_string()),
            ));
        }
    }

    println!(
        "=== check_all summary (core_only={core_only}, budget={budget}) ==="
    );
    println!(
        "Validation: {validation_errors} errors, {validation_warnings} warnings across {} in-scope levels",
        coverage.in_scope.len()
    );
    println!(
        "Overall: {}/{} solved ({} failed, {} timed out, {} total nodes)",
        overall.solved, overall.total, overall.failed, overall.timed_out, overall.total_nodes
    );

    println!("\nBy mode:");
    for (mode, t) in &by_mode {
        println!(
            "  {mode:<12} {}/{} solved (failed={}, timed_out={})",
            t.solved, t.total, t.failed, t.timed_out
        );
    }

    println!("\nBy pool:");
    for (pool, t) in &by_pool {
        println!(
            "  {pool:<16} {}/{} solved (failed={}, timed_out={})",
            t.solved, t.total, t.failed, t.timed_out
        );
    }

    println!("\nBy mechanic:");
    for (mech, t) in &by_mech {
        println!(
            "  {mech:<12} {}/{} solved (failed={}, timed_out={})",
            t.solved, t.total, t.failed, t.timed_out
        );
    }

    if !failures.is_empty() {
        println!("\nFirst {} failures:", failures.len().min(20));
        for (id, reason) in failures.iter().take(20) {
            println!("  FAIL {id}: {reason}");
        }
        return ExitCode::FAILURE;
    }

    if validation_errors > 0 {
        eprintln!("Validation errors encountered: {validation_errors}");
        return ExitCode::FAILURE;
    }

    ExitCode::SUCCESS
}
