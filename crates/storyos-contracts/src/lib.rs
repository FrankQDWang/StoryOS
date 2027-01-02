//! StoryOS-owned source for public contract shapes and deterministic generated artifacts.

mod command_kind;
mod digest;
mod optional_field;
mod release1;
mod release1_accept_proposal;
mod release1_agent_run;
mod release1_agent_run_control;
mod release1_agent_run_form;
mod release1_agent_run_key;
mod release1_artifacts;
mod release1_author_edit;
mod release1_author_edit_outcome;
mod release1_create_chapter;
mod release1_create_project;
mod release1_create_volume;
mod release1_delete_chapter;
mod release1_delete_project;
mod release1_delete_volume;
mod release1_list_projects;
mod release1_list_skills;
mod release1_manuscript_search;
mod release1_manuscript_statistics;
mod release1_manuscript_tree;
mod release1_memory_entries;
mod release1_open_proposal_list;
mod release1_operation_registry;
mod release1_operation_table;
mod release1_project_activity;
mod release1_project_assistance;
mod release1_project_conversation;
mod release1_project_export;
mod release1_project_export_query;
mod release1_project_instruction;
mod release1_proposal;
mod release1_readable_export;
mod release1_readable_export_query;
mod release1_reject_proposal_operations;
mod release1_replace_all_matches;
mod release1_replacement_suggestion;
mod release1_research_artifact;
mod release1_research_source;
mod release1_restore_manuscript_object;
mod release1_route_catalog;
mod release1_run_plan;
mod release1_run_timeline;
mod release1_selection_reference;
mod release1_set_current_chapter;
mod release1_skill_use;
mod release1_snapshot;
mod release1_subrun;
mod release1_tool_use;
mod release1_undo_latest_author_action;
mod release1_update_chapter;
mod release1_update_project;
mod release1_update_volume;
mod release1_wire;
mod release1_withdraw_proposal;
mod web_assets;

pub use command_kind::CommandKind;
pub use release1_project_activity::ProjectActivityKind;
pub use web_assets::{
    RELEASE_1_SECURITY_POLICY_REVISION, WEB_ASSET_MANIFEST, WebAssetManifest, WebResource,
    web_asset_digest, web_resource_paths, write_web_asset_manifest,
};

pub use release1::{
    APPLY_AUTHOR_EDIT_REQUEST_SCHEMA_ID, APPLY_AUTHOR_EDIT_RESPONSE_SCHEMA_ID,
    AUTHOR_EDIT_MAX_NORMALIZED_PRIMITIVES, AUTHOR_EDIT_MAX_UNITS, AUTHOR_EDIT_MAX_WIRE_BODY_BYTES,
    AuthoritativeChapterRevision, CREATE_EDITOR_SESSION_METHOD, CREATE_EDITOR_SESSION_PATH,
    CREATE_EDITOR_SESSION_REQUEST_SCHEMA_ID, ControlledProject, CreateEditorSessionRequest,
    CreateEditorSessionResponse, CurrentChapter, DigestAlgorithm, DigestValue,
    EDITOR_CONTRACT_REVISION, EditorBaseSnapshot, EditorSessionBinding, EditorSessionState,
    FirstLine, GET_CHAPTER_METHOD, GET_CHAPTER_PATH, GET_EDITOR_SESSION_METHOD,
    GET_EDITOR_SESSION_PATH, GET_PROJECT_METHOD, GET_PROJECT_PATH, GET_PROTOCOL_PROFILE_METHOD,
    GET_PROTOCOL_PROFILE_PATH, GetChapterResponse, GetEditorSessionResponse, GetProjectResponse,
    LIMIT_PROFILE_REVISION, ManuscriptBlock, ManuscriptBlockKind, PUBLIC_PROTOCOL_RELEASE,
    ProjectOpenState, ProjectScope, Release1ProtocolProfile, StoryOSProblem,
};
pub use release1_accept_proposal::{
    ACCEPT_PROPOSAL_DIGEST_PROFILE, ACCEPT_PROPOSAL_METHOD, ACCEPT_PROPOSAL_PATH,
    ACCEPT_PROPOSAL_REQUEST_SCHEMA_ID, ACCEPT_PROPOSAL_RESPONSE_SCHEMA_ID, AcceptProposalEffect,
    AcceptProposalRequest, AcceptProposalResponse, AcceptanceReceipt, AcceptanceReceiptResult,
    AcceptanceTargetResolution,
};
pub use release1_agent_run::{
    ActiveCompactionInstallState, ActiveCompactionKnownInput, ActiveCompactionMappingKind,
    AgentRunContextInspect, AgentRunRef, AgentRunResultInspect, AgentRunStatus,
    AgentRunSteeringInspect, AgentRunStreamItemInspect, AgentRunUsageInspect,
    AssistanceWorkingTarget, AttemptCacheInspect, AttemptEvidence, AuthorMessage,
    CREATE_AGENT_RUN_DIGEST_PROFILE, CREATE_AGENT_RUN_METHOD, CREATE_AGENT_RUN_PATH,
    CREATE_AGENT_RUN_REQUEST_SCHEMA_ID, CREATE_AGENT_RUN_RESPONSE_SCHEMA_ID,
    CapturedMemorySettingsInspect, ContextBlockReason, ContextProjectionInspect, ContextPurpose,
    ContextRejectionInspect, ContextRejectionReason, ContextSourceClass, ContextSourceInspect,
    ContextSufficiency, ContinuationAdmissionInspect, ContinuationInputMappingInspect,
    ConversationSelection, CreateAgentRunEffect, CreateAgentRunRequest, CreateAgentRunResponse,
    CurrentAvailabilityInspect, DestinationIo, EvidenceAvailability, GET_AGENT_RUN_METHOD,
    GET_AGENT_RUN_PATH, GET_AGENT_RUN_RESPONSE_SCHEMA_ID, GetAgentRunRequest, GetAgentRunResponse,
    HostControlInspect, MemoryWriteActionInspect, OptionalActiveCompactionInspect,
    OptionalCompactionInstallInspect, OptionalContinuationInspect, OptionalDecisionInspect,
    OptionalManifestRef, OptionalModelAttemptInspect, OptionalOpenedProposalInspect,
    OptionalOriginalResultRetrievalInspect, OptionalReferenceRecoveryInspect,
    OptionalUnknownCreateSuccessorInspect, OriginalResultRetrievalDisposition, PassageTarget,
    ProjectionMode, ProposalCandidateTarget, ProseChangeLocationCurrent,
    ProseChangeLocationInspect, ProseChangeLocationOutcome, ReferenceRecoveryDisposition,
    RunPreviewInspect, SelectionCoordinateProfile, SelectionPoint, SelectionReference,
    SelectionReferenceInspect, SkillPackageReference, SourceAvailability, StopReasonInspect,
    TokenCountingProfileInspect, ToolCallInspect, ToolCallOutcomeInspect,
    UnknownCreateSuccessorDisposition, WATCH_AGENT_RUN_METHOD, WATCH_AGENT_RUN_PATH,
};
pub use release1_agent_run_control::{
    CANCEL_AGENT_RUN_DIGEST_PROFILE, CANCEL_AGENT_RUN_METHOD, CANCEL_AGENT_RUN_PATH,
    CANCEL_AGENT_RUN_REQUEST_SCHEMA_ID, CANCEL_AGENT_RUN_RESPONSE_SCHEMA_ID,
    CancelAgentRunConflictReason, CancelAgentRunEffect, CancelAgentRunNoEffectReason,
    CancelAgentRunRequest, CancelAgentRunResponse, PAUSE_AGENT_RUN_DIGEST_PROFILE,
    PAUSE_AGENT_RUN_METHOD, PAUSE_AGENT_RUN_PATH, PAUSE_AGENT_RUN_REQUEST_SCHEMA_ID,
    PAUSE_AGENT_RUN_RESPONSE_SCHEMA_ID, PauseAgentRunConflictReason, PauseAgentRunEffect,
    PauseAgentRunNoEffectReason, PauseAgentRunRequest, PauseAgentRunResponse,
    STEER_AGENT_RUN_DIGEST_PROFILE, STEER_AGENT_RUN_METHOD, STEER_AGENT_RUN_PATH,
    STEER_AGENT_RUN_REQUEST_SCHEMA_ID, STEER_AGENT_RUN_RESPONSE_SCHEMA_ID, SteerAgentRunEffect,
    SteerAgentRunRequest, SteerAgentRunResponse,
};
pub use release1_agent_run_form::{CreateAgentRunForm, MessageConversation};
pub use release1_agent_run_key::{
    CLOSE_AGENT_RUN_KEY_METHOD, CLOSE_AGENT_RUN_KEY_PATH, CLOSE_AGENT_RUN_KEY_RESPONSE_SCHEMA_ID,
    CloseAgentRunKeyRequest, CloseAgentRunKeyResponse, CreateAgentRunOutcome,
};
pub use release1_artifacts::{
    check_release1_artifacts, release1_protocol_profile, write_release1_artifacts,
};
pub use release1_author_edit::{
    APPLY_AUTHOR_EDIT_METHOD, APPLY_AUTHOR_EDIT_PATH, ApplyAuthorEditEffect,
    ApplyAuthorEditRequest, ApplyAuthorEditResponse, AuthorEditConflictReason, AuthorEditPrimitive,
    AuthorEditProposalTarget, AuthorEditRefusalReason, AuthorEditUnit, DomainReceipt,
    DomainReceiptCommandKind, DomainReceiptProducerCause, DomainReceiptResult, NoEffectReason,
    SelectionSnapshot,
};
pub use release1_author_edit_outcome::{
    ApplyAuthorEditOutcome, ApplyAuthorEditRejectionReason, CLOSE_AUTHOR_EDIT_KEY_METHOD,
    CLOSE_AUTHOR_EDIT_KEY_PATH, CLOSE_AUTHOR_EDIT_KEY_RESPONSE_SCHEMA_ID,
    CloseAuthorEditKeyRequest, CloseAuthorEditKeyResponse, CommittedApplyAuthorEdit,
};
pub use release1_create_chapter::{
    CREATE_CHAPTER_DIGEST_PROFILE, CREATE_CHAPTER_METHOD, CREATE_CHAPTER_PATH,
    CREATE_CHAPTER_REQUEST_SCHEMA_ID, CREATE_CHAPTER_RESPONSE_SCHEMA_ID,
    CreateChapterConflictReason, CreateChapterEffect, CreateChapterIdentity,
    CreateChapterPlacement, CreateChapterRefusalReason, CreateChapterRequest,
    CreateChapterResponse,
};
pub use release1_create_project::{
    CREATE_PROJECT_DIGEST_PROFILE, CREATE_PROJECT_METHOD, CREATE_PROJECT_PATH,
    CREATE_PROJECT_REQUEST_SCHEMA_ID, CREATE_PROJECT_RESPONSE_SCHEMA_ID, CreateProjectInput,
    CreateProjectRequest, CreateProjectResponse, FirstChapterInput,
};
pub use release1_create_volume::{
    CREATE_VOLUME_DIGEST_PROFILE, CREATE_VOLUME_METHOD, CREATE_VOLUME_PATH,
    CREATE_VOLUME_REQUEST_SCHEMA_ID, CREATE_VOLUME_RESPONSE_SCHEMA_ID, CreateVolumeConflictReason,
    CreateVolumeEffect, CreateVolumeRefusalReason, CreateVolumeRequest, CreateVolumeResponse,
};
pub use release1_delete_chapter::{
    DELETE_CHAPTER_DIGEST_PROFILE, DELETE_CHAPTER_METHOD, DELETE_CHAPTER_PATH,
    DELETE_CHAPTER_REQUEST_SCHEMA_ID, DELETE_CHAPTER_RESPONSE_SCHEMA_ID,
    DeleteChapterConflictReason, DeleteChapterEffect, DeleteChapterNoEffectReason,
    DeleteChapterRefusalReason, DeleteChapterRequest, DeleteChapterResponse,
};
pub use release1_delete_project::{
    DELETE_PROJECT_DIGEST_PROFILE, DELETE_PROJECT_METHOD, DELETE_PROJECT_PATH,
    DELETE_PROJECT_REQUEST_SCHEMA_ID, DELETE_PROJECT_RESPONSE_SCHEMA_ID,
    DeleteProjectConflictReason, DeleteProjectEffect, DeleteProjectInput, DeleteProjectRequest,
    DeleteProjectResponse,
};
pub use release1_delete_volume::{
    DELETE_VOLUME_DIGEST_PROFILE, DELETE_VOLUME_METHOD, DELETE_VOLUME_PATH,
    DELETE_VOLUME_REQUEST_SCHEMA_ID, DELETE_VOLUME_RESPONSE_SCHEMA_ID, DeleteVolumeConflictReason,
    DeleteVolumeEffect, DeleteVolumeNoEffectReason, DeleteVolumeRefusalReason, DeleteVolumeRequest,
    DeleteVolumeResponse,
};
pub use release1_list_projects::{
    LIST_PROJECTS_METHOD, LIST_PROJECTS_RESPONSE_SCHEMA_ID, ListProjectsResponse, ProjectListItem,
};
pub use release1_list_skills::{
    LIST_SKILLS_METHOD, LIST_SKILLS_PATH, LIST_SKILLS_RESPONSE_SCHEMA_ID, ListSkillsResponse,
    SkillCatalogEntry,
};
pub use release1_manuscript_search::{
    ManuscriptSearchCompleteness, ManuscriptSearchMatch, ManuscriptSearchSelection,
    SEARCH_MANUSCRIPT_METHOD, SEARCH_MANUSCRIPT_PATH, SEARCH_MANUSCRIPT_REQUEST_SCHEMA_ID,
    SEARCH_MANUSCRIPT_RESPONSE_SCHEMA_ID, SearchManuscriptRequest, SearchManuscriptResponse,
};
pub use release1_manuscript_statistics::{
    ChapterStatistics, GET_STATISTICS_METHOD, GET_STATISTICS_PATH,
    GET_STATISTICS_RESPONSE_SCHEMA_ID, GetStatisticsResponse, ManuscriptStatisticsCompleteness,
    ManuscriptTotals,
};
pub use release1_manuscript_tree::{
    DeletedChapterNode, DeletedManuscriptNodes, DeletedVolumeNode, GET_MANUSCRIPT_TREE_METHOD,
    GET_MANUSCRIPT_TREE_PATH, GET_MANUSCRIPT_TREE_RESPONSE_SCHEMA_ID, GetManuscriptTreeResponse,
    ManuscriptChapterNode, ManuscriptVolumeNode,
};
pub use release1_memory_entries::{
    DELETE_MEMORY_ENTRY_DIGEST_PROFILE, DELETE_MEMORY_ENTRY_METHOD, DELETE_MEMORY_ENTRY_PATH,
    DELETE_MEMORY_ENTRY_REQUEST_SCHEMA_ID, DELETE_MEMORY_ENTRY_RESPONSE_SCHEMA_ID,
    DeleteMemoryEntryConflictReason, DeleteMemoryEntryEffect, DeleteMemoryEntryInput,
    DeleteMemoryEntryNoEffectReason, DeleteMemoryEntryRequest, DeleteMemoryEntryResponse,
    LIST_MEMORY_ENTRIES_METHOD, LIST_MEMORY_ENTRIES_PATH, LIST_MEMORY_ENTRIES_RESPONSE_SCHEMA_ID,
    ListMemoryEntriesResponse, MemoryEntryFlagInspect, MemoryEntryInspect,
    MemoryEntryIntentInspect, MemoryEntryOriginInspect, MemoryEntrySourceInspect,
    MemoryEntryTypeInspect, MemoryIntentChapterInspect, MemorySourceAvailability,
    UPDATE_MEMORY_ENTRY_DIGEST_PROFILE, UPDATE_MEMORY_ENTRY_METHOD, UPDATE_MEMORY_ENTRY_PATH,
    UPDATE_MEMORY_ENTRY_REQUEST_SCHEMA_ID, UPDATE_MEMORY_ENTRY_RESPONSE_SCHEMA_ID,
    UpdateMemoryEntryConflictReason, UpdateMemoryEntryEffect, UpdateMemoryEntryInput,
    UpdateMemoryEntryNoEffectReason, UpdateMemoryEntryRefusalCode, UpdateMemoryEntryRequest,
    UpdateMemoryEntryResponse,
};
pub use release1_open_proposal_list::{
    LIST_CHAPTER_OPEN_PROPOSALS_METHOD, LIST_CHAPTER_OPEN_PROPOSALS_PATH,
    LIST_CHAPTER_OPEN_PROPOSALS_RESPONSE_SCHEMA_ID, ListChapterOpenProposalsResponse,
    OPEN_PROPOSAL_LIST_MAX_ENTRIES, OpenProposalEntry, OpenProposalListCompleteness,
    OpenProposalSource,
};
pub use release1_project_assistance::{
    GET_PROJECT_ASSISTANCE_METHOD, GET_PROJECT_ASSISTANCE_PATH,
    GET_PROJECT_ASSISTANCE_RESPONSE_SCHEMA_ID, GetProjectAssistanceResponse,
    ModelRuntimeQualification, ProjectAssistanceAvailability, ProjectAssistanceBinding,
    ProjectAssistanceModel, ProjectModelDestination, UPDATE_PROJECT_ASSISTANCE_DIGEST_PROFILE,
    UPDATE_PROJECT_ASSISTANCE_METHOD, UPDATE_PROJECT_ASSISTANCE_PATH,
    UPDATE_PROJECT_ASSISTANCE_REQUEST_SCHEMA_ID, UPDATE_PROJECT_ASSISTANCE_RESPONSE_SCHEMA_ID,
    UpdateProjectAssistanceConflictReason, UpdateProjectAssistanceEffect,
    UpdateProjectAssistanceNoEffectReason, UpdateProjectAssistanceRequest,
    UpdateProjectAssistanceResponse,
};
pub use release1_project_conversation::{
    ConversationBranchPoint, GET_PROJECT_CONVERSATION_METHOD, GET_PROJECT_CONVERSATION_PATH,
    GET_PROJECT_CONVERSATION_RESPONSE_SCHEMA_ID, GetProjectConversationRequest,
    GetProjectConversationResponse, LIST_PROJECT_CONVERSATIONS_METHOD,
    LIST_PROJECT_CONVERSATIONS_PATH, LIST_PROJECT_CONVERSATIONS_RESPONSE_SCHEMA_ID,
    ListProjectConversationsResponse, PROJECT_CONVERSATION_LABEL_MAX_CHARACTERS,
    PROJECT_CONVERSATION_LIST_MAX_ENTRIES, PROJECT_CONVERSATION_RUNS_MAX_ENTRIES,
    ProjectConversationCompleteness, ProjectConversationEntry, ProjectConversationRun,
};
pub use release1_project_export::{
    EXPORT_PROJECT_ARCHIVE_DIGEST_PROFILE, EXPORT_PROJECT_ARCHIVE_METHOD,
    EXPORT_PROJECT_ARCHIVE_PATH, EXPORT_PROJECT_ARCHIVE_REQUEST_SCHEMA_ID,
    EXPORT_PROJECT_ARCHIVE_RESPONSE_SCHEMA_ID, ExportProjectArchiveEffect,
    ExportProjectArchiveRequest, ExportProjectArchiveResponse, ProjectExportRef,
};
pub use release1_project_export_query::{
    GET_EXPORT_OPERATION_METHOD, GET_EXPORT_OPERATION_PATH,
    GET_EXPORT_OPERATION_RESPONSE_SCHEMA_ID, GetExportOperationResponse,
};
pub use release1_project_instruction::{
    GET_PROJECT_INSTRUCTION_METHOD, GET_PROJECT_INSTRUCTION_PATH,
    GET_PROJECT_INSTRUCTION_RESPONSE_SCHEMA_ID, GetProjectInstructionResponse, ProjectInstruction,
    UPDATE_PROJECT_INSTRUCTION_DIGEST_PROFILE, UPDATE_PROJECT_INSTRUCTION_METHOD,
    UPDATE_PROJECT_INSTRUCTION_PATH, UPDATE_PROJECT_INSTRUCTION_REQUEST_SCHEMA_ID,
    UPDATE_PROJECT_INSTRUCTION_RESPONSE_SCHEMA_ID, UpdateProjectInstructionConflictReason,
    UpdateProjectInstructionEffect, UpdateProjectInstructionInput,
    UpdateProjectInstructionNoEffectReason, UpdateProjectInstructionRequest,
    UpdateProjectInstructionResponse,
};
pub use release1_proposal::{
    AcceptanceRefusalBoundary, AcceptanceRefusalInspect, AcceptanceRefusalReason,
    BlockProposalInspect, GET_PROPOSAL_METHOD, GET_PROPOSAL_PATH, GET_PROPOSAL_RESPONSE_SCHEMA_ID,
    GetProposalResponse, OptionalAcceptanceRefusalInspect, OptionalRevisionComparisonInspect,
    OptionalValidationReceiptInspect, ProposalOperationInspect, ProposalOperationKind,
    ProposalSourceConditionInspect, ProposalSourceInspect, ReplacementSpanInspect,
};
pub use release1_readable_export::{
    EXPORT_HUMAN_READABLE_MANUSCRIPT_DIGEST_PROFILE, EXPORT_HUMAN_READABLE_MANUSCRIPT_METHOD,
    EXPORT_HUMAN_READABLE_MANUSCRIPT_PATH, EXPORT_HUMAN_READABLE_MANUSCRIPT_REQUEST_SCHEMA_ID,
    EXPORT_HUMAN_READABLE_MANUSCRIPT_RESPONSE_SCHEMA_ID, ExportAcknowledgement,
    ExportHumanReadableManuscriptEffect, ExportHumanReadableManuscriptRequest,
    ExportHumanReadableManuscriptResponse, HumanReadableManuscriptExportRef,
};
pub use release1_readable_export_query::{
    GET_HUMAN_READABLE_MANUSCRIPT_EXPORT_METHOD, GET_HUMAN_READABLE_MANUSCRIPT_EXPORT_PATH,
    GET_HUMAN_READABLE_MANUSCRIPT_EXPORT_RESPONSE_SCHEMA_ID,
    GetHumanReadableManuscriptExportResponse,
};
pub use release1_reject_proposal_operations::{
    AuthorUndoDisposition, BoundedAuthorNote, ProposalRejectionReason,
    REJECT_PROPOSAL_OPERATIONS_DIGEST_PROFILE, REJECT_PROPOSAL_OPERATIONS_METHOD,
    REJECT_PROPOSAL_OPERATIONS_PATH, REJECT_PROPOSAL_OPERATIONS_REQUEST_SCHEMA_ID,
    REJECT_PROPOSAL_OPERATIONS_RESPONSE_SCHEMA_ID, RejectProposalOperationsConflictReason,
    RejectProposalOperationsEffect, RejectProposalOperationsRefusalReason,
    RejectProposalOperationsRequest, RejectProposalOperationsResponse, RejectionReceipt,
    RejectionReceiptResult,
};
pub use release1_replace_all_matches::{
    REPLACE_ALL_MATCHES_DIGEST_PROFILE, REPLACE_ALL_MATCHES_METHOD, REPLACE_ALL_MATCHES_PATH,
    REPLACE_ALL_MATCHES_REQUEST_SCHEMA_ID, REPLACE_ALL_MATCHES_RESPONSE_SCHEMA_ID,
    ReplaceAllMatchesEffect, ReplaceAllMatchesNoEffectReason, ReplaceAllMatchesRefusalReason,
    ReplaceAllMatchesRequest, ReplaceAllMatchesResponse,
};
pub use release1_replacement_suggestion::{
    CHOOSE_REPLACEMENT_PLACE_DIGEST_PROFILE, CHOOSE_REPLACEMENT_PLACE_METHOD,
    CHOOSE_REPLACEMENT_PLACE_PATH, CHOOSE_REPLACEMENT_PLACE_REQUEST_SCHEMA_ID,
    CHOOSE_REPLACEMENT_PLACE_RESPONSE_SCHEMA_ID, ChooseReplacementPlaceConflictReason,
    ChooseReplacementPlaceEffect, ChooseReplacementPlaceNoEffectReason,
    ChooseReplacementPlaceRequest, ChooseReplacementPlaceResponse, READ_REPLACEMENT_PLACES_METHOD,
    READ_REPLACEMENT_PLACES_PATH, READ_REPLACEMENT_PLACES_REQUEST_SCHEMA_ID,
    READ_REPLACEMENT_PLACES_RESPONSE_SCHEMA_ID, REFUSE_REPLACEMENT_DIGEST_PROFILE,
    REFUSE_REPLACEMENT_METHOD, REFUSE_REPLACEMENT_PATH, REFUSE_REPLACEMENT_REQUEST_SCHEMA_ID,
    REFUSE_REPLACEMENT_RESPONSE_SCHEMA_ID, ReadReplacementPlacesRequest,
    ReadReplacementPlacesResponse, RefuseReplacementEffect, RefuseReplacementRequest,
    RefuseReplacementResponse, ReplacementBlockInspect, ReplacementChapterInspect,
    ReplacementDecisionRefusalReason, ReplacementPairInspect, ReplacementPlaceInspect,
    ReplacementPlaceReason, ReplacementPlaceSide, ReplacementPlacesSource, ReplacementSearchChoice,
    ReplacementStateInspect,
};
pub use release1_research_artifact::{
    GET_RESEARCH_ARTIFACT_METHOD, GET_RESEARCH_ARTIFACT_PATH,
    GET_RESEARCH_ARTIFACT_RESPONSE_SCHEMA_ID, GetResearchArtifactResponse, ResearchArtifactInspect,
    ResearchArtifactLineage, ResearchCitationInspect, ResearchClaimInspect,
};
pub use release1_research_source::{
    SourceGapInspect, SourceGapReason, SourceSnapshotInspect, SourceSnapshotKind,
    UnknownResearchCallInspect,
};
pub use release1_restore_manuscript_object::{
    RESTORE_MANUSCRIPT_OBJECT_DIGEST_PROFILE, RESTORE_MANUSCRIPT_OBJECT_METHOD,
    RESTORE_MANUSCRIPT_OBJECT_PATH, RESTORE_MANUSCRIPT_OBJECT_REQUEST_SCHEMA_ID,
    RESTORE_MANUSCRIPT_OBJECT_RESPONSE_SCHEMA_ID, RestoreManuscriptObjectConflictReason,
    RestoreManuscriptObjectEffect, RestoreManuscriptObjectNoEffectReason,
    RestoreManuscriptObjectRefusalReason, RestoreManuscriptObjectRequest,
    RestoreManuscriptObjectResponse,
};
pub use release1_run_plan::{PlanStepInspect, PlanStepStatusInspect};
pub use release1_run_timeline::RunTimelineItemInspect;
pub use release1_set_current_chapter::{
    SET_CURRENT_CHAPTER_DIGEST_PROFILE, SET_CURRENT_CHAPTER_METHOD, SET_CURRENT_CHAPTER_PATH,
    SET_CURRENT_CHAPTER_REQUEST_SCHEMA_ID, SET_CURRENT_CHAPTER_RESPONSE_SCHEMA_ID,
    SetCurrentChapterConflictReason, SetCurrentChapterEffect, SetCurrentChapterNoEffectReason,
    SetCurrentChapterRefusalReason, SetCurrentChapterRequest, SetCurrentChapterResponse,
};
pub use release1_skill_use::SkillUseInspect;
pub use release1_snapshot::{
    ACTIVITY_STREAM_METHOD, ACTIVITY_STREAM_PATH, CanonicalSnapshotMaps, GET_SNAPSHOT_METHOD,
    GET_SNAPSHOT_PATH, GET_SNAPSHOT_RESPONSE_SCHEMA_ID, GetSnapshotResponse, SnapshotDescriptor,
    SnapshotKind,
};
pub use release1_subrun::{
    GET_SUBRUN_METHOD, GET_SUBRUN_PATH, GET_SUBRUN_RESPONSE_SCHEMA_ID, GetSubrunResponse,
    SubrunEntryInspect, SubrunStateInspect, SubrunStepInspect,
};
pub use release1_tool_use::{ToolUseInspect, ToolUseStateInspect, WebSourceInspect};
pub use release1_undo_latest_author_action::{
    UNDO_LATEST_AUTHOR_ACTION_DIGEST_PROFILE, UNDO_LATEST_AUTHOR_ACTION_METHOD,
    UNDO_LATEST_AUTHOR_ACTION_PATH, UNDO_LATEST_AUTHOR_ACTION_REQUEST_SCHEMA_ID,
    UNDO_LATEST_AUTHOR_ACTION_RESPONSE_SCHEMA_ID, UndoLatestAuthorActionConflictReason,
    UndoLatestAuthorActionEffect, UndoLatestAuthorActionRequest, UndoLatestAuthorActionResponse,
    UndoLatestAuthorActionUnavailableReason,
};
pub use release1_update_chapter::{
    UPDATE_CHAPTER_DIGEST_PROFILE, UPDATE_CHAPTER_METHOD, UPDATE_CHAPTER_PATH,
    UPDATE_CHAPTER_REQUEST_SCHEMA_ID, UPDATE_CHAPTER_RESPONSE_SCHEMA_ID,
    UpdateChapterConflictReason, UpdateChapterEffect, UpdateChapterNoEffectReason,
    UpdateChapterRefusalReason, UpdateChapterRequest, UpdateChapterResponse,
};
pub use release1_update_project::{
    UPDATE_PROJECT_DIGEST_PROFILE, UPDATE_PROJECT_METHOD, UPDATE_PROJECT_PATH,
    UPDATE_PROJECT_REQUEST_SCHEMA_ID, UPDATE_PROJECT_RESPONSE_SCHEMA_ID,
    UpdateProjectConflictReason, UpdateProjectEffect, UpdateProjectNoEffectReason,
    UpdateProjectRequest, UpdateProjectResponse,
};
pub use release1_update_volume::{
    UPDATE_VOLUME_DIGEST_PROFILE, UPDATE_VOLUME_METHOD, UPDATE_VOLUME_PATH,
    UPDATE_VOLUME_REQUEST_SCHEMA_ID, UPDATE_VOLUME_RESPONSE_SCHEMA_ID, UpdateVolumeConflictReason,
    UpdateVolumeEffect, UpdateVolumeNoEffectReason, UpdateVolumeRefusalReason, UpdateVolumeRequest,
    UpdateVolumeResponse,
};
pub use release1_withdraw_proposal::{
    AuthorWithdrawalReason, WITHDRAW_PROPOSAL_DIGEST_PROFILE, WITHDRAW_PROPOSAL_METHOD,
    WITHDRAW_PROPOSAL_PATH, WITHDRAW_PROPOSAL_REQUEST_SCHEMA_ID,
    WITHDRAW_PROPOSAL_RESPONSE_SCHEMA_ID, WithdrawProposalConflictReason, WithdrawProposalEffect,
    WithdrawProposalInput, WithdrawProposalNoEffectReason, WithdrawProposalRefusalReason,
    WithdrawProposalRequest, WithdrawProposalResponse, WithdrawalReceipt, WithdrawalReceiptResult,
};
/// Resolve the repository that owns this build-time contract tool.
pub fn repository_root() -> &'static std::path::Path {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(2)
        .expect("contracts crate must be nested under the repository root")
}
