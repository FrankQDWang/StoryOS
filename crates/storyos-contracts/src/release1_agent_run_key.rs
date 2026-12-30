use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::release1::{DigestValue, HttpMethod, ProjectScope, QueryOperation};

pub const CLOSE_AGENT_RUN_KEY_RESPONSE_SCHEMA_ID: &str =
    "storyos.command.close-agent-run-key.response.v1";

pub(super) const CLOSE_AGENT_RUN_KEY: QueryOperation = QueryOperation {
    operation_id: "closeAgentRunKey",
    method: HttpMethod::Post,
    path: "/api/v1/projects/{project_id}/agent-run-outcomes/{idempotency_key}/close",
    request_schema: "storyos.command.close-agent-run-key.request.v1",
    response_schema: CLOSE_AGENT_RUN_KEY_RESPONSE_SCHEMA_ID,
    responses: &[
        (200, "Create Agent Run outcome after the close"),
        (400, "Invalid request"),
        (401, "Authentication required"),
        (403, "Request origin refused"),
        (404, "Resource unavailable"),
        (405, "Method not allowed"),
        (409, "Idempotency binding conflict"),
        (413, "Request too large"),
        (415, "Unsupported content type"),
        (422, "Request refused"),
        (428, "Precondition required"),
        (503, "Service unavailable"),
    ],
    fixture: "storyos.golden.closeAgentRunKey.positive.v1",
};

pub const CLOSE_AGENT_RUN_KEY_PATH: &str = CLOSE_AGENT_RUN_KEY.path;
pub const CLOSE_AGENT_RUN_KEY_METHOD: &str = CLOSE_AGENT_RUN_KEY.method.as_str();

/// The close of the idempotency key of one message, with the digest of its command.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct CloseAgentRunKeyRequest {
    pub canonical_command_digest: DigestValue,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct CloseAgentRunKeyResponse {
    pub schema_id: String,
    pub correlation_id: String,
    pub project_scope: ProjectScope,
    pub outcome: CreateAgentRunOutcome,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "outcome_kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum CreateAgentRunOutcome {
    /// The message was admitted before the close.
    Committed {
        run_id: String,
        conversation_id: String,
    },
    /// No message of the key makes an AgentRun.
    Closed,
}
