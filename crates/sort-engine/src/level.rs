use crate::types::{BottleObstacle, CanonicalLevel, EngineError, IssueSeverity};
use crate::validator::validate_level;

/// Parses a `CanonicalLevel` from JSON.
pub fn parse_level(level_json: &str) -> Result<CanonicalLevel, EngineError> {
    serde_json::from_str::<CanonicalLevel>(level_json)
        .map_err(|e| EngineError::new("INVALID_JSON", format!("Failed to parse level JSON: {e}")))
}

/// Parses and validates a `CanonicalLevel` for Release 1 playability.
/// Rejects deferred/unsupported mechanics and structural errors.
pub fn parse_and_validate_level(level_json: &str) -> Result<CanonicalLevel, EngineError> {
    let level = parse_level(level_json)?;
    ensure_level_supported(&level)?;
    Ok(level)
}

/// Ensures a parsed `CanonicalLevel` has no `Error`-severity validation issues.
pub fn ensure_level_supported(level: &CanonicalLevel) -> Result<(), EngineError> {
    let issues = validate_level(level);
    if let Some(err) = issues
        .into_iter()
        .find(|issue| issue.severity == IssueSeverity::Error)
    {
        let msg = match err.bottle {
            Some(b) => format!("Bottle {}: {}", b, err.message),
            None => err.message,
        };
        return Err(EngineError::new(err.code, msg));
    }
    Ok(())
}

/// Extracts the authoritative Curtain objective color (`params.Obj.CI`) for `OBIM.Id == 4`.
pub fn extract_curtain_objective_color(obs: &BottleObstacle) -> Option<i32> {
    if obs.kind != 4 {
        return None;
    }
    obs.params
        .get("Obj")
        .and_then(|obj| obj.get("CI"))
        .and_then(|ci| ci.as_i64())
        .and_then(|ci| i32::try_from(ci).ok())
}
