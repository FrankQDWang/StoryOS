//! The Insertion Point of a Run in the current text of its Chapter.

use storyos_application::{CreateAgentRunError, ProjectScope};
use storyos_core::{
    ChapterListEntry, GivenPlace, InsertionPoint, ManuscriptBlock, WritingPlace, WritingScope,
};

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
    follow_to_head(
        client,
        scope,
        point,
        &chapter.head_revision_id,
        &chapter.blocks,
    )
    .await
    .map_err(agent_run_database_error)
}

/// Moves `point` to the head `head_revision_id` of its Chapter, with the Blocks `head`.
pub(crate) async fn follow_to_head(
    client: &Client,
    scope: &ProjectScope,
    point: &InsertionPoint,
    head_revision_id: &str,
    head: &[ManuscriptBlock],
) -> Result<Option<InsertionPoint>, tokio_postgres::Error> {
    let revision = &point.base_authoritative_revision_id;
    if *revision == head_revision_id {
        return Ok(point.follow(head, revision, head));
    }
    let base = stored_revision_blocks(client, scope, &point.chapter_id, revision).await?;
    Ok(base.and_then(|base| point.follow(&base, head_revision_id, head)))
}

/// The Writing Scope of a RunStep at the `given` place. `None`: the Current Chapter left the
/// manuscript, and the work is no Whole-Book Review.
pub(crate) async fn writing_scope(
    client: &Client,
    scope: &ProjectScope,
    working: &WorkingChapters,
    current: Option<&ListedChapter>,
    given: GivenPlace<'_>,
) -> Result<Option<WritingScope>, CreateAgentRunError> {
    let chapter = current.map(|chapter| (&*chapter.entry.chapter_id, &*chapter.head_revision_id));
    let point = match given.place(chapter) {
        Some(WritingPlace::WholeBook) => return Ok(Some(WritingScope::WholeBookReview)),
        Some(WritingPlace::At(point)) => follow(client, scope, working, &point).await?,
        None => None,
    };
    let chapters: Vec<ChapterListEntry> = (working.chapters.iter())
        .map(|chapter| ChapterListEntry {
            length: chapter.entry.length + chapter.old_form_length,
            ..chapter.entry.clone()
        })
        .collect();
    Ok(
        (point.zip(current))
            .map(|(point, current)| point.writing_scope(&chapters, &current.blocks)),
    )
}

/// The Chapters that the Chapter list of a request with the Writing Scope `scope` has.
pub(crate) fn listed_chapters(
    working: &WorkingChapters,
    scope: Option<&WritingScope>,
) -> Vec<ChapterListEntry> {
    let chapters: Vec<_> = (working.chapters.iter())
        .map(|chapter| chapter.entry.clone())
        .collect();
    let point = scope.and_then(WritingScope::insertion_point);
    let text = point.and_then(|point| working.chapter(&point.chapter_id));
    scope.map_or_else(Vec::new, |scope| {
        scope.listed_chapters(chapters, text.map_or(&[], |chapter| &chapter.blocks))
    })
}

#[cfg(test)]
#[path = "insertion_point_tests.rs"]
mod tests;
