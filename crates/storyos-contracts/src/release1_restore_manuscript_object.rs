use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::release1::{ControlledProject, HttpMethod, QueryOperation};
use crate::release1_author_edit::DomainReceipt;

pub const RESTORE_MANUSCRIPT_OBJECT_REQUEST_SCHEMA_ID: &str =
    "storyos.command.restore-manuscript-object.request.v1";
pub const RESTORE_MANUSCRIPT_OBJECT_RESPONSE_SCHEMA_ID: &str =
    "storyos.command.restore-manuscript-object.response.v1";
pub const RESTORE_MANUSCRIPT_OBJECT_DIGEST_PROFILE: &str =
    "storyos.command.restoreManuscriptObject.jcs.v1";

pub(super) const RESTORE_MANUSCRIPT_OBJECT: QueryOperation = QueryOperation {
    operation_id: "restoreManuscriptObject",
    method: HttpMethod::Post,
    path: "/api/v1/projects/{project_id}/manuscript/objects/{manuscript_object_id}/restorations",
    request_schema: RESTORE_MANUSCRIPT_OBJECT_REQUEST_SCHEMA_ID,
    response_schema: RESTORE_MANUSCRIPT_OBJECT_RESPONSE_SCHEMA_ID,
    responses: &[
        (200, "Chapter or Volume restored"),
        (400, "Invalid request"),
        (401, "Authentication required"),
        (403, "Request origin refused"),
        (404, "Resource unavailable"),
        (405, "Method not allowed"),
        (409, "Idempotency or tree revision conflict"),
        (412, "Session binding refused"),
        (413, "Request too large"),
        (415, "Unsupported content type"),
        (422, "Restore refused"),
        (428, "Precondition required"),
        (503, "Service unavailable"),
    ],
    fixture: "storyos.golden.restoreManuscriptObject.positive.v1",
};

pub const RESTORE_MANUSCRIPT_OBJECT_PATH: &str = RESTORE_MANUSCRIPT_OBJECT.path;
pub const RESTORE_MANUSCRIPT_OBJECT_METHOD: &str = RESTORE_MANUSCRIPT_OBJECT.method.as_str();

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct RestoreManuscriptObjectInput {
    pub expected_tree_revision: String,
    pub client_contract_revision: String,
    pub security_policy_revision: String,
    pub correlation_id: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct RestoreManuscriptObjectRequest {
    pub command_schema: String,
    pub restore_manuscript_object_input: RestoreManuscriptObjectInput,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum RestoreManuscriptObjectNoEffectReason {
    NotRemoved,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum RestoreManuscriptObjectConflictReason {
    StaleTreeRevision,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum RestoreManuscriptObjectRefusalReason {
    InvalidObjectJoin,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum RestoreManuscriptObjectEffect {
    AuthoritativeApplied {
        manuscript_object_id: String,
        volume_id: String,
        tree_revision: String,
        project_activity_position: String,
    },
    NoEffect {
        reason: RestoreManuscriptObjectNoEffectReason,
    },
    Conflicted {
        reason: RestoreManuscriptObjectConflictReason,
    },
    Refused {
        reason: RestoreManuscriptObjectRefusalReason,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct RestoreManuscriptObjectResponse {
    pub schema_id: String,
    pub correlation_id: String,
    pub project_scope: crate::release1::ProjectScope,
    pub command_id: String,
    pub author_command_admission_id: String,
    pub receipt: DomainReceipt,
    pub project: ControlledProject,
    pub effect: RestoreManuscriptObjectEffect,
}
