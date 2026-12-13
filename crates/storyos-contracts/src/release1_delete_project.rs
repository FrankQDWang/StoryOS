//! The wire form of the command that deletes one Project permanently (ADR 0120).

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::release1::{HttpMethod, QueryOperation};

pub const DELETE_PROJECT_REQUEST_SCHEMA_ID: &str = "storyos.command.delete-project.request.v1";
pub const DELETE_PROJECT_RESPONSE_SCHEMA_ID: &str = "storyos.command.delete-project.response.v1";
pub const DELETE_PROJECT_DIGEST_PROFILE: &str = "storyos.command.deleteProject.jcs.v1";

pub(super) const DELETE_PROJECT: QueryOperation = QueryOperation {
    operation_id: "deleteProject",
    method: HttpMethod::Delete,
    path: "/api/v1/projects/{project_id}",
    request_schema: DELETE_PROJECT_REQUEST_SCHEMA_ID,
    response_schema: DELETE_PROJECT_RESPONSE_SCHEMA_ID,
    responses: &[
        (200, "Project deleted, or its revision changed"),
        (400, "Invalid request"),
        (401, "Authentication required"),
        (403, "Request origin refused"),
        (404, "Resource unavailable"),
        (405, "Method not allowed"),
        (409, "Idempotency binding conflict"),
        (412, "Session binding refused"),
        (413, "Request too large"),
        (415, "Unsupported content type"),
        (422, "Delete Project refused"),
        (428, "Precondition required"),
        (429, "Rate limited"),
        (503, "Service unavailable"),
    ],
    fixture: "storyos.golden.deleteProject.positive.v1",
};

pub const DELETE_PROJECT_PATH: &str = DELETE_PROJECT.path;
pub const DELETE_PROJECT_METHOD: &str = DELETE_PROJECT.method.as_str();

/// The revision of the Project that the page showed.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct DeleteProjectInput {
    pub expected_project_revision: String,
    pub client_contract_revision: String,
    pub security_policy_revision: String,
    pub correlation_id: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct DeleteProjectRequest {
    pub command_schema: String,
    pub delete_project_input: DeleteProjectInput,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum DeleteProjectConflictReason {
    StaleProjectRevision,
}

/// The effect of one delete. A delete removes the Receipt rows of the Project too, so the response has no Receipt,
/// and a retry after a lost response gets the status 404.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum DeleteProjectEffect {
    Deleted,
    Conflicted { reason: DeleteProjectConflictReason },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct DeleteProjectResponse {
    pub schema_id: String,
    pub correlation_id: String,
    pub project_scope: crate::release1::ProjectScope,
    pub effect: DeleteProjectEffect,
}
