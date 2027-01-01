//! The manuscript that a Host Tool call of a Run reads: the live Chapters at the time of the call, and the
//! place where the text for the call ends (`storyos_core::ReadPlace`).

use storyos_application::{ClaimedAgentRun, CompleteAgentRunError, ManuscriptSearchChapterFact};
use storyos_core::{
    InsertionPoint, ManuscriptBlock, ReadPlace, ReadableChapter, ReadableManuscript, ToolCallState,
};

use crate::admitted_proposal_target::active_record;
use crate::agent_run_tool_authority::{Resolution, ToolCallRow, damaged, resolve};
use crate::agent_run_work::complete_unavailable;
use crate::insertion_point::follow_to_head;
use crate::manuscript_search::{LiveChapterReadExtent, read_live_chapter_blocks};
use crate::statement_cache::Client;

/// The live Chapters of the Project in manuscript order, each with the text of each Block of its
/// authoritative head.
pub(crate) struct LiveManuscript {
    pub(crate) chapters: Vec<ReadableChapter>,
    /// The Insertion Point in the head of its Chapter. `None`: the Run can read the whole manuscript.
    point: Option<InsertionPoint>,
}

impl LiveManuscript {
    /// The text that the call can read.
    pub(crate) fn readable(self) -> ReadableManuscript {
        match &self.point {
            Some(point) => ReadableManuscript::before(point, self.chapters),
            None => ReadableManuscript::whole(self.chapters),
        }
    }
}

/// Reads the manuscript for a call of the active RunStep. `None`: the work has no place in the manuscript now.
pub(crate) async fn read(
    client: &Client,
    claim: &ClaimedAgentRun,
) -> Result<Option<LiveManuscript>, CompleteAgentRunError> {
    let record = (active_record(client, claim).await?)
        .ok_or_else(|| damaged("The Context Assembly of a Run is damaged"))?;
    let scope = &claim.project_scope;
    let given = match ReadPlace::of(&record) {
        ReadPlace::Nowhere => return Ok(None),
        ReadPlace::WholeManuscript => None,
        ReadPlace::Before(point) => Some(point),
    };
    let chapters = read_live_chapter_blocks(client, scope, LiveChapterReadExtent::AllChapters)
        .await
        .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
    let point = match given {
        None => None,
        Some(given) => {
            let chapter = (chapters.iter())
                .find(|chapter| chapter.chapter_id.as_ref() == given.chapter_id.as_str());
            let Some(chapter) = chapter else {
                return Ok(None);
            };
            let head = blocks(chapter);
            let followed = follow_to_head(client, scope, given, &chapter.head_revision_id, &head);
            let Some(point) = followed.await.map_err(complete_unavailable)? else {
                return Ok(None);
            };
            Some(point)
        }
    };
    Ok(Some(LiveManuscript {
        chapters: crate::manuscript_search::readable_chapters(chapters),
        point,
    }))
}

fn blocks(chapter: &ManuscriptSearchChapterFact) -> Vec<ManuscriptBlock> {
    (chapter.blocks.iter())
        .map(|block| ManuscriptBlock {
            manuscript_block_id: block.manuscript_block_id.clone(),
            block_kind: block.block_kind.clone(),
            text: block.text.clone(),
            first_line: block.first_line,
        })
        .collect()
}

/// Refuses `row`, because its work has no place in the manuscript.
pub(crate) async fn refuse(
    client: &Client,
    claim: &ClaimedAgentRun,
    row: &ToolCallRow,
) -> Result<(), CompleteAgentRunError> {
    let result = storyos_core::no_writing_place_result();
    let label = Some(storyos_core::NO_WRITING_PLACE);
    let refused = Resolution::host(ToolCallState::Refused, label, Some(&result));
    resolve(client, claim, row, refused).await
}

#[cfg(test)]
#[path = "agent_run_manuscript_tests.rs"]
mod tests;
