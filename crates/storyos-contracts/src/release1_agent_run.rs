use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::release1::{ControlledProject, HttpMethod, QueryOperation};
use crate::release1_memory_entries::MemoryEntryTypeInspect;
use crate::release1_readable_export::ExportAcknowledgement;
use crate::release1_replacement_suggestion::{ReplacementPairInspect, ReplacementStateInspect};
pub use crate::release1_selection_reference::{
    SelectionCoordinateProfile, SelectionPoint, SelectionReference, SelectionReferenceInspect,
};

pub const CREATE_AGENT_RUN_REQUEST_SCHEMA_ID: &str = "storyos.command.create-agent-run.request.v2";
pub const CREATE_AGENT_RUN_RESPONSE_SCHEMA_ID: &str =
    "storyos.command.create-agent-run.response.v2";
pub const CREATE_AGENT_RUN_DIGEST_PROFILE: &str = "storyos.command.createAgentRun.jcs.v1";
pub const GET_AGENT_RUN_REQUEST_SCHEMA_ID: &str = "storyos.query.agent-run.request.v2";
pub const GET_AGENT_RUN_RESPONSE_SCHEMA_ID: &str = "storyos.query.agent-run.response.v4";

pub(super) const CREATE_AGENT_RUN: QueryOperation = QueryOperation {
    operation_id: "createAgentRun",
    method: HttpMethod::Post,
    path: "/api/v1/projects/{project_id}/agent-runs",
    request_schema: CREATE_AGENT_RUN_REQUEST_SCHEMA_ID,
    response_schema: CREATE_AGENT_RUN_RESPONSE_SCHEMA_ID,
    responses: &[
        (202, "Bounded assistance request accepted"),
        (400, "Invalid request"),
        (401, "Authentication required"),
        (403, "Request origin refused"),
        (404, "Resource unavailable"),
        (405, "Method not allowed"),
        (409, "Idempotency or conversation conflict"),
        (413, "Request too large"),
        (415, "Unsupported content type"),
        (422, "Assistance request refused"),
        (428, "Precondition required"),
        (503, "Service unavailable"),
    ],
    fixture: "storyos.golden.createAgentRun.positive.v1",
};

pub(super) const GET_AGENT_RUN: QueryOperation = QueryOperation {
    operation_id: "getAgentRun",
    method: HttpMethod::Get,
    path: "/api/v1/projects/{project_id}/agent-runs/{run_id}",
    request_schema: GET_AGENT_RUN_REQUEST_SCHEMA_ID,
    response_schema: GET_AGENT_RUN_RESPONSE_SCHEMA_ID,
    responses: &[
        (200, "Durable AgentRun status"),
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
    fixture: "storyos.golden.getAgentRun.positive.v1",
};

/// The Run Watch (ADR 0112): each event is the response of the Run read.
pub(super) const WATCH_AGENT_RUN: QueryOperation = QueryOperation {
    operation_id: "watchAgentRun",
    method: HttpMethod::Get,
    path: "/api/v1/projects/{project_id}/agent-runs/{run_id}/watch",
    request_schema: "storyos.query.agent-run-watch.request.v1",
    response_schema: GET_AGENT_RUN.response_schema,
    responses: &[
        (200, "Run Watch events"),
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
    fixture: "storyos.golden.watchAgentRun.positive.v1",
};

pub const CREATE_AGENT_RUN_PATH: &str = CREATE_AGENT_RUN.path;
pub const CREATE_AGENT_RUN_METHOD: &str = CREATE_AGENT_RUN.method.as_str();
pub const GET_AGENT_RUN_PATH: &str = GET_AGENT_RUN.path;
pub const GET_AGENT_RUN_METHOD: &str = GET_AGENT_RUN.method.as_str();
pub const WATCH_AGENT_RUN_PATH: &str = WATCH_AGENT_RUN.path;
pub const WATCH_AGENT_RUN_METHOD: &str = WATCH_AGENT_RUN.method.as_str();

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ConversationSelection {
    New {},
    Existing {
        conversation_id: String,
        // The Run that the message comes after (ADR 0138). The field can be absent, but its value
        // cannot be null.
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            deserialize_with = "crate::optional_field::present"
        )]
        #[schemars(with = "String")]
        #[ts(optional)]
        after_run_id: Option<String>,
    },
    /// A second answer to the turn of `run_id` (ADR 0138). The request has no message, no
    /// Working Target, and no Skill selections: they are those of the first version of the turn.
    Version {
        conversation_id: String,
        run_id: String,
    },
    /// The first message of a branch: a new Conversation whose first Run comes after `run_id`, a
    /// completed Run of the author in another Conversation that has an answer text, or an accepted
    /// suggestion or research result (ADR 0140).
    Branch {
        run_id: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct AuthorMessage {
    pub text: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum AssistanceWorkingTarget {
    CurrentChapter {
        chapter_id: String,
    },
    PassageCollection {
        source_chapter_id: String,
        #[schemars(length(min = 1, max = 10_001))]
        targets: Vec<PassageTarget>,
    },
    SelectionReferences {
        source_chapter_id: String,
        #[schemars(length(min = 1, max = 8))]
        references: Vec<SelectionReference>,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ProposalCandidateTarget {
    pub proposal_id: String,
    pub operation_id: String,
    pub revision_id: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct PassageTarget {
    pub chapter_id: String,
    pub base_authoritative_revision_id: String,
    #[schemars(length(min = 1, max = 10_001))]
    pub manuscript_block_ids: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum InstructionBinding {
    Absent,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum AssistanceCause {
    AuthorRequest,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct CreateAgentRunInput {
    pub conversation: ConversationSelection,
    // A message has its text and its Working Target, and a version has neither (ADR 0138). The
    // two fields can be absent, but their values cannot be null.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "crate::optional_field::present"
    )]
    #[schemars(with = "AuthorMessage")]
    #[ts(optional)]
    pub author_message: Option<AuthorMessage>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "crate::optional_field::present"
    )]
    #[schemars(with = "AssistanceWorkingTarget")]
    #[ts(optional)]
    pub working_target: Option<AssistanceWorkingTarget>,
    pub instruction: InstructionBinding,
    pub cause: AssistanceCause,
    // The Skills that the author selected for this Run (ADR 0089). The field can be
    // absent, but its value cannot be null.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "skill_selections"
    )]
    #[schemars(with = "Vec<SkillPackageReference>", length(min = 1, max = 8))]
    #[ts(optional)]
    pub skill_selections: Option<Vec<SkillPackageReference>>,
    // The Reasoning Effort that the author selected for this Run (ADR 0110). The field
    // can be absent, but its value cannot be null.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "reasoning_effort"
    )]
    #[schemars(with = "String", length(min = 1, max = 32))]
    #[ts(optional)]
    pub reasoning_effort: Option<String>,
    pub client_contract_revision: String,
    pub security_policy_revision: String,
    pub correlation_id: String,
}

fn skill_selections<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Vec<SkillPackageReference>>, D::Error> {
    Vec::deserialize(deserializer).map(Some)
}

fn reasoning_effort<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    String::deserialize(deserializer).map(Some)
}

/// The immutable reference to one Skill of the deployment: its name and its package digest.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SkillPackageReference {
    pub name: String,
    pub package_digest: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct CreateAgentRunRequest {
    pub command_schema: String,
    pub create_agent_run_input: CreateAgentRunInput,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum AgentRunRef {
    AgentRun { run_id: String },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum CreateAgentRunEffect {
    Admitted {
        project_agent_id: String,
        conversation_id: String,
        memory_settings_revision: String,
        run_id: String,
        project_activity_position: String,
        // The Proposals that the admission closed (ADR 0139); empty for a message.
        closed_proposal_ids: Vec<String>,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct CreateAgentRunResponse {
    pub schema_id: String,
    pub correlation_id: String,
    pub project_scope: crate::release1::ProjectScope,
    pub command_id: String,
    pub author_command_admission_id: String,
    pub acknowledgement: ExportAcknowledgement,
    pub operation_ref: Option<AgentRunRef>,
    pub project: ControlledProject,
    pub project_agent_id: String,
    pub conversation_id: String,
    pub memory_settings_revision: String,
    pub effect: CreateAgentRunEffect,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum AgentRunStatus {
    Queued,
    Claimed,
    Waiting,
    Paused,
    Completed,
    Refused,
    Cancelled,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ContextPurpose {
    CurrentPassageAssistance,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ContextSourceClass {
    HostControl,
    AuthorInstruction,
    WorkingTarget,
    InstructionBinding,
    ConversationSummary,
    ToolResult,
    SkillCatalog,
    SkillInstruction,
    SkillResource,
    ChapterList,
    ManuscriptReadResult,
    ManuscriptSearchResult,
    MemoryIndex,
    MemoryReadResult,
    MemorySearchResult,
    MemoryCaptureInput,
    MemoryDeleteMarks,
    MemoryEntries,
    MemoryObservations,
    CharacterFile,
    EarlierAnswer,
    SubrunBrief,
    ReplacementSuggestion,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ProjectionMode {
    ExactRequired,
    DerivedSummary,
    DeterministicExcerpt,
    ToolResultStub,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ContextSufficiency {
    Complete,
    Blocked { reasons: Vec<ContextBlockReason> },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ContextBlockReason {
    ExactRequiredOverLimit { source_class: ContextSourceClass },
    RequiredInstructionRevisionUnavailable,
    WorkingTargetRevisionUnavailable,
    ToolResultUnavailable,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ContextRejectionReason {
    OverItemTokenLimit,
    OverCollectionTokenLimit,
    RequiredRevisionUnavailable,
    WorkingTargetRevisionUnavailable,
    ToolResultUnavailable,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum DestinationIo {
    None,
    HostFake,
    VolcengineAgentPlan,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum OptionalManifestRef {
    Absent,
    Present { manifest_id: String },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum SourceAvailability {
    Current,
    Unavailable,
    Superseded { current_revision_id: String },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct TokenCountingProfileInspect {
    pub profile_revision: String,
    pub algorithm_revision: String,
    pub item_token_limit: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ContextSourceInspect {
    pub source_class: ContextSourceClass,
    pub source_version: String,
    pub token_count: String,
    pub eligible: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ContextProjectionInspect {
    pub source_class: ContextSourceClass,
    pub source_version: String,
    pub projection_mode: ProjectionMode,
    pub token_count: String,
    pub content: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ContextRejectionInspect {
    pub source_class: ContextSourceClass,
    pub source_version: String,
    pub token_count: String,
    pub reason: ContextRejectionReason,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct HostControlInspect {
    pub distinct_from_destination: bool,
    pub destination_visible: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct CurrentAvailabilityInspect {
    pub working_target: SourceAvailability,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct AgentRunContextInspect {
    pub operation_requirement_id: String,
    pub input_snapshot_id: String,
    pub purpose: ContextPurpose,
    pub token_counting_profile: TokenCountingProfileInspect,
    pub sufficiency: ContextSufficiency,
    pub considered: Vec<ContextSourceInspect>,
    pub selected: Vec<ContextProjectionInspect>,
    pub rejected: Vec<ContextRejectionInspect>,
    pub host_control: HostControlInspect,
    pub assembly_manifest_id: String,
    pub destination_context_manifest: OptionalManifestRef,
    pub outbound_disclosure_manifest: OptionalManifestRef,
    pub destination_io: DestinationIo,
    pub current_availability: CurrentAvailabilityInspect,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub passage_targets: Option<Vec<PassageTarget>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub candidate_target: Option<ProposalCandidateTarget>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub selection_references: Option<Vec<SelectionReferenceInspect>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub joinable_block_ids: Option<Vec<String>>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum OptionalContinuationInspect {
    Absent,
    Present { continuation_binding_id: String },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum EvidenceAvailability {
    Current,
    Unknown,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum AttemptEvidence {
    SentContent {
        attempt_id: String,
        availability: EvidenceAvailability,
        content: String,
    },
    StoredReference {
        attempt_id: String,
        availability: EvidenceAvailability,
        reference_id: String,
    },
    ProviderReport {
        attempt_id: String,
        availability: EvidenceAvailability,
        report: String,
    },
    ProviderOpaque {
        attempt_id: String,
        availability: EvidenceAvailability,
        unknown_facts: Vec<String>,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum OptionalOpenedProposalInspect {
    Absent,
    Present { proposal_id: String },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ProseChangeLocationInspect {
    pub chapter_id: String,
    pub manuscript_block_id: String,
    pub base_authoritative_revision_id: String,
    pub candidate_text: String,
    pub explanation: String,
    pub outcome: ProseChangeLocationOutcome,
    pub current: Option<ProseChangeLocationCurrent>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ProseChangeLocationOutcome {
    Revised {
        proposal_id: String,
        operation_id: String,
        revision_id: String,
        prior_revision_id: String,
        validation_receipt_id: String,
    },
    Opened {
        proposal_id: String,
        operation_id: String,
        revision_id: String,
        validation_receipt_id: String,
    },
    Refused {
        reason: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ProseChangeLocationCurrent {
    pub revision_id: String,
    pub generation: String,
    pub validation: String,
    pub closure: String,
    pub resolution: String,
    pub reservation_state: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum OptionalDecisionInspect {
    Absent,
    ExecutionRefused {
        capability: String,
    },
    Advisory {
        decision_id: String,
        selected: bool,
        text: String,
        continuation: OptionalContinuationInspect,
    },
    ProseChange {
        decision_id: String,
        selected: bool,
        text: String,
        producer_input: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        locations: Option<Vec<ProseChangeLocationInspect>>,
        continuation: OptionalContinuationInspect,
        authoritative: bool,
        opened_proposal: OptionalOpenedProposalInspect,
    },
    /// A function request Decision: one entry for each ToolCall in item order (ADR 0040).
    ToolRequest {
        decision_id: String,
        calls: Vec<ToolCallInspect>,
    },
    /// A research synthesis Decision. `getResearchArtifact` reads its Research Artifact.
    ResearchSynthesis {
        decision_id: String,
        selected: bool,
        research_artifact_id: String,
        continuation: OptionalContinuationInspect,
    },
}

/// One result of a Run (ADR 0091).
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum AgentRunResultInspect {
    /// The Proposal that one `propose_edit` call opened, revised, or grew, with its locations.
    /// `tool_call_id` is its call in the Run Timeline.
    Proposal {
        decision_id: String,
        tool_call_id: String,
        proposal_id: String,
        locations: Vec<ProseChangeLocationInspect>,
    },
    /// The Research Artifact that a `submit_research` call recorded. `getResearchArtifact` reads
    /// it.
    ResearchArtifact {
        decision_id: String,
        tool_call_id: String,
        research_artifact_id: String,
    },
    /// The Memory Entry change that one settled `write_memory` call wrote, with the entry, its
    /// type, and the title of the version that it wrote (ADR 0094). `current` is true when the
    /// entry exists at the read. The entry identity is the target of a link and does not show;
    /// the result has no entry text (ADR 0130).
    MemoryWrite {
        decision_id: String,
        action: MemoryWriteActionInspect,
        memory_entry_id: String,
        entry_type: MemoryEntryTypeInspect,
        title: String,
        current: bool,
    },
    /// One Memory Entry that the final answer used, from the list `used_memory` of the `finish`
    /// call after the Host check, with the type and the title of the version that the Run read
    /// last or of the version at its Memory pin. `sentence` is the sentence of that read text that
    /// the row named, and `sentence_number` its place: the two come together, or none of the two.
    /// `current` is true when the entry exists at the read (ADR 0131).
    MemoryUse {
        decision_id: String,
        memory_entry_id: String,
        entry_type: MemoryEntryTypeInspect,
        title: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        sentence: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        sentence_number: Option<u32>,
        current: bool,
    },
    /// The final answer text of a completed Run. A final answer with no text is no result.
    Answer { decision_id: String, text: String },
    /// The replacement in the whole manuscript that one `propose_replacement` call suggests, with
    /// what the author did (ADR 0170). `counts` has the places of each pair: those to change at the
    /// call, or those that the author changed. `readReplacementPlaces` gives the present places.
    Replacement {
        decision_id: String,
        tool_call_id: String,
        summary: String,
        pairs: Vec<ReplacementPairInspect>,
        counts: Vec<String>,
        state: ReplacementStateInspect,
    },
}

/// The action of one `write_memory` call.
#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum MemoryWriteActionInspect {
    Create,
    Change,
    Delete,
}

/// What one ToolCall asked for, from its validated arguments, and how it settled.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ToolCallInspect {
    Search {
        query: String,
        outcome: ToolCallOutcomeInspect,
    },
    PageRead {
        urls: Vec<String>,
        outcome: ToolCallOutcomeInspect,
    },
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ToolCallOutcomeInspect {
    /// The ToolCall is not resolved.
    Pending,
    /// The server answered with a terminal result.
    Settled,
    /// The call failed, or the Host refused it.
    Failed,
    /// The dispatch claim committed and no result reached the Run: the call may have run
    /// (ADR 0086).
    Unknown,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ContinuationInputMappingInspect {
    None,
    Incremental,
    Full,
    NewTransport,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ContinuationAdmissionInspect {
    pub processing_destination_identity: String,
    pub evidence_revision: String,
    pub model_registration_revision: String,
    pub adapter_mapping: String,
    pub project_model_use_binding_revision: String,
    pub external_compatibility_decision: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum OptionalModelAttemptInspect {
    Absent,
    Present {
        model_attempt_id: String,
        destination_attempt_id: String,
        outbound_disclosure_event_id: String,
        model_invocation_id: String,
        dispatch_state: String,
        prior_continuation: OptionalContinuationInspect,
        known_prior_continuation: OptionalContinuationInspect,
        input_mapping: ContinuationInputMappingInspect,
        admission: Box<ContinuationAdmissionInspect>,
    },
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ActiveCompactionInstallState {
    Staged,
    Installed,
    Refused,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ActiveCompactionMappingKind {
    HostManaged,
    Native,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ActiveCompactionKnownInput {
    ModelAttempt {
        id: String,
    },
    Manifest {
        id: String,
    },
    Projection {
        source_class: String,
        source_version: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum OptionalCompactionInstallInspect {
    Absent,
    Present {
        run_step_id: String,
        model_invocation_id: String,
        model_attempt_id: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
#[allow(clippy::large_enum_variant)]
pub enum OptionalActiveCompactionInspect {
    Absent,
    Present {
        compaction_id: String,
        install_state: ActiveCompactionInstallState,
        prior_model_attempt_id: String,
        prior_manifest_id: String,
        prior_run_step_id: String,
        producer_model_attempt_id: String,
        producer_manifest_id: String,
        producer_invocation_id: String,
        producer: String,
        mapping_kind: ActiveCompactionMappingKind,
        mapping_revision: String,
        known_inputs: Vec<ActiveCompactionKnownInput>,
        output_text: String,
        usage: AgentRunUsageInspect,
        loss_facts: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        refusal_reason: Option<String>,
        installed: OptionalCompactionInstallInspect,
        preserved_item_ids: Vec<String>,
        admission: ContinuationAdmissionInspect,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        stub_tool_call_ids: Option<Vec<String>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        kept_author_message_ids: Option<Vec<String>>,
    },
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ReferenceRecoveryDisposition {
    Rebuilt,
    Blocked,
    UnknownCreate,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum OptionalReferenceRecoveryInspect {
    Absent,
    Present {
        recovery_id: String,
        disposition: ReferenceRecoveryDisposition,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        block_reason: Option<String>,
        predecessor_run_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        predecessor_continuation_binding_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        run_step_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model_invocation_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model_attempt_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        assembly_manifest_id: Option<String>,
        lossless_provider_reconstruction: bool,
        semantic_erasure: bool,
        opaque_reused: bool,
        covered_content_included: bool,
        predecessor_terminal: bool,
    },
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum OriginalResultRetrievalDisposition {
    KeptUnknown,
    EvidenceOnly,
    Settled,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum OptionalOriginalResultRetrievalInspect {
    Absent,
    Present {
        reconciliation_id: String,
        disposition: OriginalResultRetrievalDisposition,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        keep_reason: Option<String>,
        original_model_attempt_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        response_reference_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        retrieval_attempt_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        assembly_manifest_id: Option<String>,
        repeats_original_create: bool,
        resumes_stream: bool,
        proves_create_idempotency: bool,
        supplies_decision: bool,
        supplies_tool_call: bool,
        advances_continuation: bool,
        reservation_released: bool,
        usage_kind: String,
    },
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum UnknownCreateSuccessorDisposition {
    Fenced,
    Dispatched,
    Paused,
    Prohibited,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum OptionalUnknownCreateSuccessorInspect {
    Absent,
    Present {
        recovery_id: String,
        disposition: UnknownCreateSuccessorDisposition,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        pause_reason: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        lookup_unavailable_reason: Option<String>,
        predecessor_model_attempt_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        successor_model_attempt_id: Option<String>,
        model_invocation_id: String,
        predecessor_fenced: bool,
        allowance_consumed: bool,
        predecessor_usage_kind: String,
        predecessor_reservation_released: bool,
        successor_settles_predecessor: bool,
        supplies_tool_call: bool,
        advances_predecessor_continuation: bool,
        reuses_changed_context: bool,
    },
}

#[derive(Clone, Debug, Default, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct GetAgentRunRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_attempt_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct AgentRunStreamItemInspect {
    pub item_id: String,
    pub role: String,
    pub state: String,
    pub phase: String,
    pub text: Option<String>,
    pub summary: Option<String>,
    pub call_id: Option<String>,
    pub arguments: Option<String>,
    pub refusal: Option<String>,
}

/// The provisional text of the Model Attempt that runs now (ADR 0109). It is a display
/// only, and no command uses it.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct RunPreviewInspect {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub answer_text: Option<String>,
    // The text of each started `candidate_text` of each `propose_edit` call that is not resolved, in
    // call order.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub change_texts: Option<Vec<String>>,
    // The started Work Note, when the first call of the response is not stored (ADR 0172).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub work_notes: Option<Vec<String>>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct AgentRunUsageInspect {
    pub kind: String,
}

/// The cache setting of a real Model Attempt and the cache use that the destination reported.
/// No field claims a cache hit or a saving.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum AttemptCacheInspect {
    NotRecorded,
    Recorded {
        implicit_cache: String,
        explicit_cache: String,
        observed_use: String,
        cached_input_tokens: Option<u32>,
    },
}

/// Settings evidence from the exact revision captured by this Run.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum CapturedMemorySettingsInspect {
    Available {
        memory_settings_revision: String,
        use_enabled: bool,
        contribution_enabled: bool,
    },
    Unavailable,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct AgentRunSteeringInspect {
    pub steering_input_id: String,
    pub input_position: String,
    pub author_message: String,
    // The Run read gives the snapshot and the Model Attempt of the RunStep that read the input,
    // when one read it. The row of the Conversation read gives neither, because the panel reads
    // neither.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub input_snapshot_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub model_attempt_id: Option<String>,
}

/// Why a Run or a Subrun ended with no final answer. `not_sent`: the last request did not leave
/// StoryOS. `no_complete_answer`: a request left, and no complete answer came. `destination_refused`:
/// the model service refused the last request. `output_limit`: the response used all its output
/// tokens. `step_limit`: the last RunStep gave no text. `no_text`: the answer of a Subrun is blank.
/// `too_long`: the request was too long.
#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum StopReasonInspect {
    NotSent,
    NoCompleteAnswer,
    DestinationRefused,
    OutputLimit,
    StepLimit,
    NoText,
    TooLong,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct GetAgentRunResponse {
    pub schema_id: String,
    pub correlation_id: String,
    pub project_scope: crate::release1::ProjectScope,
    pub project_agent_id: String,
    pub conversation_id: String,
    pub memory_settings_revision: String,
    pub captured_memory_settings: CapturedMemorySettingsInspect,
    pub run_id: String,
    pub status: AgentRunStatus,
    // The stored time of the Receipt of the Run: its start.
    pub started_at: String,
    // The stored time of the settlement that ended the Run. No field when the Run did not end, or
    // when it ended before StoryOS stored that time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ended_at: Option<String>,
    // The cause that the stored records prove, for a Run that ended with no final answer. No field
    // for a Run that works, for one that the author cancelled, and with no proved cause.
    // Only the Run read has it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub stop_reason: Option<StopReasonInspect>,
    // Only the Run read has it: the Run Timeline. Each Tool Use and each Subrun Request of the Run
    // in the order of the RunStep and of the call, each Work Note before the item of its call,
    // each Steering Input before the items of the RunStep that read it, and each Steering Input
    // that no RunStep read at the end. No field when the Run has no item.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub timeline: Option<Vec<crate::RunTimelineItemInspect>>,
    // Only the Run read has it: each research call of the Run with an unknown outcome, in ToolCall
    // order (ADR 0086). No field when the Run has no such call.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub unknown_calls: Option<Vec<crate::UnknownResearchCallInspect>>,
    pub context: AgentRunContextInspect,
    // In the Run read, the Host derives one kind from `results` for a client that reads one
    // kind: the last Proposal gives `prose_change`, else a Research Artifact gives
    // `research_synthesis`, else it is the Decision of the active RunStep or the refusal of the Run.
    // In a read of one Model Attempt, it is the Decision of that RunStep (ADR 0091).
    pub decision: OptionalDecisionInspect,
    // Only the Run read has it: each result of the Run, in the order in which the model made
    // it. No result replaces another (ADR 0091).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub results: Option<Vec<AgentRunResultInspect>>,
    // Only the Run read has it: each selected Skill in the order of the Skill names, then each
    // settled load in item order. No field when the Run used no Skill (ADR 0089).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub skill_uses: Option<Vec<crate::SkillUseInspect>>,
    // Only the Run read has it: the steps of the newest accepted `update_plan` call of the Run, in
    // their order, while the Run works and after it ends. No field when the Run has no accepted
    // call (ADR 0103).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub plan: Option<Vec<crate::PlanStepInspect>>,
    // Only the Run read has it, while the Run works and when a text is not empty (ADR 0109).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub run_preview: Option<RunPreviewInspect>,
    pub model_attempt: OptionalModelAttemptInspect,
    // The last compaction record of the Run.
    pub active_compaction: OptionalActiveCompactionInspect,
    // Each compaction record of the Run in RunStep order, or no field when the Run has none
    // (ADR 0093). Each item is `present`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub compactions: Option<Vec<OptionalActiveCompactionInspect>>,
    pub reference_recovery: OptionalReferenceRecoveryInspect,
    pub original_result_retrieval: OptionalOriginalResultRetrievalInspect,
    pub unknown_create_successor: OptionalUnknownCreateSuccessorInspect,
    // Only the read of one Model Attempt has it: the content that StoryOS sent to the model in
    // that Model Attempt (ADR 0113).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schemars(with = "Vec<AttemptEvidence>")]
    #[ts(optional)]
    pub evidence: Option<Vec<AttemptEvidence>>,
    pub items: Vec<AgentRunStreamItemInspect>,
    pub usage: AgentRunUsageInspect,
    pub cache: AttemptCacheInspect,
    pub redaction_profile: String,
}
