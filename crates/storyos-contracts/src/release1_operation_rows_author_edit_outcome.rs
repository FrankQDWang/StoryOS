//! The rows of the Author Edit outcome Query and of the close of an Author Edit key in the operation table.

use ts_rs::TS;

use super::{
    DATE_TIME, Fixture, Headers, NO_PATCHES, OperationRow, Patch, SchemaSource, SchemaSources, U64,
    raw_schema,
};
use crate::release1_author_edit_outcome::{
    ApplyAuthorEditOutcome, ApplyAuthorEditReconfirmationReason, ApplyAuthorEditRejectionReason,
    ApplyAuthorEditUnknownObservation, CLOSE_AUTHOR_EDIT_KEY, CloseAuthorEditKeyRequest,
    CloseAuthorEditKeyResponse, CommittedApplyAuthorEdit, GET_APPLY_AUTHOR_EDIT_OUTCOME,
    GetApplyAuthorEditOutcomeRequest, GetApplyAuthorEditOutcomeResponse,
};
use crate::release1_operation_registry::{ClientOverride, RegisteredOperation};
use crate::release1_route_catalog::{
    ActionClass, Admission, Binding, EditorRule, ErrorProfile, Idempotency, OperationCatalog,
    Owner, Settlement,
};

pub(super) const GET_APPLY_AUTHOR_EDIT_OUTCOME_ROW: OperationRow = OperationRow {
    operation: RegisteredOperation::query(
        &GET_APPLY_AUTHOR_EDIT_OUTCOME,
        &[
            "server_derived_project_scope",
            "sensitive_safe_read_origin",
            "protected_client_session_binding",
            "idempotency_key",
            "project_command_challenge_proof_of_a_requested_challenge",
            "receipt_first_settlement_validation",
        ],
        OperationCatalog::new(
            "apply-author-edit-outcome:read-by-idempotency-proof",
            Owner::Admission,
            Binding {
                action_class: ActionClass::None,
                admission: Admission::Query,
                editor: EditorRule::Required,
                idempotency: Idempotency::None,
                settlement: Settlement::Read,
                error_profile: ErrorProfile::QueryCanonical,
            },
        )
        .visibility(GET_APPLY_AUTHOR_EDIT_OUTCOME_VISIBILITY)
        .notes(GET_APPLY_AUTHOR_EDIT_OUTCOME_NOTES)
        .query_proof(&[
            ("identity", "apply_author_edit_idempotency_key"),
            ("header", "X-StoryOS-Anti-Forgery"),
            ("header_presence", "only_after_a_challenge_request"),
            ("source", "original_project_command_challenge_nonce"),
            ("url", "forbidden"),
            ("response", "forbidden"),
            ("consumption", "none"),
            ("cache_control", "no-store"),
        ]),
    )
    .client(ClientOverride::Source {
        client: get_apply_author_edit_outcome_client_source,
        declaration: "export declare function getApplyAuthorEditOutcome(options: StoryOSQueryOptions & { projectId: string; idempotencyKey: string; antiForgery?: string }): Promise<GetApplyAuthorEditOutcomeResponse>;\n",
    }),
    summary: "Read one exact Apply Author Edit outcome",
    headers: Headers::NONE.optional_anti_forgery().no_store(),
    schemas: SchemaSources::get(
        SchemaSource::typed("apply-author-edit-outcome-response", raw_schema::<GetApplyAuthorEditOutcomeResponse>, "StoryOS Apply Author Edit Outcome Response", GET_APPLY_AUTHOR_EDIT_OUTCOME_RESPONSE),
    ),
    typescript: &[GetApplyAuthorEditOutcomeRequest::decl, ApplyAuthorEditRejectionReason::decl, ApplyAuthorEditReconfirmationReason::decl, ApplyAuthorEditUnknownObservation::decl, CommittedApplyAuthorEdit::decl, ApplyAuthorEditOutcome::decl, GetApplyAuthorEditOutcomeResponse::decl],
    fixture: Fixture::Json(r#"{
      "correlation_id": "018f0000-0000-7001-8000-000000000081",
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
      "schema_id": "storyos.query.apply-author-edit-outcome.response.v2"
    }"#),
};

pub(super) const CLOSE_AUTHOR_EDIT_KEY_ROW: OperationRow = OperationRow {
    operation: RegisteredOperation::challenge(
        &CLOSE_AUTHOR_EDIT_KEY,
        &[
            "server_derived_project_scope",
            "strict_origin",
            "protected_client_session_binding",
            "idempotency_key",
            "exact_command_digest",
        ],
        OperationCatalog::new(
            "challenge:close-author-edit-key",
            Owner::Admission,
            Binding {
                idempotency: Idempotency::PathKeyAndChallenge,
                ..Binding::CHALLENGE
            },
        )
        .notes(CLOSE_AUTHOR_EDIT_KEY_NOTES),
    ),
    summary: "Close the idempotency key of one Apply Author Edit",
    headers: Headers::NONE.origin().retry_after(),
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
            GET_APPLY_AUTHOR_EDIT_OUTCOME_RESPONSE,
        ),
    ),
    typescript: &[
        CloseAuthorEditKeyRequest::decl,
        CloseAuthorEditKeyResponse::decl,
    ],
    fixture: Fixture::Json(
        r#"{
      "correlation_id": "018f0000-0000-7001-8000-000000000082",
      "outcome": {
        "outcome_kind": "rejected",
        "reason": "challenge_expired_unconsumed"
      },
      "project_scope": {
        "owner_user_id": "018f0000-0000-7001-8000-000000000001",
        "project_id": "018f0000-0000-7001-8000-000000000002"
      },
      "schema_id": "storyos.command.close-author-edit-key.response.v1"
    }"#,
    ),
};

const CLOSE_AUTHOR_EDIT_KEY_NOTES: &str = "Closes the idempotency key of one Apply Author Edit before the client puts its text at another place (ADR 0160). An unused key gets an expired Command Challenge, so a later arrival of the command is refused and the outcome is Rejected. A used key does not change. The response is the current outcome of getApplyAuthorEditOutcome. For a command with no Admission, only Rejected proves that it can never apply; a Problem response or no response proves nothing. The close of a new key counts in the rate window. Creates no Admission or Receipt of its own.";

const GET_APPLY_AUTHOR_EDIT_OUTCOME_NOTES: &str = "The protected Web Client may call this exact named GET after the first applyAuthorEdit acknowledgement is absent. It uses the client-first idempotency key. After a Command Challenge request it also uses the original challenge nonce, only as a protected header, never as a URL or response value. A command with no Command Challenge request has no nonce in the client, so the Query takes no header and compares only the Client Session binding (ADR 0160). Committed reuses the exact Receipt-backed response-v2 settlement; Rejected requires an expired unconsumed challenge under the arbiter locks; RequiresReconfirmation is the terminal no-Receipt settlement for an expired, binding-changed, or unrecoverable open Admission; StillUnknown grants no success and is not the durable Admission outcome_unknown condition: ChallengeIssued permits the same command again with the same key, and AdmissionCommitted permits only another Query. The route is not applyAuthorEdit.settlement_query and creates no Admission, Command, idempotency record, or nonce. When the Query observes a clean open Admission, the Server may complete the already-admitted direct_editor_action or append RequiresReconfirmation.";

const GET_APPLY_AUTHOR_EDIT_OUTCOME_VISIBILITY: &str = "returns the current durable outcome; completing an already-admitted command may append that command's Receipt and Activity; this Query allocates no new command identity";

fn get_apply_author_edit_outcome_client_source() -> String {
    let path = GET_APPLY_AUTHOR_EDIT_OUTCOME
        .path
        .replace("{project_id}", "${encodeURIComponent(projectId)}")
        .replace("{idempotency_key}", "${encodeURIComponent(idempotencyKey)}");
    format!(
        concat!(
            "\nexport async function getApplyAuthorEditOutcome({{ projectId, idempotencyKey, antiForgery, ...options }} = {{}}) {{\n",
            "  if (typeof projectId !== \"string\" || projectId.length === 0) throw new TypeError(\"getApplyAuthorEditOutcome requires projectId\");\n",
            "  if (typeof idempotencyKey !== \"string\") throw new TypeError(\"getApplyAuthorEditOutcome requires an idempotency key\");\n",
            "  const queryHeaders = typeof antiForgery === \"string\" ? {{ \"x-storyos-anti-forgery\": antiForgery }} : {{}};\n",
            "  return queryJson({{ ...options, path: `{}`, queryHeaders }});\n",
            "}}\n",
        ),
        path,
    )
}

const GET_APPLY_AUTHOR_EDIT_OUTCOME_RESPONSE: &[Patch] = &[
    Patch(
        U64,
        &[
            "/$defs/ApplyAuthorEditEffect/oneOf/0/properties/author_action_sequence",
            "/$defs/ApplyAuthorEditEffect/oneOf/0/properties/project_activity_position",
            "/$defs/ApplyAuthorEditEffect/oneOf/1/properties/author_action_sequence",
            "/$defs/CommittedApplyAuthorEdit/properties/local_intent_sequence",
        ],
    ),
    Patch(
        DATE_TIME,
        &["/$defs/ApplyAuthorEditUnknownObservation/oneOf/0/properties/expires_at"],
    ),
];
