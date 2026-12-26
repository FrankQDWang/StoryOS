use schemars::JsonSchema;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use ts_rs::TS;

use crate::release1::{DigestValue, HttpMethod, ProjectScope, QueryOperation};
use crate::release1_author_edit::DomainReceipt;
use crate::release1_author_edit::{ApplyAuthorEditEffect, ApplyAuthorEditResponse};

pub const GET_APPLY_AUTHOR_EDIT_OUTCOME_REQUEST_SCHEMA_ID: &str =
    "storyos.query.apply-author-edit-outcome.request.v1";
pub const GET_APPLY_AUTHOR_EDIT_OUTCOME_RESPONSE_SCHEMA_ID: &str =
    "storyos.query.apply-author-edit-outcome.response.v2";

pub(super) const GET_APPLY_AUTHOR_EDIT_OUTCOME: QueryOperation = QueryOperation {
    operation_id: "getApplyAuthorEditOutcome",
    method: HttpMethod::Get,
    path: "/api/v1/projects/{project_id}/manuscript/author-edit-outcomes/{idempotency_key}",
    request_schema: GET_APPLY_AUTHOR_EDIT_OUTCOME_REQUEST_SCHEMA_ID,
    response_schema: GET_APPLY_AUTHOR_EDIT_OUTCOME_RESPONSE_SCHEMA_ID,
    responses: &[
        (200, "Current Apply Author Edit outcome"),
        (400, "Invalid request"),
        (401, "Authentication required"),
        (403, "Request origin refused"),
        (404, "Outcome unavailable"),
        (405, "Method not allowed"),
        (409, "Protocol or cursor conflict"),
        (413, "Request too large"),
        (415, "Unsupported content type"),
        (422, "Request refused"),
        (429, "Rate limited"),
        (503, "Service unavailable"),
    ],
    fixture: "storyos.golden.getApplyAuthorEditOutcome.positive.v1",
};

pub const GET_APPLY_AUTHOR_EDIT_OUTCOME_PATH: &str = GET_APPLY_AUTHOR_EDIT_OUTCOME.path;
pub const GET_APPLY_AUTHOR_EDIT_OUTCOME_METHOD: &str =
    GET_APPLY_AUTHOR_EDIT_OUTCOME.method.as_str();

pub const CLOSE_AUTHOR_EDIT_KEY_RESPONSE_SCHEMA_ID: &str =
    "storyos.command.close-author-edit-key.response.v1";

pub(super) const CLOSE_AUTHOR_EDIT_KEY: QueryOperation = QueryOperation {
    operation_id: "closeAuthorEditKey",
    method: HttpMethod::Post,
    path: "/api/v1/projects/{project_id}/manuscript/author-edit-outcomes/{idempotency_key}/close",
    request_schema: "storyos.command.close-author-edit-key.request.v1",
    response_schema: CLOSE_AUTHOR_EDIT_KEY_RESPONSE_SCHEMA_ID,
    responses: &[
        (200, "Apply Author Edit outcome after the close"),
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
        (429, "Rate limited"),
        (503, "Service unavailable"),
    ],
    fixture: "storyos.golden.closeAuthorEditKey.positive.v1",
};

pub const CLOSE_AUTHOR_EDIT_KEY_PATH: &str = CLOSE_AUTHOR_EDIT_KEY.path;
pub const CLOSE_AUTHOR_EDIT_KEY_METHOD: &str = CLOSE_AUTHOR_EDIT_KEY.method.as_str();

/// The close of the idempotency key of one Author Edit, with the digest of that Author Edit.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct CloseAuthorEditKeyRequest {
    pub canonical_command_digest: DigestValue,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct CloseAuthorEditKeyResponse {
    pub schema_id: String,
    pub correlation_id: String,
    pub project_scope: ProjectScope,
    pub outcome: ApplyAuthorEditOutcome,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct GetApplyAuthorEditOutcomeRequest {
    pub project_id: String,
    pub idempotency_key: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ApplyAuthorEditRejectionReason {
    ChallengeExpiredUnconsumed,
}

/// The required reconciliation wire literal. A false value is not representable.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct ReconciliationRequired;

impl Serialize for ReconciliationRequired {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        serializer.serialize_bool(true)
    }
}

impl<'de> Deserialize<'de> for ReconciliationRequired {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        if bool::deserialize(deserializer)? {
            Ok(Self)
        } else {
            Err(serde::de::Error::custom(
                "reconciliation_required must be true",
            ))
        }
    }
}

fn reconciliation_required_schema(_: &mut schemars::SchemaGenerator) -> schemars::Schema {
    schemars::json_schema!({"type": "boolean", "const": true})
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "observation_kind",
    rename_all = "snake_case",
    deny_unknown_fields
)]
pub enum ApplyAuthorEditUnknownObservation {
    ChallengeIssued {
        expires_at: String,
    },
    AdmissionCommitted {
        command_id: String,
        author_command_admission_id: String,
        #[schemars(schema_with = "reconciliation_required_schema")]
        #[ts(type = "true")]
        reconciliation_required: ReconciliationRequired,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ApplyAuthorEditReconfirmationReason {
    AdmissionExpired,
    BindingChanged,
    DirectEditIntentUnrecoverable,
}

/// The acknowledgement of a committed Author Edit: the response of the command with no Editor
/// Session state, because the state is a read after the command (ADR 0106).
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct CommittedApplyAuthorEdit {
    pub schema_id: String,
    pub correlation_id: String,
    pub project_scope: ProjectScope,
    pub command_id: String,
    pub author_command_admission_id: String,
    pub receipt: DomainReceipt,
    pub effect: ApplyAuthorEditEffect,
    pub completed_intent_record_id: String,
    pub local_intent_sequence: String,
}

impl From<ApplyAuthorEditResponse> for CommittedApplyAuthorEdit {
    fn from(response: ApplyAuthorEditResponse) -> Self {
        let ApplyAuthorEditResponse {
            schema_id,
            correlation_id,
            project_scope,
            command_id,
            author_command_admission_id,
            receipt,
            effect,
            completed_intent_record_id,
            local_intent_sequence,
            editor_session_state: _,
        } = response;
        Self {
            schema_id,
            correlation_id,
            project_scope,
            command_id,
            author_command_admission_id,
            receipt,
            effect,
            completed_intent_record_id,
            local_intent_sequence,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "outcome_kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ApplyAuthorEditOutcome {
    Committed {
        response: Box<CommittedApplyAuthorEdit>,
    },
    Rejected {
        reason: ApplyAuthorEditRejectionReason,
    },
    RequiresReconfirmation {
        command_id: String,
        author_command_admission_id: String,
        reconfirmation_reason: ApplyAuthorEditReconfirmationReason,
    },
    StillUnknown {
        observation: ApplyAuthorEditUnknownObservation,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct GetApplyAuthorEditOutcomeResponse {
    pub schema_id: String,
    pub correlation_id: String,
    pub project_scope: ProjectScope,
    pub outcome: ApplyAuthorEditOutcome,
}
