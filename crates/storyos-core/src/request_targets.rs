//! The targets that a request shows to the model (ADR 0117). A Selection Reference gives context.
//! A message that names paragraphs also gives context. Neither one chooses the Blocks that a call
//! can change.

use crate::{DeclaredTargetKind, PassageContextTarget};

/// Whether the section `Target blocks` of a request lists a declared target. The target has the
/// Chapter `chapter_id` and the kind `kind`. The section lists only a Block of the Current Chapter
/// `current_chapter_id`, and not a candidate block. A Block of another Chapter stays in the open
/// set of the call. A referenced candidate also stays in it. The request shows them as context.
pub fn listed_target(chapter_id: &str, kind: DeclaredTargetKind, current_chapter_id: &str) -> bool {
    chapter_id == current_chapter_id && kind != DeclaredTargetKind::PendingCandidate
}

/// The passage targets of a request whose message names paragraphs. The target of the Current
/// Chapter `current` comes first, with each of its Blocks that no other Proposal holds. Then each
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

#[cfg(test)]
#[path = "request_targets_tests.rs"]
mod tests;
