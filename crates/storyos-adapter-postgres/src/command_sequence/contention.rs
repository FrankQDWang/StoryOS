//! The settlement error of a command, and the store faults of a command that lost a race.

use storyos_application::{
    AcceptanceRefusalReason, AgentRunControlRefusal, ArchiveExportRefusal, DiagnosticField as _,
    NewIdentityInUse, ProjectCommandError, ReadableExportSelectionChanged, RefusableCommandError,
};
use storyos_core::{
    CreateAgentRunRefusal, DeleteMemoryEntryRefusal, UpdateMemoryEntryRefusal,
    UpdateProjectInstructionRefusal,
};
use tokio_postgres::error::SqlState;

/// The settlement error of one project command.
///
/// The sequence reads the sequence error inside it to find a contention failure.
pub(crate) trait CommandError: From<ProjectCommandError> + Send {
    /// The sequence error, or `None` for a refusal of the command.
    fn sequence_error(&self) -> Option<&ProjectCommandError>;

    /// The static reason code that the command span records (ADR 0047).
    fn reason_code(&self) -> &'static str;
}

impl CommandError for ProjectCommandError {
    fn sequence_error(&self) -> Option<&ProjectCommandError> {
        Some(self)
    }

    fn reason_code(&self) -> &'static str {
        self.diagnostic()
    }
}

impl<R: RefusalCode + Send> CommandError for RefusableCommandError<R> {
    fn sequence_error(&self) -> Option<&ProjectCommandError> {
        match self {
            Self::Command(error) => Some(error),
            Self::RefusedBeforeAdmission(_) => None,
        }
    }

    fn reason_code(&self) -> &'static str {
        match self {
            Self::Command(error) => error.diagnostic(),
            Self::RefusedBeforeAdmission(refusal) => refusal.refusal_code(),
        }
    }
}

/// The static code of a refusal before Admission.
pub(crate) trait RefusalCode {
    fn refusal_code(&self) -> &'static str;
}

impl RefusalCode for CreateAgentRunRefusal {
    fn refusal_code(&self) -> &'static str {
        match self {
            Self::AssistanceUnavailable => "assistance_unavailable",
            Self::InaccessibleConversation => "inaccessible_conversation",
            Self::ConversationBusy => "conversation_busy",
            Self::InvalidChapterJoin => "invalid_chapter_join",
            Self::SkillSelectionUnavailable => "skill_selection_unavailable",
            Self::RunNotInConversation => "run_not_in_conversation",
            Self::RunHasFollowingTurn => "run_has_following_turn",
            Self::RunNotCompleted => "run_not_completed",
            Self::WorkingTargetUnavailable => "working_target_unavailable",
        }
    }
}

impl RefusalCode for UpdateProjectInstructionRefusal {
    fn refusal_code(&self) -> &'static str {
        match self {
            Self::InstructionOverItemLimit => "instruction_over_item_limit",
        }
    }
}

impl RefusalCode for DeleteMemoryEntryRefusal {
    fn refusal_code(&self) -> &'static str {
        match self {
            Self::EntryNotFound => "memory_entry_not_found",
        }
    }
}

impl RefusalCode for UpdateMemoryEntryRefusal {
    fn refusal_code(&self) -> &'static str {
        self.label()
    }
}

impl RefusalCode for AgentRunControlRefusal {
    fn refusal_code(&self) -> &'static str {
        match self {
            Self::MissingRun => "missing_run",
            Self::InputLimit => "input_limit",
            Self::ReferenceLimit => "reference_limit",
        }
    }
}

impl RefusalCode for ArchiveExportRefusal {
    fn refusal_code(&self) -> &'static str {
        match self {
            Self::ArchiveBuild(_) => "archive_build",
        }
    }
}

impl RefusalCode for NewIdentityInUse {
    fn refusal_code(&self) -> &'static str {
        "identity_exists"
    }
}

impl RefusalCode for ReadableExportSelectionChanged {
    fn refusal_code(&self) -> &'static str {
        "export_selection_changed"
    }
}

impl RefusalCode for AcceptanceRefusalReason {
    fn refusal_code(&self) -> &'static str {
        match self {
            Self::StaleWriter => "stale_writer",
            Self::SessionChanged => "session_changed",
            Self::InvalidChallenge => "invalid_challenge",
        }
    }
}

/// The SQLSTATE of a store fault.
fn sqlstate(error: &ProjectCommandError) -> Option<&SqlState> {
    let ProjectCommandError::Unavailable(source) = error else {
        return None;
    };
    let source: &(dyn std::error::Error + 'static) = source.as_ref();
    std::iter::successors(Some(source), |error| error.source())
        .find_map(|error| error.downcast_ref::<tokio_postgres::Error>()?.code())
}

/// Whether a store fault comes from a serialization failure, a unique violation, or a deadlock.
pub(crate) fn contended(error: &ProjectCommandError) -> bool {
    matches!(
        sqlstate(error),
        Some(
            &SqlState::T_R_SERIALIZATION_FAILURE
                | &SqlState::UNIQUE_VIOLATION
                | &SqlState::T_R_DEADLOCK_DETECTED
        )
    )
}

/// Whether the statement of a store fault failed only because an earlier one failed (`25P02`).
pub(super) fn after_earlier_failure(error: &ProjectCommandError) -> bool {
    sqlstate(error) == Some(&SqlState::IN_FAILED_SQL_TRANSACTION)
}
