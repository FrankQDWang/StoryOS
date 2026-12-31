use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::release1::{
    APPLY_AUTHOR_EDIT_REQUEST_SCHEMA_ID, APPLY_AUTHOR_EDIT_RESPONSE_SCHEMA_ID,
    AuthoritativeChapterRevision, DigestValue, EditorSessionState, HttpMethod, ProjectScope,
    QueryOperation,
};

pub(super) const APPLY_AUTHOR_EDIT: QueryOperation = QueryOperation {
    operation_id: "applyAuthorEdit",
    method: HttpMethod::Post,
    path: "/api/v1/projects/{project_id}/manuscript/author-edits",
    request_schema: APPLY_AUTHOR_EDIT_REQUEST_SCHEMA_ID,
    response_schema: APPLY_AUTHOR_EDIT_RESPONSE_SCHEMA_ID,
    responses: &[
        (200, "Committed author edit"),
        (400, "Invalid request"),
        (401, "Authentication required"),
        (403, "Request origin refused"),
        (404, "Resource unavailable"),
        (405, "Method not allowed"),
        (409, "Idempotency or authoritative Head conflict"),
        (412, "Session or writer binding refused"),
        (413, "Request too large"),
        (415, "Unsupported content type"),
        (422, "Author edit refused"),
        (428, "Precondition required"),
        (503, "Service unavailable"),
    ],
    fixture: "storyos.golden.applyAuthorEdit.positive.v1",
};

pub const APPLY_AUTHOR_EDIT_PATH: &str = APPLY_AUTHOR_EDIT.path;
pub const APPLY_AUTHOR_EDIT_METHOD: &str = APPLY_AUTHOR_EDIT.method.as_str();

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ApplyAuthorEditRequest {
    pub command_schema: String,
    pub client_contract_revision: String,
    pub security_policy_revision: String,
    pub correlation_id: String,
    pub editor_session_id: String,
    pub chapter_id: String,
    pub expected_authoritative_revision_id: String,
    pub expected_proposal_head_revision_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proposal_target: Option<AuthorEditProposalTarget>,
    pub target_refs: Vec<String>,
    pub observed_ownership_partition: String,
    pub editor_contract_revision: String,
    pub undo_group_id: String,
    // The earliest Author Action that the undo steps of this save take back. When the save gives the text from before
    // that action, it is the Compensation of each action from there on. Otherwise it is an ordinary edit.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compensated_source_sequence: Option<String>,
    pub completed_intent_record_id: String,
    pub local_intent_sequence: String,
    pub author_edit_units: Vec<AuthorEditUnit>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
/// Binds an edit to one current Proposal, pending Operation, Revision, and Block.
pub struct AuthorEditProposalTarget {
    pub proposal_id: String,
    pub operation_id: String,
    pub revision_id: String,
    pub manuscript_block_id: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct AuthorEditUnit {
    pub normalized_primitives: Vec<AuthorEditPrimitive>,
    pub selection_snapshot: SelectionSnapshot,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum AuthorEditPrimitive {
    ReplaceSelection {
        from: u32,
        to: u32,
        text: String,
    },
    ReplaceBlockSelection {
        manuscript_block_id: String,
        from: u32,
        to: u32,
        text: String,
    },
    SplitBlock {
        manuscript_block_id: String,
        offset: u32,
        new_manuscript_block_id: String,
    },
    JoinBlocks {
        left_manuscript_block_id: String,
        right_manuscript_block_id: String,
    },
    MoveBlock {
        manuscript_block_id: String,
        to_index: u32,
    },
    RetypeBlock {
        manuscript_block_id: String,
        block_kind: crate::release1::ManuscriptBlockKind,
    },
    SetFirstLine {
        manuscript_block_id: String,
        // With no value, the paragraph follows the default of the Project again. A null is refused.
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            deserialize_with = "crate::release1::first_line"
        )]
        #[schemars(with = "crate::release1::FirstLine")]
        #[ts(optional)]
        first_line: Option<crate::release1::FirstLine>,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SelectionSnapshot {
    pub coordinate_profile: String,
    pub from: u32,
    pub to: u32,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum DomainReceiptProducerCause {
    AuthorCommandAdmission,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
pub enum DomainReceiptCommandKind {
    #[serde(rename = "applyAuthorEdit")]
    #[ts(rename = "applyAuthorEdit")]
    ApplyAuthorEdit,
    // A history kind: the Receipt of a writer takeover from before ADR 0107. No command makes it now.
    #[serde(rename = "takeOverProjectWriter")]
    #[ts(rename = "takeOverProjectWriter")]
    TakeOverProjectWriter,
    #[serde(rename = "createProject")]
    #[ts(rename = "createProject")]
    CreateProject,
    #[serde(rename = "updateProject")]
    #[ts(rename = "updateProject")]
    UpdateProject,
    #[serde(rename = "createVolume")]
    #[ts(rename = "createVolume")]
    CreateVolume,
    #[serde(rename = "createChapter")]
    #[ts(rename = "createChapter")]
    CreateChapter,
    #[serde(rename = "updateVolume")]
    #[ts(rename = "updateVolume")]
    UpdateVolume,
    #[serde(rename = "updateChapter")]
    #[ts(rename = "updateChapter")]
    UpdateChapter,
    #[serde(rename = "deleteChapter")]
    #[ts(rename = "deleteChapter")]
    DeleteChapter,
    #[serde(rename = "deleteVolume")]
    #[ts(rename = "deleteVolume")]
    DeleteVolume,
    #[serde(rename = "restoreManuscriptObject")]
    #[ts(rename = "restoreManuscriptObject")]
    RestoreManuscriptObject,
    #[serde(rename = "replaceAllMatches")]
    #[ts(rename = "replaceAllMatches")]
    ReplaceAllMatches,
    #[serde(rename = "setCurrentChapter")]
    #[ts(rename = "setCurrentChapter")]
    SetCurrentChapter,
    #[serde(rename = "undoLatestAuthorAction")]
    #[ts(rename = "undoLatestAuthorAction")]
    UndoLatestAuthorAction,
    #[serde(rename = "exportHumanReadableManuscript")]
    #[ts(rename = "exportHumanReadableManuscript")]
    ExportHumanReadableManuscript,
    #[serde(rename = "exportProjectArchive")]
    #[ts(rename = "exportProjectArchive")]
    ExportProjectArchive,
    #[serde(rename = "refuseReplacement")]
    #[ts(rename = "refuseReplacement")]
    RefuseReplacement,
    #[serde(rename = "chooseReplacementPlace")]
    #[ts(rename = "chooseReplacementPlace")]
    ChooseReplacementPlace,
    #[serde(rename = "updateProjectAssistance")]
    #[ts(rename = "updateProjectAssistance")]
    UpdateProjectAssistance,
    #[serde(rename = "updateProjectInstruction")]
    #[ts(rename = "updateProjectInstruction")]
    UpdateProjectInstruction,
    #[serde(rename = "deleteMemoryEntry")]
    #[ts(rename = "deleteMemoryEntry")]
    DeleteMemoryEntry,
    #[serde(rename = "updateMemoryEntry")]
    #[ts(rename = "updateMemoryEntry")]
    UpdateMemoryEntry,
    #[serde(rename = "createAgentRun")]
    #[ts(rename = "createAgentRun")]
    CreateAgentRun,
    #[serde(rename = "pauseAgentRun")]
    #[ts(rename = "pauseAgentRun")]
    PauseAgentRun,
    #[serde(rename = "steerAgentRun")]
    #[ts(rename = "steerAgentRun")]
    SteerAgentRun,
    #[serde(rename = "cancelAgentRun")]
    #[ts(rename = "cancelAgentRun")]
    CancelAgentRun,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum DomainReceiptResult {
    AuthoritativeApplied,
    ProposalRevised,
    NoEffect,
    Conflicted,
    Refused,
}

/// The one owner of the Receipt sequence shape: a canonical unsigned 64-bit string, or null when the
/// command creates no Author Action.
fn nullable_author_action_sequence_schema(_: &mut schemars::SchemaGenerator) -> schemars::Schema {
    schemars::json_schema!({"anyOf": [
        {"type": "string", "pattern": crate::release1_wire::U64_WIRE},
        {"type": "null"},
    ]})
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct DomainReceipt {
    pub receipt_id: String,
    pub project_scope: ProjectScope,
    pub command_kind: DomainReceiptCommandKind,
    pub command_digest: DigestValue,
    pub idempotency_key: String,
    pub producer_cause: DomainReceiptProducerCause,
    pub author_command_admission_id: String,
    pub expected_heads: Vec<String>,
    pub prior_heads: Vec<String>,
    pub resulting_heads: Vec<String>,
    pub authoritative_revision_ids: Vec<String>,
    pub proposal_revision_ids: Vec<String>,
    pub authoritative_commit_ids: Vec<String>,
    #[schemars(required, schema_with = "nullable_author_action_sequence_schema")]
    pub author_action_sequence: Option<String>,
    pub draft_artifact_refs: Vec<String>,
    pub artifact_lifecycle_event_refs: Vec<String>,
    pub condition_refs: Vec<String>,
    pub result: DomainReceiptResult,
    pub created_at: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum NoEffectReason {
    ContentUnchanged,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum AuthorEditConflictReason {
    StaleAuthoritativeHead,
    ProposalHeadPresent,
    OwnershipChanged,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum AuthorEditRefusalReason {
    UnsupportedIntentShape,
    InvalidSelection,
    TargetMismatch,
    ChapterTooLarge,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ApplyAuthorEditEffect {
    AuthoritativeApplied {
        authoritative_revision: AuthoritativeChapterRevision,
        authoritative_commit_id: String,
        author_action_sequence: String,
        project_activity_position: String,
    },
    ProposalRevised {
        proposal_revision_id: String,
        author_action_sequence: String,
    },
    NoEffect {
        reason: NoEffectReason,
    },
    Conflicted {
        reason: AuthorEditConflictReason,
        current_authoritative_revision_id: String,
    },
    Refused {
        reason: AuthorEditRefusalReason,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ApplyAuthorEditResponse {
    pub schema_id: String,
    pub correlation_id: String,
    pub project_scope: ProjectScope,
    pub command_id: String,
    pub author_command_admission_id: String,
    pub receipt: DomainReceipt,
    pub effect: ApplyAuthorEditEffect,
    pub completed_intent_record_id: String,
    pub local_intent_sequence: String,
    // The first answer to an applied edit of the Chapter, or to an edit of a candidate, has it. A replay
    // and a close have none. A doc comment would go into the generated client.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub editor_session_state: Option<EditorSessionState>,
}
