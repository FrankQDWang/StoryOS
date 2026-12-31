//! The rows of the decisions about a replacement suggestion in the operation table.

use ts_rs::TS;

use super::{
    Edit, Fixture, Headers, OperationRow, Patch, SCHEMA_ID, SchemaSource, SchemaSources, UUID,
    apply_patches, raw_schema,
};
use crate::release1_operation_registry::RegisteredOperation;
use crate::release1_replacement_suggestion::{
    CHOOSE_REPLACEMENT_PLACE, ChooseReplacementPlaceConflictReason, ChooseReplacementPlaceEffect,
    ChooseReplacementPlaceInput, ChooseReplacementPlaceNoEffectReason,
    ChooseReplacementPlaceRequest, ChooseReplacementPlaceResponse, READ_REPLACEMENT_PLACES,
    REFUSE_REPLACEMENT, ReadReplacementPlacesRequest, ReadReplacementPlacesResponse,
    RefuseReplacementEffect, RefuseReplacementInput, RefuseReplacementRequest,
    RefuseReplacementResponse, ReplacementBlockInspect, ReplacementChapterInspect,
    ReplacementDecisionRefusalReason, ReplacementPairInspect, ReplacementPlaceInspect,
    ReplacementPlaceReason, ReplacementPlaceSide, ReplacementPlacesSource, ReplacementSearchChoice,
    ReplacementStateInspect,
};

pub(super) const READ_REPLACEMENT_PLACES_ROW: OperationRow = OperationRow {
    operation: RegisteredOperation::query(&READ_REPLACEMENT_PLACES),
    summary: "Read the places of a replacement in the manuscript",
    headers: Headers::NONE,
    schemas: SchemaSources::new(
        SchemaSource::typed(
            "replacement-places-request",
            raw_source_schema::<ReadReplacementPlacesRequest>,
            "StoryOS Replacement Places Request",
            READ_REPLACEMENT_PLACES_REQUEST,
        ),
        SchemaSource::typed(
            "replacement-places-response",
            raw_schema::<ReadReplacementPlacesResponse>,
            "StoryOS Replacement Places Response",
            READ_REPLACEMENT_PLACES_RESPONSE,
        ),
    ),
    typescript: &[
        ReplacementPairInspect::decl,
        ReplacementStateInspect::decl,
        ReplacementSearchChoice::decl,
        ReplacementPlacesSource::decl,
        ReadReplacementPlacesRequest::decl,
        ReplacementPlaceSide::decl,
        ReplacementPlaceReason::decl,
        ReplacementPlaceInspect::decl,
        ReplacementBlockInspect::decl,
        ReplacementChapterInspect::decl,
        ReadReplacementPlacesResponse::decl,
    ],
    fixture: Fixture::Json(
        r#"{
      "chapters": [
        {
          "blocks": [
            {
              "held": false,
              "manuscript_block_id": "018f0000-0000-7001-8000-000000000b05",
              "places": [
                {
                  "chosen": false,
                  "end": 2,
                  "pair": 0,
                  "reason": {"kind": "paragraph_new"},
                  "sentence_end": 5,
                  "sentence_start": 0,
                  "side": "unsure",
                  "start": 0
                }
              ],
              "text": "小舟来了。",
              "text_digest": "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
            }
          ],
          "chapter_id": "018f0000-0000-7001-8000-000000000301"
        }
      ],
      "correlation_id": "018f0000-0000-7001-8000-000000000d10",
      "pairs": [{"replacement": "小晚", "text": "小舟"}],
      "project_scope": {
        "owner_user_id": "018f0000-0000-7001-8000-000000000001",
        "project_id": "018f0000-0000-7001-8000-000000000201"
      },
      "replaced_counts": [],
      "schema_id": "storyos.query.replacement-places.response.v1",
      "state": "waiting"
    }"#,
    ),
};

pub(super) const REFUSE_REPLACEMENT_ROW: OperationRow = OperationRow {
    operation: RegisteredOperation::command(&REFUSE_REPLACEMENT),
    summary: "Refuse one replacement that the assistant suggests",
    headers: Headers::COMMAND,
    schemas: SchemaSources::new(
        SchemaSource::typed(
            "refuse-replacement-request",
            raw_schema::<RefuseReplacementRequest>,
            "StoryOS Refuse Replacement Request",
            REFUSE_REPLACEMENT_REQUEST,
        ),
        SchemaSource::typed(
            "refuse-replacement-response",
            raw_schema::<RefuseReplacementResponse>,
            "StoryOS Refuse Replacement Response",
            DECISION_RESPONSE,
        ),
    ),
    typescript: &[
        RefuseReplacementInput::decl,
        RefuseReplacementRequest::decl,
        ReplacementDecisionRefusalReason::decl,
        RefuseReplacementEffect::decl,
        RefuseReplacementResponse::decl,
    ],
    fixture: Fixture::Json(
        r#"{
      "author_command_admission_id": "018f0000-0000-7001-8000-000000000d23",
      "command_id": "018f0000-0000-7001-8000-000000000d22",
      "correlation_id": "018f0000-0000-7001-8000-000000000d20",
      "effect": {"author_action_sequence": "3", "kind": "authoritative_applied"},
      "project": {
        "open": {
          "current_chapter_id": "018f0000-0000-7001-8000-000000000301",
          "kind": "current_chapter"
        },
        "project_id": "018f0000-0000-7001-8000-000000000201",
        "title": "Open Proposal Novel"
      },
      "project_scope": {
        "owner_user_id": "018f0000-0000-7001-8000-000000000001",
        "project_id": "018f0000-0000-7001-8000-000000000201"
      },
      "receipt": {
        "artifact_lifecycle_event_refs": [],
        "author_action_sequence": "3",
        "author_command_admission_id": "018f0000-0000-7001-8000-000000000d23",
        "authoritative_commit_ids": [],
        "authoritative_revision_ids": [],
        "command_digest": {
          "algorithm": "sha256",
          "profile": "storyos.command.refuseReplacement.jcs.v1",
          "value_hex_lowercase": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
        },
        "command_kind": "refuseReplacement",
        "condition_refs": [],
        "created_at": "2026-12-31T03:00:00.000Z",
        "draft_artifact_refs": [],
        "expected_heads": [],
        "idempotency_key": "018f0000-0000-7001-8000-000000000d25",
        "prior_heads": [],
        "producer_cause": "author_command_admission",
        "project_scope": {
          "owner_user_id": "018f0000-0000-7001-8000-000000000001",
          "project_id": "018f0000-0000-7001-8000-000000000201"
        },
        "proposal_revision_ids": [],
        "receipt_id": "018f0000-0000-7001-8000-000000000d24",
        "result": "authoritative_applied",
        "resulting_heads": []
      },
      "schema_id": "storyos.command.refuse-replacement.response.v1"
    }"#,
    ),
};

pub(super) const CHOOSE_REPLACEMENT_PLACE_ROW: OperationRow = OperationRow {
    operation: RegisteredOperation::command(&CHOOSE_REPLACEMENT_PLACE),
    summary: "Put one place of a suggested replacement on the other side",
    headers: Headers::COMMAND,
    schemas: SchemaSources::new(
        SchemaSource::typed(
            "choose-replacement-place-request",
            raw_schema::<ChooseReplacementPlaceRequest>,
            "StoryOS Choose Replacement Place Request",
            CHOOSE_REPLACEMENT_PLACE_REQUEST,
        ),
        SchemaSource::typed(
            "choose-replacement-place-response",
            raw_schema::<ChooseReplacementPlaceResponse>,
            "StoryOS Choose Replacement Place Response",
            DECISION_RESPONSE,
        ),
    ),
    typescript: &[
        ChooseReplacementPlaceInput::decl,
        ChooseReplacementPlaceRequest::decl,
        ChooseReplacementPlaceNoEffectReason::decl,
        ChooseReplacementPlaceConflictReason::decl,
        ChooseReplacementPlaceEffect::decl,
        ChooseReplacementPlaceResponse::decl,
    ],
    fixture: Fixture::Json(
        r#"{
      "author_command_admission_id": "018f0000-0000-7001-8000-000000000d33",
      "command_id": "018f0000-0000-7001-8000-000000000d32",
      "correlation_id": "018f0000-0000-7001-8000-000000000d30",
      "effect": {"kind": "authoritative_applied", "project_activity_position": "4"},
      "project": {
        "open": {
          "current_chapter_id": "018f0000-0000-7001-8000-000000000301",
          "kind": "current_chapter"
        },
        "project_id": "018f0000-0000-7001-8000-000000000201",
        "title": "Open Proposal Novel"
      },
      "project_scope": {
        "owner_user_id": "018f0000-0000-7001-8000-000000000001",
        "project_id": "018f0000-0000-7001-8000-000000000201"
      },
      "receipt": {
        "artifact_lifecycle_event_refs": [],
        "author_action_sequence": null,
        "author_command_admission_id": "018f0000-0000-7001-8000-000000000d33",
        "authoritative_commit_ids": [],
        "authoritative_revision_ids": [],
        "command_digest": {
          "algorithm": "sha256",
          "profile": "storyos.command.chooseReplacementPlace.jcs.v1",
          "value_hex_lowercase": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
        },
        "command_kind": "chooseReplacementPlace",
        "condition_refs": [],
        "created_at": "2026-12-31T03:00:00.000Z",
        "draft_artifact_refs": [],
        "expected_heads": [],
        "idempotency_key": "018f0000-0000-7001-8000-000000000d35",
        "prior_heads": [],
        "producer_cause": "author_command_admission",
        "project_scope": {
          "owner_user_id": "018f0000-0000-7001-8000-000000000001",
          "project_id": "018f0000-0000-7001-8000-000000000201"
        },
        "proposal_revision_ids": [],
        "receipt_id": "018f0000-0000-7001-8000-000000000d34",
        "result": "authoritative_applied",
        "resulting_heads": []
      },
      "schema_id": "storyos.command.choose-replacement-place.response.v1"
    }"#,
    ),
};

const TEXT_DIGEST: &str = "^sha256:[0-9a-f]{64}$";

/// The limits of the source of a replacement, in each request that has one. The length limit of the two
/// texts is in the characters of a JSON Schema.
const REPLACEMENT_SOURCE: &[Patch] = &[
    Patch(
        UUID,
        &[
            "/$defs/ReplacementPlacesSource/oneOf/0/properties/tool_call_id",
            "/$defs/ReplacementSearchChoice/properties/manuscript_block_id",
        ],
    ),
    Patch(
        Edit::Pattern(TEXT_DIGEST),
        &["/$defs/ReplacementSearchChoice/properties/text_digest"],
    ),
    Patch(
        Edit::MinLength(1),
        &["/$defs/ReplacementPlacesSource/oneOf/1/properties/text"],
    ),
    Patch(
        Edit::MaxLength(1024),
        &[
            "/$defs/ReplacementPlacesSource/oneOf/1/properties/replacement",
            "/$defs/ReplacementPlacesSource/oneOf/1/properties/text",
        ],
    ),
];

/// The raw schema of a request that has the source of a replacement.
pub(super) fn raw_source_schema<T: schemars::JsonSchema>() -> serde_json::Value {
    let mut schema = raw_schema::<T>();
    apply_patches(&mut schema, REPLACEMENT_SOURCE);
    schema
}

const READ_REPLACEMENT_PLACES_REQUEST: &[Patch] = &[Patch(SCHEMA_ID, &["/properties/schema_id"])];

const READ_REPLACEMENT_PLACES_RESPONSE: &[Patch] = &[
    Patch(
        UUID,
        &[
            "/$defs/ProjectScope/properties/owner_user_id",
            "/$defs/ProjectScope/properties/project_id",
            "/$defs/ReplacementBlockInspect/properties/manuscript_block_id",
            "/$defs/ReplacementChapterInspect/properties/chapter_id",
            "/properties/correlation_id",
        ],
    ),
    Patch(
        Edit::Pattern(TEXT_DIGEST),
        &["/$defs/ReplacementBlockInspect/properties/text_digest"],
    ),
    Patch(SCHEMA_ID, &["/properties/schema_id"]),
];

const REFUSE_REPLACEMENT_REQUEST: &[Patch] = &[
    Patch(
        UUID,
        &["/$defs/RefuseReplacementInput/properties/correlation_id"],
    ),
    Patch(SCHEMA_ID, &["/properties/command_schema"]),
];

const CHOOSE_REPLACEMENT_PLACE_REQUEST: &[Patch] = &[
    Patch(
        UUID,
        &[
            "/$defs/ChooseReplacementPlaceInput/properties/chapter_id",
            "/$defs/ChooseReplacementPlaceInput/properties/correlation_id",
            "/$defs/ChooseReplacementPlaceInput/properties/manuscript_block_id",
        ],
    ),
    Patch(
        Edit::Pattern(TEXT_DIGEST),
        &["/$defs/ChooseReplacementPlaceInput/properties/text_digest"],
    ),
    Patch(SCHEMA_ID, &["/properties/command_schema"]),
];

const DECISION_RESPONSE: &[Patch] = &[
    Patch(
        UUID,
        &[
            "/$defs/ProjectScope/properties/owner_user_id",
            "/$defs/ProjectScope/properties/project_id",
            "/properties/author_command_admission_id",
            "/properties/command_id",
            "/properties/correlation_id",
        ],
    ),
    Patch(SCHEMA_ID, &["/properties/schema_id"]),
];
