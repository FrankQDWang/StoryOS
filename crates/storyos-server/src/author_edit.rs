use axum::body::to_bytes;
use sha2::{Digest, Sha256};
use storyos_application::{
    AuthorCommandAdmissionIds, AuthorEditSettlement, AuthorEditSettlementEffect,
    ProjectCommandError, author_edit_binding, author_edit_from_wire,
};

use super::command_admission::client_binding;
use super::editor_session::exact_header;
use super::project_command_challenge::{valid_uuid_v7, validate_json_content_type};
use super::*;

pub(super) struct AuthorEditResponseIdentity {
    pub(super) correlation_id: String,
    pub(super) canonical_command_digest: String,
    pub(super) idempotency_key: String,
    pub(super) expected_authoritative_revision_id: String,
}

pub(super) async fn apply_author_edit(
    State(state): State<Arc<ServerState>>,
    Path(project_id): Path<String>,
    request: Request,
) -> Result<Json<contracts::ApplyAuthorEditResponse>, ApiError> {
    let (parts, body_stream) = request.into_parts();
    let headers = parts.headers;
    let scope = authenticate_scope(
        &state,
        &headers,
        &project_id,
        RequestOriginPolicy::StateChanging,
    )?;
    validate_json_content_type(&headers)?;
    let bytes = to_bytes(body_stream, contracts::AUTHOR_EDIT_MAX_WIRE_BODY_BYTES)
        .await
        .map_err(|_| payload_too_large())?;
    let body = serde_json::from_slice::<contracts::ApplyAuthorEditRequest>(&bytes)
        .map_err(|_| invalid_request_shape())?;
    validate_request(&body)?;
    let (_, client_binding) = client_binding(&state, &headers)?;
    if body.client_contract_revision != client_binding.client_contract_revision
        || body.security_policy_revision != client_binding.security_policy_revision
    {
        return Err(authentication_required());
    }
    let idempotency_key = exact_header(&headers, "idempotency-key")?;
    if !valid_uuid_v7(idempotency_key) {
        return Err(invalid_request());
    }
    let canonical_command_bytes = canonical_body_bytes(&body)?;
    let digest_hex = Sha256::digest(&canonical_command_bytes).iter().fold(
        String::with_capacity(64),
        |mut value, byte| {
            use std::fmt::Write as _;
            write!(value, "{byte:02x}").expect("writing to String cannot fail");
            value
        },
    );
    let binding = author_edit_binding(
        &scope,
        &client_binding,
        format!("sha256:storyos.command.applyAuthorEdit.jcs.v1:{digest_hex}"),
        idempotency_key,
    );
    let ids = AuthorCommandAdmissionIds {
        command_id: Uuid::now_v7().to_string(),
        author_command_admission_id: Uuid::now_v7().to_string(),
        receipt_id: Uuid::now_v7().to_string(),
    };
    let command =
        author_edit_from_wire(body, client_binding, binding, canonical_command_bytes, ids)
            .map_err(|_| invalid_request())?;
    // The transaction of the save reads the Storage Activation proof.
    let settlement = project_store(&state)?
        .apply_author_edit(&command)
        .await
        .map_err(author_edit_error)?;
    Ok(Json(author_edit_response(
        &scope,
        AuthorEditResponseIdentity {
            correlation_id: command.correlation_id.clone(),
            canonical_command_digest: command.challenge_binding.canonical_command_digest.clone(),
            idempotency_key: command.challenge_binding.idempotency_key.clone(),
            expected_authoritative_revision_id: command.expected_authoritative_revision_id.clone(),
        },
        settlement,
    )?))
}

pub(super) fn author_edit_response(
    scope: &ApplicationScope,
    identity: AuthorEditResponseIdentity,
    settlement: AuthorEditSettlement,
) -> Result<contracts::ApplyAuthorEditResponse, ApiError> {
    let digest_hex = identity
        .canonical_command_digest
        .strip_prefix("sha256:storyos.command.applyAuthorEdit.jcs.v1:")
        .filter(|value| {
            value.len() == 64
                && value
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        })
        .ok_or_else(resource_unavailable)?
        .to_owned();
    let contract_project_scope = contract_scope(scope);
    let (
        receipt_result,
        prior_heads,
        resulting_heads,
        authoritative_revision_ids,
        authoritative_commit_ids,
        author_action_sequence,
        effect,
    ) = match settlement.effect {
        AuthorEditSettlementEffect::AuthoritativeApplied {
            ids,
            body,
            blocks,
            author_action_sequence,
            project_activity_position,
            ..
        } => (
            contracts::DomainReceiptResult::AuthoritativeApplied,
            vec![identity.expected_authoritative_revision_id.clone()],
            vec![ids.revision_id.clone()],
            vec![ids.revision_id.clone()],
            vec![ids.authoritative_commit_id.clone()],
            Some(author_action_sequence.to_string()),
            contracts::ApplyAuthorEditEffect::AuthoritativeApplied {
                authoritative_revision: contract_chapter_revision(
                    ids.revision_id.clone(),
                    body,
                    blocks,
                ),
                authoritative_commit_id: ids.authoritative_commit_id,
                author_action_sequence: author_action_sequence.to_string(),
                project_activity_position: project_activity_position.to_string(),
            },
        ),
        AuthorEditSettlementEffect::ProposalRevised {
            proposal_revision_id,
            author_action_sequence,
        } => (
            contracts::DomainReceiptResult::ProposalRevised,
            vec![identity.expected_authoritative_revision_id.clone()],
            vec![identity.expected_authoritative_revision_id.clone()],
            Vec::new(),
            Vec::new(),
            Some(author_action_sequence.to_string()),
            contracts::ApplyAuthorEditEffect::ProposalRevised {
                proposal_revision_id: proposal_revision_id.clone(),
                author_action_sequence: author_action_sequence.to_string(),
            },
        ),
        AuthorEditSettlementEffect::NoEffect { reason } => (
            contracts::DomainReceiptResult::NoEffect,
            vec![identity.expected_authoritative_revision_id.clone()],
            vec![identity.expected_authoritative_revision_id.clone()],
            Vec::new(),
            Vec::new(),
            None,
            contracts::ApplyAuthorEditEffect::NoEffect {
                reason: match reason {
                    storyos_core::AuthorEditNoEffect::ContentUnchanged => {
                        contracts::NoEffectReason::ContentUnchanged
                    }
                },
            },
        ),
        AuthorEditSettlementEffect::Conflicted {
            reason,
            current_authoritative_revision_id,
        } => (
            contracts::DomainReceiptResult::Conflicted,
            vec![current_authoritative_revision_id.clone()],
            vec![current_authoritative_revision_id.clone()],
            Vec::new(),
            Vec::new(),
            None,
            contracts::ApplyAuthorEditEffect::Conflicted {
                reason: match reason {
                    storyos_core::AuthorEditConflict::StaleAuthoritativeHead => {
                        contracts::AuthorEditConflictReason::StaleAuthoritativeHead
                    }
                    storyos_core::AuthorEditConflict::ProposalHeadPresent => {
                        contracts::AuthorEditConflictReason::ProposalHeadPresent
                    }
                    storyos_core::AuthorEditConflict::OwnershipChanged => {
                        contracts::AuthorEditConflictReason::OwnershipChanged
                    }
                },
                current_authoritative_revision_id,
            },
        ),
        AuthorEditSettlementEffect::Refused { reason } => (
            contracts::DomainReceiptResult::Refused,
            vec![identity.expected_authoritative_revision_id.clone()],
            vec![identity.expected_authoritative_revision_id.clone()],
            Vec::new(),
            Vec::new(),
            None,
            contracts::ApplyAuthorEditEffect::Refused {
                reason: match reason {
                    storyos_core::AuthorEditRefusal::UnsupportedIntentShape => {
                        contracts::AuthorEditRefusalReason::UnsupportedIntentShape
                    }
                    storyos_core::AuthorEditRefusal::InvalidSelection => {
                        contracts::AuthorEditRefusalReason::InvalidSelection
                    }
                    storyos_core::AuthorEditRefusal::TargetMismatch => {
                        contracts::AuthorEditRefusalReason::TargetMismatch
                    }
                    storyos_core::AuthorEditRefusal::ChapterTooLarge => {
                        contracts::AuthorEditRefusalReason::ChapterTooLarge
                    }
                },
            },
        ),
    };
    Ok(contracts::ApplyAuthorEditResponse {
        schema_id: contracts::APPLY_AUTHOR_EDIT_RESPONSE_SCHEMA_ID.to_owned(),
        correlation_id: identity.correlation_id,
        project_scope: contract_project_scope.clone(),
        command_id: settlement.ids.command_id,
        author_command_admission_id: settlement.ids.author_command_admission_id.clone(),
        receipt: contracts::DomainReceipt {
            receipt_id: settlement.ids.receipt_id.clone(),
            project_scope: contract_project_scope,
            command_kind: contracts::DomainReceiptCommandKind::ApplyAuthorEdit,
            command_digest: contracts::DigestValue {
                algorithm: contracts::DigestAlgorithm::Sha256,
                profile: "storyos.command.applyAuthorEdit.jcs.v1".to_owned(),
                value_hex_lowercase: digest_hex,
            },
            idempotency_key: identity.idempotency_key,
            producer_cause: contracts::DomainReceiptProducerCause::AuthorCommandAdmission,
            author_command_admission_id: settlement.ids.author_command_admission_id.clone(),
            expected_heads: vec![identity.expected_authoritative_revision_id],
            prior_heads,
            resulting_heads,
            authoritative_revision_ids,
            proposal_revision_ids: match &effect {
                contracts::ApplyAuthorEditEffect::ProposalRevised {
                    proposal_revision_id,
                    ..
                } => vec![proposal_revision_id.clone()],
                _ => Vec::new(),
            },
            authoritative_commit_ids,
            author_action_sequence,
            draft_artifact_refs: Vec::new(),
            artifact_lifecycle_event_refs: Vec::new(),
            condition_refs: Vec::new(),
            result: receipt_result,
            created_at: settlement.receipt_created_at,
        },
        effect,
        completed_intent_record_id: settlement.completed_intent_record_id,
        local_intent_sequence: settlement.local_intent_sequence.to_string(),
        editor_session_state: settlement
            .editor_session
            .map(super::editor_session::session_state),
    })
}

fn validate_request(body: &contracts::ApplyAuthorEditRequest) -> Result<(), ApiError> {
    let normalized_primitive_count = body
        .author_edit_units
        .iter()
        .try_fold(0_usize, |count, unit| {
            count.checked_add(unit.normalized_primitives.len())
        })
        .ok_or_else(command_target_refused)?;
    if body.command_schema != contracts::APPLY_AUTHOR_EDIT_REQUEST_SCHEMA_ID
        || !matches!(
            body.observed_ownership_partition.as_str(),
            "authoritative" | "mixed"
        )
        || body.editor_contract_revision != contracts::EDITOR_CONTRACT_REVISION
        || (body.observed_ownership_partition == "authoritative")
            != body.expected_proposal_head_revision_ids.is_empty()
        || body.author_edit_units.is_empty()
        || body.author_edit_units.len() > contracts::AUTHOR_EDIT_MAX_UNITS
        || normalized_primitive_count > contracts::AUTHOR_EDIT_MAX_NORMALIZED_PRIMITIVES
    {
        return Err(command_target_refused());
    }
    for value in [
        &body.correlation_id,
        &body.editor_session_id,
        &body.chapter_id,
        &body.expected_authoritative_revision_id,
        &body.undo_group_id,
        &body.completed_intent_record_id,
    ]
    .into_iter()
    .chain(&body.expected_proposal_head_revision_ids)
    {
        valid_uuid(value)?;
    }
    if body.target_refs != [format!("manuscript:{}", body.chapter_id)] {
        return Err(command_target_refused());
    }
    if let Some(target) = &body.proposal_target {
        for value in [
            &target.proposal_id,
            &target.operation_id,
            &target.revision_id,
            &target.manuscript_block_id,
        ] {
            valid_uuid(value)?;
        }
        if body.observed_ownership_partition != "mixed"
            || !body
                .expected_proposal_head_revision_ids
                .contains(&target.revision_id)
            || body.author_edit_units.iter().any(|unit| {
                !matches!(
                    unit.normalized_primitives.as_slice(),
                    [contracts::AuthorEditPrimitive::ReplaceSelection { .. }]
                )
            })
        {
            return Err(command_target_refused());
        }
    }
    Ok(())
}

fn canonical_body_bytes(body: &contracts::ApplyAuthorEditRequest) -> Result<Vec<u8>, ApiError> {
    let canonical =
        canonical_json(serde_json::to_value(body).map_err(|_| invalid_request_shape())?)?;
    serde_json::to_vec(&canonical).map_err(|_| invalid_request_shape())
}

fn canonical_json(value: serde_json::Value) -> Result<serde_json::Value, ApiError> {
    Ok(match value {
        serde_json::Value::Array(values) => serde_json::Value::Array(
            values
                .into_iter()
                .map(canonical_json)
                .collect::<Result<_, _>>()?,
        ),
        serde_json::Value::Object(values) => serde_json::Value::Object(
            values
                .into_iter()
                .map(|(key, value)| Ok((key, canonical_json(value)?)))
                .collect::<Result<_, ApiError>>()?,
        ),
        // PostgreSQL cannot keep U+0000 in the `jsonb` command bytes.
        serde_json::Value::String(text) if text.contains('\0') => return Err(invalid_request()),
        scalar => scalar,
    })
}

pub(super) fn author_edit_error(error: ProjectCommandError) -> ApiError {
    let source: Box<dyn std::error::Error + Send + Sync> = match error {
        ProjectCommandError::BindingConflict => {
            return problem(
                StatusCode::CONFLICT,
                "idempotency_binding_conflict",
                "The Author Edit binding conflicts.",
            );
        }
        // The idempotency key is closed. The code is the one of an expired Command Challenge.
        ProjectCommandError::InvalidChallenge => {
            return problem(
                StatusCode::UNPROCESSABLE_ENTITY,
                "challenge_invalid",
                "The Author Edit cannot apply, because its idempotency key is closed.",
            );
        }
        ProjectCommandError::MissingProject => return resource_unavailable(),
        ProjectCommandError::HistoricalAcknowledgementUnavailable => Box::new(error),
        ProjectCommandError::Unavailable(source) => source,
    };
    if let Some(proof) = source.downcast_ref::<StorageActivationProofError>() {
        return storage_activation_problem(proof);
    }
    record_unavailable(&*source);
    problem(
        StatusCode::SERVICE_UNAVAILABLE,
        "author_edit_store_unavailable",
        "The Author Edit store is unavailable.",
    )
}

#[cfg(test)]
#[path = "author_edit_tests.rs"]
mod tests;
