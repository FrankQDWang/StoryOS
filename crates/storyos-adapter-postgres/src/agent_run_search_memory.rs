//! The in-process execution of a `search_memory` call (ADR 0094). It reads the current
//! Memory Entries of the Project of the Run at the time of the call, and it settles the call
//! with the entries that hold the term. A search writes no read row: only a read of an entry
//! counts as a read. It writes no Outbound Disclosure Event. No diagnostic records the term or a
//! value of an entry (ADR 0047).

use storyos_application::{ClaimedAgentRun, CompleteAgentRunError};
use storyos_core::AgentRunKind;

use crate::agent_run_tool_authority::{Resolution, ToolCallRow, resolve};
use crate::memory_entries::NEWEST_MEMORY_REVISION;
use crate::memory_index::{index_in_scope, read_memory_index};

/// Searches the current entries for `query` for the pending call `row`, and settles `row`.
pub(crate) async fn execute(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    row: &ToolCallRow,
    query: &str,
) -> Result<(), CompleteAgentRunError> {
    let scope = &claim.project_scope;
    let (_, _, mut entries) = crate::memory_entries::current_memory(client, scope)
        .await
        .map_err(CompleteAgentRunError::Unavailable)?;
    // A Run of the author and its Subrun have the same rule (`AgentRunKind::uses_memory_entry`).
    let reader = AgentRunKind::Author;
    let writing_scope = crate::admitted_proposal_target::step_scope(client, claim).await?;
    if !reader.uses_all_memory(writing_scope.as_ref()) {
        let read = read_memory_index(client, scope, NEWEST_MEMORY_REVISION, reader)
            .await
            .map_err(CompleteAgentRunError::Unavailable)?;
        let usable = index_in_scope(read, reader, writing_scope.as_ref());
        entries.retain(|entry| usable.iter().any(|one| one.number == entry.number));
    }
    let result = storyos_core::search_memory(&entries, query, &row.call_id);
    resolve(client, claim, row, Resolution::settled(&result)).await
}

#[cfg(test)]
#[path = "agent_run_search_memory_tests.rs"]
mod tests;
