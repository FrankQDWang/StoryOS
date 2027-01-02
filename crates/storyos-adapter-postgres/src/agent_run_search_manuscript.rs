//! The in-process execution of a `search_manuscript` call (ADR 0095). It searches the
//! authoritative head of each live Chapter of the Project of the Run, in manuscript order, with
//! the exact match of the author search, and it settles the call with the bounded list of the
//! Blocks that have a match. It searches no Proposal candidate, and it writes no Outbound
//! Disclosure Event.

use storyos_application::{ClaimedAgentRun, CompleteAgentRunError};
use storyos_core::{ReadableChapter, ToolCallState};

use crate::agent_run_tool_authority::{Resolution, ToolCallRow, resolve};

/// The live Chapters of the Project of the Run in manuscript order, each with the text of each
/// Block of its authoritative head.
pub(crate) async fn readable_chapters(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
) -> Result<Vec<ReadableChapter>, CompleteAgentRunError> {
    let chapters = crate::manuscript_search::read_live_chapter_blocks(
        client,
        &claim.project_scope,
        crate::manuscript_search::LiveChapterReadExtent::AllChapters,
    )
    .await
    .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
    Ok(crate::manuscript_search::readable_chapters(chapters))
}

/// Searches the manuscript for `query` for the pending call `row`, from its start or after the Block
/// `after_block_id`, and settles or refuses `row`. A search with no match also settles.
pub(crate) async fn execute(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    row: &ToolCallRow,
    query: &str,
    after_block_id: Option<&str>,
) -> Result<(), CompleteAgentRunError> {
    let chapters = readable_chapters(client, claim).await?;
    let refusal =
        match storyos_core::admit_manuscript_search(&chapters, query, after_block_id, &row.call_id)
        {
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
