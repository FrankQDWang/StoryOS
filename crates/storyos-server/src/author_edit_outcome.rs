use storyos_application::ApplyAuthorEditOutcome as ApplicationOutcome;

use super::author_edit::{AuthorEditResponseIdentity, author_edit_error, author_edit_response};
use super::command_key_close::{KeyToClose, key_to_close};
use super::*;

/// Closes the idempotency key of one Author Edit, and gives its outcome after the close (ADR 0159).
pub(super) async fn close_author_edit_key(
    State(state): State<Arc<ServerState>>,
    Path((project_id, idempotency_key)): Path<(String, String)>,
    request: Request,
) -> Result<Json<contracts::CloseAuthorEditKeyResponse>, ApiError> {
    let KeyToClose {
        scope,
        client,
        digest,
    } = key_to_close(
        &state,
        &project_id,
        &idempotency_key,
        request,
        contracts::CommandKind::ApplyAuthorEdit,
        |body: contracts::CloseAuthorEditKeyRequest| body.canonical_command_digest,
    )
    .await?;
    let outcome = project_reader(&state)
        .await?
        .close_author_edit_key(&scope, &client, &idempotency_key, digest)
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
        ApplicationOutcome::Closed => contracts::ApplyAuthorEditOutcome::Rejected {
            reason: contracts::ApplyAuthorEditRejectionReason::KeyClosed,
        },
    })
}
