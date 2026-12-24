use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

pub(super) const API_MAJOR: u32 = 1;
pub const PUBLIC_PROTOCOL_RELEASE: &str = "storyos.public.release.1";
pub(super) const ENVELOPE_VERSION: u32 = 1;
pub(super) const ENVELOPE_PROFILE: &str = "storyos.public.envelope.v1";
pub(super) const PROBLEM_PROFILE: &str = "storyos.problem.v1";
pub(super) const ACTIVITY_PROFILE: &str = "storyos.project-activity.v1";
pub const LIMIT_PROFILE_REVISION: &str = "storyos.foundation.absolute.v1";
const MAX_JSON_STRING_UTF8_BYTES: u32 = 1024 * 1024;
pub(super) const COMPATIBILITY_PROFILE: &str = "storyos.public.same-release.v1";
pub(super) const CONTRACT_REVISION: &str = "release1-wire-catalog-2026-09-27-expiry-rebuild";
pub(super) const WEB_CLIENT_CONTRACT_REVISION: &str = "storyos.web-client.release-1.v3";
pub(super) const SERVER_CONTRACT_REVISION: &str = "storyos.server.release-1.v7";
pub(super) const WORKER_CONTRACT_REVISION: &str = "storyos.worker.release-1.v6";
pub(super) const GENERATED_CLIENT_REVISION: &str = "storyos.typescript-client.release-1.v34";
pub(super) const PROTOCOL_PROFILE_REQUEST_SCHEMA_ID: &str =
    "storyos.query.protocol-profile.request.v1";
pub(super) const PROTOCOL_PROFILE_SCHEMA_ID: &str = "storyos.query.protocol-profile.response.v1";
pub(super) const PROJECT_REQUEST_SCHEMA_ID: &str = "storyos.query.project.request.v1";
pub(super) const PROJECT_RESPONSE_SCHEMA_ID: &str = "storyos.query.project.response.v1";
pub(super) const CHAPTER_REQUEST_SCHEMA_ID: &str = "storyos.query.chapter.request.v1";
pub(super) const CHAPTER_RESPONSE_SCHEMA_ID: &str = "storyos.query.chapter.response.v1";
pub(super) const PROJECT_COMMAND_CHALLENGE_REQUEST_SCHEMA_ID: &str =
    "storyos.challenge.project-command-anti-forgery-challenge.request.v1";
pub(super) const PROJECT_COMMAND_CHALLENGE_RESPONSE_SCHEMA_ID: &str =
    "storyos.challenge.project-command-anti-forgery-challenge.response.v1";
pub const CREATE_EDITOR_SESSION_REQUEST_SCHEMA_ID: &str =
    "storyos.command.create-editor-session.request.v1";
pub(super) const CREATE_EDITOR_SESSION_RESPONSE_SCHEMA_ID: &str =
    "storyos.command.create-editor-session.response.v2";
pub(super) const GET_EDITOR_SESSION_REQUEST_SCHEMA_ID: &str =
    "storyos.query.editor-session.request.v1";
pub(super) const GET_EDITOR_SESSION_RESPONSE_SCHEMA_ID: &str =
    "storyos.query.editor-session.response.v2";
pub const APPLY_AUTHOR_EDIT_REQUEST_SCHEMA_ID: &str =
    "storyos.command.apply-author-edit.request.v2";
pub const EDITOR_CONTRACT_REVISION: &str = "storyos.editor-contract.release-1.v3";
pub const AUTHOR_EDIT_MAX_UNITS: usize = 240;
/// The primitives of all units of one Author Edit (ADR 0136).
pub const AUTHOR_EDIT_MAX_NORMALIZED_PRIMITIVES: usize = 2000;
pub const AUTHOR_EDIT_MAX_WIRE_BODY_BYTES: usize = 1024 * 1024;
pub const APPLY_AUTHOR_EDIT_RESPONSE_SCHEMA_ID: &str =
    "storyos.command.apply-author-edit.response.v3";
pub(super) const RELEASE_IDENTITY_SCHEMA_ID: &str = "storyos.compatibility.release-identity.v1";
pub(super) const POSITIVE_FIXTURE_ID: &str = "storyos.golden.getProtocolProfile.positive.v1";

/// The closed set of HTTP methods that a Release 1 operation can use.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum HttpMethod {
    Get,
    Post,
    Put,
    Patch,
    Delete,
}

impl HttpMethod {
    pub(super) const fn as_str(self) -> &'static str {
        match self {
            Self::Get => "GET",
            Self::Post => "POST",
            Self::Put => "PUT",
            Self::Patch => "PATCH",
            Self::Delete => "DELETE",
        }
    }
}

#[derive(PartialEq, Eq)]
pub(super) struct QueryOperation {
    pub operation_id: &'static str,
    pub method: HttpMethod,
    pub path: &'static str,
    pub request_schema: &'static str,
    pub response_schema: &'static str,
    pub responses: &'static [(u16, &'static str)],
    pub fixture: &'static str,
}

pub(super) const GET_PROTOCOL_PROFILE: QueryOperation = QueryOperation {
    operation_id: "getProtocolProfile",
    method: HttpMethod::Get,
    path: "/api/v1/protocol",
    request_schema: PROTOCOL_PROFILE_REQUEST_SCHEMA_ID,
    response_schema: PROTOCOL_PROFILE_SCHEMA_ID,
    responses: &[
        (200, "Active protocol profile"),
        (400, "Invalid request"),
        (405, "Method not allowed"),
        (409, "Active release conflict"),
        (429, "Rate limited"),
    ],
    fixture: POSITIVE_FIXTURE_ID,
};

pub(super) const GET_PROJECT: QueryOperation = QueryOperation {
    operation_id: "getProject",
    method: HttpMethod::Get,
    path: "/api/v1/projects/{project_id}",
    request_schema: PROJECT_REQUEST_SCHEMA_ID,
    response_schema: PROJECT_RESPONSE_SCHEMA_ID,
    responses: &[
        (200, "Current Project"),
        (400, "Invalid request"),
        (401, "Authentication required"),
        (403, "Request origin refused"),
        (404, "Resource unavailable"),
        (405, "Method not allowed"),
        (429, "Rate limited"),
        (503, "Service unavailable"),
    ],
    fixture: "storyos.golden.getProject.positive.v1",
};

pub(super) const GET_CHAPTER: QueryOperation = QueryOperation {
    operation_id: "getChapter",
    method: HttpMethod::Get,
    path: "/api/v1/projects/{project_id}/chapters/{chapter_id}",
    request_schema: CHAPTER_REQUEST_SCHEMA_ID,
    response_schema: CHAPTER_RESPONSE_SCHEMA_ID,
    responses: &[
        (200, "Current Chapter"),
        (400, "Invalid request"),
        (401, "Authentication required"),
        (403, "Request origin refused"),
        (404, "Resource unavailable"),
        (405, "Method not allowed"),
        (409, "Snapshot expired"),
        (429, "Rate limited"),
        (503, "Service unavailable"),
    ],
    fixture: "storyos.golden.getChapter.positive.v1",
};

pub(super) const CREATE_PROJECT_COMMAND_CHALLENGE: QueryOperation = QueryOperation {
    operation_id: "createProjectCommandChallenge",
    method: HttpMethod::Post,
    path: "/api/v1/projects/{project_id}/anti-forgery-challenges",
    request_schema: PROJECT_COMMAND_CHALLENGE_REQUEST_SCHEMA_ID,
    response_schema: PROJECT_COMMAND_CHALLENGE_RESPONSE_SCHEMA_ID,
    responses: &[
        (200, "Project command challenge"),
        (400, "Invalid request"),
        (401, "Authentication required"),
        (403, "Request origin refused"),
        (404, "Resource unavailable"),
        (405, "Method not allowed"),
        (409, "Idempotency binding conflict"),
        (413, "Request too large"),
        (415, "Unsupported content type"),
        (422, "Command target refused"),
        (428, "Precondition required"),
        (429, "Rate limited"),
        (503, "Service unavailable"),
    ],
    fixture: "storyos.golden.createProjectCommandChallenge.positive.v1",
};

pub(super) const CREATE_EDITOR_SESSION: QueryOperation = QueryOperation {
    operation_id: "createEditorSession",
    method: HttpMethod::Post,
    path: "/api/v1/projects/{project_id}/editor-sessions",
    request_schema: CREATE_EDITOR_SESSION_REQUEST_SCHEMA_ID,
    response_schema: CREATE_EDITOR_SESSION_RESPONSE_SCHEMA_ID,
    responses: &[
        (200, "Current Editor Session"),
        (201, "Created Editor Session"),
        (400, "Invalid request"),
        (401, "Authentication required"),
        (403, "Request origin refused"),
        (404, "Resource unavailable"),
        (405, "Method not allowed"),
        (409, "Idempotency binding conflict"),
        (412, "Session binding refused"),
        (413, "Request too large"),
        (415, "Unsupported content type"),
        (422, "Request refused"),
        (428, "Precondition required"),
        (429, "Rate limited"),
        (503, "Service unavailable"),
    ],
    fixture: "storyos.golden.createEditorSession.positive.v1",
};

pub(super) const GET_EDITOR_SESSION: QueryOperation = QueryOperation {
    operation_id: "getEditorSession",
    method: HttpMethod::Get,
    path: "/api/v1/projects/{project_id}/editor-sessions/{editor_session_id}",
    request_schema: GET_EDITOR_SESSION_REQUEST_SCHEMA_ID,
    response_schema: GET_EDITOR_SESSION_RESPONSE_SCHEMA_ID,
    responses: &[
        (200, "Editor Session"),
        (400, "Invalid request"),
        (401, "Authentication required"),
        (403, "Request origin refused"),
        (404, "Resource unavailable"),
        (405, "Method not allowed"),
        (409, "Session binding conflict"),
        (413, "Request too large"),
        (415, "Unsupported content type"),
        (422, "Request refused"),
        (429, "Rate limited"),
        (503, "Service unavailable"),
    ],
    fixture: "storyos.golden.getEditorSession.positive.v1",
};

/// Public route used by the generated client and StoryOS Server.
pub const GET_PROTOCOL_PROFILE_PATH: &str = GET_PROTOCOL_PROFILE.path;
pub const GET_PROTOCOL_PROFILE_METHOD: &str = GET_PROTOCOL_PROFILE.method.as_str();
pub const GET_PROJECT_PATH: &str = GET_PROJECT.path;
pub const GET_PROJECT_METHOD: &str = GET_PROJECT.method.as_str();
pub const GET_CHAPTER_PATH: &str = GET_CHAPTER.path;
pub const GET_CHAPTER_METHOD: &str = GET_CHAPTER.method.as_str();
pub const CREATE_PROJECT_COMMAND_CHALLENGE_PATH: &str = CREATE_PROJECT_COMMAND_CHALLENGE.path;
pub const CREATE_PROJECT_COMMAND_CHALLENGE_METHOD: &str =
    CREATE_PROJECT_COMMAND_CHALLENGE.method.as_str();
pub const CREATE_EDITOR_SESSION_PATH: &str = CREATE_EDITOR_SESSION.path;
pub const CREATE_EDITOR_SESSION_METHOD: &str = CREATE_EDITOR_SESSION.method.as_str();
pub const GET_EDITOR_SESSION_PATH: &str = GET_EDITOR_SESSION.path;
pub const GET_EDITOR_SESSION_METHOD: &str = GET_EDITOR_SESSION.method.as_str();
pub(super) const REQUIRED_CAPABILITIES: [&str; 14] = [
    "project_lifecycle",
    "volume_chapter_lifecycle",
    "chapter_navigation",
    "manuscript_search",
    "direct_author_edit",
    "single_match_replace",
    "multi_match_cross_location_proposal",
    "manuscript_statistics",
    "human_readable_manuscript_export",
    "portable_project_archive",
    "snapshot_resync",
    "proposal_draft_lifecycle",
    "project_activity",
    "acknowledgement_loss_outcome_query",
];

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Release1ProtocolProfile {
    pub schema_id: String,
    pub api_major: u32,
    pub public_protocol_release: String,
    pub envelope_version: u32,
    pub problem_profile: String,
    pub activity_profile: String,
    pub limit_profile_revision: String,
    pub max_json_string_utf8_bytes: u32,
    pub compatibility_profile: String,
    pub contract_revision: String,
    pub required_capabilities: Vec<String>,
    pub release_identity: Release1CompatibilityIdentity,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Release1CompatibilityIdentity {
    pub schema_id: String,
    pub api_major: u32,
    pub public_protocol_release: String,
    pub envelope_profile: String,
    pub contract_graph_revision: String,
    pub contract_graph_digest: String,
    pub web_client_contract_revision: String,
    pub server_contract_revision: String,
    pub worker_contract_revision: String,
    pub generated_client_revision: String,
    pub openapi_digest: String,
    pub json_schema_catalog_digest: String,
    pub typescript_artifact_digest: String,
    pub fixture_corpus_digest: String,
    pub activity_profile: String,
    pub limit_profile_revision: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ProjectScope {
    pub owner_user_id: String,
    pub project_id: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct CreateProjectCommandChallengeRequest {
    pub method: String,
    pub route_template: String,
    pub command_schema: String,
    pub canonical_command_digest: DigestValue,
    pub idempotency_key: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct DigestValue {
    pub algorithm: DigestAlgorithm,
    pub profile: String,
    pub value_hex_lowercase: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
pub enum DigestAlgorithm {
    #[serde(rename = "sha256")]
    #[ts(rename = "sha256")]
    Sha256,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct CreateProjectCommandChallengeResponse {
    pub nonce: String,
    pub expires_at: String,
    pub limit_profile_revision: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct CreateEditorSessionRequest {
    pub command_schema: String,
    pub client_contract_revision: String,
    pub security_policy_revision: String,
    pub correlation_id: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct EditorSessionBinding {
    pub editor_session_id: String,
    pub client_session_binding_ref: String,
    pub client_session_generation: String,
    pub client_contract_revision: String,
    pub security_policy_revision: String,
    pub opened_at: String,
    pub disposition: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct EditorBaseSnapshot {
    pub snapshot_id: String,
    pub chapter_id: String,
    pub project_activity_position: String,
    pub authoritative_head_revision_id: String,
    pub proposal_head_revision_ids: Vec<String>,
    pub target_refs: Vec<String>,
    pub observed_ownership_partition: String,
    pub materialized_revision: AuthoritativeChapterRevision,
    pub materialized_payload_digest: DigestValue,
    pub created_at: String,
}

/// The state of the Editor Session after a command that moved its base: the binding, the base
/// Snapshot, and the Author Undo Frontier that a read of the Editor Session gives (ADR 0106, ADR 0107).
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct EditorSessionState {
    pub editor_session: EditorSessionBinding,
    pub base_snapshot: EditorBaseSnapshot,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author_undo_frontier_sequence: Option<String>,
    // The Chapter of the action at `author_undo_frontier_sequence`. A command of the tree and a Barrier have none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author_undo_frontier_chapter_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct CreateEditorSessionResponse {
    pub schema_id: String,
    pub correlation_id: String,
    pub project_scope: ProjectScope,
    pub editor_session: EditorSessionBinding,
    pub base_snapshot: EditorBaseSnapshot,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author_undo_frontier_sequence: Option<String>,
    // The Chapter of the action at `author_undo_frontier_sequence`. A command of the tree and a Barrier have none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author_undo_frontier_chapter_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct GetEditorSessionResponse {
    pub schema_id: String,
    pub correlation_id: String,
    pub project_scope: ProjectScope,
    pub editor_session: EditorSessionBinding,
    pub base_snapshot: EditorBaseSnapshot,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author_undo_frontier_sequence: Option<String>,
    // The Chapter of the action at `author_undo_frontier_sequence`. A command of the tree and a Barrier have none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author_undo_frontier_chapter_id: Option<String>,
}

pub use crate::project_command_targets::project_command_kind;
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ControlledProject {
    pub project_id: String,
    pub title: String,
    pub open: ProjectOpenState,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ProjectOpenState {
    Empty,
    CurrentChapter { current_chapter_id: String },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct GetProjectResponse {
    pub schema_id: String,
    pub correlation_id: String,
    pub project_scope: ProjectScope,
    pub project: ControlledProject,
    // The revision of the Project, as the Project list gives it. One read gives it with the title and the first line.
    pub revision: String,
    // The first line of a paragraph with no value of its own (ADR 0126).
    pub paragraph_first_line: FirstLine,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ManuscriptBlockKind {
    Paragraph,
    Heading,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ManuscriptBlock {
    pub manuscript_block_id: String,
    pub block_kind: ManuscriptBlockKind,
    pub text: String,
    // Only a paragraph has a first line. With no value, the paragraph follows the default of the
    // Project (ADR 0126). The field can be absent, but its value cannot be null.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "first_line"
    )]
    #[schemars(with = "FirstLine")]
    #[ts(optional)]
    pub first_line: Option<FirstLine>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum FirstLine {
    Indented,
    Flush,
}

pub(crate) fn first_line<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<FirstLine>, D::Error> {
    FirstLine::deserialize(deserializer).map(Some)
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct AuthoritativeChapterRevision {
    pub revision_id: String,
    pub body: String,
    pub blocks: Vec<ManuscriptBlock>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct CurrentChapter {
    pub chapter_id: String,
    pub title: String,
    pub current_revision: AuthoritativeChapterRevision,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct GetChapterResponse {
    pub schema_id: String,
    pub correlation_id: String,
    pub project_scope: ProjectScope,
    pub project_activity_position: String,
    pub chapter: CurrentChapter,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct StoryOSProblem {
    pub schema_id: String,
    pub code: String,
    pub message: String,
}

pub(super) struct ArtifactDigests {
    pub contract_graph: String,
    pub openapi: String,
    pub json_schema_catalog: String,
    pub typescript: String,
    pub fixture_corpus: String,
}

pub(super) fn protocol_profile(digests: ArtifactDigests) -> Release1ProtocolProfile {
    Release1ProtocolProfile {
        schema_id: PROTOCOL_PROFILE_SCHEMA_ID.to_owned(),
        api_major: API_MAJOR,
        public_protocol_release: PUBLIC_PROTOCOL_RELEASE.to_owned(),
        envelope_version: ENVELOPE_VERSION,
        problem_profile: PROBLEM_PROFILE.to_owned(),
        activity_profile: ACTIVITY_PROFILE.to_owned(),
        limit_profile_revision: LIMIT_PROFILE_REVISION.to_owned(),
        max_json_string_utf8_bytes: MAX_JSON_STRING_UTF8_BYTES,
        compatibility_profile: COMPATIBILITY_PROFILE.to_owned(),
        contract_revision: CONTRACT_REVISION.to_owned(),
        required_capabilities: REQUIRED_CAPABILITIES.map(str::to_owned).to_vec(),
        release_identity: Release1CompatibilityIdentity {
            schema_id: RELEASE_IDENTITY_SCHEMA_ID.to_owned(),
            api_major: API_MAJOR,
            public_protocol_release: PUBLIC_PROTOCOL_RELEASE.to_owned(),
            envelope_profile: ENVELOPE_PROFILE.to_owned(),
            contract_graph_revision: CONTRACT_REVISION.to_owned(),
            contract_graph_digest: digests.contract_graph,
            web_client_contract_revision: WEB_CLIENT_CONTRACT_REVISION.to_owned(),
            server_contract_revision: SERVER_CONTRACT_REVISION.to_owned(),
            worker_contract_revision: WORKER_CONTRACT_REVISION.to_owned(),
            generated_client_revision: GENERATED_CLIENT_REVISION.to_owned(),
            openapi_digest: digests.openapi,
            json_schema_catalog_digest: digests.json_schema_catalog,
            typescript_artifact_digest: digests.typescript,
            fixture_corpus_digest: digests.fixture_corpus,
            activity_profile: ACTIVITY_PROFILE.to_owned(),
            limit_profile_revision: LIMIT_PROFILE_REVISION.to_owned(),
        },
    }
}
