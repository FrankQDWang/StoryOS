use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::release1::{ControlledProject, EditorSessionState, HttpMethod, QueryOperation};
use crate::release1_author_edit::DomainReceipt;
use crate::release1_replacement_suggestion::ReplacementPlacesSource;

pub const REPLACE_ALL_MATCHES_REQUEST_SCHEMA_ID: &str =
    "storyos.command.replace-all-matches.request.v1";
pub const REPLACE_ALL_MATCHES_RESPONSE_SCHEMA_ID: &str =
    "storyos.command.replace-all-matches.response.v1";
pub const REPLACE_ALL_MATCHES_DIGEST_PROFILE: &str = "storyos.command.replaceAllMatches.jcs.v1";

pub(super) const REPLACE_ALL_MATCHES: QueryOperation = QueryOperation {
    operation_id: "replaceAllMatches",
    method: HttpMethod::Post,
    path: "/api/v1/projects/{project_id}/manuscript/replacements",
    request_schema: REPLACE_ALL_MATCHES_REQUEST_SCHEMA_ID,
    response_schema: REPLACE_ALL_MATCHES_RESPONSE_SCHEMA_ID,
    responses: &[
        (200, "Matches replaced"),
        (400, "Invalid request"),
        (401, "Authentication required"),
        (403, "Request origin refused"),
        (404, "Resource unavailable"),
        (405, "Method not allowed"),
        (409, "Idempotency conflict"),
        (412, "Session binding refused"),
        (413, "Request too large"),
        (415, "Unsupported content type"),
        (422, "Replacement refused"),
        (428, "Precondition required"),
        (503, "Service unavailable"),
    ],
    fixture: "storyos.golden.replaceAllMatches.positive.v1",
};

pub const REPLACE_ALL_MATCHES_PATH: &str = REPLACE_ALL_MATCHES.path;
pub const REPLACE_ALL_MATCHES_METHOD: &str = REPLACE_ALL_MATCHES.method.as_str();

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReplaceAllMatchesInput {
    pub editor_session_id: String,
    pub source: ReplacementPlacesSource,
    pub client_contract_revision: String,
    pub security_policy_revision: String,
    pub correlation_id: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReplaceAllMatchesRequest {
    pub command_schema: String,
    pub replace_all_matches_input: ReplaceAllMatchesInput,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ReplaceAllMatchesNoEffectReason {
    NoMatchReplaced,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ReplaceAllMatchesRefusalReason {
    ChapterTooLarge,
    SuggestionClosed,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ReplaceAllMatchesEffect {
    AuthoritativeApplied {
        replaced_count: String,
        // The Blocks that keep their text, because each one has a match and an open suggestion.
        kept_block_ids: Vec<String>,
        author_action_sequence: String,
        project_activity_position: String,
    },
    NoEffect {
        reason: ReplaceAllMatchesNoEffectReason,
        kept_block_ids: Vec<String>,
    },
    Refused {
        reason: ReplaceAllMatchesRefusalReason,
        // The first Chapter that is too large with its new text.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        chapter_id: Option<String>,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReplaceAllMatchesResponse {
    pub schema_id: String,
    pub correlation_id: String,
    pub project_scope: crate::release1::ProjectScope,
    pub command_id: String,
    pub author_command_admission_id: String,
    pub receipt: DomainReceipt,
    pub project: ControlledProject,
    pub effect: ReplaceAllMatchesEffect,
    // Each first answer has it. A replay has none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub editor_session_state: Option<EditorSessionState>,
}
