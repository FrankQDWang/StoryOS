//! Fake-destination prose changes for the exact declared targets.

use storyos_application::{CreateRequest, DeclaredTarget};
use storyos_core::{
    CONTEXT_ITEM_TOKEN_LIMIT, DeclaredLocation, DeclaredTargetKind, PROSE_CHANGE_TEXT,
    ProseChangeCandidate, SECOND_PROSE_CHANGE_TEXT,
};

/// Produce complete fake-destination changes for the exact declared targets.
fn produce_fake_prose_changes(
    targets: &[DeclaredLocation],
    author_message: &str,
) -> Vec<ProseChangeCandidate> {
    let mut candidates: Vec<_> = targets
        .iter()
        .enumerate()
        .map(|(index, target)| ProseChangeCandidate {
            chapter_id: target.chapter_id.clone(),
            manuscript_block_id: target.block_id.clone(),
            base_authoritative_revision_id: target.base_revision_id.clone(),
            candidate_text: if index == 0 {
                PROSE_CHANGE_TEXT
            } else {
                SECOND_PROSE_CHANGE_TEXT
            }
            .to_owned(),
            explanation: if index == 0 {
                "Preserve the narrator voice in the first passage."
            } else {
                "Keep the second passage consistent with the narrator voice."
            }
            .to_owned(),
        })
        .collect();
    if let Some(first) = candidates.first_mut() {
        if author_message.ends_with("SCRIPT:malformed_locations") {
            first.explanation.clear();
        } else if author_message.ends_with("SCRIPT:undeclared_location") {
            first.manuscript_block_id = first.chapter_id.clone();
        } else if author_message.ends_with("SCRIPT:oversized_explanation") {
            first.explanation = "a".repeat(CONTEXT_ITEM_TOKEN_LIMIT as usize + 1);
        }
    }
    // The empty candidate text removes the block (ADR 0116).
    if author_message.ends_with("SCRIPT:remove_locations")
        || author_message.ends_with("SCRIPT:empty_revision")
    {
        candidates
            .iter_mut()
            .for_each(|candidate| candidate.candidate_text.clear());
    } else if author_message.ends_with("SCRIPT:remove_first_location")
        && let Some(first) = candidates.first_mut()
    {
        first.candidate_text.clear();
    } else if (author_message.ends_with("SCRIPT:remove_last_location")
        || author_message.ends_with("SCRIPT:split_first_remove_last"))
        && let Some(last) = candidates.last_mut()
    {
        last.candidate_text.clear();
    }
    if author_message.ends_with("SCRIPT:split_first_remove_last")
        && let Some(first) = candidates.first_mut()
    {
        first.candidate_text.push_str("\n\nThe river rose.\n");
    }
    if let Some(last) = candidates.last_mut() {
        if author_message.ends_with("SCRIPT:remove_unexplained") {
            last.candidate_text.clear();
            last.explanation.clear();
        } else if author_message.ends_with("SCRIPT:line_feed_last_location") {
            last.candidate_text = "\n".to_owned();
        }
    }
    if author_message.ends_with("SCRIPT:reverse_locations") {
        candidates.reverse();
    } else if author_message.ends_with("SCRIPT:partial_location") {
        candidates = candidates.pop().into_iter().collect();
    } else if author_message.ends_with("SCRIPT:duplicate_location")
        && let [first, second, ..] = candidates.as_mut_slice()
    {
        second.manuscript_block_id = first.manuscript_block_id.clone();
    } else if author_message.ends_with("SCRIPT:empty_locations") {
        candidates.clear();
    }
    candidates
}

/// The declared targets with an open suggestion that a Selection Reference of the request names.
pub(crate) fn referenced_candidates(
    request: &CreateRequest,
) -> impl Iterator<Item = &DeclaredTarget> {
    let named = |target: &DeclaredTarget| {
        (request.selection_references.iter()).any(|admitted| {
            admitted.candidate().is_some()
                && admitted.manuscript_block_ids == [target.block_id.as_str()]
        })
    };
    (request.declared_targets.iter())
        .filter(move |target| target.kind == DeclaredTargetKind::PendingCandidate && named(target))
}

/// The declared targets with no open suggestion. With no reference and no `SCRIPT:propose_block`,
/// the fake keeps each open suggestion, as the Host instructions say.
pub(crate) fn chapter_targets(request: &CreateRequest) -> impl Iterator<Item = &DeclaredTarget> {
    (request.declared_targets.iter())
        .filter(|target| target.kind != DeclaredTargetKind::PendingCandidate)
}

/// The changes of one fake prose change for `request`: the revision of the last referenced
/// candidate with its growth, or else a change of each declared target.
pub(crate) fn produce_fake_changes(
    request: &CreateRequest,
    author_message: &str,
) -> Vec<ProseChangeCandidate> {
    let Some(candidate) = referenced_candidates(request).last() else {
        let targets: Vec<_> = chapter_targets(request)
            .map(DeclaredTarget::location)
            .collect();
        return produce_fake_prose_changes(&targets, author_message);
    };
    let mut changes = produce_fake_candidate_revision(
        &[candidate.location()],
        author_message,
        &candidate.block_text,
    );
    changes.extend(produce_fake_growth(
        &request.declared_targets,
        author_message,
    ));
    changes
}

/// Revise the exact fresh candidate through the fake destination's bounded result contract.
pub(crate) fn produce_fake_candidate_revision(
    targets: &[DeclaredLocation],
    author_message: &str,
    candidate: &str,
) -> Vec<ProseChangeCandidate> {
    let mut changes = produce_fake_prose_changes(targets, author_message);
    for change in &mut changes {
        change.candidate_text = if author_message.contains("calmer") {
            candidate.replace("Guard the narrator voice", "Keep the narrator calm")
        } else {
            format!("{candidate} Keep the voice consistent.")
        };
        if author_message.ends_with("SCRIPT:empty_revision") {
            change.candidate_text.clear();
        }
        change.explanation =
            "Revise the selected candidate under the new author instruction.".to_owned();
    }
    changes
}

/// The other changes of a fake Proposal Growth reply (ADR 0071). `SCRIPT:grow_proposal` changes
/// each joinable block, and `SCRIPT:grow_removal` removes each joinable block (ADR 0116).
/// `SCRIPT:grow_mixed` removes the first joinable block and changes the others.
/// `SCRIPT:grow_gap` leaves out the joinable blocks next to the candidate.
/// `SCRIPT:grow_unjoinable` changes the first Chapter block that is not joinable.
fn produce_fake_growth(
    targets: &[DeclaredTarget],
    author_message: &str,
) -> Vec<ProseChangeCandidate> {
    let joinable = |target: &&DeclaredTarget| match target.kind {
        DeclaredTargetKind::JoinableBlock { distance } => {
            !author_message.ends_with("SCRIPT:grow_gap") || distance.abs() > 1
        }
        DeclaredTargetKind::ChapterBlock | DeclaredTargetKind::PendingCandidate => false,
    };
    let removal = author_message.ends_with("SCRIPT:grow_removal");
    let mixed = author_message.ends_with("SCRIPT:grow_mixed");
    let joined: Vec<&DeclaredTarget> = if author_message.ends_with("SCRIPT:grow_proposal")
        || author_message.ends_with("SCRIPT:grow_gap")
        || removal
        || mixed
    {
        targets.iter().filter(joinable).collect()
    } else if author_message.ends_with("SCRIPT:grow_unjoinable") {
        targets
            .iter()
            .filter(|target| target.kind == DeclaredTargetKind::ChapterBlock)
            .take(/*n*/ 1)
            .collect()
    } else {
        Vec::new()
    };
    joined
        .into_iter()
        .enumerate()
        .map(|(index, target)| ProseChangeCandidate {
            chapter_id: target.chapter_id.clone(),
            manuscript_block_id: target.block_id.clone(),
            base_authoritative_revision_id: target.base_revision_id.clone(),
            candidate_text: if removal || (mixed && index == 0) {
                String::new()
            } else {
                format!("{} Join the scene.", target.block_text)
            },
            explanation: "Join this block to the revised passage.".to_owned(),
        })
        .collect()
}

/// Recognize an explicit candidate revision request in the finite fake profile.
pub(crate) fn is_fake_candidate_revision_request(author_message: &str) -> bool {
    let message = author_message.trim().to_ascii_lowercase();
    let message = message.trim_start_matches("please ");
    [
        "make ", "revise ", "rewrite ", "tighten ", "change ", "shorten ", "expand ",
    ]
    .iter()
    .any(|verb| message.starts_with(verb))
}
