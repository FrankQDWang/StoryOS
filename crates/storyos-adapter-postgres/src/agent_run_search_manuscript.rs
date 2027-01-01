//! The in-process execution of a `search_manuscript` call (ADR 0095). It searches the
//! text that the Run can read (`agent_run_manuscript`), in manuscript order, with
//! the exact match of the author search, and it settles the call with the bounded list of the
//! Blocks that have a match. It searches no Proposal candidate, and it writes no Outbound
//! Disclosure Event.

use storyos_application::{ClaimedAgentRun, CompleteAgentRunError};
use storyos_core::ToolCallState;

use crate::agent_run_tool_authority::{Resolution, ToolCallRow, resolve};

/// Searches the manuscript for `query` for the pending call `row`, from its start or after the Block
/// `after_block_id`, and settles or refuses `row`. A search with no match also settles.
pub(crate) async fn execute(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    row: &ToolCallRow,
    query: &str,
    after_block_id: Option<&str>,
) -> Result<(), CompleteAgentRunError> {
    let Some(live) = Box::pin(crate::agent_run_manuscript::read(client, claim)).await? else {
        return crate::agent_run_manuscript::refuse(client, claim, row).await;
    };
    let manuscript = live.readable();
    let refusal = match storyos_core::admit_manuscript_search(
        &manuscript,
        query,
        after_block_id,
        &row.call_id,
    ) {
        Ok(result) => return resolve(client, claim, row, Resolution::settled(&result)).await,
        Err(refusal) => refusal,
    };
    let result = refusal.result();
    let refused = Resolution::host(ToolCallState::Refused, Some(refusal.label()), Some(&result));
    resolve(client, claim, row, refused).await
}

#[cfg(test)]
#[path = "agent_run_search_manuscript_tests.rs"]
mod tests;
