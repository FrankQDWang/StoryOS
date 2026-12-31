//! The row of the restore of a deleted Chapter or Volume in the operation table.

use ts_rs::TS;

use super::{
    Fixture, Headers, OperationRow, Patch, SCHEMA_ID, SchemaSource, SchemaSources, U64, UUID,
    raw_schema,
};
use crate::release1_operation_registry::RegisteredOperation;
use crate::release1_restore_manuscript_object::{
    RESTORE_MANUSCRIPT_OBJECT, RestoreManuscriptObjectConflictReason,
    RestoreManuscriptObjectEffect, RestoreManuscriptObjectInput,
    RestoreManuscriptObjectNoEffectReason, RestoreManuscriptObjectRefusalReason,
    RestoreManuscriptObjectRequest, RestoreManuscriptObjectResponse,
};

pub(super) const RESTORE_MANUSCRIPT_OBJECT_ROW: OperationRow = OperationRow {
    operation: RegisteredOperation::command(&RESTORE_MANUSCRIPT_OBJECT),
    summary: "Restore one deleted Chapter or Volume",
    headers: Headers::COMMAND,
    schemas: SchemaSources::new(
        SchemaSource::typed(
            "restore-manuscript-object-request",
            raw_schema::<RestoreManuscriptObjectRequest>,
            "StoryOS Restore Manuscript Object Request",
            RESTORE_MANUSCRIPT_OBJECT_REQUEST,
        ),
        SchemaSource::typed(
            "restore-manuscript-object-response",
            raw_schema::<RestoreManuscriptObjectResponse>,
            "StoryOS Restore Manuscript Object Response",
            RESTORE_MANUSCRIPT_OBJECT_RESPONSE,
        ),
    ),
    typescript: &[
        RestoreManuscriptObjectInput::decl,
        RestoreManuscriptObjectRequest::decl,
        RestoreManuscriptObjectNoEffectReason::decl,
        RestoreManuscriptObjectConflictReason::decl,
        RestoreManuscriptObjectRefusalReason::decl,
        RestoreManuscriptObjectEffect::decl,
        RestoreManuscriptObjectResponse::decl,
    ],
    fixture: Fixture::Json(
        r#"{
      "author_command_admission_id": "018f0000-0000-7001-8000-000000000b22",
      "command_id": "018f0000-0000-7001-8000-000000000b21",
      "correlation_id": "018f0000-0000-7001-8000-000000000b20",
      "effect": {
        "kind": "authoritative_applied",
        "manuscript_object_id": "018f0000-0000-7001-8000-000000000917",
        "project_activity_position": "6",
        "tree_revision": "6",
        "volume_id": "018f0000-0000-7001-8000-000000000815"
      },
      "project": {
        "open": {
          "current_chapter_id": "018f0000-0000-7001-8000-000000000916",
          "kind": "current_chapter"
        },
        "project_id": "018f0000-0000-7001-8000-000000000201",
        "title": "Empty Novel"
      },
      "project_scope": {
        "owner_user_id": "018f0000-0000-7001-8000-000000000001",
        "project_id": "018f0000-0000-7001-8000-000000000201"
      },
      "receipt": {
        "artifact_lifecycle_event_refs": [],
        "author_action_sequence": null,
        "author_command_admission_id": "018f0000-0000-7001-8000-000000000b22",
        "authoritative_commit_ids": [],
        "authoritative_revision_ids": [],
        "command_digest": {
          "algorithm": "sha256",
          "profile": "storyos.command.restoreManuscriptObject.jcs.v1",
          "value_hex_lowercase": "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
        },
        "command_kind": "restoreManuscriptObject",
        "condition_refs": [],
        "created_at": "2026-08-27T12:00:00.000Z",
        "draft_artifact_refs": [],
        "expected_heads": [],
        "idempotency_key": "018f0000-0000-7001-8000-000000000b24",
        "prior_heads": [],
        "producer_cause": "author_command_admission",
        "project_scope": {
          "owner_user_id": "018f0000-0000-7001-8000-000000000001",
          "project_id": "018f0000-0000-7001-8000-000000000201"
        },
        "proposal_revision_ids": [],
        "receipt_id": "018f0000-0000-7001-8000-000000000b23",
        "result": "authoritative_applied",
        "resulting_heads": []
      },
      "schema_id": "storyos.command.restore-manuscript-object.response.v1"
    }"#,
    ),
};

const RESTORE_MANUSCRIPT_OBJECT_REQUEST: &[Patch] = &[
    Patch(
        UUID,
        &["/$defs/RestoreManuscriptObjectInput/properties/correlation_id"],
    ),
    Patch(
        U64,
        &["/$defs/RestoreManuscriptObjectInput/properties/expected_tree_revision"],
    ),
    Patch(SCHEMA_ID, &["/properties/command_schema"]),
];

const RESTORE_MANUSCRIPT_OBJECT_RESPONSE: &[Patch] = &[
    Patch(
        UUID,
        &[
            "/properties/author_command_admission_id",
            "/properties/command_id",
            "/properties/correlation_id",
        ],
    ),
    Patch(SCHEMA_ID, &["/properties/schema_id"]),
];
