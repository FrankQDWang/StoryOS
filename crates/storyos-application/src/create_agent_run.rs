use std::convert::Infallible;
use std::future::Future;

use storyos_core::{AgentRunStatus, CreateAgentRunRefusal};

use crate::{ActivityApplied, ProjectCommandSettlement, ProjectScope, RefusableCommandError};

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ConversationSelection {
    New,
    Existing { conversation_id: String },
}

/// One createAgentRun. The Server allocates the identities of the new Run and conversation.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CreateAgentRunInput {
    pub conversation: ConversationSelection,
    pub author_message: String,
    pub chapter_id: String,
    pub passage_targets: Option<Vec<storyos_core::PassageContextTarget>>,
    pub selection_references: Option<Vec<storyos_core::SelectionReference>>,
    pub run_id: String,
    pub conversation_id: String,
    pub project_agent_id: String,
    /// The destination of the deployment, from Host configuration. The Run binds it. `None`
    /// refuses a first use, and an exact retry still replays its acknowledgement.
    pub destination: Option<storyos_core::DeploymentDestination>,
    /// The research destination of the deployment, from Host configuration. The Project gets
    /// its current research records before the Run is admitted (ADR 0090). `None` offers none.
    pub research: Option<&'static storyos_core::ResearchToolOffer>,
    /// The embedding Registration of the deployment, from Host configuration. The Project gets
    /// its current embedding grant and use binding before the Run is admitted (ADR 0095).
    /// `None` offers none.
    pub embedding: Option<&'static storyos_core::EmbeddingRegistration>,
    /// The Skill set of the deployment, from Host configuration. The Project gets the Snapshot of
    /// each Skill, and the Run pins its catalog (ADR 0089). An empty set offers nothing.
    pub skills: std::sync::Arc<storyos_core::SkillSet>,
    /// The Skills that the author selected for this Run. Empty: no selection (ADR 0089).
    pub skill_selections: Vec<storyos_core::SkillPackageReference>,
    /// The Reasoning Effort of the Run: the requested value or the default of the Registration of
    /// the destination (ADR 0110). `None` only with no destination.
    pub reasoning_effort: Option<storyos_core::ReasoningEffort>,
    /// The place of the Run in the tree of the Runs of its Project (ADR 0137).
    pub place: RunPlace,
}

/// The place of a new Run of the author in the tree of the Runs of its Project (ADR 0137).
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum RunPlace {
    /// After the newest Run of an existing Conversation, or the first Run of a new Conversation.
    AfterNewest,
    /// After the named Run.
    After { run_id: String },
    /// A version of the turn of the named Run: after the Run before that Run, with the first
    /// version of that turn (ADR 0138).
    VersionOf { run_id: String },
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum WorkingTargetAvailability {
    Current,
    Unavailable,
    Superseded { current_revision_id: String },
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentRunContext {
    pub record: storyos_core::CurrentPassageAssemblyRecord,
    pub assembly_manifest_id: String,
    pub destination_context_manifest_id: Option<String>,
    pub outbound_disclosure_manifest_id: Option<String>,
    pub working_target_availability: WorkingTargetAvailability,
    /// The current availability of each selection reference, in reference order.
    pub reference_availability: Vec<WorkingTargetAvailability>,
    /// The Joinable Blocks that the dispatched request of the decision marked (ADR 0071).
    pub joinable_block_ids: Vec<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CapturedMemorySettings {
    pub use_enabled: bool,
    pub contribution_enabled: bool,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum AgentRunReadSelection {
    Current,
    ModelAttempt(String),
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentRunSteeringInspect {
    pub steering_input_id: String,
    pub input_position: String,
    pub author_message: String,
    pub input_snapshot_id: Option<String>,
    pub model_attempt_id: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentRunRecord {
    /// The adapter of the Model Registration that the AgentRun pinned.
    pub adapter: storyos_core::ModelAdapter,
    pub project_agent_id: String,
    pub conversation_id: String,
    pub memory_settings_revision: String,
    pub captured_memory_settings: Option<CapturedMemorySettings>,
    pub run_id: String,
    pub status: AgentRunStatus,
    /// The stored time of the Receipt of the Run, as UTC text.
    pub started_at: String,
    /// The stored time of the settlement that ended the Run, as UTC text, when it has one.
    pub ended_at: Option<String>,
    pub steering_inputs: Vec<AgentRunSteeringInspect>,
    pub context: AgentRunContext,
    pub decision: AgentRunDecisionInspect,
    /// Each result of the Run in the order in which the model made it. Only the Run read has it.
    pub results: Option<Vec<storyos_contracts::AgentRunResultInspect>>,
    /// Each Skill that the Run used (ADR 0089). Only the Run read has it.
    pub skill_uses: Option<Vec<storyos_core::SkillUse>>,
    /// Each Tool Use of the Run (ADR 0119). Only the Run read has it.
    pub tool_uses: Option<Vec<storyos_core::ToolUse>>,
    /// The plan of the Run: the steps of its newest settled `update_plan` call (ADR 0103). Only the
    /// Run read has it, and a Run with no settled call has none.
    pub plan: Option<Vec<storyos_core::PlanStep>>,
    /// Each Subrun Request of the Run, in the order of its calls (ADR 0103). Only the
    /// Run read has it, and a Run with no Subrun Request has none.
    pub subruns: Option<Vec<SubrunEntry>>,
    /// The Run Timeline. Only the Run read has it.
    pub timeline: Option<Vec<RunTimelineItem>>,
    /// The Run Preview (ADR 0109). Only the Run read of a Run that works has it.
    pub run_preview: Option<storyos_contracts::RunPreviewInspect>,
    pub model: Option<AgentRunModelInspect>,
    /// Each compaction record of the Run, in RunStep order (ADR 0093).
    pub compactions: Vec<ActiveCompactionInspect>,
    pub reference_recovery: Option<ReferenceRecoveryInspect>,
    pub original_result_retrieval: Option<OriginalResultRetrievalInspect>,
    pub unknown_create_successor: Option<UnknownCreateSuccessorInspect>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ActiveCompactionInstallState {
    Staged,
    Installed,
    Refused,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ActiveCompactionMappingKind {
    HostManaged,
    Native,
}

#[derive(Clone, Debug, Eq, PartialEq)]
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

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ActiveCompactionInspect {
    pub compaction_id: String,
    pub install_state: ActiveCompactionInstallState,
    pub prior_model_attempt_id: String,
    pub prior_manifest_id: String,
    pub prior_run_step_id: String,
    pub producer_model_attempt_id: String,
    pub producer_manifest_id: String,
    pub producer_invocation_id: String,
    pub producer: String,
    pub mapping_kind: ActiveCompactionMappingKind,
    pub mapping_revision: String,
    pub known_inputs: Vec<ActiveCompactionKnownInput>,
    pub output_text: String,
    pub usage_kind: String,
    pub loss_facts: Vec<String>,
    pub refusal_reason: Option<String>,
    pub installed_run_step_id: Option<String>,
    pub installed_model_invocation_id: Option<String>,
    pub installed_model_attempt_id: Option<String>,
    pub preserved_item_ids: Vec<String>,
    pub admission: AgentRunContinuationAdmission,
    /// Each ToolCall whose result the later request sends as a stub (ADR 0093).
    pub stub_tool_call_ids: Vec<String>,
    /// Each earlier author message that the later request sends (ADR 0093).
    pub kept_author_message_ids: Vec<String>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ReferenceRecoveryDisposition {
    Rebuilt,
    Blocked,
    UnknownCreate,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReferenceRecoveryInspect {
    pub recovery_id: String,
    pub disposition: ReferenceRecoveryDisposition,
    pub block_reason: Option<String>,
    pub predecessor_run_id: String,
    pub predecessor_continuation_binding_id: Option<String>,
    pub run_step_id: Option<String>,
    pub model_invocation_id: Option<String>,
    pub model_attempt_id: Option<String>,
    pub assembly_manifest_id: Option<String>,
    pub lossless_provider_reconstruction: bool,
    pub semantic_erasure: bool,
    pub opaque_reused: bool,
    pub covered_content_included: bool,
    pub predecessor_terminal: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum OriginalResultRetrievalDisposition {
    KeptUnknown,
    EvidenceOnly,
    Settled,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OriginalResultRetrievalInspect {
    pub reconciliation_id: String,
    pub disposition: OriginalResultRetrievalDisposition,
    pub keep_reason: Option<String>,
    pub original_model_attempt_id: String,
    pub response_reference_id: Option<String>,
    pub retrieval_attempt_id: Option<String>,
    pub assembly_manifest_id: Option<String>,
    pub repeats_original_create: bool,
    pub resumes_stream: bool,
    pub proves_create_idempotency: bool,
    pub supplies_decision: bool,
    pub supplies_tool_call: bool,
    pub advances_continuation: bool,
    pub reservation_released: bool,
    pub usage_kind: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum UnknownCreateSuccessorDisposition {
    Fenced,
    Dispatched,
    Paused,
    Prohibited,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UnknownCreateSuccessorInspect {
    pub recovery_id: String,
    pub disposition: UnknownCreateSuccessorDisposition,
    pub pause_reason: Option<String>,
    pub lookup_unavailable_reason: Option<String>,
    pub predecessor_model_attempt_id: String,
    pub successor_model_attempt_id: Option<String>,
    pub model_invocation_id: String,
    pub predecessor_fenced: bool,
    pub allowance_consumed: bool,
    pub predecessor_usage_kind: String,
    pub predecessor_reservation_released: bool,
    pub successor_settles_predecessor: bool,
    pub supplies_tool_call: bool,
    pub advances_predecessor_continuation: bool,
    pub reuses_changed_context: bool,
}

/// Returns the wire status of one AgentRun status.
pub fn wire_agent_run_status(status: AgentRunStatus) -> storyos_contracts::AgentRunStatus {
    match status {
        AgentRunStatus::Queued => storyos_contracts::AgentRunStatus::Queued,
        AgentRunStatus::Claimed => storyos_contracts::AgentRunStatus::Claimed,
        AgentRunStatus::Waiting => storyos_contracts::AgentRunStatus::Waiting,
        AgentRunStatus::Paused => storyos_contracts::AgentRunStatus::Paused,
        AgentRunStatus::Completed => storyos_contracts::AgentRunStatus::Completed,
        AgentRunStatus::Refused => storyos_contracts::AgentRunStatus::Refused,
        AgentRunStatus::Cancelled => storyos_contracts::AgentRunStatus::Cancelled,
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum AgentRunDecisionInspect {
    Absent,
    ExecutionRefused {
        capability: String,
    },
    Advisory {
        decision_id: String,
        selected: bool,
        text: String,
        continuation_binding_id: Option<String>,
    },
    ProseChange {
        decision_id: String,
        selected: bool,
        text: String,
        producer_input: String,
        locations: Option<Vec<storyos_contracts::ProseChangeLocationInspect>>,
        continuation_binding_id: Option<String>,
        opened_proposal_id: Option<String>,
    },
    ToolRequest {
        decision_id: String,
        calls: Vec<storyos_contracts::ToolCallInspect>,
    },
    ResearchSynthesis {
        decision_id: String,
        selected: bool,
        research_artifact_id: String,
        continuation_binding_id: Option<String>,
    },
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AgentRunInputMapping {
    None,
    Incremental,
    Full,
    NewTransport,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentRunContinuationAdmission {
    pub processing_destination_identity: String,
    pub evidence_revision: String,
    pub model_registration_revision: String,
    pub adapter_mapping: String,
    pub project_model_use_binding_revision: String,
    pub external_compatibility_decision: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentRunModelInspect {
    pub model_attempt_id: String,
    pub destination_attempt_id: String,
    pub outbound_disclosure_event_id: String,
    pub model_invocation_id: String,
    pub dispatch_state: String,
    pub prior_continuation_binding_id: Option<String>,
    pub known_prior_continuation_binding_id: Option<String>,
    pub input_mapping: AgentRunInputMapping,
    pub admission: AgentRunContinuationAdmission,
    /// `None` in the Run read: only the read of one Model Attempt has the evidence (ADR 0113).
    pub evidence: Option<Vec<AgentRunEvidence>>,
    pub items: Vec<AgentRunStreamItem>,
    pub usage_kind: String,
    /// `None` for an Attempt that reaches no Provider.
    pub cache: Option<AttemptCache>,
}

/// The cache setting of one real Model Attempt and the cache use that the destination reported.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct AttemptCache {
    pub setting: crate::CacheSetting,
    pub observed: crate::CacheUse,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentRunStreamItem {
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

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum AgentRunEvidence {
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

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum EvidenceAvailability {
    Current,
    Unknown,
}

/// The applied effect of one createAgentRun: the queued Run and the settings that it captures.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CreateAgentRunApplied {
    pub project_agent_id: String,
    pub conversation_id: String,
    pub memory_settings_revision: String,
    pub run_id: String,
    /// The Proposals of the replaced answer that the admission of a version closed (ADR 0139).
    pub closed_proposal_ids: Vec<String>,
}

pub type CreateAgentRunSettlement = ProjectCommandSettlement<
    ActivityApplied<CreateAgentRunApplied>,
    Infallible,
    Infallible,
    Infallible,
>;

pub type CreateAgentRunCommandError = RefusableCommandError<CreateAgentRunRefusal>;

/// A failure while reading an AgentRun or assembling its Context.
#[derive(Debug)]
pub enum CreateAgentRunError {
    BindingConflict,
    Unavailable(Box<dyn std::error::Error + Send + Sync>),
}

impl std::fmt::Display for CreateAgentRunError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::BindingConflict => formatter.write_str("The createAgentRun binding conflicts"),
            Self::Unavailable(_) => formatter.write_str("The createAgentRun store is unavailable"),
        }
    }
}

impl std::error::Error for CreateAgentRunError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Unavailable(source) => Some(source.as_ref()),
            Self::BindingConflict => None,
        }
    }
}

/// Reads one AgentRun in exact Project Scope.
pub trait AgentRunReadStore: Sync {
    fn read_agent_run(
        &self,
        scope: &ProjectScope,
        run_id: &str,
        selection: &AgentRunReadSelection,
    ) -> impl Future<Output = Result<Option<AgentRunRecord>, CreateAgentRunError>> + Send;

    fn read_subrun(
        &self,
        scope: &ProjectScope,
        subrun_id: &str,
    ) -> impl Future<Output = Result<Option<SubrunRecord>, CreateAgentRunError>> + Send;
}

pub async fn inspect_agent_run(
    store: &impl AgentRunReadStore,
    scope: &ProjectScope,
    run_id: &str,
    selection: &AgentRunReadSelection,
) -> Result<Option<AgentRunRecord>, CreateAgentRunError> {
    store.read_agent_run(scope, run_id, selection).await
}

/// One item of the Run Timeline.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum RunTimelineItem {
    ToolUse {
        tool_call_id: String,
        tool_use: storyos_core::ToolUse,
    },
    SteeringInput(AgentRunSteeringInspect),
    Subrun(SubrunEntry),
}

/// One Subrun Request of a Run: the Subrun, the title of its call, and its state.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SubrunEntry {
    pub subrun_id: String,
    pub title: String,
    pub state: storyos_core::SubrunState,
}

/// The record of one Subrun (ADR 0103). `step_count` is the count of its RunSteps that
/// have a Model Attempt with a settled response, and `answer` is its final answer, only for the
/// state `completed`.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SubrunRecord {
    pub title: String,
    pub brief: String,
    pub state: storyos_core::SubrunState,
    pub step_count: u32,
    pub steps: Vec<storyos_core::SubrunStep>,
    pub answer: Option<String>,
}

/// The record of the Subrun `subrun_id` of a Run of the author of the Project, or `None` for
/// each other identity.
pub async fn inspect_subrun(
    store: &impl AgentRunReadStore,
    scope: &ProjectScope,
    subrun_id: &str,
) -> Result<Option<SubrunRecord>, CreateAgentRunError> {
    store.read_subrun(scope, subrun_id).await
}
