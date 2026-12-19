//! Pure Core classification for one bounded createAgentRun admission.

use std::convert::Infallible;

use super::TransitionOutcome;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AssistanceAdmission {
    Unavailable,
    Available,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ConversationAdmission {
    New,
    ExistingIdle,
    ExistingBusy,
    ExistingMissing,
    /// The named Run is not a Run of the author in the named Conversation (ADR 0138).
    NamedRunOutside,
    /// A Run of the Conversation comes after the named Run (ADR 0138).
    NamedRunFollowed,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChapterAdmission {
    Current,
    Invalid,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CreateAgentRun {
    pub assistance: AssistanceAdmission,
    pub conversation: ConversationAdmission,
    pub chapter: ChapterAdmission,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CreateAgentRunRefusal {
    AssistanceUnavailable,
    InaccessibleConversation,
    ConversationBusy,
    InvalidChapterJoin,
    /// A Skill selection names a reference that the Server does not offer (ADR 0089).
    SkillSelectionUnavailable,
    /// The named Run is not a Run of the author in the named Conversation (ADR 0138).
    RunNotInConversation,
    /// A Run of the Conversation comes after the named Run (ADR 0138).
    RunHasFollowingTurn,
}

/// The Core Transition Outcome of a createAgentRun. It has no zero-authority outcome.
pub type CreateAgentRunOutcome = TransitionOutcome<(), Infallible, Infallible, Infallible>;

/// Classify one createAgentRun against assistance, conversation, and Working Target.
///
/// Each refusal comes before the Admission of the command.
pub fn create_agent_run(
    command: &CreateAgentRun,
) -> Result<CreateAgentRunOutcome, CreateAgentRunRefusal> {
    if command.assistance != AssistanceAdmission::Available {
        return Err(CreateAgentRunRefusal::AssistanceUnavailable);
    }
    if command.chapter != ChapterAdmission::Current {
        return Err(CreateAgentRunRefusal::InvalidChapterJoin);
    }
    match command.conversation {
        ConversationAdmission::New | ConversationAdmission::ExistingIdle => {
            Ok(TransitionOutcome::Applied(()))
        }
        ConversationAdmission::ExistingMissing => {
            Err(CreateAgentRunRefusal::InaccessibleConversation)
        }
        ConversationAdmission::ExistingBusy => Err(CreateAgentRunRefusal::ConversationBusy),
        ConversationAdmission::NamedRunOutside => Err(CreateAgentRunRefusal::RunNotInConversation),
        ConversationAdmission::NamedRunFollowed => Err(CreateAgentRunRefusal::RunHasFollowingTurn),
    }
}

#[cfg(test)]
#[path = "create_agent_run_tests.rs"]
mod tests;
