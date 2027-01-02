//! The in-process execution of a `read_chapter` call (ADR 0095). It reads the authoritative head of
//! the live Chapter of the Project of the Run that the call names, and it settles the call with the
//! text of the Blocks of the range and of their open suggestions, or refuses it with the reason. It
//! writes no Outbound Disclosure Event.

use storyos_application::{
    ChapterId, ClaimedAgentRun, CompleteAgentRunError, ProjectReadError, ProjectScope,
};
use storyos_core::{BlockRange, OpenCandidate, ReadableChapter, ToolCallState};

use crate::agent_run_tool_authority::{Resolution, ToolCallRow, resolve};
use crate::manuscript_search::{LiveChapterReadExtent, read_live_chapter_blocks, readable_chapter};
use crate::statement_cache::Client;

/// The live Chapter with the address `address`, if any, and its open suggestions. The titles give the
/// address, so the database gives the text of this one Chapter only.
async fn chapter_at(
    client: &Client,
    scope: &ProjectScope,
    address: i64,
) -> Result<Option<(ReadableChapter, Vec<OpenCandidate>)>, ProjectReadError> {
    let titles = crate::listed_chapters::live_chapter_titles(client, scope).await?;
    let Some((chapter_id, title)) =
        (titles.into_iter()).find(|(_, title)| title.address == address)
    else {
        return Ok(None);
    };
    let texts_of = [chapter_id.as_str()];
    let chapter_id = ChapterId::new(chapter_id.as_str());
    let extent = LiveChapterReadExtent::CurrentChapter {
        chapter_id: &chapter_id,
    };
    let (chapters, reserved) = tokio::join!(
        biased;
        read_live_chapter_blocks(client, scope, extent),
        crate::open_candidates::read(client, scope, Some(&texts_of)),
    );
    let (chapters, reserved) = (chapters?, reserved.map_err(crate::read_error)?);
    Ok((chapters.into_iter().next())
        .map(|chapter| (readable_chapter(chapter, title), reserved.candidates)))
}

/// Reads the Blocks `range` of the Chapter with the address `chapter` for the pending call `row`,
/// and settles or refuses `row`.
pub(crate) async fn execute(
    client: &Client,
    claim: &ClaimedAgentRun,
    row: &ToolCallRow,
    chapter: i64,
    range: BlockRange,
) -> Result<(), CompleteAgentRunError> {
    let read = (chapter_at(client, &claim.project_scope, chapter).await)
        .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
    let (read, candidates) = read.unzip();
    let candidates = candidates.unwrap_or_default();
    let (state, refusal, result) =
        match storyos_core::admit_chapter_read(read.as_ref(), range, candidates, &row.call_id) {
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
