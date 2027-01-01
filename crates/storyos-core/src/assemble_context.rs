//! Pure Core classification for one current-passage Context Assembly.

use super::count_stored_text;

pub const TOKEN_COUNTING_PROFILE_REVISION: &str = "storyos.token-counting.unicode-scalar.v1";
pub const TOKEN_COUNTING_ALGORITHM_REVISION: &str = "storyos.statistics.unicode-16.0.0.v1";
/// The per-item limit of ADR 0052: the measured accepted input minus the output reserve.
pub const CONTEXT_ITEM_TOKEN_LIMIT: u64 = 32_000;

/// Count one StoryOS-injected Context item under the admitted Token Counting Profile.
pub fn count_context_item_tokens(text: &str) -> u64 {
    count_stored_text(text).character_count
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CurrentPassageAssembly {
    pub operation_requirement_id: String,
    pub input_snapshot_id: String,
    pub run_id: String,
    pub owner_user_id: String,
    pub project_id: String,
    pub author_message: String,
    pub chapter_id: String,
    pub chapter_revision_id: Option<String>,
    pub proposal_target_block_ids: Option<Vec<String>>,
    pub chapter_body: String,
    pub instruction: InstructionBindingInput,
    pub destination_identity: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum InstructionBindingInput {
    Absent,
    RequiredRevision {
        revision_id: String,
        available: bool,
    },
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ContextPurpose {
    CurrentPassageAssistance,
    /// The summary request of an active compaction of the current Conversation.
    ActiveContextCompaction,
    /// The capture of a quiet Project Conversation or a changed Chapter (ADR 0094).
    MemoryCapture,
    /// The consolidation pass of the Memory Observations (ADR 0094).
    MemoryConsolidation,
    /// The intent pass of one character (ADR 0101).
    IntentPass,
    /// One RunStep of a Subrun (ADR 0103).
    Subrun,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ContextCause {
    AuthorRequest,
    /// Each ToolCall of the durable function request Decision of the prior RunStep is resolved,
    /// and its result goes to the model (Operation Requirement `tool_result_continuation`).
    ToolResultContinuation,
    /// The Host starts background work on its schedule, with no request of the author (ADR 0094).
    HostSchedule,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ContextSourceClass {
    HostControl,
    AuthorInstruction,
    WorkingTarget,
    InstructionBinding,
    /// The Host-managed summary of the same Conversation.
    ConversationSummary,
    /// The projected result of one resolved ToolCall of the Run. It is Data-only Context.
    ToolResult,
    /// The name and the description of each Skill of the catalog of the Run (ADR 0089).
    SkillCatalog,
    /// The `SKILL.md` text of one Skill. It has the instruction rank below the Project
    /// Instruction, and it is not Data-only Context (ADR 0089).
    SkillInstruction,
    /// The text of one resource file of a Skill (ADR 0089).
    SkillResource,
    /// The order, the title, and the length of each Chapter of the Project (ADR 0095).
    /// Each Stage 7 class is Data-only Context.
    ChapterList,
    /// The result of a read of the manuscript (ADR 0095).
    ManuscriptReadResult,
    /// The result of a keyword search or a hybrid search of the manuscript (ADR 0095).
    ManuscriptSearchResult,
    /// The type, the title, and the description of each current Memory Entry (ADR 0094).
    MemoryIndex,
    /// The result of a read of one Memory Entry (ADR 0094).
    MemoryReadResult,
    /// The result of a keyword search of the Memory Entries (ADR 0094).
    MemorySearchResult,
    /// The messages or the Chapter text that one capture reads (ADR 0094).
    MemoryCaptureInput,
    /// The marks of the entries that the author deleted (ADR 0094).
    MemoryDeleteMarks,
    /// The current entries that a consolidation pass gets (ADR 0094).
    MemoryEntries,
    /// The Memory Observations that a consolidation pass gets (ADR 0094).
    MemoryObservations,
    /// The Character File that an intent pass gets (ADR 0101).
    CharacterFile,
    /// The final answer of an earlier turn of the Conversation (ADR 0102). It is model output, so
    /// it is Data-only Context.
    EarlierAnswer,
    /// The brief of the `start_subrun` call that started the Subrun (ADR 0103). The
    /// assistant wrote it, so it is Data-only Context.
    SubrunBrief,
    /// The last replacement suggestion of the Conversation with the decisions of the author (ADR
    /// 0170). The assistant made it, so it is Data-only Context.
    ReplacementSuggestion,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ProjectionMode {
    ExactRequired,
    /// A Host-managed summary of earlier content. It does not satisfy Exact Required input.
    DerivedSummary,
    /// A prefix of the content with an explicit truncation mark.
    DeterministicExcerpt,
    /// The stub of a Tool result after a compaction: the call, its sources, and how to read the
    /// full result again (ADR 0093).
    ToolResultStub,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DestinationIo {
    None,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ContextSufficiency {
    Complete,
    Blocked { reasons: Vec<ContextBlockReason> },
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ContextBlockReason {
    ExactRequiredOverLimit {
        source_class: ContextSourceClass,
    },
    RequiredInstructionRevisionUnavailable,
    WorkingTargetRevisionUnavailable,
    /// A ToolCall of the continuation is not resolved, or is not a ToolCall of the same Run.
    ToolResultUnavailable,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum RejectionReason {
    OverItemTokenLimit,
    /// The passage is in the item limit, but the passages of its collection together are above it.
    OverCollectionTokenLimit,
    RequiredRevisionUnavailable,
    WorkingTargetRevisionUnavailable,
    ToolResultUnavailable,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OperationRequirementRecord {
    pub operation_requirement_id: String,
    pub input_snapshot_id: String,
    pub run_id: String,
    pub owner_user_id: String,
    pub project_id: String,
    pub purpose: ContextPurpose,
    pub cause: ContextCause,
    /// The Chapter of a Run of the author. A background Run has no Chapter.
    pub chapter_id: Option<String>,
    pub chapter_revision_id: Option<String>,
    pub proposal_target_block_ids: Option<Vec<String>>,
    pub passage_targets: Option<Vec<PassageContextTarget>>,
    /// Only a record from before the mapping `v24` has it.
    pub candidate_target: Option<super::ProposalCandidateTarget>,
    pub selection_references: Option<Vec<super::AdmittedSelection>>,
    /// The open suggestions that the request gives the model (ADR 0117): each one of a Chapter of
    /// the Working text, and each referenced one.
    pub open_candidates: Option<Vec<super::OpenCandidate>>,
    pub ordinary_resolution: Option<super::OrdinaryPassageResolution>,
    /// The ToolCall sources of a `tool_result_continuation`, in item order.
    pub tool_results: Option<Vec<super::ToolResultSource>>,
    /// The earlier author messages that the later request of a compaction sends, oldest first
    /// (ADR 0093).
    pub earlier_author_messages: Option<Vec<super::EarlierAuthorMessageSource>>,
    /// The earlier turns of the Conversation that a request with a full input and no prior
    /// response sends (ADR 0102).
    pub earlier_turns: Option<super::EarlierTurnsRecord>,
    /// The Skill requirements of the Run, in the order of the Skill names. Each RunStep of the
    /// Run copies them (ADR 0089).
    pub skill_requirements: Option<Vec<super::SkillRequirement>>,
    /// The SkillPackage Reference of each Skill of the catalog that the Run pinned, in the order
    /// of the Skill names (ADR 0089).
    pub skill_catalog: Option<Vec<super::SkillPackageReference>>,
    /// The Memory revision that the Run pinned. Each RunStep of the Run copies it, and its Memory
    /// Index lists the entries at this revision (ADR 0094).
    pub memory_revision: Option<u64>,
    /// The addresses of the Chapters that the Run read and whose text changed after it (ADR 0173).
    pub changed_chapters: Vec<i64>,
    /// The same, with the reads of the earlier Runs too whose responses the request can continue.
    /// `changed_chapters_of` gives the Chapters of a request.
    pub continued_changed_chapters: Vec<i64>,
    /// The manuscript text that a Run of the author can use. Each RunStep of it resolves it again, and a
    /// Subrun keeps the one of the RunStep that started it. A record from before it, a background Run, and a
    /// Run whose Chapter left the manuscript have none.
    pub writing_scope: Option<super::WritingScope>,
    /// The Blocks that the request shows in part or only because the author names them, when it has a
    /// Writing Boundary.
    pub limited_blocks: Vec<super::LimitedBlock>,
    pub instruction: InstructionBindingInput,
    pub destination_identity: String,
    pub item_token_limit: u64,
    pub token_counting_profile_revision: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ConsideredSource {
    pub source_class: ContextSourceClass,
    pub source_version: String,
    pub token_count: u64,
    pub eligible: bool,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SelectedProjection {
    pub source_class: ContextSourceClass,
    pub source_version: String,
    pub projection_mode: ProjectionMode,
    pub token_count: u64,
    pub content: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RejectedSource {
    pub source_class: ContextSourceClass,
    pub source_version: String,
    pub token_count: u64,
    pub reason: RejectionReason,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HostControlRecord {
    pub distinct_from_destination: bool,
    pub destination_visible: bool,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ManifestCommit {
    pub assembly: bool,
    pub destination_and_outbound: bool,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CurrentPassageAssemblyRecord {
    pub operation_requirement: OperationRequirementRecord,
    pub sufficiency: ContextSufficiency,
    pub considered: Vec<ConsideredSource>,
    pub selected: Vec<SelectedProjection>,
    pub rejected: Vec<RejectedSource>,
    pub host_control: HostControlRecord,
    pub token_counting_profile_revision: String,
    pub token_counting_algorithm_revision: String,
    pub manifests: ManifestCommit,
    pub destination_io: DestinationIo,
}

/// Classify one current-passage Context Assembly without destination I/O.
pub fn assemble_current_passage_context(
    input: &CurrentPassageAssembly,
) -> CurrentPassageAssemblyRecord {
    let author_tokens = count_context_item_tokens(&input.author_message);
    let target_available = input.chapter_revision_id.is_some();
    let target_tokens = if target_available {
        count_context_item_tokens(&input.chapter_body)
    } else {
        0
    };
    let target_version = input
        .chapter_revision_id
        .clone()
        .unwrap_or_else(|| "unavailable".to_owned());
    let (instruction_version, instruction_available) = match &input.instruction {
        InstructionBindingInput::Absent => ("absent".to_owned(), true),
        InstructionBindingInput::RequiredRevision {
            revision_id,
            available,
        } => (revision_id.clone(), *available),
    };
    let author_over_limit = author_tokens > CONTEXT_ITEM_TOKEN_LIMIT;
    let target_over_limit = target_tokens > CONTEXT_ITEM_TOKEN_LIMIT;
    let mut rejected = Vec::new();
    let mut selected = Vec::new();
    let mut reasons = Vec::new();
    if !author_over_limit {
        selected.push(SelectedProjection {
            source_class: ContextSourceClass::AuthorInstruction,
            source_version: input.input_snapshot_id.clone(),
            projection_mode: ProjectionMode::ExactRequired,
            token_count: author_tokens,
            content: input.author_message.clone(),
        });
    } else {
        rejected.push(RejectedSource {
            source_class: ContextSourceClass::AuthorInstruction,
            source_version: input.input_snapshot_id.clone(),
            token_count: author_tokens,
            reason: RejectionReason::OverItemTokenLimit,
        });
        reasons.push(ContextBlockReason::ExactRequiredOverLimit {
            source_class: ContextSourceClass::AuthorInstruction,
        });
    }
    if !target_available {
        rejected.push(RejectedSource {
            source_class: ContextSourceClass::WorkingTarget,
            source_version: target_version.clone(),
            token_count: 0,
            reason: RejectionReason::WorkingTargetRevisionUnavailable,
        });
        reasons.push(ContextBlockReason::WorkingTargetRevisionUnavailable);
    } else if !target_over_limit {
        selected.push(SelectedProjection {
            source_class: ContextSourceClass::WorkingTarget,
            source_version: target_version.clone(),
            projection_mode: ProjectionMode::ExactRequired,
            token_count: target_tokens,
            content: input.chapter_body.clone(),
        });
    } else {
        rejected.push(RejectedSource {
            source_class: ContextSourceClass::WorkingTarget,
            source_version: target_version.clone(),
            token_count: target_tokens,
            reason: RejectionReason::OverItemTokenLimit,
        });
        reasons.push(ContextBlockReason::ExactRequiredOverLimit {
            source_class: ContextSourceClass::WorkingTarget,
        });
    }
    if !instruction_available {
        rejected.push(RejectedSource {
            source_class: ContextSourceClass::InstructionBinding,
            source_version: instruction_version.clone(),
            token_count: 0,
            reason: RejectionReason::RequiredRevisionUnavailable,
        });
        reasons.push(ContextBlockReason::RequiredInstructionRevisionUnavailable);
    }
    let complete = reasons.is_empty();
    CurrentPassageAssemblyRecord {
        operation_requirement: OperationRequirementRecord {
            operation_requirement_id: input.operation_requirement_id.clone(),
            input_snapshot_id: input.input_snapshot_id.clone(),
            run_id: input.run_id.clone(),
            owner_user_id: input.owner_user_id.clone(),
            project_id: input.project_id.clone(),
            purpose: ContextPurpose::CurrentPassageAssistance,
            cause: ContextCause::AuthorRequest,
            chapter_id: Some(input.chapter_id.clone()),
            chapter_revision_id: input.chapter_revision_id.clone(),
            proposal_target_block_ids: input.proposal_target_block_ids.clone(),
            passage_targets: None,
            candidate_target: None,
            open_candidates: None,
            selection_references: None,
            ordinary_resolution: None,
            tool_results: None,
            earlier_author_messages: None,
            earlier_turns: None,
            skill_requirements: None,
            skill_catalog: None,
            memory_revision: None,
            changed_chapters: Vec::new(),
            continued_changed_chapters: Vec::new(),
            limited_blocks: Vec::new(),
            writing_scope: None,
            instruction: input.instruction.clone(),
            destination_identity: input.destination_identity.clone(),
            item_token_limit: CONTEXT_ITEM_TOKEN_LIMIT,
            token_counting_profile_revision: TOKEN_COUNTING_PROFILE_REVISION.to_owned(),
        },
        sufficiency: if complete {
            ContextSufficiency::Complete
        } else {
            ContextSufficiency::Blocked { reasons }
        },
        considered: vec![
            ConsideredSource {
                source_class: ContextSourceClass::HostControl,
                source_version: input.operation_requirement_id.clone(),
                token_count: 0,
                eligible: true,
            },
            ConsideredSource {
                source_class: ContextSourceClass::AuthorInstruction,
                source_version: input.input_snapshot_id.clone(),
                token_count: author_tokens,
                eligible: !author_over_limit,
            },
            ConsideredSource {
                source_class: ContextSourceClass::WorkingTarget,
                source_version: target_version,
                token_count: target_tokens,
                eligible: target_available && !target_over_limit,
            },
            ConsideredSource {
                source_class: ContextSourceClass::InstructionBinding,
                source_version: instruction_version,
                token_count: 0,
                eligible: instruction_available,
            },
        ],
        selected,
        rejected,
        host_control: HostControlRecord {
            distinct_from_destination: true,
            destination_visible: false,
        },
        token_counting_profile_revision: TOKEN_COUNTING_PROFILE_REVISION.to_owned(),
        token_counting_algorithm_revision: TOKEN_COUNTING_ALGORITHM_REVISION.to_owned(),
        manifests: ManifestCommit {
            assembly: true,
            destination_and_outbound: false,
        },
        destination_io: DestinationIo::None,
    }
}

#[path = "assemble_context_codec.rs"]
mod assemble_context_codec;
pub use assemble_context_codec::{decode_assembly_record, encode_assembly_record};

#[cfg(test)]
#[path = "assemble_context_tests.rs"]
mod tests;

#[path = "assemble_passage_collection.rs"]
mod assemble_passage_collection;
pub use assemble_passage_collection::{PassageContextTarget, assemble_passage_collection};
