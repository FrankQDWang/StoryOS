use super::{
    AssistanceAdmission, ChapterAdmission, ConversationAdmission, CreateAgentRun,
    CreateAgentRunRefusal, create_agent_run,
};
use crate::TransitionOutcome;

#[test]
fn admits_a_new_conversation_when_assistance_and_target_are_current() {
    assert_eq!(
        create_agent_run(&CreateAgentRun {
            assistance: AssistanceAdmission::Available,
            conversation: ConversationAdmission::New,
            chapter: ChapterAdmission::Current,
        }),
        Ok(TransitionOutcome::Applied(()))
    );
}

#[test]
fn refuses_an_inaccessible_existing_conversation() {
    assert_eq!(
        create_agent_run(&CreateAgentRun {
            assistance: AssistanceAdmission::Available,
            conversation: ConversationAdmission::ExistingMissing,
            chapter: ChapterAdmission::Current,
        }),
        Err(CreateAgentRunRefusal::InaccessibleConversation)
    );
}

fn admitted() -> CreateAgentRun {
    CreateAgentRun {
        assistance: AssistanceAdmission::Available,
        conversation: ConversationAdmission::New,
        chapter: ChapterAdmission::Current,
    }
}

#[test]
fn refuses_unavailable_assistance() {
    let mut command = admitted();
    command.assistance = AssistanceAdmission::Unavailable;
    assert_eq!(
        create_agent_run(&command),
        Err(CreateAgentRunRefusal::AssistanceUnavailable)
    );
}

#[test]
fn refuses_a_busy_existing_conversation() {
    let mut command = admitted();
    command.conversation = ConversationAdmission::ExistingBusy;
    assert_eq!(
        create_agent_run(&command),
        Err(CreateAgentRunRefusal::ConversationBusy)
    );
}

#[test]
fn refuses_an_invalid_working_target_chapter() {
    let mut command = admitted();
    command.chapter = ChapterAdmission::Invalid;
    assert_eq!(
        create_agent_run(&command),
        Err(CreateAgentRunRefusal::InvalidChapterJoin)
    );
}

#[test]
fn refuses_a_named_run_outside_the_conversation_or_with_a_following_turn() {
    let refusal = |conversation| {
        let mut command = admitted();
        command.conversation = conversation;
        create_agent_run(&command)
    };

    assert_eq!(
        [
            refusal(ConversationAdmission::NamedRunOutside),
            refusal(ConversationAdmission::NamedRunFollowed),
        ],
        [
            Err(CreateAgentRunRefusal::RunNotInConversation),
            Err(CreateAgentRunRefusal::RunHasFollowingTurn),
        ]
    );
}
