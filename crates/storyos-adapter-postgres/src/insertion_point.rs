//! The Insertion Point of a Run in the current text of its Chapter.

use storyos_application::{CreateAgentRunError, ProjectScope};
use storyos_core::{ChapterListEntry, InsertionPlace, InsertionPoint, WritingScope};

use crate::create_agent_run::agent_run_database_error;
use crate::listed_chapters::{ListedChapter, WorkingChapters};
use crate::manuscript_block::stored_revision_blocks;
use crate::statement_cache::Client;

/// Moves `point` to the head of its Chapter. `None`: the manuscript does not have the Chapter, or the
/// Chapter does not have the Revision, the Block, or the offset.
pub(crate) async fn follow(
    client: &Client,
    scope: &ProjectScope,
    working: &WorkingChapters,
    point: &InsertionPoint,
) -> Result<Option<InsertionPoint>, CreateAgentRunError> {
    let Some(chapter) = working.chapter(&point.chapter_id) else {
        return Ok(None);
    };
    let (head, revision) = (&chapter.blocks, &point.base_authoritative_revision_id);
    if *revision == chapter.head_revision_id {
        return Ok(point.follow(head, revision, head));
    }
    let base = stored_revision_blocks(client, scope, &point.chapter_id, revision)
        .await
        .map_err(agent_run_database_error)?;
    Ok(base.and_then(|base| point.follow(&base, &chapter.head_revision_id, head)))
}

/// The Writing Scope of a RunStep at `point`, or at the end of the Current Chapter with no point.
/// `None`: the Current Chapter left the manuscript.
pub(crate) async fn writing_scope(
    client: &Client,
    scope: &ProjectScope,
    working: &WorkingChapters,
    current: Option<&ListedChapter>,
    point: Option<&InsertionPoint>,
) -> Result<Option<WritingScope>, CreateAgentRunError> {
    let Some(current) = current else {
        return Ok(None);
    };
    let point = match point {
        Some(point) => follow(client, scope, working, point).await?,
        None => Some(InsertionPoint {
            chapter_id: current.entry.chapter_id.clone(),
            base_authoritative_revision_id: current.head_revision_id.clone(),
            place: InsertionPlace::ChapterEnd,
        }),
    };
    let chapters: Vec<ChapterListEntry> = (working.chapters.iter())
        .map(|chapter| chapter.entry.clone())
        .collect();
    Ok(point.map(|point| point.writing_scope(&chapters, &current.blocks)))
}

#[cfg(test)]
#[path = "insertion_point_tests.rs"]
mod tests;
