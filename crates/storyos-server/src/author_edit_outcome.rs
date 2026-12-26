use axum::body::to_bytes;
use axum::http::HeaderValue;
use storyos_application::ApplyAuthorEditOutcome as ApplicationOutcome;

use super::author_edit::{AuthorEditResponseIdentity, author_edit_error, author_edit_response};
use super::command_admission::client_binding;
use super::project_command_challenge::{
    canonical_digest, valid_command_digest, valid_uuid_v7, validate_json_content_type,
};
use super::*;

pub(super) async fn get_apply_author_edit_outcome(
    State(state): State<Arc<ServerState>>,
    Path((project_id, idempotency_key)): Path<(String, String)>,
    headers: HeaderMap,
) -> Result<
    (
        HeaderMap,
        Json<contracts::GetApplyAuthorEditOutcomeResponse>,
    ),
    ApiError,
> {
    match resolve_outcome_response(&state, &headers, &project_id, &idempotency_key).await {
        Ok(response) => {
            let mut response_headers = HeaderMap::new();
            response_headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            Ok((response_headers, Json(response)))
        }
        Err(error) => Err(error.with_no_store()),
    }
}

pub(super) async fn apply_author_edit_outcome_method_not_allowed() -> ApiError {
    problem(
        StatusCode::METHOD_NOT_ALLOWED,
        "method_not_allowed",
        "The request method is not allowed.",
    )
    .with_no_store()
}

async fn resolve_outcome_response(
    state: &ServerState,
    headers: &HeaderMap,
    project_id: &str,
    idempotency_key: &str,
) -> Result<contracts::GetApplyAuthorEditOutcomeResponse, ApiError> {
    let scope = authenticate_scope(
        state,
        headers,
        project_id,
        RequestOriginPolicy::SensitiveSafeReadWithRefererFallback,
    )?;
    if !valid_uuid_v7(idempotency_key) {
        return Err(invalid_request());
    }
    let (_, client_binding) = client_binding(state, headers)?;
    let outcome = project_reader(state)
        .await?
        .author_edit_outcome(&scope, &client_binding, idempotency_key)
        .await
        .map_err(author_edit_error)?
        .ok_or_else(resource_unavailable)?;
    Ok(contracts::GetApplyAuthorEditOutcomeResponse {
        schema_id: contracts::GET_APPLY_AUTHOR_EDIT_OUTCOME_RESPONSE_SCHEMA_ID.to_owned(),
        correlation_id: Uuid::now_v7().to_string(),
        project_scope: contract_scope(&scope),
        outcome: contract_outcome(&scope, outcome)?,
    })
}

/// Closes the idempotency key of one Author Edit, and gives its outcome after the close (ADR 0163).
pub(super) async fn close_author_edit_key(
    State(state): State<Arc<ServerState>>,
    Path((project_id, idempotency_key)): Path<(String, String)>,
    request: Request,
) -> Result<Json<contracts::CloseAuthorEditKeyResponse>, ApiError> {
    let (parts, body) = request.into_parts();
    let headers = parts.headers;
    let scope = authenticate_scope(
        &state,
        &headers,
        &project_id,
        RequestOriginPolicy::StateChanging,
    )?;
    validate_json_content_type(&headers)?;
    let bytes = to_bytes(body, 1024 * 1024)
        .await
        .map_err(|_| payload_too_large())?;
    let digest = serde_json::from_slice::<contracts::CloseAuthorEditKeyRequest>(&bytes)
        .map_err(|_| invalid_request_shape())?
        .canonical_command_digest;
    let command_kind = contracts::CommandKind::ApplyAuthorEdit.as_str();
    if !valid_uuid_v7(&idempotency_key) || !valid_command_digest(&digest, command_kind) {
        return Err(invalid_request());
    }
    let (_, client_binding) = client_binding(&state, &headers)?;
    let digest = canonical_digest(&digest);
    let outcome = project_reader(&state)
        .await?
        .close_author_edit_key(&scope, &client_binding, &idempotency_key, digest)
        .await
        .map_err(author_edit_error)?;
    Ok(Json(contracts::CloseAuthorEditKeyResponse {
        schema_id: contracts::CLOSE_AUTHOR_EDIT_KEY_RESPONSE_SCHEMA_ID.to_owned(),
        correlation_id: Uuid::now_v7().to_string(),
        project_scope: contract_scope(&scope),
        outcome: contract_outcome(&scope, outcome)?,
    }))
}

fn contract_outcome(
    scope: &ApplicationScope,
    outcome: ApplicationOutcome,
) -> Result<contracts::ApplyAuthorEditOutcome, ApiError> {
    Ok(match outcome {
        ApplicationOutcome::Committed(committed) => contracts::ApplyAuthorEditOutcome::Committed {
            response: Box::new(
                author_edit_response(
                    scope,
                    AuthorEditResponseIdentity {
                        correlation_id: committed.correlation_id,
                        canonical_command_digest: committed.canonical_command_digest,
                        idempotency_key: committed.idempotency_key,
                        expected_authoritative_revision_id: committed
                            .expected_authoritative_revision_id,
                    },
                    committed.settlement,
                )?
                .into(),
            ),
        },
        // The public contract names a closed key as it named the end of an unused Command Challenge.
        ApplicationOutcome::Closed => contracts::ApplyAuthorEditOutcome::Rejected {
            reason: contracts::ApplyAuthorEditRejectionReason::ChallengeExpiredUnconsumed,
        },
    })
}
