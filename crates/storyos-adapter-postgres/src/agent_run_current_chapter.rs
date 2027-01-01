//! The current head of each Chapter that a `chapter_text` reference of a Run names. When the
//! head moves during the Run, the next RunStep reads the head (ADR 0085).

use storyos_application::{ClaimedAgentRun, CompleteAgentRunError};
use storyos_core::{
    ChapterHeadPlace, CurrentPassageAssemblyRecord, SelectionReference, WritingScope,
};

use crate::agent_run_work::complete_unavailable;

/// Moves each Chapter text reference of the requirement of `retained` to the head of its
/// Chapter, and drops a reference with no covered text in the head. A reference of a removed
/// Chapter stays at its base, so the Context Assembly finds it unavailable as before.
pub(crate) async fn follow(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    retained: &mut CurrentPassageAssemblyRecord,
) -> Result<(), CompleteAgentRunError> {
    let requirement = &mut retained.operation_requirement;
    let writing_scope = requirement.writing_scope.as_ref();
    let Some(references) = requirement.selection_references.as_mut() else {
        return Ok(());
    };
    let mut followed = Vec::with_capacity(references.len());
    for mut admitted in references.drain(..) {
        match place(client, claim, &admitted.reference, writing_scope).await? {
            Some(ChapterHeadPlace::Moved(reference)) => {
                admitted.reference = reference;
                followed.push(admitted);
            }
            Some(ChapterHeadPlace::Dropped) => {}
            None => followed.push(admitted),
        }
    }
    *references = followed;
    Ok(())
}

/// Moves each Chapter text reference of a steering input to the head of its Chapter, as
/// `follow` does for the references of the Run.
pub(crate) async fn follow_added(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    added: &mut Vec<SelectionReference>,
    writing_scope: Option<&WritingScope>,
) -> Result<(), CompleteAgentRunError> {
    let mut followed = Vec::with_capacity(added.len());
    for reference in added.drain(..) {
        match place(client, claim, &reference, writing_scope).await? {
            Some(ChapterHeadPlace::Moved(moved)) => followed.push(moved),
            Some(ChapterHeadPlace::Dropped) => {}
            None => followed.push(reference),
        }
    }
    *added = followed;
    Ok(())
}

/// The place of `reference` in the head of its Chapter. `None` when the reference stays: it is
/// not a Chapter text reference, its Chapter is removed, or a revision has no readable blocks.
async fn place(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    reference: &SelectionReference,
    writing_scope: Option<&WritingScope>,
) -> Result<Option<ChapterHeadPlace>, CompleteAgentRunError> {
    let SelectionReference::ChapterText {
        chapter_id,
        base_authoritative_revision_id,
        ..
    } = reference
    else {
        return Ok(None);
    };
    let scope = &claim.project_scope;
    let Some((head_revision_id, head_body)) =
        crate::create_agent_run::context::current_chapter_payload(client, scope, chapter_id)
            .await
            .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?
    else {
        return Ok(None);
    };
    if head_revision_id == *base_authoritative_revision_id {
        return Ok(None);
    }
    let Some(base) = crate::manuscript_block::stored_revision_blocks(
        client,
        scope,
        chapter_id,
        base_authoritative_revision_id,
    )
    .await
    .map_err(complete_unavailable)?
    else {
        return Ok(None);
    };
    let head = crate::manuscript_block::load_revision_blocks(
        client,
        scope.owner_user_id.as_ref(),
        scope.project_id.as_ref(),
        chapter_id,
        &head_revision_id,
        &head_body,
    )
    .await
    .map_err(complete_unavailable)?;
    if base.is_empty() || head.is_empty() {
        return Ok(None);
    }
    Ok(match writing_scope {
        Some(WritingScope::PermittedPrefix { .. }) => {
            storyos_core::follow_selected_range(reference, &base, &head_revision_id, &head)
        }
        Some(WritingScope::NoLaterText { .. } | WritingScope::WholeBookReview) | None => {
            let (base, head) = (text_pairs(base), text_pairs(head));
            storyos_core::follow_chapter_head(reference, &base, &head_revision_id, &head)
        }
    })
}

/// The `(block id, text)` pairs of `blocks`.
fn text_pairs(blocks: Vec<storyos_core::ManuscriptBlock>) -> Vec<(String, String)> {
    (blocks.into_iter())
        .map(|block| (block.manuscript_block_id, block.text))
        .collect()
}

#[cfg(test)]
#[path = "agent_run_current_chapter_tests.rs"]
mod tests;
