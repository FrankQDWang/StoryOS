//! The row of the close of a message key in the operation table.

use ts_rs::TS;

use super::{Fixture, Headers, NO_PATCHES, OperationRow, SchemaSource, SchemaSources, raw_schema};
use crate::release1_agent_run_key::{
    CLOSE_AGENT_RUN_KEY, CloseAgentRunKeyRequest, CloseAgentRunKeyResponse, CreateAgentRunOutcome,
};
use crate::release1_operation_registry::RegisteredOperation;

pub(super) const CLOSE_AGENT_RUN_KEY_ROW: OperationRow = OperationRow {
    operation: RegisteredOperation::command_key(&CLOSE_AGENT_RUN_KEY),
    summary: "Close the idempotency key of one Create Agent Run",
    headers: Headers::NONE.origin(),
    schemas: SchemaSources::new(
        SchemaSource::typed(
            "close-agent-run-key-request",
            raw_schema::<CloseAgentRunKeyRequest>,
            "StoryOS Close Agent Run Key Request",
            NO_PATCHES,
        ),
        SchemaSource::typed(
            "close-agent-run-key-response",
            raw_schema::<CloseAgentRunKeyResponse>,
            "StoryOS Close Agent Run Key Response",
            NO_PATCHES,
        ),
    ),
    typescript: &[
        CreateAgentRunOutcome::decl,
        CloseAgentRunKeyRequest::decl,
        CloseAgentRunKeyResponse::decl,
    ],
    fixture: Fixture::Json(
        r#"{
      "correlation_id": "018f0000-0000-7001-8000-000000000082",
      "outcome": {
        "conversation_id": "018f0000-0000-7001-8000-000000000084",
        "outcome_kind": "committed",
        "run_id": "018f0000-0000-7001-8000-000000000083"
      },
      "project_scope": {
        "owner_user_id": "018f0000-0000-7001-8000-000000000001",
        "project_id": "018f0000-0000-7001-8000-000000000002"
      },
      "schema_id": "storyos.command.close-agent-run-key.response.v1"
    }"#,
    ),
};
