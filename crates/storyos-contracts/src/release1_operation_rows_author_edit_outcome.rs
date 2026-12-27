//! The row of the close of an Author Edit key in the operation table.

use ts_rs::TS;

use super::{
    Fixture, Headers, NO_PATCHES, OperationRow, Patch, SchemaSource, SchemaSources, U64, raw_schema,
};
use crate::release1_author_edit_outcome::{
    ApplyAuthorEditOutcome, ApplyAuthorEditRejectionReason, CLOSE_AUTHOR_EDIT_KEY,
    CloseAuthorEditKeyRequest, CloseAuthorEditKeyResponse, CommittedApplyAuthorEdit,
};
use crate::release1_operation_registry::RegisteredOperation;
use crate::release1_route_catalog::{
    ActionClass, Admission, Binding, EditorRule, ErrorProfile, Idempotency, OperationCatalog,
    Owner, Settlement,
};

pub(super) const CLOSE_AUTHOR_EDIT_KEY_ROW: OperationRow = OperationRow {
    operation: RegisteredOperation::command_key(
        &CLOSE_AUTHOR_EDIT_KEY,
        &[
            "server_derived_project_scope",
            "strict_origin",
            "protected_client_session_binding",
            "idempotency_key",
            "exact_command_digest",
        ],
        OperationCatalog::new(
            "apply-author-edit-outcome:close-key",
            Owner::Admission,
            Binding {
                action_class: ActionClass::None,
                admission: Admission::CommandKey,
                editor: EditorRule::Unbound,
                idempotency: Idempotency::PathKey,
                settlement: Settlement::KeyOutcome,
                error_profile: ErrorProfile::CommandKey,
            },
        )
        .notes(CLOSE_AUTHOR_EDIT_KEY_NOTES),
    ),
    summary: "Close the idempotency key of one Apply Author Edit",
    headers: Headers::NONE.origin(),
    schemas: SchemaSources::new(
        SchemaSource::typed(
            "close-author-edit-key-request",
            raw_schema::<CloseAuthorEditKeyRequest>,
            "StoryOS Close Author Edit Key Request",
            NO_PATCHES,
        ),
        SchemaSource::typed(
            "close-author-edit-key-response",
            raw_schema::<CloseAuthorEditKeyResponse>,
            "StoryOS Close Author Edit Key Response",
            CLOSE_AUTHOR_EDIT_KEY_RESPONSE,
        ),
    ),
    typescript: &[
        ApplyAuthorEditRejectionReason::decl,
        CommittedApplyAuthorEdit::decl,
        ApplyAuthorEditOutcome::decl,
        CloseAuthorEditKeyRequest::decl,
        CloseAuthorEditKeyResponse::decl,
    ],
    fixture: Fixture::Json(
        r#"{
      "correlation_id": "018f0000-0000-7001-8000-000000000082",
      "outcome": {
        "outcome_kind": "committed",
        "response": {
          "author_command_admission_id": "018f0000-0000-7001-8000-000000000032",
          "command_id": "018f0000-0000-7001-8000-000000000031",
          "completed_intent_record_id": "018f0000-0000-7001-8000-000000000036",
          "correlation_id": "018f0000-0000-7001-8000-000000000030",
          "effect": {
            "author_action_sequence": "1",
            "authoritative_commit_id": "018f0000-0000-7001-8000-000000000035",
            "authoritative_revision": {
              "blocks": [
                {
                  "block_kind": "paragraph",
                  "manuscript_block_id": "018f0000-0000-7001-8000-0000000000b1",
                  "text": "雨落在窗沿。"
                }
              ],
              "body": "雨落在窗沿。",
              "revision_id": "018f0000-0000-7001-8000-000000000034"
            },
            "kind": "authoritative_applied",
            "project_activity_position": "1"
          },
          "local_intent_sequence": "1",
          "project_scope": {
            "owner_user_id": "018f0000-0000-7001-8000-000000000001",
            "project_id": "018f0000-0000-7001-8000-000000000002"
          },
          "receipt": {
            "artifact_lifecycle_event_refs": [],
            "author_action_sequence": "1",
            "author_command_admission_id": "018f0000-0000-7001-8000-000000000032",
            "authoritative_commit_ids": ["018f0000-0000-7001-8000-000000000035"],
            "authoritative_revision_ids": ["018f0000-0000-7001-8000-000000000034"],
            "command_digest": {
              "algorithm": "sha256",
              "profile": "storyos.command.applyAuthorEdit.jcs.v1",
              "value_hex_lowercase": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
            },
            "command_kind": "applyAuthorEdit",
            "condition_refs": [],
            "created_at": "2026-08-15T08:00:00.000Z",
            "draft_artifact_refs": [],
            "expected_heads": ["018f0000-0000-7001-8000-000000000004"],
            "idempotency_key": "018f0000-0000-7001-8000-000000000037",
            "prior_heads": ["018f0000-0000-7001-8000-000000000004"],
            "producer_cause": "author_command_admission",
            "project_scope": {
              "owner_user_id": "018f0000-0000-7001-8000-000000000001",
              "project_id": "018f0000-0000-7001-8000-000000000002"
            },
            "proposal_revision_ids": [],
            "receipt_id": "018f0000-0000-7001-8000-000000000033",
            "result": "authoritative_applied",
            "resulting_heads": ["018f0000-0000-7001-8000-000000000034"]
          },
          "schema_id": "storyos.command.apply-author-edit.response.v3"
        }
      },
      "project_scope": {
        "owner_user_id": "018f0000-0000-7001-8000-000000000001",
        "project_id": "018f0000-0000-7001-8000-000000000002"
      },
      "schema_id": "storyos.command.close-author-edit-key.response.v2"
    }"#,
    ),
};

const CLOSE_AUTHOR_EDIT_KEY_NOTES: &str = "Closes the idempotency key of one Apply Author Edit before the client puts its text at another place (ADR 0163). A key with no effect is closed, so a later arrival of the command is refused and the outcome is Rejected. A command of the key that runs ends first, and a used key does not change. The response is the outcome of the key after the close: Committed has the Receipt of the command. Only Rejected proves that the command can never apply; a Problem response or no response proves nothing. Creates no Admission or Receipt of its own.";

const CLOSE_AUTHOR_EDIT_KEY_RESPONSE: &[Patch] = &[Patch(
    U64,
    &[
        "/$defs/ApplyAuthorEditEffect/oneOf/0/properties/author_action_sequence",
        "/$defs/ApplyAuthorEditEffect/oneOf/0/properties/project_activity_position",
        "/$defs/ApplyAuthorEditEffect/oneOf/1/properties/author_action_sequence",
        "/$defs/CommittedApplyAuthorEdit/properties/local_intent_sequence",
    ],
)];
