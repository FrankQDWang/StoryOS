use super::{CallText, InputEstimateFacts, estimate_input};
use crate::assemble_context::count_context_item_tokens as count;
use crate::shared_tests::passage_assembly;
use crate::{
    CurrentPassageAssemblyRecord, EARLIER_RUN_CALL_OUTPUT, NO_FUNCTION_CALL_INPUT, PriorInput,
    PriorResponseCalls, REPLACED_INPUT_LABEL, RequestInputItem as Item, ToolResultProjection,
};

const CURRENT: Item = Item::CurrentInput {
    replaces_earlier: false,
};
const REPLACED: Item = Item::CurrentInput {
    replaces_earlier: true,
};
const TARGETS: &[String] = &[];
const UNEXECUTED: &str = "StoryOS did not execute this call.";

/// The Context Assembly of a request with no Tool output.
fn current_record() -> CurrentPassageAssemblyRecord {
    crate::assemble_current_passage_context(&passage_assembly("Write the quarrel.", "Rain."))
}

/// The output text of each read, in item order: the read of an earlier RunStep, then the read of
/// the prior response.
const READS: [(&str, &str, &str); 2] = [
    ("read-0", "decision-0", "Rain fell."),
    ("read-1", "decision-1", "The quay."),
];

/// The Context Assembly of a request with the two outputs of `READS`.
fn record_with_reads() -> CurrentPassageAssemblyRecord {
    let mut record = current_record();
    let candidates: Vec<_> = (READS.iter())
        .map(|(id, decision_id, text)| crate::ToolResultCandidate {
            tool_call_id: id,
            call_id: id,
            owner_user_id: "owner-1",
            project_id: "project-1",
            run_id: "run-1",
            model_attempt_id: "attempt-1",
            decision_id,
            state: crate::ToolCallState::Settled,
            result_text: Some(text),
            sources: &[],
            output: crate::ToolResultOutput::of_spec(Some(crate::READ_CHAPTER_TOOL_SPEC.revision)),
            function_name: "read_chapter",
            arguments: "{}",
            form: crate::ToolResultForm::Exact,
            skill: None,
            resource_path: None,
        })
        .collect();
    crate::assemble_tool_result_continuation(&mut record, &candidates);
    record
}

/// The facts of a request with `record` that continues the prior response `decision-1`, which
/// read the current input.
fn continuation(record: &CurrentPassageAssemblyRecord) -> InputEstimateFacts<'_> {
    InputEstimateFacts {
        record,
        declared_target_texts: TARGETS,
        names_prior_response: true,
        held_turns: crate::HeldTurns::All,
        prior_decision_id: Some("decision-1"),
        prior_input: PriorInput::Current,
        prior_response: PriorResponseCalls::Other,
        earlier_run_outputs: &[],
        unexecuted_call_outputs: &[],
        calls: &[],
    }
}

/// Each case of the estimate gives the items of the input value, and the estimate is the sum of
/// the counted texts of those items (ADR 0056, decision of the author on #2156).
#[test]
fn the_estimate_of_each_case_is_the_sum_of_the_counted_texts_of_its_items() {
    let (current, with_reads) = (current_record(), record_with_reads());
    let current_tokens: u64 = current.selected.iter().map(|item| item.token_count).sum();
    let [read_0, read_1] =
        READS.map(|(id, _, text)| count(&ToolResultProjection::Ok(text).continuation_text(id)));
    let (label, sentence) = (count(REPLACED_INPUT_LABEL), count(NO_FUNCTION_CALL_INPUT));
    let unexecuted = [UNEXECUTED.to_owned(), UNEXECUTED.to_owned()];
    let earlier_run = [EARLIER_RUN_CALL_OUTPUT.to_owned(), String::new()];
    let calls = [
        CallText {
            name: "read_chapter".to_owned(),
            arguments: r#"{"number":1}"#.to_owned(),
        },
        CallText {
            name: "read_chapter".to_owned(),
            arguments: r#"{"number":2}"#.to_owned(),
        },
    ];
    let calls_tokens = (count("read_chapter") + count(r#"{"number":1}"#))
        + (count("read_chapter") + count(r#"{"number":2}"#));

    // The request that continues a response also names a Chapter that an earlier Run read.
    let mut with_changes = current_record();
    with_changes.operation_requirement.changed_chapters = vec![2];
    with_changes
        .operation_requirement
        .continued_changed_chapters = vec![2, 12];
    // At the start of a Run only the earlier Runs have a read.
    let mut at_start = with_changes.clone();
    at_start.operation_requirement.changed_chapters.clear();
    let changed = |addresses: &[i64]| count(&crate::changed_chapters_sentence(addresses));

    let cases = [
        (
            "host sentence with a read input",
            InputEstimateFacts {
                prior_response: PriorResponseCalls::NoFunctionCall,
                ..continuation(&with_reads)
            },
            (vec![Item::HostSentence(NO_FUNCTION_CALL_INPUT)], sentence),
        ),
        (
            "host sentence with a replaced input",
            InputEstimateFacts {
                prior_input: PriorInput::Replaced,
                prior_response: PriorResponseCalls::NoFunctionCall,
                ..continuation(&with_reads)
            },
            (
                vec![REPLACED, Item::HostSentence(NO_FUNCTION_CALL_INPUT)],
                label + current_tokens + sentence,
            ),
        ),
        (
            "no tool output with unexecuted calls",
            InputEstimateFacts {
                unexecuted_call_outputs: &unexecuted,
                ..continuation(&current)
            },
            (
                vec![
                    CURRENT,
                    Item::UnexecutedCallOutput(0),
                    Item::UnexecutedCallOutput(1),
                ],
                current_tokens + 2 * count(UNEXECUTED),
            ),
        ),
        (
            "no tool output and no unexecuted call",
            continuation(&current),
            (vec![CURRENT], current_tokens),
        ),
        (
            "prior response with outputs and a read input",
            continuation(&with_reads),
            (vec![Item::CallOutput(1)], read_1),
        ),
        (
            "prior response with outputs and a replaced input",
            InputEstimateFacts {
                prior_input: PriorInput::Replaced,
                ..continuation(&with_reads)
            },
            (
                vec![REPLACED, Item::CallOutput(1)],
                label + current_tokens + read_1,
            ),
        ),
        (
            "prior response with the finish call of an earlier Run",
            InputEstimateFacts {
                held_turns: crate::HeldTurns::All,
                prior_decision_id: None,
                prior_response: PriorResponseCalls::EarlierRun,
                earlier_run_outputs: &earlier_run,
                ..continuation(&current)
            },
            (
                vec![CURRENT, Item::CallOutput(0), Item::CallOutput(1)],
                current_tokens + count(EARLIER_RUN_CALL_OUTPUT),
            ),
        ),
        (
            "full input with two calls",
            InputEstimateFacts {
                names_prior_response: false,
                held_turns: crate::HeldTurns::None,
                prior_decision_id: None,
                calls: &calls,
                ..continuation(&with_reads)
            },
            (
                vec![
                    CURRENT,
                    Item::FunctionCall(0),
                    Item::FunctionCall(1),
                    Item::CallOutput(0),
                    Item::CallOutput(1),
                ],
                current_tokens + calls_tokens + read_0 + read_1,
            ),
        ),
        (
            "changed Chapters of a request that continues a response",
            continuation(&with_changes),
            (
                vec![CURRENT, Item::ChangedChapters],
                current_tokens + changed(&[2, 12]),
            ),
        ),
        (
            "changed Chapters of a full input",
            InputEstimateFacts {
                names_prior_response: false,
                held_turns: crate::HeldTurns::None,
                prior_decision_id: None,
                ..continuation(&with_changes)
            },
            (
                vec![CURRENT, Item::ChangedChapters],
                current_tokens + changed(&[2]),
            ),
        ),
        (
            "changed Chapters of the first request that continues a response",
            continuation(&at_start),
            (
                vec![CURRENT, Item::ChangedChapters],
                current_tokens + changed(&[2, 12]),
            ),
        ),
        (
            "no changed Chapter of the first request with a full input",
            InputEstimateFacts {
                names_prior_response: false,
                held_turns: crate::HeldTurns::None,
                prior_decision_id: None,
                ..continuation(&at_start)
            },
            (vec![CURRENT], current_tokens),
        ),
    ];

    let actual: Vec<_> = (cases.iter())
        .map(|(name, facts, _)| {
            let estimate = estimate_input(facts);
            (*name, (estimate.input.items, estimate.tokens))
        })
        .collect();
    let expected: Vec<_> = (cases.iter())
        .map(|(name, _, value)| (*name, value.clone()))
        .collect();
    assert_eq!(actual, expected);
}
