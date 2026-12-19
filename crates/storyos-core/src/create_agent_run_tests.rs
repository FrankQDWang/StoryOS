use super::{
    AssistanceAdmission, ChapterAdmission, ConversationAdmission, CreateAgentRun,
    CreateAgentRunRefusal, UnreadTurn, create_agent_run, refuse_unread_turn,
};
use crate::TransitionOutcome;

/// The eight facts of one createAgentRun, as the bits of `facts`: assistance unavailable, the
/// Conversation missing, the named Run outside, the named Run with no final answer, the named Run
/// followed, the Chapter invalid, busy, and the new Run a branch.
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
            branch: fact(7),
        },
        chapter: if fact(5) {
            ChapterAdmission::Invalid
        } else {
            ChapterAdmission::Current
        },
    }
}

/// Each combination of the facts gets the refusal of its first fact in the order of ADR 0138 and
/// ADR 0140, so no fact hides a fact before it. Only a branch reads the fact of a named Run with
/// no final answer: a version of a cancelled Run is admitted (ADR 0138).
#[test]
fn each_combination_of_the_facts_gets_the_refusal_of_its_first_fact() {
    let branch = 1 << 7;
    let order = [
        (1, CreateAgentRunRefusal::AssistanceUnavailable),
        (1 << 1, CreateAgentRunRefusal::InaccessibleConversation),
        (1 << 2, CreateAgentRunRefusal::RunNotInConversation),
        (1 << 3 | branch, CreateAgentRunRefusal::RunNotCompleted),
        (1 << 4, CreateAgentRunRefusal::RunHasFollowingTurn),
        (1 << 5, CreateAgentRunRefusal::InvalidChapterJoin),
        (1 << 6, CreateAgentRunRefusal::ConversationBusy),
    ];
    for facts in 0..=u8::MAX {
        let expected = order
            .iter()
            .find(|(bits, _)| facts & bits == *bits)
            .map_or(Ok(TransitionOutcome::Applied(())), |(_, refusal)| {
                Err(*refusal)
            });
        assert_eq!(create_agent_run(&command(facts)), expected, "{facts:08b}");
    }
    // A following turn with another open Chapter, or with a Run in work after it, gets 409.
    for facts in [0b0111_0000, 0b0101_0000] {
        assert_eq!(
            create_agent_run(&command(facts)).err(),
            Some(CreateAgentRunRefusal::RunHasFollowingTurn)
        );
    }
    // A branch at a Run with no final answer, with another open Chapter: 422 `RunNotCompleted`.
    assert_eq!(
        create_agent_run(&command(0b1010_1000)).err(),
        Some(CreateAgentRunRefusal::RunNotCompleted)
    );
    // The same Run for a message in its Conversation: the Chapter refusal.
    assert_eq!(
        create_agent_run(&command(0b0010_1000)).err(),
        Some(CreateAgentRunRefusal::InvalidChapterJoin)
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
