//! The working text of a request at a Writing Boundary: the Permitted Prefix, and the text after the
//! Insertion Point that the author names (`storyos_core::BoundaryRequest`).

use storyos_application::CreateAgentRunError;
use storyos_core::{
    BoundaryRequest, ChapterHead, ChapterListEntry, CurrentPassageAssembly,
    CurrentPassageAssemblyRecord, OrdinaryPassageResolution, PassageContextTarget, WritingScope,
};

use crate::create_agent_run::context::{PassageContextInput, RunFacts};
use crate::listed_chapters::WorkingChapters;
use crate::ordinary_passage_targets::{self, MessagePassages};
use crate::passage_collection;
use crate::selection_references::{self, Resolution};

pub(crate) async fn assemble(
    client: &crate::statement_cache::Client,
    command: &PassageContextInput<'_>,
    working: &WorkingChapters,
    mut source: CurrentPassageAssembly,
    writing_scope: &WritingScope,
) -> Result<CurrentPassageAssemblyRecord, CreateAgentRunError> {
    let resolved = match command.selection_references {
        Some(references) => Some(
            selection_references::resolve(
                client,
                command.project_scope,
                working,
                references,
                &mut Vec::new(),
            )
            .await?,
        ),
        None => None,
    };
    let chapters: Vec<ChapterListEntry> = (working.chapters.iter())
        .map(|chapter| chapter.entry.clone())
        .collect();
    let heads: Vec<ChapterHead<'_>> = (working.chapters.iter())
        .map(|chapter| ChapterHead {
            chapter_id: &chapter.entry.chapter_id,
            revision_id: &chapter.head_revision_id,
            blocks: &chapter.blocks,
        })
        .collect();
    let (named, resolution) = match &resolved {
        Some(_) => (Vec::new(), None),
        None => named_passages(command, working, &heads),
    };
    let text = BoundaryRequest {
        scope: writing_scope,
        chapters: &chapters,
        heads: &heads,
        current_chapter_id: command.chapter_id,
        named: &named,
        references: (resolved.as_ref()).map_or(&[], |resolved| &resolved.admitted),
        open: &working.reserved.candidates,
        held: &working.reserved.held,
    }
    .text();
    let body = |chapter_id: &str| {
        (text.chapters.iter())
            .find(|chapter| chapter.target.chapter_id == chapter_id)
            .and_then(|chapter| chapter.body.clone())
            .unwrap_or_default()
    };
    if let Some(current) =
        (text.chapters.iter()).find(|chapter| chapter.target.chapter_id == command.chapter_id)
    {
        source.proposal_target_block_ids = Some(current.target.manuscript_block_ids.clone());
        source.chapter_body = body(command.chapter_id);
    }
    let targets: Vec<PassageContextTarget> = (text.chapters.iter())
        .map(|chapter| chapter.target.clone())
        .collect();
    let is_collection = resolved.is_some()
        || command.passage_targets.is_some()
        || resolution == Some(OrdinaryPassageResolution::Resolved);
    let mut record = match is_collection && source.chapter_revision_id.is_some() {
        true => passage_collection::assemble(working, &source, &targets, body),
        false => storyos_core::assemble_current_passage_context(&source),
    };
    if let Some(Resolution { admitted, removals }) = resolved {
        let texts = selection_references::candidate_texts(&storyos_core::shown_references(
            &admitted,
            &text.limited,
        ));
        record = storyos_core::assemble_selection_references(
            record, &source, &texts, admitted, &removals,
        );
    }
    record.operation_requirement.ordinary_resolution = resolution;
    record.operation_requirement.limited_blocks = text.limited;
    Ok(record)
}

/// The passages that the author names with a paragraph number, or the ones that the RunStep before kept.
fn named_passages(
    command: &PassageContextInput<'_>,
    working: &WorkingChapters,
    heads: &[ChapterHead<'_>],
) -> (Vec<PassageContextTarget>, Option<OrdinaryPassageResolution>) {
    if let Some(targets) = command.passage_targets {
        let targets = match command.run_facts {
            RunFacts::Start(_) => targets.to_vec(),
            RunFacts::Stored => storyos_core::kept_passages(
                targets,
                command.chapter_id,
                command.limited_blocks,
                heads,
            ),
        };
        return (targets, None);
    }
    match ordinary_passage_targets::of_message(working, command.chapter_id, command.author_message)
    {
        MessagePassages::None => (Vec::new(), None),
        MessagePassages::Unclear => (Vec::new(), Some(OrdinaryPassageResolution::Clarification)),
        MessagePassages::Named(targets) => (targets, Some(OrdinaryPassageResolution::Resolved)),
    }
}

#[cfg(test)]
#[path = "writing_boundary_context_tests.rs"]
mod tests;
