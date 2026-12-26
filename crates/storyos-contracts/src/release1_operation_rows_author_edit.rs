//! The rows of the Author Edit and Author Undo operations in the operation table.

use ts_rs::TS;

use super::{
    Fixture, Headers, OperationRow, Patch, SCHEMA_ID, SchemaSource, SchemaSources, U64, UUID,
    raw_schema,
};
use crate::release1_author_edit::{
    APPLY_AUTHOR_EDIT, ApplyAuthorEditEffect, ApplyAuthorEditRequest, ApplyAuthorEditResponse,
    AuthorEditConflictReason, AuthorEditPrimitive, AuthorEditProposalTarget,
    AuthorEditRefusalReason, AuthorEditUnit, DomainReceipt, DomainReceiptCommandKind,
    DomainReceiptProducerCause, DomainReceiptResult, NoEffectReason, SelectionSnapshot,
};
use crate::release1_operation_registry::{ClientOverride, RegisteredOperation};
use crate::release1_project_activity::ProjectActivityKind;
use crate::release1_route_catalog::{
    ActionClass, Admission, Binding, EditorRule, ErrorProfile, Idempotency, OperationCatalog,
    Owner, Settlement,
};
use crate::release1_undo_latest_author_action::{
    UNDO_LATEST_AUTHOR_ACTION, UndoLatestAuthorActionConflictReason, UndoLatestAuthorActionEffect,
    UndoLatestAuthorActionInput, UndoLatestAuthorActionRequest, UndoLatestAuthorActionResponse,
    UndoLatestAuthorActionUnavailableReason,
};

pub(super) const APPLY_AUTHOR_EDIT_ROW: OperationRow = OperationRow {
    operation: RegisteredOperation::command(
        &APPLY_AUTHOR_EDIT,
        &[
            "server_derived_project_scope",
            "strict_origin",
            "protected_client_session_binding",
            "project_command_challenge",
            "session_scope_join",
            "expected_authoritative_head",
        ],
        OperationCatalog::new(
            "manuscript:apply-author-edit",
            Owner::Core,
            Binding {
                action_class: ActionClass::DirectEditorAction,
                admission: Admission::AuthorCommand,
                editor: EditorRule::Required,
                idempotency: Idempotency::HeaderAndAdmissionRecord,
                settlement: Settlement::CommittedOrReconfirmation,
                error_profile: ErrorProfile::EditorCommand,
            },
        )
        .activity(&[ProjectActivityKind::AuthoritativeAuthorEditApplied], &[])
        .notes(APPLY_AUTHOR_EDIT_NOTES),
    )
    .client(ClientOverride::OptionalAntiForgery),
    summary: "Settle one direct Author Edit",
    headers: Headers::NONE
        .origin()
        .idempotency_key()
        .optional_anti_forgery()
        .retry_after(),
    schemas: SchemaSources::new(
        SchemaSource::typed(
            "apply-author-edit-request",
            raw_schema::<ApplyAuthorEditRequest>,
            "StoryOS Apply Author Edit Request",
            APPLY_AUTHOR_EDIT_REQUEST,
        ),
        SchemaSource::typed(
            "apply-author-edit-response",
            raw_schema::<ApplyAuthorEditResponse>,
            "StoryOS Apply Author Edit Response",
            APPLY_AUTHOR_EDIT_RESPONSE,
        ),
    ),
    typescript: &[
        AuthorEditPrimitive::decl,
        SelectionSnapshot::decl,
        AuthorEditUnit::decl,
        AuthorEditProposalTarget::decl,
        ApplyAuthorEditRequest::decl,
        DomainReceiptCommandKind::decl,
        DomainReceiptProducerCause::decl,
        DomainReceiptResult::decl,
        DomainReceipt::decl,
        NoEffectReason::decl,
        AuthorEditConflictReason::decl,
        AuthorEditRefusalReason::decl,
        ApplyAuthorEditEffect::decl,
        ApplyAuthorEditResponse::decl,
    ],
    fixture: Fixture::Json(
        r#"{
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
      "schema_id": "storyos.command.apply-author-edit.response.v3",
      "editor_session_state": {
        "author_undo_frontier_sequence": "1",
        "base_snapshot": {
          "authoritative_head_revision_id": "018f0000-0000-7001-8000-000000000034",
          "chapter_id": "018f0000-0000-7001-8000-000000000003",
          "created_at": "2026-08-15T08:00:00.000Z",
          "materialized_payload_digest": {
            "algorithm": "sha256",
            "profile": "storyos.canonical-payload.sha256.v1",
            "value_hex_lowercase": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
          },
          "materialized_revision": {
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
          "observed_ownership_partition": "authoritative",
          "project_activity_position": "1",
          "proposal_head_revision_ids": [],
          "snapshot_id": "018f0000-0000-7001-8000-000000000038",
          "target_refs": ["manuscript:018f0000-0000-7001-8000-000000000003"]
        },
        "editor_session": {
          "client_contract_revision": "storyos.web-client.release-1.v3",
          "client_session_binding_ref": "binding:7af2",
          "client_session_generation": "1",
          "disposition": "open",
          "editor_session_id": "018f0000-0000-7001-8000-000000000021",
          "opened_at": "2026-08-13T08:00:00.000Z",
          "security_policy_revision": "storyos.web-security-policy.release-1.v1"
        }
      }
    }"#,
    ),
};

pub(super) const UNDO_LATEST_AUTHOR_ACTION_ROW: OperationRow = OperationRow {
    operation: RegisteredOperation::command(
        &UNDO_LATEST_AUTHOR_ACTION,
        &[
            "server_derived_project_scope",
            "project_active",
            "session_scope_join",
            "author_undo_frontier_exact",
            "expected_authoritative_head",
        ],
        OperationCatalog::new(
            "author-action:undo",
            Owner::Core,
            // A Project with no Current Chapter has no Editor Session (ADR 0155).
            Binding {
                editor: EditorRule::Optional,
                ..Binding::EDITOR_COMMAND
            },
        )
        .notes(UNDO_LATEST_AUTHOR_ACTION_NOTES),
    )
    .client(ClientOverride::OptionalAntiForgery),
    summary: "Undo one exact admitted Author Action",
    headers: Headers::NONE
        .origin()
        .idempotency_key()
        .optional_anti_forgery()
        .retry_after(),
    schemas: SchemaSources::new(
        SchemaSource::typed(
            "undo-latest-author-action-request",
            raw_schema::<UndoLatestAuthorActionRequest>,
            "StoryOS Undo Latest Author Action Request",
            UNDO_LATEST_AUTHOR_ACTION_REQUEST,
        ),
        SchemaSource::typed(
            "undo-latest-author-action-response",
            raw_schema::<UndoLatestAuthorActionResponse>,
            "StoryOS Undo Latest Author Action Response",
            UNDO_LATEST_AUTHOR_ACTION_RESPONSE,
        ),
    ),
    typescript: &[
        UndoLatestAuthorActionInput::decl,
        UndoLatestAuthorActionRequest::decl,
        UndoLatestAuthorActionConflictReason::decl,
        UndoLatestAuthorActionUnavailableReason::decl,
        UndoLatestAuthorActionEffect::decl,
        UndoLatestAuthorActionResponse::decl,
    ],
    fixture: Fixture::Json(
        r#"{
      "author_command_admission_id": "018f0000-0000-7001-8000-000000000932",
      "command_id": "018f0000-0000-7001-8000-000000000931",
      "correlation_id": "018f0000-0000-7001-8000-000000000930",
      "effect": {
        "author_action_sequence": "2",
        "authoritative_commit_id": "018f0000-0000-7001-8000-000000000807",
        "authoritative_revision": {
          "blocks": [
            {
              "block_kind": "paragraph",
              "manuscript_block_id": "018f0000-0000-7001-8000-000000000808",
              "text": "Hello"
            }
          ],
          "body": "Hello",
          "revision_id": "018f0000-0000-7001-8000-000000000806"
        },
        "kind": "compensated",
        "project_activity_position": "3",
        "source_sequence": "1"
      },
      "project": {
        "open": {
          "current_chapter_id": "018f0000-0000-7001-8000-000000000803",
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
        "author_action_sequence": "2",
        "author_command_admission_id": "018f0000-0000-7001-8000-000000000932",
        "authoritative_commit_ids": ["018f0000-0000-7001-8000-000000000807"],
        "authoritative_revision_ids": ["018f0000-0000-7001-8000-000000000806"],
        "command_digest": {
          "algorithm": "sha256",
          "profile": "storyos.command.undoLatestAuthorAction.jcs.v1",
          "value_hex_lowercase": "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd"
        },
        "command_kind": "undoLatestAuthorAction",
        "condition_refs": [],
        "created_at": "2026-08-30T12:00:00.000Z",
        "draft_artifact_refs": [],
        "expected_heads": ["018f0000-0000-7001-8000-000000000805"],
        "idempotency_key": "018f0000-0000-7001-8000-000000000934",
        "prior_heads": ["018f0000-0000-7001-8000-000000000805"],
        "producer_cause": "author_command_admission",
        "project_scope": {
          "owner_user_id": "018f0000-0000-7001-8000-000000000001",
          "project_id": "018f0000-0000-7001-8000-000000000002"
        },
        "proposal_revision_ids": [],
        "receipt_id": "018f0000-0000-7001-8000-000000000933",
        "result": "authoritative_applied",
        "resulting_heads": ["018f0000-0000-7001-8000-000000000806"]
      },
      "schema_id": "storyos.command.undo-latest-author-action.response.v1"
    }"#,
    ),
};

const APPLY_AUTHOR_EDIT_NOTES: &str = "This is the only author-edit ingress. Core classifies the whole command as AuthoritativeApplied, ProposalRevised, Refused, Conflicted, or NoEffect. The Web Client never chooses an authoritative-vs-Proposal route. A command with no anti-forgery header gets its Command Challenge from the Server in the same request (ADR 0160). A current single match may settle directly; selected multi-match or cross-location replacement remains on this route and is classified as a Core Proposal.";

const UNDO_LATEST_AUTHOR_ACTION_NOTES: &str = "A command with no anti-forgery header gets its Command Challenge from the Server in the same request (ADR 0160). The same command again with the same key has one effect and one Receipt.";

const APPLY_AUTHOR_EDIT_REQUEST: &[Patch] = &[Patch(U64, &["/properties/local_intent_sequence"])];

const APPLY_AUTHOR_EDIT_RESPONSE: &[Patch] = &[Patch(
    U64,
    &[
        "/$defs/ApplyAuthorEditEffect/oneOf/0/properties/author_action_sequence",
        "/$defs/ApplyAuthorEditEffect/oneOf/0/properties/project_activity_position",
        "/$defs/ApplyAuthorEditEffect/oneOf/1/properties/author_action_sequence",
        "/$defs/EditorBaseSnapshot/properties/project_activity_position",
        "/$defs/EditorSessionBinding/properties/client_session_generation",
        "/properties/local_intent_sequence",
    ],
)];

const UNDO_LATEST_AUTHOR_ACTION_REQUEST: &[Patch] = &[
    Patch(
        UUID,
        &[
            "/$defs/UndoLatestAuthorActionInput/properties/correlation_id",
            "/$defs/UndoLatestAuthorActionInput/properties/editor_session_id",
            "/$defs/UndoLatestAuthorActionInput/properties/expected_authoritative_revision_id",
        ],
    ),
    Patch(SCHEMA_ID, &["/properties/command_schema"]),
];

const UNDO_LATEST_AUTHOR_ACTION_RESPONSE: &[Patch] = &[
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
