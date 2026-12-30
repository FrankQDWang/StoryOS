//! The close of the idempotency key of one message (ADR 0159).

use storyos_application::CreateAgentRunOutcome;

use super::command_key_close::{KeyToClose, key_to_close};
use super::create_agent_run::CREATE_AGENT_RUN;
use super::*;

/// Closes the idempotency key of one message, and gives its outcome after the close.
pub(super) async fn close_agent_run_key(
    State(state): State<Arc<ServerState>>,
    Path((project_id, idempotency_key)): Path<(String, String)>,
    request: Request,
) -> Result<Json<contracts::CloseAgentRunKeyResponse>, ApiError> {
    let KeyToClose {
        scope,
        client,
        digest,
    } = key_to_close(
        &state,
        &project_id,
        &idempotency_key,
        request,
        CREATE_AGENT_RUN.command_kind,
        |body: contracts::CloseAgentRunKeyRequest| body.canonical_command_digest,
    )
    .await?;
    let schema = CREATE_AGENT_RUN.schema_id;
    let binding = CREATE_AGENT_RUN.binding(&scope, &client, schema, digest, &idempotency_key);
    let outcome = project_reader(&state)
        .await?
        .close_agent_run_key(&binding)
        .await
        .map_err(|error| CREATE_AGENT_RUN.problem(error))?;
    Ok(Json(contracts::CloseAgentRunKeyResponse {
        schema_id: contracts::CLOSE_AGENT_RUN_KEY_RESPONSE_SCHEMA_ID.to_owned(),
        correlation_id: Uuid::now_v7().to_string(),
        project_scope: contract_scope(&scope),
        outcome: match outcome {
            CreateAgentRunOutcome::Committed {
                run_id,
                conversation_id,
            } => contracts::CreateAgentRunOutcome::Committed {
                run_id,
                conversation_id,
            },
            CreateAgentRunOutcome::Closed => contracts::CreateAgentRunOutcome::Closed,
        },
    }))
}
