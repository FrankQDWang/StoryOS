//! The row of the replacement of each match in the operation table.

use ts_rs::TS;

use super::{
    Edit, Fixture, Headers, OperationRow, Patch, SCHEMA_ID, SchemaSource, SchemaSources, U64, UUID,
    raw_schema,
};
use crate::release1_operation_registry::RegisteredOperation;
use crate::release1_replace_all_matches::{
    REPLACE_ALL_MATCHES, ReplaceAllMatchesEffect, ReplaceAllMatchesInput,
    ReplaceAllMatchesNoEffectReason, ReplaceAllMatchesRefusalReason, ReplaceAllMatchesRequest,
    ReplaceAllMatchesResponse,
};

pub(super) const REPLACE_ALL_MATCHES_ROW: OperationRow = OperationRow {
    operation: RegisteredOperation::command(&REPLACE_ALL_MATCHES),
    summary: "Replace each match of one text in the manuscript",
    headers: Headers::COMMAND,
    schemas: SchemaSources::new(
        SchemaSource::typed(
            "replace-all-matches-request",
            raw_schema::<ReplaceAllMatchesRequest>,
            "StoryOS Replace All Matches Request",
            REPLACE_ALL_MATCHES_REQUEST,
        ),
        SchemaSource::typed(
            "replace-all-matches-response",
            raw_schema::<ReplaceAllMatchesResponse>,
            "StoryOS Replace All Matches Response",
            REPLACE_ALL_MATCHES_RESPONSE,
        ),
    ),
    typescript: &[
        ReplaceAllMatchesInput::decl,
        ReplaceAllMatchesRequest::decl,
        ReplaceAllMatchesNoEffectReason::decl,
        ReplaceAllMatchesRefusalReason::decl,
        ReplaceAllMatchesEffect::decl,
        ReplaceAllMatchesResponse::decl,
    ],
    fixture: Fixture::Json(
        r#"{
      "author_command_admission_id": "018f0000-0000-7001-8000-000000000c22",
      "command_id": "018f0000-0000-7001-8000-000000000c21",
      "correlation_id": "018f0000-0000-7001-8000-000000000c20",
      "effect": {
        "author_action_sequence": "4",
        "kept_block_ids": ["018f0000-0000-7001-8000-000000000c31"],
        "kind": "authoritative_applied",
        "project_activity_position": "7",
        "replaced_count": "3"
      },
      "project": {
        "open": {
          "current_chapter_id": "018f0000-0000-7001-8000-000000000003",
          "kind": "current_chapter"
        },
        "project_id": "018f0000-0000-7001-8000-000000000002",
        "title": "Project A"
      },
      "project_scope": {
        "owner_user_id": "018f0000-0000-7001-8000-000000000001",
        "project_id": "018f0000-0000-7001-8000-000000000002"
      },
      "receipt": {
        "artifact_lifecycle_event_refs": [],
        "author_action_sequence": "4",
        "author_command_admission_id": "018f0000-0000-7001-8000-000000000c22",
        "authoritative_commit_ids": [
          "018f0000-0000-7001-8000-000000000c41",
          "018f0000-0000-7001-8000-000000000c42"
        ],
        "authoritative_revision_ids": [
          "018f0000-0000-7001-8000-000000000c51",
          "018f0000-0000-7001-8000-000000000c52"
        ],
        "command_digest": {
          "algorithm": "sha256",
          "profile": "storyos.command.replaceAllMatches.jcs.v1",
          "value_hex_lowercase": "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
        },
        "command_kind": "replaceAllMatches",
        "condition_refs": [],
        "created_at": "2026-12-31T12:00:00.000Z",
        "draft_artifact_refs": [],
        "expected_heads": [],
        "idempotency_key": "018f0000-0000-7001-8000-000000000c24",
        "prior_heads": [
          "018f0000-0000-7001-8000-000000000004",
          "018f0000-0000-7001-8000-000000000c62"
        ],
        "producer_cause": "author_command_admission",
        "project_scope": {
          "owner_user_id": "018f0000-0000-7001-8000-000000000001",
          "project_id": "018f0000-0000-7001-8000-000000000002"
        },
        "proposal_revision_ids": [],
        "receipt_id": "018f0000-0000-7001-8000-000000000c23",
        "result": "authoritative_applied",
        "resulting_heads": [
          "018f0000-0000-7001-8000-000000000c51",
          "018f0000-0000-7001-8000-000000000c52"
        ]
      },
      "schema_id": "storyos.command.replace-all-matches.response.v1"
    }"#,
    ),
};

/// The length limit of the two texts, in the characters of a JSON Schema.
const TEXT_LENGTH: Edit = Edit::MaxLength(1024);

const REPLACE_ALL_MATCHES_REQUEST: &[Patch] = &[
    Patch(
        UUID,
        &[
            "/$defs/ReplaceAllMatchesInput/properties/correlation_id",
            "/$defs/ReplaceAllMatchesInput/properties/editor_session_id",
        ],
    ),
    Patch(
        UUID,
        &["/$defs/ReplacementPlacesSource/oneOf/0/properties/tool_call_id"],
    ),
    Patch(
        Edit::MinLength(1),
        &["/$defs/ReplacementPlacesSource/oneOf/1/properties/text"],
    ),
    Patch(
        TEXT_LENGTH,
        &[
            "/$defs/ReplacementPlacesSource/oneOf/1/properties/replacement",
            "/$defs/ReplacementPlacesSource/oneOf/1/properties/text",
        ],
    ),
    Patch(SCHEMA_ID, &["/properties/command_schema"]),
];

const REPLACE_ALL_MATCHES_RESPONSE: &[Patch] = &[
    Patch(
        UUID,
        &[
            "/properties/author_command_admission_id",
            "/properties/command_id",
            "/properties/correlation_id",
            "/$defs/ReplaceAllMatchesEffect/oneOf/2/properties/chapter_id",
        ],
    ),
    Patch(
        U64,
        &[
            "/$defs/EditorBaseSnapshot/properties/project_activity_position",
            "/$defs/EditorSessionBinding/properties/client_session_generation",
            "/$defs/ReplaceAllMatchesEffect/oneOf/0/properties/author_action_sequence",
            "/$defs/ReplaceAllMatchesEffect/oneOf/0/properties/project_activity_position",
            "/$defs/ReplaceAllMatchesEffect/oneOf/0/properties/replaced_count",
        ],
    ),
    Patch(SCHEMA_ID, &["/properties/schema_id"]),
];
