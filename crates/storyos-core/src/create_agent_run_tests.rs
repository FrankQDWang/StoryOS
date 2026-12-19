use super::{
    AssistanceAdmission, ChapterAdmission, ConversationAdmission, CreateAgentRun,
    CreateAgentRunRefusal, UnreadTurn, create_agent_run, refuse_unread_turn,
};
use crate::TransitionOutcome;

/// The seven facts of one createAgentRun, as the bits of `facts`: assistance unavailable, the
/// Conversation missing, the named Run outside, the named Run of a branch not completed, the named
/// Run followed, the Chapter invalid, busy.
fn command(facts: u8) -> CreateAgentRun {
    let fact = |bit: u8| facts & (1 << bit) != 0;
    CreateAgentRun {
        assistance: if fact(0) {
            AssistanceAdmission::Unavailable
        } else {
            AssistanceAdmission::Available
        },
        conversation: ConversationAdmission {
            missing: fact(1),
            named_run_outside: fact(2),
            named_run_unfinished: fact(3),
            named_run_followed: fact(4),
            busy: fact(6),
        },
        chapter: if fact(5) {
            ChapterAdmission::Invalid
        } else {
            ChapterAdmission::Current
        },
    }
}

/// Each combination of the facts gets the refusal of its first fact in the order of ADR 0138 and
/// ADR 0140, so no fact hides a fact before it: a following turn with another open Chapter, or
/// with a Run in work after it, gets 409 (`RunHasFollowingTurn`).
#[test]
fn each_combination_of_the_facts_gets_the_refusal_of_its_first_fact() {
    let order = [
        CreateAgentRunRefusal::AssistanceUnavailable,
        CreateAgentRunRefusal::InaccessibleConversation,
        CreateAgentRunRefusal::RunNotInConversation,
        CreateAgentRunRefusal::RunNotCompleted,
        CreateAgentRunRefusal::RunHasFollowingTurn,
        CreateAgentRunRefusal::InvalidChapterJoin,
        CreateAgentRunRefusal::ConversationBusy,
    ];
    for facts in 0..128_u8 {
        let expected = match facts.trailing_zeros() as usize {
            7.. => Ok(TransitionOutcome::Applied(())),
            first => Err(order[first]),
        };
        assert_eq!(create_agent_run(&command(facts)), expected, "{facts:07b}");
    }
    assert_eq!(
        create_agent_run(&command(0b111_0000)).err(),
        Some(CreateAgentRunRefusal::RunHasFollowingTurn)
    );
    assert_eq!(
        create_agent_run(&command(0b101_0000)).err(),
        Some(CreateAgentRunRefusal::RunHasFollowingTurn)
    );
    // A branch at a Run that is not completed, with another open Chapter: 422 `RunNotCompleted`.
    assert_eq!(
        create_agent_run(&command(0b010_1000)).err(),
        Some(CreateAgentRunRefusal::RunNotCompleted)
    );
}

/// A version whose turn the Server cannot read gets the refusal that `create_agent_run` gives to
/// the same facts.
#[test]
fn an_unread_turn_gets_the_refusal_of_its_facts() {
    for assistance in [
        AssistanceAdmission::Available,
        AssistanceAdmission::Unavailable,
    ] {
        for unread in [UnreadTurn::ConversationMissing, UnreadTurn::RunOutside] {
            let missing = unread == UnreadTurn::ConversationMissing;
            let command = CreateAgentRun {
                assistance,
                conversation: ConversationAdmission {
                    missing,
                    named_run_outside: !missing,
                    ..ConversationAdmission::default()
                },
                chapter: ChapterAdmission::Current,
            };
            assert_eq!(
                create_agent_run(&command).err(),
                Some(refuse_unread_turn(assistance, unread))
            );
        }
    }
}
