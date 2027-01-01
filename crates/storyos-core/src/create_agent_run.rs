//! Pure Core classification for one bounded createAgentRun admission.

use std::convert::Infallible;

use super::TransitionOutcome;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AssistanceAdmission {
    Unavailable,
    Available,
}

/// The facts of the Conversation of a new Run and of its place (ADR 0138). A new Conversation
/// after no named Run has none of them. The adapter reads each fact apart from the others, so that
/// no fact hides another, and `create_agent_run` gives the order of the refusals.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct ConversationAdmission {
    /// The named Conversation does not exist.
    pub missing: bool,
    /// The named Run is not a Run of the author in the named Conversation.
    pub named_run_outside: bool,
    /// The new Run is the first Run of a new Conversation after a named Run (ADR 0140).
    pub branch: bool,
    /// The named Run is not completed, or it completed with no answer text and no accepted result.
    pub named_run_unfinished: bool,
    /// A Run of the Conversation comes after the named Run.
    pub named_run_followed: bool,
    /// A Run of the Conversation is live, or the order of `run_id` refuses the new Run (ADR 0137).
    pub busy: bool,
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
    /// The Chapter is not the Current Chapter, or it does not have the Insertion Point.
    InvalidChapterJoin,
    /// A Skill selection names a reference that the Server does not offer (ADR 0089).
    SkillSelectionUnavailable,
    /// The named Run is not a Run of the author in the named Conversation (ADR 0138).
    RunNotInConversation,
    /// A Run of the Conversation comes after the named Run (ADR 0138).
    RunHasFollowingTurn,
    /// The named Run of a branch has no answer and no accepted result (ADR 0140).
    RunNotCompleted,
    /// The Working Target of the turn of a version has a reference or a passage with no text at
    /// the admission: its base revision is not the head of its Chapter (ADR 0138).
    WorkingTargetUnavailable,
}

/// The Core Transition Outcome of a createAgentRun. It has no zero-authority outcome.
pub type CreateAgentRunOutcome = TransitionOutcome<(), Infallible, Infallible, Infallible>;

/// Classify one createAgentRun against assistance, conversation, and Working Target.
///
/// Each refusal comes before the Admission of the command. The order:
/// assistance; the Conversation is missing; the named Run is outside it; the named Run of a
/// branch has no answer and no accepted result; the named Run has a following turn; the Chapter; busy. A page
/// with an old view of the Conversation so gets 409 each time. The Skill selection comes after
/// these refusals (`admit_skill_selections`), and the Working Target of a version comes last
/// (`WorkingTargetUnavailable`).
pub fn create_agent_run(
    command: &CreateAgentRun,
) -> Result<CreateAgentRunOutcome, CreateAgentRunRefusal> {
    let conversation = &command.conversation;
    let refusal = if command.assistance != AssistanceAdmission::Available {
        Some(CreateAgentRunRefusal::AssistanceUnavailable)
    } else if conversation.missing {
        Some(CreateAgentRunRefusal::InaccessibleConversation)
    } else if conversation.named_run_outside {
        Some(CreateAgentRunRefusal::RunNotInConversation)
    } else if conversation.branch && conversation.named_run_unfinished {
        Some(CreateAgentRunRefusal::RunNotCompleted)
    } else if conversation.named_run_followed {
        Some(CreateAgentRunRefusal::RunHasFollowingTurn)
    } else if command.chapter != ChapterAdmission::Current {
        Some(CreateAgentRunRefusal::InvalidChapterJoin)
    } else if conversation.busy {
        Some(CreateAgentRunRefusal::ConversationBusy)
    } else {
        None
    };
    refusal.map_or(Ok(TransitionOutcome::Applied(())), Err)
}

/// Why the Server cannot read the turn of a version (ADR 0138).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum UnreadTurn {
    /// The named Conversation does not exist.
    ConversationMissing,
    /// The named Run is not a Run of the author in the named Conversation.
    RunOutside,
}

/// The refusal of a version whose turn the Server cannot read: the first refusal of these facts
/// in the order of `create_agent_run`.
pub fn refuse_unread_turn(
    assistance: AssistanceAdmission,
    unread: UnreadTurn,
) -> CreateAgentRunRefusal {
    match (assistance, unread) {
        (AssistanceAdmission::Unavailable, _) => CreateAgentRunRefusal::AssistanceUnavailable,
        (AssistanceAdmission::Available, UnreadTurn::ConversationMissing) => {
            CreateAgentRunRefusal::InaccessibleConversation
        }
        (AssistanceAdmission::Available, UnreadTurn::RunOutside) => {
            CreateAgentRunRefusal::RunNotInConversation
        }
    }
}

#[cfg(test)]
#[path = "create_agent_run_tests.rs"]
mod tests;
