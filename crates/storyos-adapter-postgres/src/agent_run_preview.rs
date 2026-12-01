//! The Run Preview of the Run read (ADR 0109 section 1): the provisional text of the Model
//! Attempt that runs now for the active decision position.

use storyos_application::{CreateAgentRunError, ProjectScope};
use storyos_contracts::RunPreviewInspect;

pub(crate) async fn load(
    _client: &crate::statement_cache::Client,
    _scope: &ProjectScope,
    _run_id: &str,
    _decision_position: &str,
) -> Result<Option<RunPreviewInspect>, CreateAgentRunError> {
    Ok(None)
}

#[cfg(test)]
#[path = "agent_run_preview_tests.rs"]
mod tests;
