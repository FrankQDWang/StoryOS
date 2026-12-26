//! Project query use cases and inward-facing ports.
//!
//! Durable identities cannot be exchanged at the Application boundary:
//!
//! ```compile_fail
//! use storyos_application::{ProjectId, ProjectScope, UserId};
//!
//! let _scope = ProjectScope::new(
//!     ProjectId::new("018f0000-0000-7001-8000-000000000002"),
//!     UserId::new("018f0000-0000-7001-8000-000000000001"),
//! );
//! ```
//!
//! ```compile_fail
//! use storyos_application::{Chapter, ChapterId, RevisionId};
//!
//! let _chapter = Chapter {
//!     chapter_id: RevisionId::new("018f0000-0000-7001-8000-000000000005"),
//!     title: "Chapter".to_owned(),
//!     revision_id: ChapterId::new("018f0000-0000-7001-8000-000000000003"),
//!     body: "Body".to_owned(),
//!     blocks: Vec::new(),
//! };
//! ```

pub use storyos_core::{FirstLine, ManuscriptBlock, ManuscriptBlockKind};

use std::future::Future;

mod acceptance_refusal;
pub use acceptance_refusal::{
    AcceptanceRefusal, AcceptanceRefusalBoundary, AcceptanceRefusalReason,
};
mod accept_proposal;
mod agent_run_control;
mod agent_run_work;
mod author_edit;
mod author_edit_wire;
mod create_request_input;
mod embedding_gateway;
mod model_gateway;
mod model_gateway_ports;
mod model_lease_renewal;
mod model_rejection;
mod model_stream_commit;
mod tool_gateway;
mod tool_gateway_ports;
pub use author_edit_wire::{author_edit_units_from_wire, first_line_from_wire, first_line_to_wire};
mod author_edit_outcome;
mod diagnostics;
pub use diagnostics::{
    CommandCorrelation, DiagnosticField, DiagnosticId, ElapsedMicros, SqlState, failed_run_ids,
    register_sql_state,
};
mod challenge_rate_class;
pub use challenge_rate_class::ChallengeRateClass;
mod chapter_query;
mod create_agent_run;
mod create_project;
mod create_project_challenge;
mod delete_memory_entry;
mod editor_session;
mod export_work;
mod get_proposal;
mod list_projects;
mod manuscript_search;
mod manuscript_statistics;
mod manuscript_structure;
mod manuscript_tree;
mod memory_capture;
mod memory_consolidation;
mod memory_entries;
mod memory_work_schedule;
mod open_proposal_list;
mod passage_index;
mod passage_index_work;
mod passage_ranking;
mod pinned_export_source;
mod project_activity;
mod project_command;
mod project_conversations;
mod project_export;
mod project_export_work;
mod project_settings;
mod readable_export;
mod readable_export_work;
mod reject_proposal_operations;
mod research_source;
mod run_timeline;
mod set_current_chapter;
mod snapshot;
mod undo_latest_author_action;
mod update_memory_entry;
mod update_project_assistance;
mod update_project_instruction;
mod withdraw_proposal;

pub use author_edit::{
    ApplyAuthorEditCommand, AuthorCommandAdmissionIds, AuthorEditCommandSettlement,
    AuthorEditError, AuthorEditProposalTarget, AuthorEditSettlement, AuthorEditSettlementEffect,
    AuthoritativeAppliedIds,
};
pub use author_edit_outcome::{
    ApplyAuthorEditOutcome, ApplyAuthorEditOutcomeResolveError, ApplyAuthorEditOutcomeResolver,
    ApplyAuthorEditReconfirmationReason, ApplyAuthorEditRejectionReason,
    ApplyAuthorEditUnknownObservation, CommittedApplyAuthorEdit,
    RequiresReconfirmationApplyAuthorEdit, ResolveApplyAuthorEditOutcome,
    get_apply_author_edit_outcome,
};

pub use accept_proposal::{AcceptProposalInput, AcceptProposalSettlement};
pub use agent_run_control::{
    AgentRunControlRefusal, CancelAgentRunApplied, CancelAgentRunError, CancelAgentRunInput,
    CancelAgentRunSettlement, PauseAgentRunApplied, PauseAgentRunError, PauseAgentRunInput,
    PauseAgentRunSettlement, SteerAgentRunError, SteerAgentRunInput, SteerAgentRunSettlement,
    SteeringRetained,
};
pub use agent_run_work::{
    AgentRunClaim, AgentRunWorkStore, BackgroundWork, ClaimedAgentRun, CompleteAgentRun,
    CompleteAgentRunError, claim_next_agent_run,
};
pub use chapter_query::{ChapterQueryFacts, ChapterQueryReader, OpenChapter, open_chapter};
pub use create_agent_run::{
    ActiveCompactionInspect, ActiveCompactionInstallState, ActiveCompactionKnownInput,
    ActiveCompactionMappingKind, AgentRunContext, AgentRunContinuationAdmission,
    AgentRunDecisionInspect, AgentRunEvidence, AgentRunInputMapping, AgentRunModelInspect,
    AgentRunReadSelection, AgentRunReadStore, AgentRunRecord, AgentRunSteeringInspect,
    AgentRunStreamItem, AttemptCache, CapturedMemorySettings, ConversationSelection,
    CreateAgentRunApplied, CreateAgentRunCommandError, CreateAgentRunError, CreateAgentRunInput,
    CreateAgentRunSettlement, EvidenceAvailability, OriginalResultRetrievalDisposition,
    OriginalResultRetrievalInspect, ReferenceRecoveryDisposition, ReferenceRecoveryInspect,
    RunPlace, SubrunEntry, SubrunRecord, UnknownCreateSuccessorDisposition,
    UnknownCreateSuccessorInspect, WorkingTargetAvailability, inspect_agent_run, inspect_subrun,
    wire_agent_run_status,
};
pub use create_project::{
    CreateProjectCommand, CreateProjectError, CreateProjectSettlement, CreateProjectStore,
    FirstChapterTitles, create_project,
};
pub use create_project_challenge::{
    CreateProjectChallenge, CreateProjectChallengeBinding, CreateProjectChallengeStore,
    IssueCreateProjectChallenge, issue_create_project_challenge,
};
pub use delete_memory_entry::{
    DeleteMemoryEntryError, DeleteMemoryEntryInput, DeleteMemoryEntrySettlement, MemoryEntryDeleted,
};
pub use embedding_gateway::{
    EmbeddingClaim, EmbeddingDispatchStore, EmbeddingObservation, EmbeddingProjection,
    EmbeddingProviderAdapter, EmbeddingRecord, EmbeddingResult, EmbeddingRoute, EmbeddingUsage,
    PreparedEmbeddingRequest, dispatch_embedding,
};
pub use export_work::{ClaimedExportWork, ExportWorkStore, claim_next_export_work};
pub use get_proposal::{
    BlockProposalRecord, ProposalOperationRecord, ProposalReader, open_proposal,
};
pub use list_projects::{ProjectLibrary, ProjectListItem, list_owned_projects};
pub use manuscript_search::{
    MANUSCRIPT_SEARCH_LIMIT_PROFILE_REVISION, ManuscriptSearchBlockFact,
    ManuscriptSearchChapterFact, ManuscriptSearchCompleteness, ManuscriptSearchFactExtent,
    ManuscriptSearchFacts, ManuscriptSearchMatch, ManuscriptSearchRead, ManuscriptSearchReader,
    ManuscriptSearchRequest, ManuscriptSearchSelection, ManuscriptSearchSide, SearchManuscript,
    search_manuscript,
};
pub use manuscript_statistics::{
    ChapterStatistics, GetManuscriptStatistics, MANUSCRIPT_STATISTICS_LIMIT_PROFILE_REVISION,
    ManuscriptStatisticsRequest, ManuscriptTotals, get_manuscript_statistics,
};
pub use manuscript_structure::{
    ChapterCreated, ChapterDeleted, CreateChapterInput, CreateChapterPublicOrder,
    CreateChapterSettlement, CreateVolumeInput, CreateVolumePublicOrder, CreateVolumeSettlement,
    DeleteChapterInput, DeleteChapterSettlement, DeleteVolumeInput, DeleteVolumeSettlement,
    UpdateChapterInput, UpdateChapterSettlement, UpdateVolumeInput, UpdateVolumeSettlement,
    VolumeCreated, VolumeDeleted,
};
pub use manuscript_tree::{
    CanonicalManuscriptTree, CanonicalTreeFacts, CanonicalTreeRead, ChapterFact, ChapterNode,
    GetManuscriptTree, ManuscriptTreeReader, VolumeFact, VolumeId, VolumeNode, get_manuscript_tree,
};
pub use memory_capture::{MemoryCaptureSource, MemoryCaptureStartRefusal, StartedMemoryCapture};
pub use memory_consolidation::{StartedIntentPass, StartedMemoryConsolidation};
pub use memory_entries::{
    MemoryEntryFlagItem, MemoryEntryIntentItem, MemoryEntryListItem, MemoryEntryListOrigin,
    MemoryEntryReader, MemoryEntrySourceItem, MemoryIntentChapterItem, list_memory_entries,
    memory_entry_type_inspect,
};
pub use memory_work_schedule::{
    ClaimedMemoryWork, MemoryWorkOutcome, MemoryWorkScheduleStore, MemoryWorkSource,
};
pub use model_gateway::{
    complete_agent_run, complete_agent_run_with_destinations, complete_agent_run_with_tools,
};
pub use model_gateway_ports::{
    AbortRequest, CacheSetting, CacheUse, CommittedCancellation, ContractFaultObserver,
    ContractFaultPoint, CreatePurpose, CreateRequest, CredentialReference, CredentialResolver,
    CurrentInput, DeclaredTarget, DestinationRequest, DispatchClaim, DispatchRecord, GatewayClock,
    ModelDispatchStore, ModelProviderAdapter, ModelResponse, ModelStreamSink, ModelUsage,
    NextDispatchWork, NoContractFaults, Observation, PROVISIONAL_STREAM_COMMIT_INTERVAL,
    PROVISIONAL_STREAM_EVENT_BOUND, PreDispatchRefusal, PreparedRequest, PriorInput,
    PriorResponseCalls, ReferenceRetrieval, ReportedBinding, RequestAttempt, RequestBounds,
    RequestContextItem, RequestRoute, ResolvedCredential, ResponseReference, RetrievePurpose,
    RetrieveRequest, StreamControl, StreamStop, ToolOutput, ToolOutputOrigin, ToolProbeRequest,
    WirePayloadProjection,
};
pub use model_rejection::RejectionCondition;
pub use open_proposal_list::{
    OpenProposalList, OpenProposalListItem, OpenProposalListReader, list_open_proposals,
};
pub use passage_index::{
    ChapterPassageSource, PassageIndexFacts, PassageVectorKey, PassageVectorRow, PassageVectorStore,
};
pub use passage_index_work::{
    ClaimedPassageIndex, PASSAGE_INDEX_LEASE, PASSAGE_INDEX_QUIET_TIME, PassageIndexStep,
    PassageIndexWorkStore, claim_next_passage_index_work, step_passage_index_work,
};
pub use passage_ranking::{PassageRankingFacts, QuestionVector};
pub use pinned_export_source::{
    PinnedArchiveFamily, PinnedExportSource, PinnedExportSourceFacts,
    render_readable_manuscript_from_pinned_source,
};
pub use project_command::{
    ActionApplied, ActivityApplied, AdmittedProjectCommand, AuthorityEvidence,
    ChapterSelectionApplied, ChapterSelectionAuthority, ProjectCommandEnvelope,
    ProjectCommandError, ProjectCommandSettlement, RefusableCommandError, RevisionApplied,
    StructureApplied, StructureAuthority, StructureAuthorityEvidence, StructureSettlement,
};
pub use project_conversations::{
    AgentRunShown, ConversationBranchPoint, ProjectConversationList, ProjectConversationListItem,
    ProjectConversationRead, ProjectConversationReader, ProjectConversationRunItem,
    StoredConversationRuns, list_project_conversations, read_project_conversation,
};
pub use project_export::{
    ArchiveExportOperation, ArchiveExportRefusal, ExportOperationPage, ExportOperationProgress,
    ExportOperationReader, ExportProjectArchiveAdmission, ExportProjectArchiveError,
    ExportProjectArchiveInput, GetExportOperation, PROJECT_ARCHIVE_ZIP_MEDIA_TYPE,
    PROJECT_EXPORT_ARCHIVE_PATH_PROFILE, PROJECT_EXPORT_ARCHIVE_PROFILE, VerifiedExportArchive,
    get_export_operation, get_verified_export_archive,
};
pub use project_export_work::{
    ArchiveExportWorkStore, ClaimedArchiveExport, CompleteArchiveExport,
    CompleteArchiveExportError, claim_next_archive_export, complete_archive_export,
};
pub use project_settings::{
    DeleteProjectInput, DeleteProjectOutcome, UpdateProjectInput, UpdateProjectSettlement,
    delete_project,
};
pub use readable_export::{
    ExportHumanReadableManuscriptAdmission, ExportHumanReadableManuscriptError,
    ExportHumanReadableManuscriptInput, GetHumanReadableManuscriptExport,
    HumanReadableManuscriptExportPage, HumanReadableManuscriptExportProgress,
    HumanReadableManuscriptExportReader, ReadableExportExtent, ReadableExportOperation,
    ReadableExportSelectionChanged, get_human_readable_manuscript_export,
    readable_volumes_from_canonical_facts, tree_of_readable_export_extent,
};
pub use readable_export_work::{
    ClaimedReadableExport, CompleteReadableExport, CompleteReadableExportError,
    ReadableExportWorkStore, claim_next_readable_export, complete_readable_export,
};
pub use reject_proposal_operations::{
    ProposalOperationsRejected, RejectProposalOperationsInput, RejectProposalOperationsSettlement,
    RejectionNote,
};
pub use research_source::{
    ResearchArtifactReadStore, ResearchSourceReadStore, ResearchSourceText, ResearchSources,
};
pub use run_timeline::{
    CallPlace, PlacedSteeringInput, PlacedSubrun, PlacedToolUse, PlacedWorkNote, RunTimelineItem,
    run_timeline,
};
pub use set_current_chapter::{
    CurrentChapterSelected, SetCurrentChapterInput, SetCurrentChapterSettlement,
};
pub use tool_gateway_ports::{
    NoToolDestination, QuestionSearch, SubrunWork, ToolCallRequest, ToolDestinationAdapter,
    ToolDispatchClaim, ToolDispatchRecord, ToolDispatchStore, ToolWork,
};
pub use undo_latest_author_action::{
    AuthorUndoFrontierPosition, UndoApplied, UndoEditor, UndoLatestAuthorActionInput,
    UndoLatestAuthorActionSettlement, UndoRecords,
};
pub use update_memory_entry::{
    MemoryEntryChanged, UpdateMemoryEntryError, UpdateMemoryEntryInput, UpdateMemoryEntrySettlement,
};
pub use update_project_assistance::{
    ProjectAssistanceAcknowledgement, ProjectAssistanceRecord, UpdateProjectAssistanceInput,
    UpdateProjectAssistanceSettlement,
};
pub use update_project_instruction::{
    ProjectInstructionRevision, ProjectInstructionSaved, UpdateProjectInstructionError,
    UpdateProjectInstructionInput, UpdateProjectInstructionSettlement,
};
pub use withdraw_proposal::{
    CurrentProducerWithdrawal, CurrentProducerWithdrawalSettlement, ProposalWithdrawn,
    WithdrawProposalInput, WithdrawProposalSettlement, WithdrawalNote,
};

pub use editor_session::{
    AuthorUndoFrontierPlace, EditorClientBinding, EditorSession, EditorSessionError,
    EditorSessionId, EditorSessionLookup, EditorSessionSnapshot, EditorSessionStore,
    OpenEditorSession, create_editor_session, get_editor_session,
};

pub use project_activity::{ActivityAggregateRef, ProjectActivityEvent, ProjectActivityKind};
pub use snapshot::{
    CanonicalSnapshot, SnapshotLookup, SnapshotReadError, SnapshotStore, activity_stream_resume,
    get_snapshot,
};

/// The rate policy revision of the shared Challenge Rate Class.
pub const PROJECT_COMMAND_CHALLENGE_RATE_POLICY_REVISION: &str =
    "storyos.project-command-challenge-rate.fixed-window.v1";
pub const PROJECT_COMMAND_CHALLENGE_RATE_WINDOW_SECONDS: u64 = 60;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UserId(String);

impl UserId {
    pub fn new(value: impl Into<String>) -> Self {
        Self(value.into())
    }
}

impl AsRef<str> for UserId {
    fn as_ref(&self) -> &str {
        &self.0
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProjectId(String);

impl ProjectId {
    pub fn new(value: impl Into<String>) -> Self {
        Self(value.into())
    }
}

impl AsRef<str> for ProjectId {
    fn as_ref(&self) -> &str {
        &self.0
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChapterId(String);

impl ChapterId {
    pub fn new(value: impl Into<String>) -> Self {
        Self(value.into())
    }
}

impl AsRef<str> for ChapterId {
    fn as_ref(&self) -> &str {
        &self.0
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RevisionId(String);

impl RevisionId {
    pub fn new(value: impl Into<String>) -> Self {
        Self(value.into())
    }
}

impl AsRef<str> for RevisionId {
    fn as_ref(&self) -> &str {
        &self.0
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProjectScope {
    pub owner_user_id: UserId,
    pub project_id: ProjectId,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProjectCommandChallengeBinding {
    pub project_scope: ProjectScope,
    pub client_session_binding_digest: String,
    pub client_session_generation: u64,
    pub client_contract_revision: String,
    pub security_policy_revision: String,
    pub limit_profile_revision: String,
    pub challenge_rate_policy_revision: String,
    pub method: String,
    pub route_template: String,
    pub command_schema: String,
    pub command_kind: String,
    pub canonical_command_digest: String,
    pub idempotency_key: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProjectCommandChallenge {
    pub nonce: String,
    pub expires_at: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct IssueProjectCommandChallenge {
    pub binding: ProjectCommandChallengeBinding,
    pub nonce: String,
    pub nonce_digest: String,
    /// The nonce of the same binding under each earlier revision that the command kind accepts.
    pub earlier_revision_nonces: Vec<RevisionNonce>,
}

/// The nonce of one Challenge binding under one accepted rate policy revision.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RevisionNonce {
    pub challenge_rate_policy_revision: String,
    pub nonce: String,
    pub nonce_digest: String,
}

impl IssueProjectCommandChallenge {
    /// Returns the nonce and its digest for a Challenge stored under this revision.
    pub fn nonce_for_revision(&self, revision: &str) -> Option<(&str, &str)> {
        if revision == self.binding.challenge_rate_policy_revision {
            return Some((&self.nonce, &self.nonce_digest));
        }
        self.earlier_revision_nonces
            .iter()
            .find(|earlier| earlier.challenge_rate_policy_revision == revision)
            .map(|earlier| (earlier.nonce.as_str(), earlier.nonce_digest.as_str()))
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ProjectCommandChallengeUse {
    FirstUse,
    ExactRetryInProgress,
    ExactRetrySettled { result_reference: String },
}

#[derive(Debug)]
pub enum ProjectCommandChallengeError {
    BindingConflict,
    InvalidOrExpired,
    /// The issue found no Project of the scope: it is not there, or another User owns it.
    MissingProject,
    RateLimited {
        retry_after_seconds: u64,
    },
    Unavailable(Box<dyn std::error::Error + Send + Sync>),
}

impl std::fmt::Display for ProjectCommandChallengeError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::BindingConflict => formatter.write_str("The idempotency key has another binding"),
            Self::InvalidOrExpired => {
                formatter.write_str("The command challenge is invalid or expired")
            }
            Self::MissingProject => formatter.write_str("The Project is unavailable"),
            Self::RateLimited { .. } => {
                formatter.write_str("The command challenge rate limit is exceeded")
            }
            Self::Unavailable(_) => {
                formatter.write_str("The command challenge store is unavailable")
            }
        }
    }
}

impl std::error::Error for ProjectCommandChallengeError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Unavailable(source) => Some(source.as_ref()),
            Self::BindingConflict
            | Self::InvalidOrExpired
            | Self::MissingProject
            | Self::RateLimited { .. } => None,
        }
    }
}

/// Owns durable challenge issuance and pre-domain idempotency creation.
pub trait ProjectCommandChallengeStore: Sync {
    fn issue(
        &self,
        request: &IssueProjectCommandChallenge,
    ) -> impl Future<Output = Result<ProjectCommandChallenge, ProjectCommandChallengeError>> + Send;

    /// Closes the idempotency key of `request`: an unused Challenge of the key expires now, and a key
    /// with no Challenge gets one that is expired. A used Challenge does not change (ADR 0160).
    fn close(
        &self,
        request: &IssueProjectCommandChallenge,
    ) -> impl Future<Output = Result<(), ProjectCommandChallengeError>> + Send;
}

/// Consumes a challenge inside a caller-owned Project command transaction.
///
/// Implementations must not begin or commit a transaction. The caller must use
/// the same transaction for future Admission and authoritative command writes.
pub trait ProjectCommandChallengeTransaction {
    fn consume(
        &mut self,
        binding: &ProjectCommandChallengeBinding,
        nonce_digest: &str,
    ) -> impl Future<Output = Result<ProjectCommandChallengeUse, ProjectCommandChallengeError>> + Send;
}

pub async fn issue_project_command_challenge(
    store: &impl ProjectCommandChallengeStore,
    request: &IssueProjectCommandChallenge,
) -> Result<ProjectCommandChallenge, ProjectCommandChallengeError> {
    store.issue(request).await
}

pub async fn close_project_command_key(
    store: &impl ProjectCommandChallengeStore,
    request: &IssueProjectCommandChallenge,
) -> Result<(), ProjectCommandChallengeError> {
    store.close(request).await
}

impl ProjectScope {
    pub fn new(owner_user_id: UserId, project_id: ProjectId) -> Self {
        Self {
            owner_user_id,
            project_id,
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Project {
    pub project_id: ProjectId,
    pub title: String,
    pub current_chapter_id: Option<ChapterId>,
}

/// The Project of a Project read, with its revision and the first line that a paragraph with no
/// value of its own has (ADR 0126). A Command-response Project does not have them.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OpenedProject {
    pub project: Project,
    pub revision: u64,
    pub paragraph_first_line: FirstLine,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Chapter {
    pub chapter_id: ChapterId,
    pub title: String,
    pub revision_id: RevisionId,
    pub body: String,
    pub blocks: Vec<ManuscriptBlock>,
    pub project_activity_position: u64,
}

#[derive(Debug)]
pub struct ProjectReadError {
    source: Box<dyn std::error::Error + Send + Sync>,
}

impl ProjectReadError {
    pub fn unavailable(source: impl std::error::Error + Send + Sync + 'static) -> Self {
        Self {
            source: Box::new(source),
        }
    }
}

impl std::fmt::Display for ProjectReadError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("Project read is unavailable")
    }
}

impl std::error::Error for ProjectReadError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        Some(self.source.as_ref())
    }
}

/// Reads canonical Project data under one already authenticated exact Project Scope.
pub trait ProjectReader: Sync {
    fn read_project(
        &self,
        scope: &ProjectScope,
    ) -> impl Future<Output = Result<Option<OpenedProject>, ProjectReadError>> + Send;

    fn read_chapter(
        &self,
        scope: &ProjectScope,
        chapter_id: &ChapterId,
    ) -> impl Future<Output = Result<Option<Chapter>, ProjectReadError>> + Send;

    fn read_project_assistance(
        &self,
        scope: &ProjectScope,
    ) -> impl Future<Output = Result<Option<ProjectAssistanceRecord>, ProjectReadError>> + Send;

    /// The current Revision of the Project Instruction, or `None` when the Project has none.
    fn read_project_instruction(
        &self,
        scope: &ProjectScope,
    ) -> impl Future<Output = Result<Option<ProjectInstructionRevision>, ProjectReadError>> + Send;
}

pub async fn open_project(
    reader: &impl ProjectReader,
    scope: &ProjectScope,
) -> Result<Option<OpenedProject>, ProjectReadError> {
    reader.read_project(scope).await
}

pub async fn open_project_assistance(
    reader: &impl ProjectReader,
    scope: &ProjectScope,
) -> Result<Option<ProjectAssistanceRecord>, ProjectReadError> {
    reader.read_project_assistance(scope).await
}

pub async fn open_project_instruction(
    reader: &impl ProjectReader,
    scope: &ProjectScope,
) -> Result<Option<ProjectInstructionRevision>, ProjectReadError> {
    reader.read_project_instruction(scope).await
}
