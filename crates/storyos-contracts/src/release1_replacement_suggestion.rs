//! The wire forms of a replacement that the assistant suggests (ADR 0170): the read of its places, its
//! refusal, and the side of one place.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::release1::{ControlledProject, HttpMethod, QueryOperation};
use crate::release1_author_edit::DomainReceipt;

pub const READ_REPLACEMENT_PLACES_REQUEST_SCHEMA_ID: &str =
    "storyos.query.replacement-places.request.v1";
pub const READ_REPLACEMENT_PLACES_RESPONSE_SCHEMA_ID: &str =
    "storyos.query.replacement-places.response.v1";
pub const REFUSE_REPLACEMENT_REQUEST_SCHEMA_ID: &str =
    "storyos.command.refuse-replacement.request.v1";
pub const REFUSE_REPLACEMENT_RESPONSE_SCHEMA_ID: &str =
    "storyos.command.refuse-replacement.response.v1";
pub const REFUSE_REPLACEMENT_DIGEST_PROFILE: &str = "storyos.command.refuseReplacement.jcs.v1";
pub const CHOOSE_REPLACEMENT_PLACE_REQUEST_SCHEMA_ID: &str =
    "storyos.command.choose-replacement-place.request.v1";
pub const CHOOSE_REPLACEMENT_PLACE_RESPONSE_SCHEMA_ID: &str =
    "storyos.command.choose-replacement-place.response.v1";
pub const CHOOSE_REPLACEMENT_PLACE_DIGEST_PROFILE: &str =
    "storyos.command.chooseReplacementPlace.jcs.v1";

pub(super) const READ_REPLACEMENT_PLACES: QueryOperation = QueryOperation {
    operation_id: "readReplacementPlaces",
    method: HttpMethod::Post,
    path: "/api/v1/projects/{project_id}/queries/replacement-places",
    request_schema: READ_REPLACEMENT_PLACES_REQUEST_SCHEMA_ID,
    response_schema: READ_REPLACEMENT_PLACES_RESPONSE_SCHEMA_ID,
    responses: &[
        (200, "Places of the replacement"),
        (400, "Invalid request"),
        (401, "Authentication required"),
        (403, "Request origin refused"),
        (404, "Resource unavailable"),
        (405, "Method not allowed"),
        (409, "Active release conflict"),
        (413, "Request too large"),
        (415, "Unsupported content type"),
        (422, "Request refused"),
        (503, "Service unavailable"),
    ],
    fixture: "storyos.golden.readReplacementPlaces.positive.v1",
};

pub(super) const REFUSE_REPLACEMENT: QueryOperation = QueryOperation {
    operation_id: "refuseReplacement",
    method: HttpMethod::Post,
    path: "/api/v1/projects/{project_id}/replacement-suggestions/{tool_call_id}/refusals",
    request_schema: REFUSE_REPLACEMENT_REQUEST_SCHEMA_ID,
    response_schema: REFUSE_REPLACEMENT_RESPONSE_SCHEMA_ID,
    responses: &[
        (200, "Suggestion refused"),
        (400, "Invalid request"),
        (401, "Authentication required"),
        (403, "Request origin refused"),
        (404, "Resource unavailable"),
        (405, "Method not allowed"),
        (409, "Idempotency binding conflict"),
        (412, "Session binding refused"),
        (413, "Request too large"),
        (415, "Unsupported content type"),
        (422, "Refusal refused"),
        (428, "Precondition required"),
        (503, "Service unavailable"),
    ],
    fixture: "storyos.golden.refuseReplacement.positive.v1",
};

pub(super) const CHOOSE_REPLACEMENT_PLACE: QueryOperation = QueryOperation {
    operation_id: "chooseReplacementPlace",
    method: HttpMethod::Post,
    path: "/api/v1/projects/{project_id}/replacement-suggestions/{tool_call_id}/place-choices",
    request_schema: CHOOSE_REPLACEMENT_PLACE_REQUEST_SCHEMA_ID,
    response_schema: CHOOSE_REPLACEMENT_PLACE_RESPONSE_SCHEMA_ID,
    responses: &[
        (200, "Side of the place settled"),
        (400, "Invalid request"),
        (401, "Authentication required"),
        (403, "Request origin refused"),
        (404, "Resource unavailable"),
        (405, "Method not allowed"),
        (409, "Idempotency binding conflict"),
        (412, "Session binding refused"),
        (413, "Request too large"),
        (415, "Unsupported content type"),
        (422, "Choice refused"),
        (428, "Precondition required"),
        (503, "Service unavailable"),
    ],
    fixture: "storyos.golden.chooseReplacementPlace.positive.v1",
};

pub const READ_REPLACEMENT_PLACES_PATH: &str = READ_REPLACEMENT_PLACES.path;
pub const READ_REPLACEMENT_PLACES_METHOD: &str = READ_REPLACEMENT_PLACES.method.as_str();
pub const REFUSE_REPLACEMENT_PATH: &str = REFUSE_REPLACEMENT.path;
pub const REFUSE_REPLACEMENT_METHOD: &str = REFUSE_REPLACEMENT.method.as_str();
pub const CHOOSE_REPLACEMENT_PLACE_PATH: &str = CHOOSE_REPLACEMENT_PLACE.path;
pub const CHOOSE_REPLACEMENT_PLACE_METHOD: &str = CHOOSE_REPLACEMENT_PLACE.method.as_str();

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReplacementPairInspect {
    pub text: String,
    pub replacement: String,
}

/// What the author did with the suggestion. `partly_replaced`: a paragraph with an open suggestion
/// stayed.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ReplacementStateInspect {
    Waiting,
    Refused,
    Replaced,
    PartlyReplaced,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ReplacementPlacesSource {
    Suggestion {
        tool_call_id: String,
    },
    // Each match changes, apart from the ones that `choices` keep.
    Search {
        text: String,
        replacement: String,
        choices: Vec<ReplacementSearchChoice>,
    },
}

// One place of a search on the side that the author chose, as `chooseReplacementPlace` names a place. The
// Server does not store it.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReplacementSearchChoice {
    pub manuscript_block_id: String,
    pub text_digest: String,
    pub place: u32,
    pub change: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadReplacementPlacesRequest {
    pub schema_id: String,
    pub source: ReplacementPlacesSource,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ReplacementPlaceSide {
    Change,
    Keep,
    Unsure,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ReplacementPlaceReason {
    Assistant { text: String },
    ParagraphChanged,
    ParagraphNew,
    ParagraphAfterCaret,
}

/// One place. Each position counts UTF-16 code units of the text of the Block, and `pair` is the index
/// in `pairs`.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReplacementPlaceInspect {
    pub pair: u32,
    pub start: u32,
    pub end: u32,
    pub sentence_start: u32,
    pub sentence_end: u32,
    pub side: ReplacementPlaceSide,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reason: Option<ReplacementPlaceReason>,
    pub chosen: bool,
}

/// One Block with a place. `held` is true when the Block has an open suggestion, so a replacement does
/// not change it. The index of a place in `places` names it in a choice.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReplacementBlockInspect {
    pub manuscript_block_id: String,
    pub text: String,
    pub text_digest: String,
    pub held: bool,
    pub places: Vec<ReplacementPlaceInspect>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReplacementChapterInspect {
    pub chapter_id: String,
    pub blocks: Vec<ReplacementBlockInspect>,
}

/// `replaced_counts` has the changed matches of each pair, and nothing before the author replaced.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadReplacementPlacesResponse {
    pub schema_id: String,
    pub correlation_id: String,
    pub project_scope: crate::release1::ProjectScope,
    pub state: ReplacementStateInspect,
    pub replaced_counts: Vec<String>,
    pub pairs: Vec<ReplacementPairInspect>,
    pub chapters: Vec<ReplacementChapterInspect>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct RefuseReplacementInput {
    pub client_contract_revision: String,
    pub security_policy_revision: String,
    pub correlation_id: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct RefuseReplacementRequest {
    pub command_schema: String,
    pub refuse_replacement_input: RefuseReplacementInput,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ReplacementDecisionRefusalReason {
    SuggestionClosed,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum RefuseReplacementEffect {
    AuthoritativeApplied {
        author_action_sequence: String,
    },
    Refused {
        reason: ReplacementDecisionRefusalReason,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct RefuseReplacementResponse {
    pub schema_id: String,
    pub correlation_id: String,
    pub project_scope: crate::release1::ProjectScope,
    pub command_id: String,
    pub author_command_admission_id: String,
    pub receipt: DomainReceipt,
    pub project: ControlledProject,
    pub effect: RefuseReplacementEffect,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ChooseReplacementPlaceInput {
    pub chapter_id: String,
    pub manuscript_block_id: String,
    pub text_digest: String,
    pub place: u32,
    pub change: bool,
    pub client_contract_revision: String,
    pub security_policy_revision: String,
    pub correlation_id: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ChooseReplacementPlaceRequest {
    pub command_schema: String,
    pub choose_replacement_place_input: ChooseReplacementPlaceInput,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ChooseReplacementPlaceNoEffectReason {
    SideUnchanged,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ChooseReplacementPlaceConflictReason {
    TextChanged,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ChooseReplacementPlaceEffect {
    AuthoritativeApplied {
        project_activity_position: String,
    },
    NoEffect {
        reason: ChooseReplacementPlaceNoEffectReason,
    },
    Conflicted {
        reason: ChooseReplacementPlaceConflictReason,
    },
    Refused {
        reason: ReplacementDecisionRefusalReason,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ChooseReplacementPlaceResponse {
    pub schema_id: String,
    pub correlation_id: String,
    pub project_scope: crate::release1::ProjectScope,
    pub command_id: String,
    pub author_command_admission_id: String,
    pub receipt: DomainReceipt,
    pub project: ControlledProject,
    pub effect: ChooseReplacementPlaceEffect,
}
