//! The rows of the Project Conversation queries in the operation table (ADR 0094).

use ts_rs::TS;

use super::{
    DATE_TIME, Edit, Fixture, Headers, OperationRow, Patch, QueryValue, SCHEMA_ID, SchemaSource,
    SchemaSources, UUID, raw_schema,
};
use crate::release1_operation_registry::{ClientOverride, RegisteredOperation};
use crate::release1_project_conversation::{
    ConversationBranchPoint, GET_PROJECT_CONVERSATION, GetProjectConversationRequest,
    GetProjectConversationResponse, LIST_PROJECT_CONVERSATIONS, ListProjectConversationsResponse,
    ProjectConversationCompleteness, ProjectConversationEntry, ProjectConversationRun,
    ProjectConversationSteeringInput,
};
use crate::release1_route_catalog::{Binding, OperationCatalog, Owner};

pub(super) const LIST_PROJECT_CONVERSATIONS_ROW: OperationRow = OperationRow {
    operation: RegisteredOperation::query(
        &LIST_PROJECT_CONVERSATIONS,
        &[
            "server_derived_project_scope",
            "bounded_project_conversation_list",
        ],
        OperationCatalog::new("conversation:list", Owner::Core, Binding::CANONICAL_QUERY),
    ),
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
    operation: RegisteredOperation::query(
        &GET_PROJECT_CONVERSATION,
        &[
            "server_derived_project_scope",
            "conversation_scope_join",
            "bounded_project_conversation_runs",
        ],
        OperationCatalog::new("conversation:read", Owner::Core, Binding::CANONICAL_QUERY),
    )
    .client(ClientOverride::OptionalQueryParameter("through_run_id")),
    summary: "Read the Runs of one path of a Project Conversation",
    headers: Headers::NONE,
    schemas: SchemaSources::get(SchemaSource::typed(
        "project-conversation-response",
        raw_schema::<GetProjectConversationResponse>,
        "StoryOS Project Conversation Response",
        GET_PROJECT_CONVERSATION_RESPONSE,
    ))
    .query_value(QueryValue::Uuid),
    typescript: &[
        GetProjectConversationRequest::decl,
        ProjectConversationSteeringInput::decl,
        ProjectConversationRun::decl,
        GetProjectConversationResponse::decl,
    ],
    fixture: Fixture::Json(
        r#"{
      "completeness": "complete",
      "conversation_id": "018f0000-0000-7001-8000-000000000d02",
      "correlation_id": "018f0000-0000-7001-8000-000000000d11",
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
          "steering_inputs": [],
          "unknown_create_successor": {"kind": "absent"}
        }
      ],
      "schema_id": "storyos.query.project-conversation.response.v2"
    }"#,
    ),
};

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
            "/$defs/ProjectConversationSteeringInput/properties/steering_input_id",
            "/$defs/OptionalDecisionInspect/oneOf/2/properties/decision_id",
            "/$defs/OptionalDecisionInspect/oneOf/3/properties/decision_id",
            "/$defs/OptionalDecisionInspect/oneOf/4/properties/decision_id",
            "/$defs/OptionalDecisionInspect/oneOf/5/properties/decision_id",
            "/$defs/OptionalDecisionInspect/oneOf/5/properties/research_artifact_id",
            "/$defs/OptionalOpenedProposalInspect/oneOf/1/properties/proposal_id",
            "/$defs/OptionalUnknownCreateSuccessorInspect/oneOf/1/properties/model_invocation_id",
            "/$defs/OptionalUnknownCreateSuccessorInspect/oneOf/1/properties/predecessor_model_attempt_id",
            "/$defs/OptionalUnknownCreateSuccessorInspect/oneOf/1/properties/recovery_id",
            "/$defs/OptionalUnknownCreateSuccessorInspect/oneOf/1/properties/successor_model_attempt_id",
            "/$defs/ProseChangeLocationCurrent/properties/revision_id",
            "/$defs/ProseChangeLocationInspect/properties/base_authoritative_revision_id",
            "/$defs/ProseChangeLocationInspect/properties/chapter_id",
            "/$defs/ProseChangeLocationInspect/properties/manuscript_block_id",
            "/$defs/ProseChangeLocationOutcome/oneOf/0/properties/operation_id",
            "/$defs/ProseChangeLocationOutcome/oneOf/0/properties/prior_revision_id",
            "/$defs/ProseChangeLocationOutcome/oneOf/0/properties/proposal_id",
            "/$defs/ProseChangeLocationOutcome/oneOf/0/properties/revision_id",
            "/$defs/ProseChangeLocationOutcome/oneOf/0/properties/validation_receipt_id",
            "/$defs/ProseChangeLocationOutcome/oneOf/1/properties/operation_id",
            "/$defs/ProseChangeLocationOutcome/oneOf/1/properties/proposal_id",
            "/$defs/ProseChangeLocationOutcome/oneOf/1/properties/revision_id",
            "/$defs/ProseChangeLocationOutcome/oneOf/1/properties/validation_receipt_id",
            "/$defs/ToolUseInspect/oneOf/0/properties/chapter_id",
            "/$defs/SubrunEntryInspect/properties/subrun_id",
            "/$defs/OptionalContinuationInspect/oneOf/1/properties/continuation_binding_id",
            "/$defs/ProjectScope/properties/owner_user_id",
            "/$defs/ProjectScope/properties/project_id",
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
    // The Run Timeline has the forms of the Run read.
    Patch(
        Edit::MinItems(1),
        &["/$defs/ProjectConversationRun/properties/timeline"],
    ),
    Patch(
        UUID,
        &[
            "/$defs/RunTimelineItemInspect/oneOf/0/properties/tool_call_id",
            "/$defs/AgentRunSteeringInspect/properties/input_snapshot_id",
            "/$defs/AgentRunSteeringInspect/properties/model_attempt_id",
            "/$defs/AgentRunSteeringInspect/properties/steering_input_id",
        ],
    ),
    Patch(
        Edit::MinLength(1),
        &["/$defs/ProjectConversationRun/properties/author_message"],
    ),
    Patch(
        Edit::MaxLength(8000),
        &["/$defs/ProjectConversationRun/properties/author_message"],
    ),
    Patch(
        Edit::MinLength(1),
        &["/$defs/ProjectConversationSteeringInput/properties/author_message"],
    ),
    Patch(
        Edit::Pattern("^[a-z0-9]+(-[a-z0-9]+)*$"),
        &[
            "/$defs/SkillUseInspect/oneOf/0/properties/name",
            "/$defs/SkillUseInspect/oneOf/1/properties/name",
        ],
    ),
    Patch(
        Edit::MaxLength(64),
        &[
            "/$defs/SkillUseInspect/oneOf/0/properties/name",
            "/$defs/SkillUseInspect/oneOf/1/properties/name",
        ],
    ),
    // The limits of the fields that the Run read has too.
    Patch(
        Edit::MinLength(1),
        &[
            "/$defs/AgentRunResultInspect/oneOf/2/properties/title",
            "/$defs/AgentRunResultInspect/oneOf/3/properties/title",
            "/$defs/ToolUseInspect/oneOf/1/properties/query",
            "/$defs/ToolUseInspect/oneOf/2/properties/question",
            "/$defs/PlanStepInspect/properties/text",
            "/$defs/SkillUseInspect/oneOf/1/properties/reason",
            "/$defs/SubrunEntryInspect/properties/title",
        ],
    ),
    Patch(
        Edit::MaxLength(30),
        &[
            "/$defs/AgentRunResultInspect/oneOf/2/properties/title",
            "/$defs/AgentRunResultInspect/oneOf/3/properties/title",
        ],
    ),
    Patch(
        UUID,
        &[
            "/$defs/AgentRunResultInspect/oneOf/2/properties/memory_entry_id",
            "/$defs/AgentRunResultInspect/oneOf/3/properties/memory_entry_id",
            "/$defs/ToolUseInspect/oneOf/3/properties/memory_entry_id",
        ],
    ),
    Patch(
        Edit::MaxLength(512),
        &[
            "/$defs/ToolUseInspect/oneOf/1/properties/query",
            "/$defs/ToolUseInspect/oneOf/2/properties/question",
            "/$defs/SkillUseInspect/oneOf/1/properties/reason",
        ],
    ),
    Patch(
        Edit::MaxLength(100),
        &["/$defs/PlanStepInspect/properties/text"],
    ),
    Patch(
        Edit::MaxLength(40),
        &["/$defs/SubrunEntryInspect/properties/title"],
    ),
    Patch(
        Edit::MinItems(1),
        &["/$defs/ProjectConversationRun/properties/plan"],
    ),
    Patch(
        Edit::MaxItems(12),
        &["/$defs/ProjectConversationRun/properties/plan"],
    ),
    Patch(
        Edit::MinItems(1),
        &["/$defs/ProjectConversationRun/properties/subruns"],
    ),
    Patch(
        Edit::MaxItems(4),
        &["/$defs/ProjectConversationRun/properties/subruns"],
    ),
    Patch(Edit::MaxItems(64), &["/properties/runs"]),
    Patch(SCHEMA_ID, &["/properties/schema_id"]),
];
