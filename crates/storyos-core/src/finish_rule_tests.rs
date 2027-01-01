use super::{
    EARLIER_RUN_CALL_OUTPUT, FinishRuleLimit, FinishRuleOutcome, RunStepLimit, StepCall,
    ToolChoice, apply_finish_rule, earlier_run_call_output, finish_counts,
};
use crate::{
    AgentDecisionKind, AgentDecisionOutcome, NativeStreamItem, StreamItemRole, StreamItemState,
    ToolCallState, ToolOperation,
};

fn call(operation: ToolOperation, state: ToolCallState) -> StepCall {
    StepCall {
        operation: Some(operation),
        state,
    }
}

/// ADR 0111: only a settled `finish` call with no refused call beside it ends the Run. Each
/// request before the last RunStep requires a call, also after a `finish` call that did not
/// count.
#[test]
fn only_a_settled_finish_call_with_no_refused_call_beside_it_ends_the_run() {
    let finish = call(ToolOperation::Finish, ToolCallState::Settled);
    let search = |state| call(ToolOperation::WebSearch, state);
    let cases = [
        (vec![], false),
        (vec![finish], true),
        (vec![search(ToolCallState::Settled), finish], true),
        (vec![search(ToolCallState::Failed), finish], true),
        (vec![search(ToolCallState::Refused), finish], false),
        (vec![search(ToolCallState::Settled)], false),
        (
            vec![call(ToolOperation::Finish, ToolCallState::Refused)],
            false,
        ),
    ];
    for (calls, expected) in cases {
        assert_eq!(finish_counts(&calls), expected, "{calls:?}");
    }
    assert_eq!(RunStepLimit::Open.tool_choice(), ToolChoice::Required);
}

/// ADR 0174: a `finish` call of a Run of the author with no text beside it counts only when the Run
/// has a result for the author. A refused call beside it comes first. A Subrun has its answer in the
/// argument, which can be empty.
#[test]
fn a_finish_call_with_no_text_counts_only_with_a_result_for_the_author() {
    use crate::FinishAnswerPlace::{Argument, Text};
    let settle = |answer, [refused_beside, text_beside, author_result]: [bool; 3]| {
        let facts = crate::FinishFacts {
            refused_beside,
            text_beside,
            author_result,
        };
        let (state, refusal, result) = crate::settle_finish_call(answer, facts);
        (state, refusal, result.text)
    };
    let settled = |text: &str| (ToolCallState::Settled, None, text.to_owned());

    // The exact words of the two results for the model.
    let refused_beside = "Another call of this response was refused, so this finish call does not \
         count, the author did not get an answer, and the work continues. Correct the refused call. \
         Then write the complete final answer as text, and call finish in the same response.";

    assert_eq!(
        [
            settle(Text, [false, true, false]),
            settle(Text, [false, false, true]),
            settle(Text, [false, false, false]),
            settle(Text, [true, true, true]),
            settle(Text, [true, false, false]),
            settle(Argument, [false, false, false]),
            settle(Argument, [true, false, false]),
        ],
        [
            settled(""),
            settled(""),
            (
                ToolCallState::Refused,
                Some("finish_with_no_text"),
                "This finish call does not count, because your response had no text, so the author \
                 did not get an answer. Write the complete final answer as text, and call finish \
                 in the same response."
                    .to_owned()
            ),
            settled(refused_beside),
            settled(refused_beside),
            settled(""),
            settled(crate::FINISH_DOES_NOT_COUNT_RESULT),
        ]
    );
}

/// ADR 0111: the first request of the next Run gives the `finish` call of the earlier Run its
/// empty result, and each other call of that response a Host sentence.
#[test]
fn the_next_run_gives_the_finish_call_its_empty_result() {
    assert_eq!(
        [
            earlier_run_call_output(ToolOperation::Finish.function_name()),
            earlier_run_call_output(ToolOperation::ProposeEdit.function_name()),
        ],
        ["", EARLIER_RUN_CALL_OUTPUT]
    );
}

#[test]
fn only_a_complete_response_of_the_last_run_step_gives_its_text_as_the_final_answer() {
    let text = NativeStreamItem {
        item_id: "msg_1".to_owned(),
        role: StreamItemRole::Assistant,
        state: StreamItemState::Complete,
        text: Some("The answer.".to_owned()),
        summary: None,
        call_id: None,
        arguments: None,
        refusal: None,
        native_type: None,
        name: None,
    };
    let closing = |state| {
        apply_finish_rule(
            FinishRuleLimit::Last,
            AgentDecisionOutcome::NoDecision,
            state,
            std::slice::from_ref(&text),
        )
    };
    assert_eq!(
        closing(StreamItemState::Complete),
        FinishRuleOutcome::Settle(AgentDecisionOutcome::Decision {
            kind: AgentDecisionKind::Advisory {
                text: "The answer.".to_owned()
            },
            advances_continuation: true,
        })
    );
    assert_eq!(
        closing(StreamItemState::Incomplete),
        FinishRuleOutcome::Settle(AgentDecisionOutcome::NoDecision)
    );
    // PostgreSQL refuses U+0000 in `text` and `jsonb`, so such a text gives no result.
    let nul = NativeStreamItem {
        text: Some("Keep\0it.".to_owned()),
        ..text.clone()
    };
    assert_eq!(
        apply_finish_rule(
            FinishRuleLimit::Last,
            AgentDecisionOutcome::NoDecision,
            StreamItemState::Complete,
            &[nul],
        ),
        FinishRuleOutcome::NoResult
    );
}

/// ADR 0111: a response before the last RunStep that is cut before its first Tool item, or that
/// has an incomplete item, makes no Agent Decision and opens no next RunStep. A complete response
/// with complete items and no call is the final answer (ADR 0111). A background Run keeps its
/// rule: each of these responses opens its next RunStep. A text of only white space, also U+00A0,
/// is a blank final answer.
#[test]
fn a_cut_response_with_no_tool_item_opens_no_next_run_step() {
    let text = NativeStreamItem {
        item_id: "msg_1".to_owned(),
        role: StreamItemRole::Assistant,
        state: StreamItemState::Incomplete,
        text: Some("Keep the".to_owned()),
        summary: None,
        call_id: None,
        arguments: None,
        refusal: None,
        native_type: None,
        name: None,
    };
    let complete = NativeStreamItem {
        state: StreamItemState::Complete,
        ..text.clone()
    };
    let rule = |limit, state, items: &[NativeStreamItem]| {
        apply_finish_rule(limit, AgentDecisionOutcome::NoDecision, state, items)
    };
    let cases = |limit| {
        [
            rule(
                limit,
                StreamItemState::Incomplete,
                std::slice::from_ref(&text),
            ),
            rule(limit, StreamItemState::Incomplete, &[]),
            rule(
                limit,
                StreamItemState::Complete,
                std::slice::from_ref(&text),
            ),
            rule(
                limit,
                StreamItemState::Complete,
                std::slice::from_ref(&complete),
            ),
        ]
    };
    let no_decision = FinishRuleOutcome::Settle(AgentDecisionOutcome::NoDecision);
    let next = FinishRuleOutcome::NextRunStep;
    let answer = FinishRuleOutcome::Settle(AgentDecisionOutcome::Decision {
        kind: AgentDecisionKind::Advisory {
            text: "Keep the".to_owned(),
        },
        advances_continuation: true,
    });
    assert_eq!(
        [
            cases(FinishRuleLimit::Open),
            cases(FinishRuleLimit::Background)
        ],
        [
            [
                no_decision.clone(),
                no_decision.clone(),
                no_decision,
                answer
            ],
            [next.clone(), next.clone(), next.clone(), next]
        ]
    );
    let blank = NativeStreamItem {
        state: StreamItemState::Complete,
        text: Some(" \u{a0}\n".to_owned()),
        ..text
    };
    assert_eq!(
        apply_finish_rule(
            FinishRuleLimit::Last,
            AgentDecisionOutcome::NoDecision,
            StreamItemState::Complete,
            &[blank],
        ),
        FinishRuleOutcome::NoResult
    );
}

#[test]
fn each_run_step_at_or_after_the_limit_is_the_last_and_sends_none() {
    assert_eq!(
        (
            [22, 23, 24].map(RunStepLimit::at),
            [6, 7].map(|position| RunStepLimit::within(8, position)),
            [RunStepLimit::Last, RunStepLimit::Open].map(RunStepLimit::executes_calls),
            RunStepLimit::Last.tool_choice(),
        ),
        (
            [RunStepLimit::Open, RunStepLimit::Last, RunStepLimit::Last],
            [RunStepLimit::Open, RunStepLimit::Last],
            [false, true],
            ToolChoice::None,
        )
    );
}

/// One complete assistant text and one function call of `state`.
fn text_and_call(state: StreamItemState) -> [NativeStreamItem; 2] {
    let text = NativeStreamItem {
        item_id: "msg_1".to_owned(),
        role: StreamItemRole::Assistant,
        state: StreamItemState::Complete,
        text: Some("The answer.".to_owned()),
        summary: None,
        call_id: None,
        arguments: None,
        refusal: None,
        native_type: None,
        name: None,
    };
    let call = NativeStreamItem {
        item_id: "fc_1".to_owned(),
        role: StreamItemRole::Tool,
        state,
        text: None,
        call_id: Some("call_1".to_owned()),
        arguments: Some("{}".to_owned()),
        native_type: Some(crate::FUNCTION_CALL_NATIVE_TYPE.to_owned()),
        name: Some("look_up_notes".to_owned()),
        ..text.clone()
    };
    [text, call]
}

#[test]
fn a_response_with_a_call_that_no_output_can_answer_does_not_advance_the_continuation() {
    let [text, call] = text_and_call(StreamItemState::Complete);
    let [_, cut_call] = text_and_call(StreamItemState::Incomplete);
    // A valid batch: each of its calls has a call identifier that an output can name.
    let batch = AgentDecisionOutcome::Decision {
        kind: AgentDecisionKind::ToolRequest {
            calls: vec![crate::RequestedToolCall::Refused(crate::RefusedToolCall {
                call_id: "call_1".to_owned(),
                name: "look_up_notes".to_owned(),
                tool: None,
                arguments_text: "{}".to_owned(),
                refusal: crate::CallValidationRefusal::Unexposed,
            })],
        },
        advances_continuation: false,
    };
    let answer = |advances_continuation| {
        FinishRuleOutcome::Settle(AgentDecisionOutcome::Decision {
            kind: AgentDecisionKind::Advisory {
                text: "The answer.".to_owned(),
            },
            advances_continuation,
        })
    };
    let no_decision = FinishRuleOutcome::Settle(AgentDecisionOutcome::NoDecision);
    let cases = [
        // The last RunStep: a later request gives each call of a valid batch an output that
        // says that StoryOS did not execute it.
        (
            FinishRuleLimit::Last,
            batch.clone(),
            vec![text.clone(), call.clone()],
            answer(true),
        ),
        (
            FinishRuleLimit::Last,
            batch,
            vec![call.clone()],
            FinishRuleOutcome::NoResult,
        ),
        // A batch with a structural fault has a call that no output can answer.
        (
            FinishRuleLimit::Last,
            AgentDecisionOutcome::NoDecision,
            vec![text.clone(), cut_call.clone()],
            answer(false),
        ),
        (
            FinishRuleLimit::Last,
            AgentDecisionOutcome::NoDecision,
            vec![cut_call.clone()],
            no_decision.clone(),
        ),
        (
            FinishRuleLimit::Last,
            AgentDecisionOutcome::NoDecision,
            vec![text.clone()],
            answer(true),
        ),
        // Before the last RunStep, a text with a cut call is not the prior response of the next
        // RunStep: the Run completes with the results that it made.
        (
            FinishRuleLimit::Open,
            AgentDecisionOutcome::NoDecision,
            vec![text.clone(), cut_call],
            no_decision,
        ),
        // A complete text with no call is the final answer (ADR 0111).
        (
            FinishRuleLimit::Open,
            AgentDecisionOutcome::NoDecision,
            vec![text],
            answer(true),
        ),
    ];
    for (limit, outcome, items, expected) in cases {
        assert_eq!(
            apply_finish_rule(limit, outcome, StreamItemState::Complete, &items),
            expected,
            "{limit:?} {items:?}"
        );
    }
}

/// One complete assistant item `item_id` with `text` and `refusal`.
fn message(item_id: &str, text: Option<&str>, refusal: Option<&str>) -> NativeStreamItem {
    NativeStreamItem {
        item_id: item_id.to_owned(),
        role: StreamItemRole::Assistant,
        state: StreamItemState::Complete,
        text: text.map(str::to_owned),
        summary: None,
        call_id: None,
        arguments: None,
        refusal: refusal.map(str::to_owned),
        native_type: None,
        name: None,
    }
}

/// ADR 0111: before its last RunStep, a complete response of a Run of the author or of a Subrun
/// with a text that is not blank and with no function call ends the Run, and that text is the
/// final answer: the text of the Run Preview of that response. A response with no text, with only
/// a blank text, with a refusal, or with a text that the store cannot hold opens the next RunStep
/// with the Host sentence. A background Run keeps its rule.
#[test]
fn a_complete_text_with_no_function_call_ends_a_run_of_the_author_and_a_subrun() {
    let rule = |kind: crate::AgentRunKind, items: &[NativeStreamItem]| {
        apply_finish_rule(
            kind.finish_rule_limit(/*decision_position*/ 0),
            AgentDecisionOutcome::NoDecision,
            StreamItemState::Complete,
            items,
        )
    };
    let answer = |text: &str| {
        FinishRuleOutcome::Settle(AgentDecisionOutcome::Decision {
            kind: AgentDecisionKind::Advisory {
                text: text.to_owned(),
            },
            advances_continuation: true,
        })
    };
    // Two texts with an empty text between them, as the route can stream them.
    let texts = [
        message("msg_1", Some("First part."), None),
        message("msg_2", Some(""), None),
        message("msg_3", Some("Second part."), None),
    ];
    // The answer is the text that the author saw as the started Work Note (ADR 0172).
    let preview = crate::RunPreview::of_attempt(
        &texts,
        crate::RunStepLimit::Open,
        &[],
        &[],
        crate::AttemptDecision::Absent,
    )
    .and_then(|preview| preview.work_notes?.pop());
    assert_eq!(preview.as_deref(), Some("First part.\n\nSecond part."));
    let no_answer: [Vec<NativeStreamItem>; 5] = [
        vec![],
        vec![message("msg_1", None, None)],
        vec![message("msg_1", Some(" \u{a0}\n"), None)],
        vec![message("msg_1", Some("I cannot."), Some("refused"))],
        vec![message("msg_1", Some("Keep\0it."), None)],
    ];
    for kind in [crate::AgentRunKind::Author, crate::AgentRunKind::Subrun] {
        assert_eq!(
            rule(kind, &texts),
            answer(preview.as_deref().unwrap()),
            "{kind:?}"
        );
        for items in &no_answer {
            assert_eq!(
                rule(kind, items),
                FinishRuleOutcome::NextRunStep,
                "{kind:?} {items:?}"
            );
        }
    }
    for kind in [
        crate::AgentRunKind::MemoryCapture,
        crate::AgentRunKind::MemoryConsolidation,
        crate::AgentRunKind::IntentPass,
    ] {
        assert_eq!(
            rule(kind, &texts),
            FinishRuleOutcome::NextRunStep,
            "{kind:?}"
        );
    }
}
