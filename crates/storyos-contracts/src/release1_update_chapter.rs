use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::optional_field::present;
use crate::release1::{ControlledProject, HttpMethod, QueryOperation};
use crate::release1_author_edit::DomainReceipt;

pub const UPDATE_CHAPTER_REQUEST_SCHEMA_ID: &str = "storyos.command.update-chapter.request.v1";
pub const UPDATE_CHAPTER_RESPONSE_SCHEMA_ID: &str = "storyos.command.update-chapter.response.v1";
pub const UPDATE_CHAPTER_DIGEST_PROFILE: &str = "storyos.command.updateChapter.jcs.v1";

pub(super) const UPDATE_CHAPTER: QueryOperation = QueryOperation {
    operation_id: "updateChapter",
    method: HttpMethod::Patch,
    path: "/api/v1/projects/{project_id}/chapters/{chapter_id}",
    request_schema: UPDATE_CHAPTER_REQUEST_SCHEMA_ID,
    response_schema: UPDATE_CHAPTER_RESPONSE_SCHEMA_ID,
    responses: &[
        (200, "Chapter renamed, reordered, or moved"),
        (400, "Invalid request"),
        (401, "Authentication required"),
        (403, "Request origin refused"),
        (404, "Resource unavailable"),
        (405, "Method not allowed"),
        (409, "Idempotency or tree revision conflict"),
        (412, "Session binding refused"),
        (413, "Request too large"),
        (415, "Unsupported content type"),
        (422, "Update Chapter refused"),
        (428, "Precondition required"),
        (503, "Service unavailable"),
    ],
    fixture: "storyos.golden.updateChapter.positive.v1",
};

pub const UPDATE_CHAPTER_PATH: &str = UPDATE_CHAPTER.path;
pub const UPDATE_CHAPTER_METHOD: &str = UPDATE_CHAPTER.method.as_str();

/// `order` is the place of the Chapter in its Volume after the update. `volume_id` moves the Chapter to
/// that Volume, whose places go from 1 to the count of its live Chapters plus 1. The Volume that has
/// the Chapter already is the same as no `volume_id`.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct UpdateChapterInput {
    pub title: String,
    pub order: String,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    #[schemars(with = "String")]
    #[ts(optional)]
    pub volume_id: Option<String>,
    pub expected_tree_revision: String,
    pub client_contract_revision: String,
    pub security_policy_revision: String,
    pub correlation_id: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct UpdateChapterRequest {
    pub command_schema: String,
    pub update_chapter_input: UpdateChapterInput,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum UpdateChapterNoEffectReason {
    Unchanged,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum UpdateChapterConflictReason {
    StaleTreeRevision,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum UpdateChapterRefusalReason {
    InvalidTitle,
    InvalidOrder,
    InvalidChapterJoin,
    InvalidVolumeJoin,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum UpdateChapterEffect {
    AuthoritativeApplied {
        chapter_id: String,
        title: String,
        tree_revision: String,
        order: String,
        project_activity_position: String,
    },
    NoEffect {
        reason: UpdateChapterNoEffectReason,
    },
    Conflicted {
        reason: UpdateChapterConflictReason,
    },
    Refused {
        reason: UpdateChapterRefusalReason,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct UpdateChapterResponse {
    pub schema_id: String,
    pub correlation_id: String,
    pub project_scope: crate::release1::ProjectScope,
    pub command_id: String,
    pub author_command_admission_id: String,
    pub receipt: DomainReceipt,
    pub project: ControlledProject,
    pub effect: UpdateChapterEffect,
}
