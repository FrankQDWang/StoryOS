use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::release1::{HttpMethod, ProjectScope, QueryOperation};
use crate::release1_snapshot::SnapshotDescriptor;

pub const GET_MANUSCRIPT_TREE_REQUEST_SCHEMA_ID: &str = "storyos.query.manuscript-tree.request.v1";
pub const GET_MANUSCRIPT_TREE_RESPONSE_SCHEMA_ID: &str =
    "storyos.query.manuscript-tree.response.v1";

pub(super) const GET_MANUSCRIPT_TREE: QueryOperation = QueryOperation {
    operation_id: "getManuscriptTree",
    method: HttpMethod::Get,
    path: "/api/v1/projects/{project_id}/manuscript/tree",
    request_schema: GET_MANUSCRIPT_TREE_REQUEST_SCHEMA_ID,
    response_schema: GET_MANUSCRIPT_TREE_RESPONSE_SCHEMA_ID,
    responses: &[
        (200, "Ordered canonical manuscript tree"),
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
    fixture: "storyos.golden.getManuscriptTree.positive.v1",
};

pub const GET_MANUSCRIPT_TREE_PATH: &str = GET_MANUSCRIPT_TREE.path;
pub const GET_MANUSCRIPT_TREE_METHOD: &str = GET_MANUSCRIPT_TREE.method.as_str();

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ManuscriptChapterNode {
    pub chapter_id: String,
    pub title: String,
    pub order: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ManuscriptVolumeNode {
    pub volume_id: String,
    pub title: String,
    pub order: String,
    pub chapters: Vec<ManuscriptChapterNode>,
}

/// One Chapter that the author can restore.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct DeletedChapterNode {
    pub chapter_id: String,
    pub volume_id: String,
    pub title: String,
    pub character_count: String,
    pub deleted_at: String,
    // The Chapter directly after it in its Volume. It can be a deleted Chapter too. The last one has none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub next_chapter_id: Option<String>,
}

/// One Volume that the author can restore. It comes back empty, or with a Chapter of it.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct DeletedVolumeNode {
    pub volume_id: String,
    pub title: String,
    // The Volume directly after it, also a deleted one. The last one has none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub next_volume_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct DeletedManuscriptNodes {
    // The latest delete comes first.
    pub chapters: Vec<DeletedChapterNode>,
    pub volumes: Vec<DeletedVolumeNode>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct GetManuscriptTreeResponse {
    pub schema_id: String,
    pub correlation_id: String,
    #[ts(type = "ProjectScope")]
    pub project_scope: ProjectScope,
    pub tree_revision: String,
    #[ts(type = "SnapshotDescriptor")]
    pub snapshot: SnapshotDescriptor,
    pub volumes: Vec<ManuscriptVolumeNode>,
    // Only for a Project with no Current Chapter, because it has no Editor Session that gives it (ADR 0155).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub author_undo_frontier_sequence: Option<String>,
    // Only for a Project with a deleted Chapter or Volume.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub deleted: Option<DeletedManuscriptNodes>,
}
