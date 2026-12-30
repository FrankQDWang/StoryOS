//! The in-process execution of a `read_chapter` call (ADR 0095). It reads the live
//! Chapters of the Project of the Run in manuscript order, with the authoritative head of each,
//! and it settles the call with the text of the Blocks of the range of the Chapter that has the
//! number and of their open suggestions, or refuses it with the reason. It writes no Outbound
//! Disclosure Event.

use storyos_application::{ClaimedAgentRun, CompleteAgentRunError};
use storyos_core::{BlockRange, ReadableChapter, ToolCallState};

use crate::agent_run_tool_authority::{Resolution, ToolCallRow, resolve};

/// The live Chapters of the Project of the Run in manuscript order, each with the text of each
/// Block of its authoritative head. The Host Tools of the manuscript read them.
pub(crate) async fn readable_chapters(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
) -> Result<Vec<ReadableChapter>, CompleteAgentRunError> {
    Ok(crate::manuscript_search::read_live_chapter_blocks(
        client,
        &claim.project_scope,
        crate::manuscript_search::LiveChapterReadExtent::AllChapters,
    )
    .await
    .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?
    .into_iter()
    .map(crate::manuscript_search::readable_chapter)
    .collect())
}

/// Reads the Blocks `range` of the Chapter with the number `chapter` for the pending call `row`,
/// and settles or refuses `row`.
pub(crate) async fn execute(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    row: &ToolCallRow,
    chapter: i64,
    range: BlockRange,
) -> Result<(), CompleteAgentRunError> {
    let chapters = readable_chapters(client, claim).await?;
    let read =
        (usize::try_from(chapter).ok()).and_then(|number| chapters.get(number.checked_sub(1)?));
    let candidates = match read {
        Some(read) => {
            let texts_of = Some(&[read.chapter_id.as_str()][..]);
            (crate::open_candidates::read(client, &claim.project_scope, texts_of).await)
                .map_err(crate::agent_run_work::complete_unavailable)?
                .candidates
        }
        None => Vec::new(),
    };
    let (state, refusal, result) =
        match storyos_core::admit_chapter_read(&chapters, chapter, range, candidates, &row.call_id)
        {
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
