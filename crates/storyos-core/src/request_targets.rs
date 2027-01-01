//! The targets that a request shows to the model (ADR 0117). A Selection Reference gives context.
//! A message that names paragraphs also gives context. Neither one chooses the Blocks that a call
//! can change.

use crate::{BlockExtent, DeclaredTargetKind, PassageContextTarget};

/// Whether the section `Target blocks` of a request lists a declared target. The target has the
/// Chapter `chapter_id` and the kind `kind`. The section lists each Block of the Current Chapter
/// `current_chapter_id` and each open suggestion. Another Block of another Chapter stays in the
/// open set of the call, and the request shows it as context.
/// A request at a Writing Boundary also lists each Block that the author names in a later Chapter.
pub fn listed_target(
    chapter_id: &str,
    kind: DeclaredTargetKind,
    extent: BlockExtent,
    current_chapter_id: &str,
) -> bool {
    chapter_id == current_chapter_id
        || kind == DeclaredTargetKind::PendingCandidate
        || extent != BlockExtent::Whole
}

/// The passage targets of a request whose message names paragraphs. The target of the Current
/// Chapter `current` comes first, with each of its open Blocks. Then each
/// named target `named` of another Chapter comes. The named paragraphs of the Current Chapter are
/// in its Working text, so they add no target.
pub fn with_current_chapter(
    current: PassageContextTarget,
    named: Vec<PassageContextTarget>,
) -> Vec<PassageContextTarget> {
    let others: Vec<PassageContextTarget> = (named.into_iter())
        .filter(|target| target.chapter_id != current.chapter_id)
        .collect();
    std::iter::once(current).chain(others).collect()
}

/// The passage targets of a later RunStep (ADR 0173). Each target of `named` has the Chapter Head
/// of `heads`, with the Blocks that are still in it. The open Chapter `current` has each of its open
/// Blocks. A target with no Block goes out, and when none stays, the open Chapter is the target.
pub fn follow_heads(
    named: &[PassageContextTarget],
    current: PassageContextTarget,
    heads: &[PassageContextTarget],
) -> Vec<PassageContextTarget> {
    let followed: Vec<PassageContextTarget> = (named.iter())
        .filter_map(|target| {
            if target.chapter_id == current.chapter_id {
                return Some(current.clone());
            }
            let mut head = (heads.iter())
                .find(|head| head.chapter_id == target.chapter_id)?
                .clone();
            (head.manuscript_block_ids).retain(|id| target.manuscript_block_ids.contains(id));
            (!head.manuscript_block_ids.is_empty()).then_some(head)
        })
        .collect();
    match followed.is_empty() {
        true => vec![current],
        false => followed,
    }
}

#[cfg(test)]
#[path = "request_targets_tests.rs"]
mod tests;
