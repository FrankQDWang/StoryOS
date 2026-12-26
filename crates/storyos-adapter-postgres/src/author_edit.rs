use storyos_application::{
    ApplyAuthorEditCommand, AuthorEditSettlement, AuthorEditSettlementEffect,
    ProjectCommandEnvelope, ProjectCommandError,
};
use storyos_core::{
    ApplyAuthorEdit, ApplyAuthorEditOutcome, ApplyVersionedAuthorEdit, AuthorEditApplied,
    AuthorEditPrimitive, COORDINATE_VERSION, MANUSCRIPT_SCHEMA_VERSION, ManuscriptPayload,
    StoredChapter, TransitionOutcome, VersionedTargetOwnership,
    apply_author_edit as apply_core_author_edit, apply_stored_author_edit, chapter_display_body,
    stored_chapter,
};

use super::*;

use crate::command_sequence::{
    SettledCommand, replay_receipt, settle_in_one_transaction, unavailable,
};

mod compensation;
mod profile;
mod reads;
mod replay;
mod sequence;
mod takes_back;
pub(crate) use compensation::{
    ObservedProseFrontier, ProseCompensation, compensate_revision, decode_revision_compensation,
    load_revision_evidence,
};
pub(crate) use profile::AuthorEditProfileApplied;
pub(crate) use sequence::AuthorEdit;

#[derive(Debug)]
pub(crate) struct ClassifiedAuthorEdit {
    pub result: ApplyAuthorEditOutcome,
    pub successor: Option<StoredChapter>,
    pub proposal_context: Option<super::author_edit_proposal::ProposalEditContext>,
    /// The candidate after an edit of a candidate that applies or changes nothing.
    pub candidate_text: Option<String>,
}

impl PostgresProjectReader {
    /// Settles one Author Edit in one transaction (ADR 0163).
    pub async fn apply_author_edit(
        &self,
        command: &ApplyAuthorEditCommand,
    ) -> Result<AuthorEditSettlement, ProjectCommandError> {
        let envelope = author_edit_envelope(command);
        settle_in_one_transaction(self, &envelope, &AuthorEdit::new(command))
            .await
            .and_then(author_edit_settlement)
    }

    /// Replays the Receipt `receipt_id` of one settled Author Edit.
    pub(crate) async fn replay_author_edit(
        &self,
        command: &ApplyAuthorEditCommand,
        receipt_id: &str,
    ) -> Result<AuthorEditSettlement, ProjectCommandError> {
        let envelope = author_edit_envelope(command);
        replay_receipt(self, &envelope, &AuthorEdit::new(command), receipt_id)
            .await
            .and_then(author_edit_settlement)
    }
}

/// The command envelope of one Author Edit.
pub(crate) fn author_edit_envelope(command: &ApplyAuthorEditCommand) -> ProjectCommandEnvelope {
    ProjectCommandEnvelope {
        project_scope: command.project_scope.clone(),
        client_binding: command.client_binding.clone(),
        challenge_binding: command.challenge_binding.clone(),
        // The command has no Command Challenge (ADR 0163).
        nonce_digest: String::new(),
        canonical_command_bytes: command.canonical_command_bytes.clone(),
        correlation_id: command.correlation_id.clone(),
        ids: command.ids.clone(),
    }
}

/// The application settlement of one settled or replayed Author Edit.
fn author_edit_settlement(
    settled: SettledCommand<AuthorEdit<'_>>,
) -> Result<AuthorEditSettlement, ProjectCommandError> {
    let missing = || unavailable("the Author Edit acknowledgement is incomplete");
    let zero = settled.zero_authority_effect;
    let mut editor_session = None;
    let (effect, record) = match settled.outcome {
        TransitionOutcome::Applied(AuthorEditProfileApplied::Revision(applied)) => (
            {
                editor_session = applied.session.map(|session| *session);
                AuthorEditSettlementEffect::AuthoritativeApplied {
                    ids: applied.ids,
                    body: applied.body,
                    blocks: applied.blocks,
                    author_action_sequence: applied.author_action_sequence,
                    project_activity_position: applied.project_activity_position,
                }
            },
            applied.effect.record,
        ),
        TransitionOutcome::Applied(AuthorEditProfileApplied::Proposal(applied)) => (
            AuthorEditSettlementEffect::ProposalRevised {
                proposal_revision_id: applied.effect.proposal_revision_id.ok_or_else(missing)?,
                author_action_sequence: applied.author_action_sequence,
            },
            applied.effect.record,
        ),
        TransitionOutcome::NoEffect(reason) => (
            AuthorEditSettlementEffect::NoEffect { reason },
            zero.ok_or_else(missing)?.record,
        ),
        TransitionOutcome::Conflicted(reason) => {
            let zero = zero.ok_or_else(missing)?;
            (
                AuthorEditSettlementEffect::Conflicted {
                    reason,
                    current_authoritative_revision_id: zero.current_authoritative_revision_id,
                },
                zero.record,
            )
        }
        TransitionOutcome::Refused(reason) => (
            AuthorEditSettlementEffect::Refused { reason },
            zero.ok_or_else(missing)?.record,
        ),
    };
    Ok(AuthorEditSettlement {
        ids: settled.ids,
        effect,
        receipt_created_at: settled.receipt_created_at,
        completed_intent_record_id: record.completed_intent_record_id,
        local_intent_sequence: record.local_intent_sequence,
        editor_session,
    })
}

pub(super) fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest as _, Sha256};
    Sha256::digest(bytes)
        .iter()
        .fold(String::with_capacity(64), |mut encoded, byte| {
            use std::fmt::Write as _;
            write!(encoded, "{byte:02x}").expect("writing to String cannot fail");
            encoded
        })
}

pub(super) fn uses_versioned_payload(command: &ApplyAuthorEditCommand) -> bool {
    command.author_edit_units.iter().any(|unit| {
        unit.normalized_primitives.iter().any(|primitive| {
            matches!(
                primitive,
                AuthorEditPrimitive::ReplaceBlockSelection { .. }
                    | AuthorEditPrimitive::SplitBlock { .. }
                    | AuthorEditPrimitive::JoinBlocks { .. }
                    | AuthorEditPrimitive::MoveBlock { .. }
                    | AuthorEditPrimitive::RetypeBlock { .. }
                    | AuthorEditPrimitive::SetFirstLine { .. }
            )
        })
    })
}

async fn classify_author_edit(
    client: &crate::statement_cache::Client,
    command: &ApplyAuthorEditCommand,
    current_revision_id: &str,
    current_body: String,
    loaded: super::author_edit_proposal::LoadedProposalHeads,
    expected_member_ids: Option<Vec<String>>,
) -> Result<ClassifiedAuthorEdit, ProjectCommandError> {
    let uses_versioned_payload = uses_versioned_payload(command);
    let current_ownership = loaded.ownership.clone();
    if !uses_versioned_payload
        && loaded.context.is_none()
        && !current_ownership.proposal_head_revision_ids.is_empty()
    {
        let result = if command.expected_proposal_head_revision_ids
            != current_ownership.proposal_head_revision_ids
        {
            TransitionOutcome::Conflicted(storyos_core::AuthorEditConflict::ProposalHeadPresent)
        } else {
            TransitionOutcome::Refused(storyos_core::AuthorEditRefusal::TargetMismatch)
        };
        return Ok(ClassifiedAuthorEdit {
            result,
            successor: None,
            proposal_context: None,
            candidate_text: None,
        });
    }
    if !uses_versioned_payload {
        let edit = ApplyAuthorEdit {
            chapter_id: command.chapter_id.clone(),
            current_authoritative_revision_id: current_revision_id.to_owned(),
            current_body: loaded.candidate_body.unwrap_or(current_body),
            expected_authoritative_revision_id: command.expected_authoritative_revision_id.clone(),
            expected_proposal_head_revision_ids: command
                .expected_proposal_head_revision_ids
                .clone(),
            current_ownership,
            target_refs: command.target_refs.clone(),
            observed_ownership_partition: command.observed_ownership_partition.clone(),
            author_edit_units: command.author_edit_units.clone(),
        };
        let result = apply_core_author_edit(&edit);
        let candidate_text = match &result {
            TransitionOutcome::Applied(AuthorEditApplied::ProposalRevised { candidate_text }) => {
                Some(candidate_text.clone())
            }
            TransitionOutcome::NoEffect(_) => Some(edit.current_body),
            _ => None,
        };
        return Ok(ClassifiedAuthorEdit {
            result,
            successor: None,
            proposal_context: loaded.context,
            candidate_text,
        });
    }
    let expected_blocks = expected_member_ids
        .filter(|_| current_revision_id == command.expected_authoritative_revision_id)
        .map(|ids| crate::manuscript_block::blocks_from_stored_payload(&current_body, &ids))
        .filter(|blocks| !blocks.is_empty());
    // Another head, or an earlier Revision with no Blocks, has its own read.
    let blocks = match expected_blocks {
        Some(blocks) => blocks,
        None => crate::manuscript_block::load_or_upgrade_blocks(
            client,
            command.project_scope.owner_user_id.as_ref(),
            command.project_scope.project_id.as_ref(),
            &command.chapter_id,
            current_revision_id,
            &current_body,
        )
        .await
        .map_err(unavailable)?,
    };
    let edit = ApplyVersionedAuthorEdit {
        chapter_id: command.chapter_id.clone(),
        current_authoritative_revision_id: current_revision_id.to_owned(),
        current_payload: ManuscriptPayload {
            schema_version: MANUSCRIPT_SCHEMA_VERSION,
            coordinate_version: COORDINATE_VERSION,
            blocks,
        },
        expected_authoritative_revision_id: command.expected_authoritative_revision_id.clone(),
        expected_proposal_head_revision_ids: command.expected_proposal_head_revision_ids.clone(),
        current_ownership,
        current_target_ownership: VersionedTargetOwnership::Chapter,
        target_refs: command.target_refs.clone(),
        observed_ownership_partition: command.observed_ownership_partition.clone(),
        author_edit_units: command.author_edit_units.clone(),
    };
    Ok(match apply_stored_author_edit(&edit) {
        TransitionOutcome::Applied(stored) => ClassifiedAuthorEdit {
            result: TransitionOutcome::Applied(AuthorEditApplied::AuthoritativeApplied {
                body: chapter_display_body(&stored.blocks),
            }),
            successor: Some(stored),
            proposal_context: None,
            candidate_text: None,
        },
        TransitionOutcome::Conflicted(reason) => ClassifiedAuthorEdit {
            result: TransitionOutcome::Conflicted(reason),
            successor: None,
            proposal_context: None,
            candidate_text: None,
        },
        TransitionOutcome::NoEffect(reason) => ClassifiedAuthorEdit {
            result: TransitionOutcome::NoEffect(reason),
            successor: stored_chapter(edit.current_payload.blocks),
            proposal_context: None,
            candidate_text: None,
        },
        TransitionOutcome::Refused(reason) => ClassifiedAuthorEdit {
            result: TransitionOutcome::Refused(reason),
            successor: None,
            proposal_context: None,
            candidate_text: None,
        },
    })
}

#[cfg(test)]
#[path = "author_edit_tests.rs"]
pub(crate) mod tests;

#[cfg(test)]
#[path = "author_edit_counter_tests.rs"]
mod counter_tests;
