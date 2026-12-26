use storyos_application::{EditorSessionId, WithdrawProposalInput, WithdrawalNote};
use storyos_core::TransitionOutcome;

use super::command_admission::{
    BodyValidation, ProjectCommandRoute, TargetValidation, admit, controlled_project,
};
use super::contract_reason::contract_reason;
use super::*;

const WITHDRAW_PROPOSAL: ProjectCommandRoute = ProjectCommandRoute {
    display_name: "Withdrawal",
    command_kind: contracts::CommandKind::WithdrawProposal,
    method: contracts::WITHDRAW_PROPOSAL_METHOD,
    path: contracts::WITHDRAW_PROPOSAL_PATH,
    schema_id: contracts::WITHDRAW_PROPOSAL_REQUEST_SCHEMA_ID,
    digest_profile: contracts::WITHDRAW_PROPOSAL_DIGEST_PROFILE,
    body_validation: BodyValidation::AfterRevisionCheck,
    target_validation: TargetValidation::AfterContentType,
};

pub(super) async fn withdraw_proposal(
    State(state): State<Arc<ServerState>>,
    Path((project_id, proposal_id)): Path<(String, String)>,
    request: Request,
) -> Result<Json<contracts::WithdrawProposalResponse>, ApiError> {
    let admitted = admit(
        &state,
        &project_id,
        &[&proposal_id],
        request,
        &WITHDRAW_PROPOSAL,
        |body: &contracts::WithdrawProposalRequest| {
            let contracts::WithdrawProposalInput::Author {
                proposal_revision_id,
                expected_closure,
                expected_target_revisions,
                withdrawal_reason: contracts::AuthorWithdrawalReason::AuthorWithdrew { note },
                editor_session_id,
                ..
            } = &body.withdraw_proposal_input;
            let withdrawal_note = match note {
                contracts::BoundedAuthorNote::Omitted => WithdrawalNote::Omitted,
                contracts::BoundedAuthorNote::Present { text } if text.is_empty() => {
                    return Err(invalid_request());
                }
                contracts::BoundedAuthorNote::Present { text } => {
                    WithdrawalNote::Present { text: text.clone() }
                }
            };
            let [expected_authoritative_revision_id] = expected_target_revisions.as_slice() else {
                return Err(invalid_request());
            };
            if expected_closure != "open" {
                return Err(invalid_request());
            }
            valid_uuid(editor_session_id)?;
            valid_uuid(proposal_revision_id)?;
            valid_uuid(expected_authoritative_revision_id)?;
            Ok(WithdrawProposalInput {
                editor_session_id: EditorSessionId::new(editor_session_id.clone()),
                proposal_id: proposal_id.clone(),
                proposal_revision_id: proposal_revision_id.clone(),
                expected_authoritative_revision_id: expected_authoritative_revision_id.clone(),
                withdrawal_note,
            })
        },
    )
    .await?;
    let settlement = admitted
        .store
        .withdraw_proposal(&admitted.envelope, &admitted.input)
        .await
        .map_err(|error| WITHDRAW_PROPOSAL.problem(error))?;
    admitted.hold_first_acknowledgement().await;
    let input = &admitted.input;
    let (result, effect) = match settlement.outcome {
        TransitionOutcome::Applied(applied) => (
            contracts::WithdrawalReceiptResult::Resolved,
            contracts::WithdrawProposalEffect::Resolved {
                author_action_sequence: applied.author_action_sequence.to_string(),
                undo_disposition: contracts::AuthorUndoDisposition::Forward,
                preserved_generation: applied.effect.preserved_generation,
                preserved_validation: applied.effect.preserved_validation,
                prior_closure: "open".to_owned(),
                resulting_closure: "withdrawn".to_owned(),
                withdrawal_reason: contracts::AuthorWithdrawalReason::AuthorWithdrew {
                    note: match &input.withdrawal_note {
                        WithdrawalNote::Omitted => contracts::BoundedAuthorNote::Omitted,
                        WithdrawalNote::Present { text } => {
                            contracts::BoundedAuthorNote::Present { text: text.clone() }
                        }
                    },
                },
                closure_event_refs: vec![applied.effect.withdrawal_event_id],
            },
        ),
        TransitionOutcome::NoEffect(reason) => (
            contracts::WithdrawalReceiptResult::NoEffect,
            contracts::WithdrawProposalEffect::NoEffect {
                reason: contract_reason(&reason)?,
            },
        ),
        TransitionOutcome::Conflicted(reason) => (
            contracts::WithdrawalReceiptResult::Conflicted,
            contracts::WithdrawProposalEffect::Conflicted {
                reason: contract_reason(&reason)?,
            },
        ),
        TransitionOutcome::Refused(reason) => (
            contracts::WithdrawalReceiptResult::Refused,
            contracts::WithdrawProposalEffect::Refused {
                reason: contract_reason(&reason)?,
            },
        ),
    };
    let envelope = &admitted.envelope;
    let project_scope = contract_scope(&envelope.project_scope);
    let head = vec![input.expected_authoritative_revision_id.clone()];
    Ok(Json(contracts::WithdrawProposalResponse {
        schema_id: contracts::WITHDRAW_PROPOSAL_RESPONSE_SCHEMA_ID.to_owned(),
        correlation_id: envelope.correlation_id.clone(),
        project_scope: project_scope.clone(),
        command_id: settlement.ids.command_id,
        author_command_admission_id: settlement.ids.author_command_admission_id.clone(),
        receipt: contracts::WithdrawalReceipt {
            receipt_id: settlement.ids.receipt_id,
            project_scope,
            command_digest: contracts::DigestValue {
                algorithm: contracts::DigestAlgorithm::Sha256,
                profile: contracts::WITHDRAW_PROPOSAL_DIGEST_PROFILE.to_owned(),
                value_hex_lowercase: admitted.digest_hex.clone(),
            },
            idempotency_key: envelope.challenge_binding.idempotency_key.clone(),
            author_command_admission_id: settlement.ids.author_command_admission_id,
            proposal_id: input.proposal_id.clone(),
            proposal_revision_id: input.proposal_revision_id.clone(),
            expected_target_revisions: head.clone(),
            prior_authoritative_revision_ids: head.clone(),
            resulting_authoritative_revision_ids: head,
            authoritative_commit_ids: Vec::new(),
            result,
            created_at: settlement.receipt_created_at,
        },
        project: controlled_project(settlement.response),
        effect,
    }))
}
