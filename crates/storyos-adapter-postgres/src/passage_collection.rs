use std::collections::BTreeSet;

use storyos_core::{CurrentPassageAssembly, CurrentPassageAssemblyRecord, PassageContextTarget};

use crate::listed_chapters::{ListedChapter, WorkingChapters};

pub(crate) fn assemble(
    working: &WorkingChapters,
    source: &CurrentPassageAssembly,
    targets: &[PassageContextTarget],
) -> CurrentPassageAssemblyRecord {
    let passages: Vec<_> = targets
        .iter()
        .map(|target| {
            let chapter = available_chapter(working, target);
            CurrentPassageAssembly {
                chapter_id: target.chapter_id.clone(),
                chapter_revision_id: chapter.map(|chapter| chapter.head_revision_id.clone()),
                chapter_body: chapter.map_or_else(String::new, |chapter| {
                    storyos_core::chapter_display_body(&chapter.blocks)
                }),
                proposal_target_block_ids: Some(target.manuscript_block_ids.clone()),
                ..source.clone()
            }
        })
        .collect();
    storyos_core::assemble_passage_collection(source, targets.to_vec(), &passages)
}

/// The Chapter of `target` when the target is available: its base revision is the head of the
/// Chapter, and the head has each of its Blocks. The assembly of the Working Target and the
/// admission of a version (ADR 0138) use this one rule.
pub(crate) fn available_chapter<'a>(
    working: &'a WorkingChapters,
    target: &PassageContextTarget,
) -> Option<&'a ListedChapter> {
    working.chapter(&target.chapter_id).filter(|chapter| {
        let blocks = chapter.blocks.iter();
        let ids: BTreeSet<&str> = blocks.map(|one| one.manuscript_block_id.as_str()).collect();
        let mut named = target.manuscript_block_ids.iter();
        chapter.head_revision_id == target.base_authoritative_revision_id
            && named.all(|id| ids.contains(id.as_str()))
    })
}

/// The provider-neutral passage collection input that the destination receives, if any.
pub(crate) fn passage_input(
    record: &serde_json::Value,
    author_message: &str,
) -> Option<serde_json::Value> {
    if record
        .pointer("/operation_requirement/candidate_target")
        .is_none()
        && record
            .pointer("/operation_requirement/passage_targets")
            .is_none()
    {
        return None;
    }
    let mut input = serde_json::json!({
        "author_message": author_message,
        "source_chapter_id": record["operation_requirement"]["chapter_id"],
        "targets": record["operation_requirement"]["passage_targets"],
        "selected": record["selected"],
    });
    if let Some(target) = record.pointer("/operation_requirement/candidate_target") {
        input["candidate_target"] = target.clone();
    }
    if let Some(references) = record.pointer("/operation_requirement/selection_references") {
        input["selection_references"] = references.clone();
    }
    Some(input)
}
