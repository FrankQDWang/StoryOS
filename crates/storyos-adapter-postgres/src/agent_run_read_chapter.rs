//! The in-process execution of a `read_chapter` call (ADR 0095). It settles the call with the text of
//! the Blocks of the range of the Chapter that has the address and of their open suggestions, or
//! refuses it with the reason. It writes no Outbound Disclosure Event.

use storyos_application::{ClaimedAgentRun, CompleteAgentRunError};
use storyos_core::{BlockRange, ToolCallState};

use crate::agent_run_tool_authority::{Resolution, ToolCallRow, resolve};

/// Reads the Blocks `range` of the Chapter with the address `chapter` for the pending call `row`,
/// and settles or refuses `row`.
pub(crate) async fn execute(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    row: &ToolCallRow,
    chapter: i64,
    range: BlockRange,
) -> Result<(), CompleteAgentRunError> {
    let Some(live) = Box::pin(crate::agent_run_manuscript::read(client, claim)).await? else {
        return crate::agent_run_manuscript::refuse(client, claim, row).await;
    };
    let read = (live.chapters.iter()).find(|read| read.address == chapter);
    let candidates = match read {
        Some(read) => {
            let texts_of = Some(&[read.chapter_id.as_str()][..]);
            (crate::open_candidates::read(client, &claim.project_scope, texts_of).await)
                .map_err(crate::agent_run_work::complete_unavailable)?
                .candidates
        }
        None => Vec::new(),
    };
    let (state, refusal, result) = match storyos_core::admit_chapter_read(
        &live.readable(),
        chapter,
        range,
        candidates,
        &row.call_id,
    ) {
        Ok(result) => (ToolCallState::Settled, None, result),
        Err(refusal) => (
            ToolCallState::Refused,
            Some(refusal.label()),
            refusal.result(),
        ),
    };
    resolve(
        client,
        claim,
        row,
        Resolution::host(state, refusal, Some(&result)),
    )
    .await
}

#[cfg(test)]
#[path = "agent_run_read_chapter_tests.rs"]
pub(crate) mod tests;
