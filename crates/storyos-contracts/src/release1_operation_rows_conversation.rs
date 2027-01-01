//! The rows of the Project Conversation queries in the operation table (ADR 0094).

use serde_json::{Value, json};
use ts_rs::TS;

use super::agent_run_rows::GET_AGENT_RUN_RESPONSE;
use super::{
    DATE_TIME, Edit, Fixture, Headers, OperationRow, Patch, QueryValue, SCHEMA_ID, SchemaSource,
    SchemaSources, UUID, apply_patches, raw_schema,
};
use crate::release1_agent_run::{GET_AGENT_RUN_RESPONSE_SCHEMA_ID, GetAgentRunResponse};
use crate::release1_operation_registry::{ClientOverride, RegisteredOperation};
use crate::release1_project_conversation::{
    ConversationBranchPoint, GET_PROJECT_CONVERSATION, GetProjectConversationRequest,
    GetProjectConversationResponse, LIST_PROJECT_CONVERSATIONS, ListProjectConversationsResponse,
    ProjectConversationCompleteness, ProjectConversationEntry, ProjectConversationRun,
};

pub(super) const LIST_PROJECT_CONVERSATIONS_ROW: OperationRow = OperationRow {
    operation: RegisteredOperation::query(&LIST_PROJECT_CONVERSATIONS),
    summary: "List the Project Conversations of one Project",
    headers: Headers::NONE,
    schemas: SchemaSources::get(SchemaSource::typed(
        "project-conversations-response",
        raw_schema::<ListProjectConversationsResponse>,
        "StoryOS Project Conversations Response",
        LIST_PROJECT_CONVERSATIONS_RESPONSE,
    )),
    typescript: &[
        ProjectConversationCompleteness::decl,
        ConversationBranchPoint::decl,
        ProjectConversationEntry::decl,
        ListProjectConversationsResponse::decl,
    ],
    fixture: Fixture::Json(
        r#"{
      "completeness": "complete",
      "conversations": [
        {
          "conversation_id": "018f0000-0000-7001-8000-000000000d02",
          "first_run_created_at": "2026-11-16T09:30:00.000Z",
          "label": "Help with this passage.",
          "newest_run_created_at": "2026-11-16T10:15:00.000Z",
          "newest_run_status": "completed"
        }
      ],
      "correlation_id": "018f0000-0000-7001-8000-000000000d01",
      "project_scope": {
        "owner_user_id": "018f0000-0000-7001-8000-000000000001",
        "project_id": "018f0000-0000-7001-8000-000000000201"
      },
      "schema_id": "storyos.query.project-conversations.response.v1"
    }"#,
    ),
};

pub(super) const GET_PROJECT_CONVERSATION_ROW: OperationRow = OperationRow {
    operation: RegisteredOperation::query(&GET_PROJECT_CONVERSATION)
        .client(ClientOverride::OptionalQueryParameters(&["through_run_id"])),
    summary: "Read the Runs of one path of a Project Conversation",
    headers: Headers::NONE,
    schemas: SchemaSources::get(SchemaSource::typed(
        "project-conversation-response",
        raw_conversation_schema,
        "StoryOS Project Conversation Response",
        GET_PROJECT_CONVERSATION_RESPONSE,
    ))
    .query_value(QueryValue::Uuid),
    typescript: &[
        GetProjectConversationRequest::decl,
        ProjectConversationRun::decl,
        GetProjectConversationResponse::decl,
    ],
    fixture: Fixture::Json(
        r#"{
      "completeness": "complete",
      "conversation_id": "018f0000-0000-7001-8000-000000000d02",
      "correlation_id": "018f0000-0000-7001-8000-000000000d11",
      "newest_run": {
        "active_compaction": {
          "kind": "absent"
        },
        "cache": {
          "kind": "not_recorded"
        },
        "captured_memory_settings": {
          "contribution_enabled": true,
          "kind": "available",
          "memory_settings_revision": "018f0000-0000-7001-8000-000000000a38",
          "use_enabled": true
        },
        "context": {
          "assembly_manifest_id": "018f0000-0000-7001-8000-000000000a3b",
          "considered": [
            {
              "eligible": true,
              "source_class": "host_control",
              "source_version": "018f0000-0000-7001-8000-000000000a39",
              "token_count": "0"
            },
            {
              "eligible": true,
              "source_class": "author_instruction",
              "source_version": "018f0000-0000-7001-8000-000000000a3a",
              "token_count": "23"
            },
            {
              "eligible": true,
              "source_class": "working_target",
              "source_version": "018f0000-0000-7001-8000-000000000301",
              "token_count": "0"
            },
            {
              "eligible": true,
              "source_class": "instruction_binding",
              "source_version": "absent",
              "token_count": "0"
            }
          ],
          "current_availability": {
            "working_target": {
              "kind": "current"
            }
          },
          "destination_context_manifest": {
            "kind": "absent"
          },
          "destination_io": {
            "kind": "none"
          },
          "host_control": {
            "destination_visible": false,
            "distinct_from_destination": true
          },
          "input_snapshot_id": "018f0000-0000-7001-8000-000000000a3a",
          "operation_requirement_id": "018f0000-0000-7001-8000-000000000a39",
          "outbound_disclosure_manifest": {
            "kind": "absent"
          },
          "purpose": "current_passage_assistance",
          "rejected": [],
          "selected": [
            {
              "content": "Help with this passage.",
              "projection_mode": "exact_required",
              "source_class": "author_instruction",
              "source_version": "018f0000-0000-7001-8000-000000000a3a",
              "token_count": "23"
            },
            {
              "content": "",
              "projection_mode": "exact_required",
              "source_class": "working_target",
              "source_version": "018f0000-0000-7001-8000-000000000301",
              "token_count": "0"
            }
          ],
          "sufficiency": {
            "kind": "complete"
          },
          "token_counting_profile": {
            "algorithm_revision": "storyos.statistics.unicode-16.0.0.v1",
            "item_token_limit": "32000",
            "profile_revision": "storyos.token-counting.unicode-scalar.v1"
          }
        },
        "conversation_id": "018f0000-0000-7001-8000-000000000d02",
        "correlation_id": "018f0000-0000-7001-8000-000000000d11",
        "decision": {
          "continuation": {
            "kind": "absent"
          },
          "decision_id": "018f0000-0000-7001-8000-000000000d13",
          "kind": "advisory",
          "selected": true,
          "text": "The passage keeps its voice."
        },
        "items": [],
        "memory_settings_revision": "018f0000-0000-7001-8000-000000000a38",
        "model_attempt": {
          "kind": "absent"
        },
        "original_result_retrieval": {
          "kind": "absent"
        },
        "project_agent_id": "018f0000-0000-7001-8000-000000000a35",
        "project_scope": {
          "owner_user_id": "018f0000-0000-7001-8000-000000000001",
          "project_id": "018f0000-0000-7001-8000-000000000201"
        },
        "redaction_profile": "storyos.author.v1",
        "reference_recovery": {
          "kind": "absent"
        },
        "results": [
          {
            "decision_id": "018f0000-0000-7001-8000-000000000d13",
            "kind": "answer",
            "text": "The passage keeps its voice."
          }
        ],
        "run_id": "018f0000-0000-7001-8000-000000000d12",
        "schema_id": "storyos.query.agent-run.response.v4",
        "started_at": "2026-11-16T09:30:00.000Z",
        "status": "completed",
        "unknown_create_successor": {
          "kind": "absent"
        },
        "usage": {
          "kind": "unknown"
        }
      },
      "project_scope": {
        "owner_user_id": "018f0000-0000-7001-8000-000000000001",
        "project_id": "018f0000-0000-7001-8000-000000000201"
      },
      "runs": [
        {
          "author_message": "Help with this passage.",
          "chapter_id": "018f0000-0000-7001-8000-000000000301",
          "conversation_id": "018f0000-0000-7001-8000-000000000d02",
          "created_at": "2026-11-16T09:30:00.000Z",
          "decision": {
            "decision_id": "018f0000-0000-7001-8000-000000000d13",
            "kind": "advisory",
            "continuation": {"kind": "absent"},
            "selected": true,
            "text": "The passage keeps its voice."
          },
          "results": [
            {
              "decision_id": "018f0000-0000-7001-8000-000000000d13",
              "kind": "answer",
              "text": "The passage keeps its voice."
            }
          ],
          "run_id": "018f0000-0000-7001-8000-000000000d12",
          "status": "completed",
          "unknown_create_successor": {"kind": "absent"}
        }
      ],
      "schema_id": "storyos.query.project-conversation.response.v4"
    }"#,
    ),
};

/// The raw schema of the Conversation read, with the patched schema of the Run read in `newest_run`.
fn raw_conversation_schema() -> Value {
    let mut run = raw_schema::<GetAgentRunResponse>();
    run["$id"] = json!(GET_AGENT_RUN_RESPONSE_SCHEMA_ID);
    apply_patches(&mut run, GET_AGENT_RUN_RESPONSE);
    let mut definitions = run["$defs"].take();
    let run = run.as_object_mut().expect("a schema is an object");
    for key in ["$schema", "$id", "title", "$defs"] {
        run.remove(key);
    }
    definitions["GetAgentRunResponse"] = json!(run);
    let mut schema = raw_schema::<GetProjectConversationResponse>();
    for (name, definition) in definitions
        .as_object()
        .expect("the definitions of a schema")
    {
        schema["$defs"][name] = definition.clone();
    }
    schema
}

const LIST_PROJECT_CONVERSATIONS_RESPONSE: &[Patch] = &[
    Patch(
        UUID,
        &[
            "/$defs/ProjectConversationEntry/properties/conversation_id",
            "/$defs/ConversationBranchPoint/properties/conversation_id",
            "/$defs/ConversationBranchPoint/properties/run_id",
            "/$defs/ProjectScope/properties/owner_user_id",
            "/$defs/ProjectScope/properties/project_id",
            "/properties/correlation_id",
        ],
    ),
    Patch(
        DATE_TIME,
        &[
            "/$defs/ProjectConversationEntry/properties/first_run_created_at",
            "/$defs/ProjectConversationEntry/properties/newest_run_created_at",
        ],
    ),
    Patch(
        Edit::MinLength(1),
        &["/$defs/ProjectConversationEntry/properties/label"],
    ),
    Patch(
        Edit::MaxLength(80),
        &["/$defs/ProjectConversationEntry/properties/label"],
    ),
    Patch(Edit::MaxItems(64), &["/properties/conversations"]),
    Patch(SCHEMA_ID, &["/properties/schema_id"]),
];

/// The shared definitions have the patches of the Run read (`raw_conversation_schema`).
const GET_PROJECT_CONVERSATION_RESPONSE: &[Patch] = &[
    Patch(
        UUID,
        &[
            "/$defs/ProjectConversationRun/properties/chapter_id",
            "/$defs/ProjectConversationRun/properties/conversation_id",
            "/$defs/ProjectConversationRun/properties/run_id",
            "/$defs/ProjectConversationRun/properties/versions/items",
            "/$defs/ConversationBranchPoint/properties/conversation_id",
            "/$defs/ConversationBranchPoint/properties/run_id",
            "/$defs/AgentRunResultInspect/oneOf/5/properties/tool_call_id",
            "/properties/conversation_id",
            "/properties/correlation_id",
        ],
    ),
    Patch(
        DATE_TIME,
        &[
            "/$defs/ProjectConversationRun/properties/created_at",
            "/$defs/ProjectConversationRun/properties/ended_at",
        ],
    ),
    Patch(
        Edit::MinItems(1),
        &[
            "/$defs/ProjectConversationRun/properties/plan",
            "/$defs/ProjectConversationRun/properties/timeline",
            "/$defs/ProjectConversationRun/properties/unknown_calls",
        ],
    ),
    Patch(
        Edit::MaxItems(12),
        &["/$defs/ProjectConversationRun/properties/plan"],
    ),
    Patch(
        Edit::MinLength(1),
        &["/$defs/ProjectConversationRun/properties/author_message"],
    ),
    Patch(
        Edit::MaxLength(8000),
        &["/$defs/ProjectConversationRun/properties/author_message"],
    ),
    Patch(Edit::MaxItems(64), &["/properties/runs"]),
    Patch(SCHEMA_ID, &["/properties/schema_id"]),
];
