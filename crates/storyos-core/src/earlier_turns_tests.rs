use super::{
    EARLIER_TURNS_TOKEN_LIMIT, EarlierMessageKind, EarlierTurn, EarlierTurnMessage,
    EarlierTurnSource, EarlierTurns, EndedRunFacts, HeldTurns, NoAnswer, assemble_earlier_turns,
    earlier_turns_of, select_earlier_turns,
};
use crate::shared_tests::passage_assembly;
use crate::{
    AgentRunStatus, ContextSourceClass, assemble_current_passage_context, count_context_item_tokens,
};

fn turn(run_id: &str, messages: &[(EarlierMessageKind, String)]) -> EarlierTurn {
    EarlierTurn {
        messages: (messages.iter().enumerate())
            .map(|(index, (message_kind, text))| EarlierTurnMessage {
                source: EarlierTurnSource {
                    run_id: run_id.to_owned(),
                    message_id: format!("{run_id}-{index}"),
                    message_kind: *message_kind,
                },
                text: text.clone(),
            })
            .collect(),
        no_answer: None,
    }
}

fn author(text: &str) -> (EarlierMessageKind, String) {
    (EarlierMessageKind::Author, text.to_owned())
}

fn answer(text: &str) -> (EarlierMessageKind, String) {
    (EarlierMessageKind::Answer, text.to_owned())
}

/// ADR 0102: the Host takes whole turns from the newest. The first turn that does not
/// fit ends the selection, so an older turn that alone would fit is also left out, and the result
/// says so.
#[test]
fn the_first_turn_that_does_not_fit_ends_the_selection_and_the_result_says_so() {
    let newest = turn(
        "run-4",
        &[
            author(&"d".repeat(25_000)),
            author(&"d".repeat(25_000)),
            author(&"d".repeat(25_000)),
            answer(&"e".repeat(25_000)),
        ],
    );
    let turns = vec![
        turn("run-1", &[author("a")]),
        turn("run-2", &[author("b"), answer("c")]),
        turn("run-3", &[author("x")]),
        newest.clone(),
    ];
    let kept = select_earlier_turns(turns);
    let tokens: u64 = (kept.turns.iter())
        .flat_map(|turn| &turn.messages)
        .map(|message| crate::count_context_item_tokens(&message.text))
        .sum();

    assert_eq!(
        (kept, tokens),
        (
            EarlierTurns {
                turns: vec![newest],
                older_turns_left_out: true,
            },
            EARLIER_TURNS_TOKEN_LIMIT
        )
    );
}

/// ADR 0052 and ADR 0102: a turn with a message above the Context item limit does not
/// fit, so it ends the selection although the total fits.
#[test]
fn a_turn_with_a_message_above_the_item_limit_ends_the_selection() {
    let newest = turn("run-3", &[author("Make it shorter."), answer("Done.")]);
    let turns = vec![
        turn("run-1", &[author("a")]),
        turn(
            "run-2",
            &[
                author("Write the chapter."),
                answer(&"c".repeat(crate::CONTEXT_ITEM_TOKEN_LIMIT as usize + 1)),
            ],
        ),
        newest.clone(),
    ];

    assert_eq!(
        select_earlier_turns(turns),
        EarlierTurns {
            turns: vec![newest],
            older_turns_left_out: true,
        }
    );
}

/// ADR 0102: a turn with no final answer keeps the messages of the author and its reason, the Host
/// keeps each turn when all fit, and the record gives the same turns back.
#[test]
fn a_turn_with_no_final_answer_has_the_messages_of_the_author_and_the_reason() {
    let unanswered = |run_id, messages: &[_], reason| EarlierTurn {
        no_answer: Some(reason),
        ..turn(run_id, messages)
    };
    let turns = vec![
        unanswered(
            "run-1",
            &[author("Look at the inn."), author("Only the inn.")],
            NoAnswer::Stopped,
        ),
        unanswered("run-2", &[author("Name it.")], NoAnswer::NotReceived),
        turn(
            "run-3",
            &[author("Who is Mara?"), answer("Mara keeps the inn.")],
        ),
    ];
    let kept = select_earlier_turns(turns.clone());
    let mut record = assemble_current_passage_context(&passage_assembly("Help.", "Passage."));
    assemble_earlier_turns(&mut record, &kept);
    let classes: Vec<_> = (record.selected.iter())
        .filter(|item| super::is_earlier_turn(&record, item))
        .map(|item| (item.source_class, item.content.as_str()))
        .collect();

    assert_eq!(
        (earlier_turns_of(&record, HeldTurns::None), classes),
        (
            Some(EarlierTurns {
                turns,
                older_turns_left_out: false,
            }),
            vec![
                (ContextSourceClass::AuthorInstruction, "Look at the inn."),
                (ContextSourceClass::AuthorInstruction, "Only the inn."),
                (ContextSourceClass::AuthorInstruction, "Name it."),
                (ContextSourceClass::AuthorInstruction, "Who is Mara?"),
                (ContextSourceClass::EarlierAnswer, "Mara keeps the inn."),
            ]
        )
    );
}

/// ADR 0056 and ADR 0102: a request that continues a prior response does not send the
/// earlier turns, so its expected input does not count them. A full input sends them, so its
/// check counts them.
#[test]
fn the_expected_input_counts_the_earlier_turns_that_the_prior_response_does_not_have() {
    let plain = assemble_current_passage_context(&passage_assembly("Help.", "Passage."));
    let mut with_turns = plain.clone();
    assemble_earlier_turns(
        &mut with_turns,
        &select_earlier_turns(vec![
            turn("run-1", &[author("Who?"), answer("Mara.")]),
            turn("run-2", &[author("Name the inn.")]),
        ]),
    );
    let sent = |record: &crate::CurrentPassageAssemblyRecord, held_turns| {
        crate::CompactionTrigger::from_facts(&crate::CompactionRequestFacts {
            model_registration_revision: crate::AGENT_PLAN_REGISTRATION.revision,
            budget_bounds: crate::BudgetBounds::AgentPlanRequestV2.as_str(),
            author_message: "Help.",
            decision: Some(record),
            declared_target_texts: &[],
            prior_reported_tokens: Some(1_000),
            held_turns,
            prior_decision_id: None,
            prior_input: crate::PriorInput::Replaced,
            prior_response: crate::PriorResponseCalls::Other,
            earlier_run_outputs: &[],
            unexecuted_call_outputs: &[],
            decision_position: "0",
            compacted_earlier: false,
        })
        .sent_input_tokens
    };
    // The window after the output bound is 1,048,576 - 32,768 = 1,015,808 tokens. The working
    // text fills it to one token below the limit without the earlier turns.
    let too_long = |record: &crate::CurrentPassageAssemblyRecord| {
        let mut full = record.clone();
        let others: u64 = plain.selected.iter().map(|item| item.token_count).sum();
        full.selected[1].token_count += 1_015_808 - others - 1;
        [false, true].map(|prior_response| {
            crate::full_decision_request_too_long(
                prior_response,
                crate::AGENT_PLAN_REGISTRATION.revision,
                crate::BudgetBounds::AgentPlanRequestV2.as_str(),
                &full,
                &[],
                &[],
            )
        })
    };

    // Only the full input with the earlier turns is too long. The check of a request that
    // continues a prior response is the compaction trigger, which counts only the turns after the
    // Run of the response.
    let inn = count_context_item_tokens("Name the inn.");
    assert_eq!(
        (
            sent(&with_turns, HeldTurns::All),
            sent(&with_turns, HeldTurns::Through("run-1")),
            [too_long(&plain), too_long(&with_turns)]
        ),
        (
            sent(&plain, HeldTurns::All),
            sent(&plain, HeldTurns::All) + inn,
            [[false, false], [true, false]]
        )
    );
}

/// The turns that a request sends are the turns that its prior response does not have. The later
/// request of a compaction keeps the same turns, and its earlier messages do not repeat them.
#[test]
fn a_request_sends_the_turns_that_its_prior_response_does_not_have() {
    let stopped = EarlierTurn {
        no_answer: Some(NoAnswer::Stopped),
        ..turn("run-2", &[author("Name the inn.")])
    };
    let answered = turn("run-1", &[author("Who?"), answer("Mara.")]);
    let mut record = assemble_current_passage_context(&passage_assembly("Help.", "Passage."));
    assemble_earlier_turns(
        &mut record,
        &EarlierTurns {
            turns: vec![answered.clone(), stopped.clone()],
            older_turns_left_out: true,
        },
    );
    let sent = |turns: &[&EarlierTurn], older_turns_left_out| {
        Some(EarlierTurns {
            turns: turns.iter().copied().cloned().collect(),
            older_turns_left_out,
        })
    };
    let messages: Vec<_> = (answered.messages.iter().take(1))
        .chain(&stopped.messages)
        .map(|message| crate::EarlierAuthorMessage {
            source: crate::EarlierAuthorMessageSource {
                run_id: message.source.run_id.clone(),
                message_id: message.source.message_id.clone(),
            },
            text: message.text.clone(),
        })
        .collect();
    let held = HeldTurns::Through("run-1");
    let mut later = crate::later_request_record(&record, "compaction-1", "Summary.", &[], held);
    crate::keep_earlier_author_messages(&mut later, &messages);
    let kept: Vec<_> = (later.selected.iter())
        .filter(|item| crate::is_earlier_author_message(&later, item))
        .map(|item| item.content.as_str())
        .collect();

    assert_eq!(
        (
            [
                HeldTurns::None,
                held,
                HeldTurns::Through("run-2"),
                HeldTurns::Through("a Run that the limit left out"),
                HeldTurns::All,
            ]
            .map(|held| earlier_turns_of(&record, held)),
            earlier_turns_of(&later, HeldTurns::None),
            kept
        ),
        (
            [
                sent(&[&answered, &stopped], true),
                sent(&[&stopped], false),
                None,
                sent(&[&answered, &stopped], true),
                None,
            ],
            sent(&[&stopped], false),
            vec!["Who?"]
        )
    );
}

fn turn_is_sent(status: AgentRunStatus, capability: Option<&str>, rejection: Option<&str>) -> bool {
    EndedRunFacts {
        status,
        capability,
        rejection,
    }
    .turn_is_sent()
}

#[test]
fn a_completed_turn_is_sent() {
    assert!(turn_is_sent(
        AgentRunStatus::Completed,
        /*capability*/ None,
        /*rejection*/ None
    ));
}

#[test]
fn a_stopped_turn_is_sent() {
    assert!(turn_is_sent(
        AgentRunStatus::Cancelled,
        /*capability*/ None,
        /*rejection*/ None
    ));
}

#[test]
fn a_waiting_turn_is_sent() {
    assert!(turn_is_sent(
        AgentRunStatus::Waiting,
        /*capability*/ None,
        /*rejection*/ None
    ));
}

#[test]
fn a_turn_with_a_paused_recovery_is_sent() {
    assert!(turn_is_sent(
        AgentRunStatus::Paused,
        /*capability*/ None,
        /*rejection*/ None
    ));
}

#[test]
fn a_turn_that_storyos_refused_before_the_dispatch_is_sent() {
    assert!(turn_is_sent(
        AgentRunStatus::Refused,
        Some("disclosure_outside_grant"),
        /*rejection*/ None
    ));
}

#[test]
fn a_turn_that_was_too_long_is_sent() {
    assert!(turn_is_sent(
        AgentRunStatus::Refused,
        Some("conversation_too_long"),
        Some("http_400:InvalidParameter")
    ));
}

#[test]
fn a_turn_that_the_destination_refused_with_another_status_is_sent() {
    assert!(turn_is_sent(
        AgentRunStatus::Refused,
        Some("destination_refused"),
        Some("http_429:RateLimitExceeded")
    ));
}

#[test]
fn a_turn_that_the_destination_refused_with_http_400_is_not_sent() {
    assert!(!turn_is_sent(
        AgentRunStatus::Refused,
        Some("destination_refused"),
        Some("http_400:InputTextSensitiveContentDetected")
    ));
}

#[test]
fn only_a_cancelled_run_is_a_turn_that_the_author_stopped() {
    assert_eq!(
        [
            AgentRunStatus::Cancelled,
            AgentRunStatus::Refused,
            AgentRunStatus::Waiting,
            AgentRunStatus::Paused,
            AgentRunStatus::Completed,
        ]
        .map(NoAnswer::of),
        [
            NoAnswer::Stopped,
            NoAnswer::NotReceived,
            NoAnswer::NotReceived,
            NoAnswer::NotReceived,
            NoAnswer::NotReceived,
        ]
    );
}
