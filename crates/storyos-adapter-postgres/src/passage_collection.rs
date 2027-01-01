use std::collections::BTreeSet;

use storyos_core::{
    AdmittedSelection, CurrentPassageAssembly, CurrentPassageAssemblyRecord, PassageContextTarget,
};

use crate::listed_chapters::{ListedChapter, WorkingChapters};

/// Assembles the passages `targets`. `body` gives the Working text of a Chapter.
pub(crate) fn assemble(
    working: &WorkingChapters,
    source: &CurrentPassageAssembly,
    targets: &[PassageContextTarget],
    body: impl Fn(&str) -> String,
) -> CurrentPassageAssemblyRecord {
    let passages: Vec<_> = targets
        .iter()
        .map(|target| {
            let chapter = available_chapter(working, target);
            CurrentPassageAssembly {
                chapter_id: target.chapter_id.clone(),
                chapter_revision_id: chapter.map(|chapter| chapter.head_revision_id.clone()),
                chapter_body: chapter.map_or_else(String::new, |_| body(&target.chapter_id)),
                proposal_target_block_ids: Some(target.manuscript_block_ids.clone()),
                ..source.clone()
            }
        })
        .collect();
    storyos_core::assemble_passage_collection(source, targets.to_vec(), &passages)
}

/// The whole text of a Chapter of `working`.
pub(crate) fn whole_body(working: &WorkingChapters) -> impl Fn(&str) -> String {
    |chapter_id| {
        (working.chapter(chapter_id)).map_or_else(String::new, |chapter| {
            storyos_core::chapter_display_body(&chapter.blocks)
        })
    }
}

/// The passage targets of a later RunStep, for the targets `named` of the RunStep before it
/// (`storyos_core::follow_heads`). `current` is the open Chapter with its open Blocks.
pub(crate) fn follow_heads(
    working: &WorkingChapters,
    current: PassageContextTarget,
    named: &[PassageContextTarget],
) -> Vec<PassageContextTarget> {
    let heads: Vec<PassageContextTarget> = (named.iter())
        .filter_map(|target| working.chapter(&target.chapter_id))
        .map(|chapter| PassageContextTarget {
            chapter_id: chapter.entry.chapter_id.clone(),
            base_authoritative_revision_id: chapter.head_revision_id.clone(),
            manuscript_block_ids: (chapter.blocks.iter())
                .map(|block| block.manuscript_block_id.clone())
                .collect(),
        })
        .collect();
    storyos_core::follow_heads(named, current, &heads)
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

/// The provider-neutral passage collection input that the destination receives, if any. `references` are
/// the Selection References of the request.
pub(crate) fn passage_input(
    record: &serde_json::Value,
    author_message: &str,
    references: &[AdmittedSelection],
) -> Option<serde_json::Value> {
    record.pointer("/operation_requirement/passage_targets")?;
    let mut input = serde_json::json!({
        "author_message": author_message,
        "source_chapter_id": record["operation_requirement"]["chapter_id"],
        "targets": record["operation_requirement"]["passage_targets"],
        "selected": record["selected"],
    });
    if (record.pointer("/operation_requirement/selection_references")).is_some() {
        input["selection_references"] = serde_json::json!(references);
    }
    Some(input)
}

#[cfg(test)]
#[path = "passage_collection_tests.rs"]
mod tests;
