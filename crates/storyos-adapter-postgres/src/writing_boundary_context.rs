//! The working text of a request at a Writing Boundary: the Permitted Prefix, and the text after the
//! Insertion Point that the author names.

use storyos_application::CreateAgentRunError;
use storyos_core::{
    ChapterListEntry, CurrentPassageAssembly, CurrentPassageAssemblyRecord, LimitedBlock,
    NamedText, OrdinaryPassageResolution, PassageContextTarget, SelectionReference, WritingScope,
};

use crate::create_agent_run::context::{PassageContextInput, RunFacts};
use crate::listed_chapters::WorkingChapters;
use crate::passage_collection;
use crate::selection_references::{self, Resolution};

/// The passages that the author names with a paragraph number, and how the message gave them.
#[derive(Default)]
struct NamedPassages {
    targets: Vec<PassageContextTarget>,
    resolution: Option<OrdinaryPassageResolution>,
}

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
    let named = match resolved {
        Some(_) => NamedPassages::default(),
        None => named_passages(command, working),
    };
    let admitted = resolved
        .as_ref()
        .map_or(&[][..], |resolved| &resolved.admitted);
    let chapters: Vec<ChapterListEntry> = (working.chapters.iter())
        .map(|chapter| chapter.entry.clone())
        .collect();
    let mut shown_chapters: Vec<&str> = vec![command.chapter_id];
    for chapter_id in (named
        .targets
        .iter()
        .map(|target| target.chapter_id.as_str()))
    .chain(admitted.iter().map(|one| one.reference.chapter_id()))
    {
        if !shown_chapters.contains(&chapter_id) {
            shown_chapters.push(chapter_id);
        }
    }
    let mut targets: Vec<PassageContextTarget> = Vec::new();
    let mut bodies: Vec<(String, String)> = Vec::new();
    let mut limited: Vec<LimitedBlock> = Vec::new();
    for chapter_id in shown_chapters {
        let named = (named.targets.iter()).find(|target| target.chapter_id == chapter_id);
        // A named passage whose base is not the head has no text, so it blocks the assembly.
        if let Some(target) = named
            && passage_collection::available_chapter(working, target).is_none()
        {
            targets.push(target.clone());
            continue;
        }
        let Some(chapter) = working.chapter(chapter_id) else {
            continue;
        };
        let text = writing_scope.shown_text(
            &chapters,
            (chapter_id, &chapter.blocks),
            NamedText {
                block_ids: named.map_or(&[], |target| &target.manuscript_block_ids),
                references: admitted,
            },
            &working.reserved.candidates,
        );
        limited.extend(text.limited);
        let selects_text = |one: &storyos_core::AdmittedSelection| {
            one.selected_text.is_some()
                && matches!(one.reference, SelectionReference::ChapterText { .. })
                && one.reference.chapter_id() == chapter_id
        };
        let block_ids: Vec<String> = working.open_blocks(&text.block_ids).cloned().collect();
        if chapter_id == command.chapter_id {
            source.proposal_target_block_ids = Some(block_ids.clone());
            source.chapter_body.clone_from(&text.body);
        } else if named.is_none() && !admitted.iter().any(selects_text) {
            continue;
        }
        targets.push(PassageContextTarget {
            chapter_id: chapter_id.to_owned(),
            base_authoritative_revision_id: chapter.head_revision_id.clone(),
            manuscript_block_ids: block_ids,
        });
        bodies.push((chapter_id.to_owned(), text.body));
    }
    let body = |chapter_id: &str| {
        (bodies.iter())
            .find(|(chapter, _)| chapter == chapter_id)
            .map(|(_, body)| body.clone())
            .unwrap_or_default()
    };
    let is_collection = resolved.is_some()
        || command.passage_targets.is_some()
        || named.resolution == Some(OrdinaryPassageResolution::Resolved);
    let mut record = match is_collection && source.chapter_revision_id.is_some() {
        true => passage_collection::assemble(working, &source, &targets, body),
        false => storyos_core::assemble_current_passage_context(&source),
    };
    if let Some(Resolution { admitted, removals }) = resolved {
        let texts = selection_references::candidate_texts(&storyos_core::shown_references(
            &admitted, &limited,
        ));
        record = storyos_core::assemble_selection_references(
            record, &source, &texts, admitted, &removals,
        );
    }
    record.operation_requirement.ordinary_resolution = named.resolution;
    record.operation_requirement.limited_blocks = limited;
    Ok(record)
}

/// The passages of the request `command`, or the passages that the RunStep before it kept.
fn named_passages(command: &PassageContextInput<'_>, working: &WorkingChapters) -> NamedPassages {
    if let Some(targets) = command.passage_targets {
        return NamedPassages {
            targets: match command.run_facts {
                RunFacts::Start(_) => targets.to_vec(),
                RunFacts::Stored => kept_passages(command, working, targets),
            },
            resolution: None,
        };
    }
    let Some(request) = storyos_core::parse_ordinary_passage_request(command.author_message) else {
        return NamedPassages::default();
    };
    let targets = request.ok().and_then(|references| {
        crate::ordinary_passage_targets::resolve(working, command.chapter_id, &references)
    });
    NamedPassages {
        resolution: Some(match targets {
            Some(_) => OrdinaryPassageResolution::Resolved,
            None => OrdinaryPassageResolution::Clarification,
        }),
        targets: targets.unwrap_or_default(),
    }
}

/// The Blocks of `targets` that the author named and that are in the head of their Chapter. In the Current
/// Chapter the other targets are the Permitted Prefix of the RunStep before.
fn kept_passages(
    command: &PassageContextInput<'_>,
    working: &WorkingChapters,
    targets: &[PassageContextTarget],
) -> Vec<PassageContextTarget> {
    let named = |target: &PassageContextTarget, block_id: &String| {
        target.chapter_id != command.chapter_id
            || (command.limited_blocks.iter())
                .any(|block| block.manuscript_block_id == *block_id && !block.is_part())
    };
    (targets.iter())
        .filter_map(|target| {
            let chapter = working.chapter(&target.chapter_id)?;
            let kept: Vec<String> = (chapter.blocks.iter())
                .map(|block| &block.manuscript_block_id)
                .filter(|id| target.manuscript_block_ids.contains(id) && named(target, id))
                .cloned()
                .collect();
            (!kept.is_empty()).then(|| PassageContextTarget {
                chapter_id: target.chapter_id.clone(),
                base_authoritative_revision_id: chapter.head_revision_id.clone(),
                manuscript_block_ids: kept,
            })
        })
        .collect()
}

#[cfg(test)]
#[path = "writing_boundary_context_tests.rs"]
mod tests;
