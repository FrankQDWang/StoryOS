use std::num::ParseIntError;

use storyos_contracts as wire;

use crate::{
    ApplyAuthorEditCommand, AuthorCommandAdmissionIds, AuthorEditProposalTarget,
    ChallengeRateClass, EditorClientBinding, EditorSessionId, ProjectCommandChallengeBinding,
    ProjectScope,
};

/// The binding of the Author Edit with this digest and this idempotency key.
pub fn author_edit_binding(
    scope: &ProjectScope,
    client: &EditorClientBinding,
    canonical_command_digest: String,
    idempotency_key: &str,
) -> ProjectCommandChallengeBinding {
    ProjectCommandChallengeBinding {
        project_scope: scope.clone(),
        client_session_binding_digest: client.binding_ref.clone(),
        client_session_generation: client.session_generation,
        client_contract_revision: client.client_contract_revision.clone(),
        security_policy_revision: client.security_policy_revision.clone(),
        limit_profile_revision: wire::LIMIT_PROFILE_REVISION.to_owned(),
        challenge_rate_policy_revision: ChallengeRateClass::AuthorEdit.policy_revision().to_owned(),
        method: wire::APPLY_AUTHOR_EDIT_METHOD.to_owned(),
        route_template: wire::APPLY_AUTHOR_EDIT_PATH.to_owned(),
        command_schema: wire::APPLY_AUTHOR_EDIT_REQUEST_SCHEMA_ID.to_owned(),
        command_kind: wire::CommandKind::ApplyAuthorEdit.as_str().to_owned(),
        canonical_command_digest,
        idempotency_key: idempotency_key.to_owned(),
    }
}

/// The Author Edit of a request body, or of the body that its Admission keeps. An error is a sequence
/// that is not a decimal number.
pub fn author_edit_from_wire(
    body: wire::ApplyAuthorEditRequest,
    client_binding: EditorClientBinding,
    challenge_binding: ProjectCommandChallengeBinding,
    canonical_command_bytes: Vec<u8>,
    ids: AuthorCommandAdmissionIds,
) -> Result<ApplyAuthorEditCommand, ParseIntError> {
    Ok(ApplyAuthorEditCommand {
        project_scope: challenge_binding.project_scope.clone(),
        client_binding,
        challenge_binding,
        canonical_command_bytes,
        ids,
        author_edit_units: units_from_wire(&body.author_edit_units),
        compensated_source_sequence: body
            .compensated_source_sequence
            .as_deref()
            .map(str::parse)
            .transpose()?,
        local_intent_sequence: body.local_intent_sequence.parse()?,
        correlation_id: body.correlation_id,
        editor_session_id: EditorSessionId::new(body.editor_session_id),
        chapter_id: body.chapter_id,
        expected_authoritative_revision_id: body.expected_authoritative_revision_id,
        expected_proposal_head_revision_ids: body.expected_proposal_head_revision_ids,
        proposal_target: body.proposal_target.map(|target| AuthorEditProposalTarget {
            proposal_id: target.proposal_id,
            operation_id: target.operation_id,
            revision_id: target.revision_id,
            manuscript_block_id: target.manuscript_block_id,
        }),
        target_refs: body.target_refs,
        observed_ownership_partition: body.observed_ownership_partition,
        editor_contract_revision: body.editor_contract_revision,
        undo_group_id: body.undo_group_id,
        completed_intent_record_id: body.completed_intent_record_id,
    })
}

/// Map the exact public unit list to the Core domain input.
fn units_from_wire(units: &[wire::AuthorEditUnit]) -> Vec<storyos_core::AuthorEditUnit> {
    units
        .iter()
        .map(|unit| storyos_core::AuthorEditUnit {
            normalized_primitives: unit
                .normalized_primitives
                .iter()
                .map(|primitive| match primitive {
                    wire::AuthorEditPrimitive::ReplaceSelection { from, to, text } => {
                        storyos_core::AuthorEditPrimitive::ReplaceSelection {
                            from: *from,
                            to: *to,
                            text: text.clone(),
                        }
                    }
                    wire::AuthorEditPrimitive::ReplaceBlockSelection {
                        manuscript_block_id,
                        from,
                        to,
                        text,
                    } => storyos_core::AuthorEditPrimitive::ReplaceBlockSelection {
                        manuscript_block_id: manuscript_block_id.clone(),
                        from: *from,
                        to: *to,
                        text: text.clone(),
                    },
                    wire::AuthorEditPrimitive::SplitBlock {
                        manuscript_block_id,
                        offset,
                        new_manuscript_block_id,
                    } => storyos_core::AuthorEditPrimitive::SplitBlock {
                        manuscript_block_id: manuscript_block_id.clone(),
                        offset: *offset,
                        new_manuscript_block_id: new_manuscript_block_id.clone(),
                    },
                    wire::AuthorEditPrimitive::JoinBlocks {
                        left_manuscript_block_id,
                        right_manuscript_block_id,
                    } => storyos_core::AuthorEditPrimitive::JoinBlocks {
                        left_manuscript_block_id: left_manuscript_block_id.clone(),
                        right_manuscript_block_id: right_manuscript_block_id.clone(),
                    },
                    wire::AuthorEditPrimitive::MoveBlock {
                        manuscript_block_id,
                        to_index,
                    } => storyos_core::AuthorEditPrimitive::MoveBlock {
                        manuscript_block_id: manuscript_block_id.clone(),
                        to_index: *to_index,
                    },
                    wire::AuthorEditPrimitive::RetypeBlock {
                        manuscript_block_id,
                        block_kind,
                    } => storyos_core::AuthorEditPrimitive::RetypeBlock {
                        manuscript_block_id: manuscript_block_id.clone(),
                        block_kind: match block_kind {
                            wire::ManuscriptBlockKind::Paragraph => {
                                storyos_core::ManuscriptBlockKind::Paragraph
                            }
                            wire::ManuscriptBlockKind::Heading => {
                                storyos_core::ManuscriptBlockKind::Heading
                            }
                        },
                    },
                    wire::AuthorEditPrimitive::SetFirstLine {
                        manuscript_block_id,
                        first_line,
                    } => storyos_core::AuthorEditPrimitive::SetFirstLine {
                        manuscript_block_id: manuscript_block_id.clone(),
                        first_line: first_line.map(first_line_from_wire),
                    },
                })
                .collect(),
            selection_snapshot: storyos_core::SelectionSnapshot {
                coordinate_profile: unit.selection_snapshot.coordinate_profile.clone(),
                from: unit.selection_snapshot.from,
                to: unit.selection_snapshot.to,
            },
        })
        .collect()
}

/// The Core first line of a public one (ADR 0126).
pub fn first_line_from_wire(first_line: wire::FirstLine) -> storyos_core::FirstLine {
    match first_line {
        wire::FirstLine::Indented => storyos_core::FirstLine::Indented,
        wire::FirstLine::Flush => storyos_core::FirstLine::Flush,
    }
}

/// The public first line of a Core one (ADR 0126).
pub fn first_line_to_wire(first_line: storyos_core::FirstLine) -> wire::FirstLine {
    match first_line {
        storyos_core::FirstLine::Indented => wire::FirstLine::Indented,
        storyos_core::FirstLine::Flush => wire::FirstLine::Flush,
    }
}
