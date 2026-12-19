use std::collections::{BTreeMap, BTreeSet};

use crate::level::{extract_curtain_objective_color, parse_level};
use crate::types::{CanonicalLevel, Issue, IssueSeverity};

/// Validates a `CanonicalLevel` JSON string, returning any structural or support issues.
pub fn validate_json(level_json: &str) -> Vec<Issue> {
    match parse_level(level_json) {
        Ok(level) => validate_level(&level),
        Err(err) => vec![Issue {
            severity: IssueSeverity::Error,
            code: err.code,
            message: err.message,
            bottle: None,
        }],
    }
}

/// Validates structural invariants and Release 1 support rules for a `CanonicalLevel`.
///
/// NOTE: Deliberately does NOT reject `hidden_color_count != distinct Curtain Obj.CI`
/// (61 valid Release 1 levels differ in `UCCC` vs distinct `Obj.CI`).
pub fn validate_level(level: &CanonicalLevel) -> Vec<Issue> {
    let mut issues = Vec::new();

    if level.id.trim().is_empty() {
        issues.push(Issue {
            severity: IssueSeverity::Error,
            code: "INVALID_ID".to_string(),
            message: "Level id must not be empty".to_string(),
            bottle: None,
        });
    }

    if let Some(muc) = level.muc {
        issues.push(Issue {
            severity: IssueSeverity::Error,
            code: "UNSUPPORTED_MECHANIC".to_string(),
            message: format!("Mosaic/MUC ({muc}) levels are deferred to Release 2"),
            bottle: None,
        });
    }

    if level.bottles.is_empty() {
        issues.push(Issue {
            severity: IssueSeverity::Error,
            code: "EMPTY_BOARD".to_string(),
            message: "Level must contain at least one bottle".to_string(),
            bottle: None,
        });
        return issues;
    }

    let mut color_counts: BTreeMap<i32, usize> = BTreeMap::new();

    for (expected_idx, bottle) in level.bottles.iter().enumerate() {
        if bottle.index != expected_idx {
            issues.push(Issue {
                severity: IssueSeverity::Error,
                code: "INVALID_BOTTLE_INDEX".to_string(),
                message: format!(
                    "Bottle index {} does not match array position {expected_idx}",
                    bottle.index
                ),
                bottle: Some(expected_idx),
            });
        }

        if !bottle.pos.x.is_finite() || !bottle.pos.y.is_finite() || !bottle.pos.z.is_finite() {
            issues.push(Issue {
                severity: IssueSeverity::Error,
                code: "INVALID_POSITION".to_string(),
                message: "Bottle position must have finite coordinates".to_string(),
                bottle: Some(expected_idx),
            });
        }

        if bottle.capacity != 4 && bottle.capacity != 12 {
            issues.push(Issue {
                severity: IssueSeverity::Error,
                code: "UNSUPPORTED_CAPACITY".to_string(),
                message: format!(
                    "Bottle capacity {} is outside supported Release 1 capacities {{4, 12}}",
                    bottle.capacity
                ),
                bottle: Some(expected_idx),
            });
        }

        if bottle.cells.len() != bottle.capacity {
            issues.push(Issue {
                severity: IssueSeverity::Error,
                code: "INVALID_CELL_COUNT".to_string(),
                message: format!(
                    "Bottle cells length {} does not match capacity {}",
                    bottle.cells.len(),
                    bottle.capacity
                ),
                bottle: Some(expected_idx),
            });
        }

        let mut seen_empty = false;
        for (slot, maybe_cell) in bottle.cells.iter().enumerate() {
            match maybe_cell {
                None => {
                    seen_empty = true;
                }
                Some(cell) => {
                    if seen_empty {
                        issues.push(Issue {
                            severity: IssueSeverity::Error,
                            code: "NON_CONTIGUOUS_CELLS".to_string(),
                            message: format!(
                                "Filled cell at slot {slot} sits above an empty slot"
                            ),
                            bottle: Some(expected_idx),
                        });
                    }

                    if cell.kind != 1 && cell.kind != 2 {
                        issues.push(Issue {
                            severity: IssueSeverity::Error,
                            code: "UNSUPPORTED_CELL_KIND".to_string(),
                            message: format!(
                                "Cell kind {} at slot {slot} is outside supported Release 1 kinds {{1, 2}}",
                                cell.kind
                            ),
                            bottle: Some(expected_idx),
                        });
                    }

                    let expected_hidden = cell.kind == 2;
                    if cell.hidden != expected_hidden {
                        issues.push(Issue {
                            severity: IssueSeverity::Error,
                            code: "INVALID_HIDDEN_FLAG".to_string(),
                            message: format!(
                                "Cell at slot {slot} has hidden={} but kind={} (expected hidden={expected_hidden})",
                                cell.hidden, cell.kind
                            ),
                            bottle: Some(expected_idx),
                        });
                    }

                    if !(0..=11).contains(&cell.color) {
                        issues.push(Issue {
                            severity: IssueSeverity::Error,
                            code: "UNSUPPORTED_COLOR".to_string(),
                            message: format!(
                                "Cell color {} at slot {slot} is outside supported Release 1 range 0..=11",
                                cell.color
                            ),
                            bottle: Some(expected_idx),
                        });
                    } else {
                        *color_counts.entry(cell.color).or_insert(0) += 1;
                    }
                }
            }
        }

        if !bottle.cell_overlays.is_empty() {
            issues.push(Issue {
                severity: IssueSeverity::Error,
                code: "UNSUPPORTED_MECHANIC".to_string(),
                message: "Cell overlays (CBIM) are deferred to Release 2".to_string(),
                bottle: Some(expected_idx),
            });
        }

        if bottle.overlay.is_some() {
            issues.push(Issue {
                severity: IssueSeverity::Error,
                code: "UNSUPPORTED_MECHANIC".to_string(),
                message: "Bottle overlays (OVBIM) are deferred to Release 2".to_string(),
                bottle: Some(expected_idx),
            });
        }

        if bottle.obstacles.len() > 1 {
            issues.push(Issue {
                severity: IssueSeverity::Warning,
                code: "MULTIPLE_OBSTACLES".to_string(),
                message: format!(
                    "Bottle has {} obstacles (Release 1 levels have at most 1)",
                    bottle.obstacles.len()
                ),
                bottle: Some(expected_idx),
            });
        }

        for obs in &bottle.obstacles {
            match obs.kind {
                4 => match extract_curtain_objective_color(obs) {
                    Some(ci) if (0..=11).contains(&ci) => {}
                    Some(ci) => {
                        issues.push(Issue {
                            severity: IssueSeverity::Error,
                            code: "UNSUPPORTED_COLOR".to_string(),
                            message: format!(
                                "Curtain (OBIM 4) objective color Obj.CI={ci} is outside 0..=11"
                            ),
                            bottle: Some(expected_idx),
                        });
                    }
                    None => {
                        issues.push(Issue {
                            severity: IssueSeverity::Error,
                            code: "INVALID_OBSTACLE_PARAMS".to_string(),
                            message: "Curtain (OBIM 4) is missing integer params.Obj.CI"
                                .to_string(),
                            bottle: Some(expected_idx),
                        });
                    }
                },
                6 | 7 => {}
                other => {
                    issues.push(Issue {
                        severity: IssueSeverity::Error,
                        code: "UNSUPPORTED_OBSTACLE".to_string(),
                        message: format!(
                            "Obstacle OBIM.Id={other} is deferred to Release 2 (supported: {{4, 6, 7}})"
                        ),
                        bottle: Some(expected_idx),
                    });
                }
            }
        }
    }

    let distinct_colors: BTreeSet<i32> = color_counts.keys().copied().collect();
    if !distinct_colors.is_empty() && usize::from(level.color_count) != distinct_colors.len() {
        issues.push(Issue {
            severity: IssueSeverity::Warning,
            code: "COLOR_COUNT_MISMATCH".to_string(),
            message: format!(
                "Declared colorCount {} differs from distinct liquid colors {}",
                level.color_count,
                distinct_colors.len()
            ),
            bottle: None,
        });
    }

    for (color, count) in &color_counts {
        if count % 4 != 0 {
            issues.push(Issue {
                severity: IssueSeverity::Warning,
                code: "COLOR_UNITS_NOT_DIVISIBLE_BY_4".to_string(),
                message: format!(
                    "Color {color} has {count} total units (expected multiple of 4)"
                ),
                bottle: None,
            });
        }
    }

    issues
}
