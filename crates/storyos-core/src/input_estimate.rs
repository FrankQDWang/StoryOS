//! The counted tokens of the input that a decision request sends (ADR 0056): the counted text of
//! each item of the one input value of the request (`request_input`).

use crate::assemble_context::{SelectedProjection, count_context_item_tokens};
use crate::{
    CurrentPassageAssemblyRecord, PriorInput, PriorResponseCalls, REPLACED_INPUT_LABEL,
    RequestInput, RequestInputFacts, RequestInputItem, ToolOutputOrigin, ToolResultSource,
    request_input,
};

/// The name and the arguments of one function call, as the request sends them.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CallText {
    pub name: String,
    /// The arguments text that the request sends.
    pub arguments: String,
}

/// The facts of one decision request whose input an estimate counts.
#[derive(Clone, Copy, Debug)]
pub struct InputEstimateFacts<'a> {
    /// The Context Assembly of the request.
    pub record: &'a CurrentPassageAssemblyRecord,
    /// The text of each declared target that the request sends.
    pub declared_target_texts: &'a [String],
    /// Whether the request names a prior response reference.
    pub names_prior_response: bool,
    /// The earlier turns that the prior response has.
    pub held_turns: crate::HeldTurns<'a>,
    /// The Decision of the prior response. A function output of one of its calls has the origin
    /// `PriorResponse`, and each other function output has the origin `EarlierStep`.
    pub prior_decision_id: Option<&'a str>,
    pub prior_input: PriorInput,
    pub prior_response: PriorResponseCalls,
    /// The output of each call of the response with the `finish` call of an earlier Run. The Run
    /// of the request has no ToolCall for those calls (ADR 0111).
    pub earlier_run_outputs: &'a [String],
    /// The output of each call of the prior response that the Host did not execute.
    pub unexecuted_call_outputs: &'a [String],
    /// The call of each function output of `record`, in item order. Only a full input sends a
    /// call.
    pub calls: &'a [CallText],
}

impl<'a> InputEstimateFacts<'a> {
    /// The facts of a request with `record` that names no prior response: it sends its full
    /// input with the call of each function output from `calls`.
    pub fn full_input(
        record: &'a CurrentPassageAssemblyRecord,
        declared_target_texts: &'a [String],
        calls: &'a [CallText],
    ) -> Self {
        Self {
            record,
            declared_target_texts,
            names_prior_response: false,
            held_turns: crate::HeldTurns::None,
            prior_decision_id: None,
            prior_input: PriorInput::Current,
            prior_response: PriorResponseCalls::Other,
            earlier_run_outputs: &[],
            unexecuted_call_outputs: &[],
            calls,
        }
    }
}

/// The parts of a Context Assembly record that the items of the input value count.
struct RecordParts<'r> {
    /// The Context items of the current input, as the request has them: each selected item other
    /// than a function output, an earlier turn, and an earlier author message.
    current: Vec<&'r SelectedProjection>,
    /// The earlier author messages. The current input sends them with the author instruction.
    earlier_messages: Vec<&'r SelectedProjection>,
    /// The messages of the earlier turns that the prior response does not have.
    earlier_turns: Vec<&'r SelectedProjection>,
    outputs: Vec<(&'r ToolResultSource, &'r SelectedProjection)>,
}

impl<'r> RecordParts<'r> {
    fn of(record: &'r CurrentPassageAssemblyRecord, held_turns: crate::HeldTurns<'_>) -> Self {
        let missing = message_ids(record, held_turns);
        let (mut earlier_turns, others): (Vec<_>, Vec<_>) = (record.selected.iter())
            .filter(|item| !crate::is_function_output(record, item))
            .partition(|item| crate::is_earlier_turn(record, item));
        let (earlier_messages, current) =
            (others.into_iter()).partition(|item| crate::is_earlier_author_message(record, item));
        earlier_turns.retain(|item| missing.contains(item.source_version.as_str()));
        Self {
            current,
            earlier_messages,
            earlier_turns,
            outputs: crate::function_outputs(record),
        }
    }
}

/// The estimate of the input of one decision request (ADR 0056).
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InputEstimate {
    /// The input value of the request.
    pub input: RequestInput,
    /// The counted tokens of the text that the request sends: the counted text of each item of
    /// `input`.
    pub tokens: u64,
}

/// The estimate of the input of the request of `facts`.
pub fn estimate_input(facts: &InputEstimateFacts<'_>) -> InputEstimate {
    let parts = RecordParts::of(facts.record, facts.held_turns);
    let input = value(facts, &parts);
    let tokens = sent_tokens(facts, &parts, &input);
    InputEstimate { input, tokens }
}

fn value(facts: &InputEstimateFacts<'_>, parts: &RecordParts<'_>) -> RequestInput {
    let record_origins = parts.outputs.iter().map(|(source, _)| {
        match facts.prior_decision_id == Some(source.decision_id.as_str()) {
            true => ToolOutputOrigin::PriorResponse,
            false => ToolOutputOrigin::EarlierStep,
        }
    });
    let earlier_run_origins = facts
        .earlier_run_outputs
        .iter()
        .map(|_| ToolOutputOrigin::PriorResponse);
    request_input(&RequestInputFacts {
        names_prior_response: facts.names_prior_response,
        prior_input: facts.prior_input,
        prior_response: facts.prior_response,
        output_origins: record_origins.chain(earlier_run_origins).collect(),
        unexecuted_calls: facts.unexecuted_call_outputs.len(),
        context_full_input_only: (parts.current.iter())
            .map(|item| crate::is_conversation_skill(facts.record, item))
            .collect(),
        earlier_turns: earlier_turns_selected(facts, parts),
        changed_chapters: !crate::changed_chapters_of(facts.record, facts.held_turns).is_empty(),
        probe: false,
    })
}

/// The identity of each message of the earlier turns that the prior response does not have.
fn message_ids<'r>(
    record: &'r CurrentPassageAssemblyRecord,
    held_turns: crate::HeldTurns<'_>,
) -> std::collections::HashSet<&'r str> {
    (crate::earlier_turns::missing_sources(record, held_turns).iter())
        .map(|source| source.message_id.as_str())
        .collect()
}

/// Whether the request sends earlier turns: each message is a selected item, as
/// `earlier_turns_of` gives them.
fn earlier_turns_selected(facts: &InputEstimateFacts<'_>, parts: &RecordParts<'_>) -> bool {
    let missing = message_ids(facts.record, facts.held_turns);
    !missing.is_empty() && missing.len() == parts.earlier_turns.len()
}

/// The counted tokens of the text of `input` that the request of `facts` sends: the counted text
/// of each item.
fn sent_tokens(
    facts: &InputEstimateFacts<'_>,
    parts: &RecordParts<'_>,
    input: &RequestInput,
) -> u64 {
    let output_tokens = |position: usize| match parts.outputs.get(position) {
        Some((_, item)) => item.token_count,
        None => facts
            .earlier_run_outputs
            .get(position - parts.outputs.len())
            .map_or(0, |output| count_context_item_tokens(output)),
    };
    (input.items.iter())
        .map(|item| match *item {
            RequestInputItem::CurrentInput { replaces_earlier } => {
                let label = match replaces_earlier {
                    true => count_context_item_tokens(REPLACED_INPUT_LABEL),
                    false => 0,
                };
                label + current_tokens(facts, parts, input)
            }
            RequestInputItem::HostSentence(sentence) => count_context_item_tokens(sentence),
            RequestInputItem::FunctionCall(position) => {
                facts.calls.get(position).map_or(0, |call| {
                    count_context_item_tokens(&call.name)
                        + count_context_item_tokens(&call.arguments)
                })
            }
            RequestInputItem::CallOutput(position) => output_tokens(position),
            RequestInputItem::UnexecutedCallOutput(position) => facts
                .unexecuted_call_outputs
                .get(position)
                .map_or(0, |output| count_context_item_tokens(output)),
            RequestInputItem::ChangedChapters => {
                let numbers = crate::changed_chapters_of(facts.record, facts.held_turns);
                count_context_item_tokens(&crate::changed_chapters_sentence(numbers))
            }
        })
        .sum()
}

/// The counted tokens of the current input: each Context item and the earlier turns that `input`
/// holds, each earlier author message, each selection reference text, and each declared target
/// text.
fn current_tokens(
    facts: &InputEstimateFacts<'_>,
    parts: &RecordParts<'_>,
    input: &RequestInput,
) -> u64 {
    let held = (input.context_items.iter())
        .map(|&position| parts.current[position].token_count)
        .chain(parts.earlier_messages.iter().map(|item| item.token_count));
    let earlier_turns = (parts.earlier_turns.iter())
        .filter(|_| input.earlier_turns)
        .map(|item| item.token_count);
    let references = (facts
        .record
        .operation_requirement
        .selection_references
        .iter())
    .flatten()
    .filter_map(|admitted| admitted.selected_text.as_deref());
    let texts = references
        .chain(facts.declared_target_texts.iter().map(String::as_str))
        .map(count_context_item_tokens);
    held.chain(earlier_turns).chain(texts).sum()
}

#[cfg(test)]
#[path = "input_estimate_tests.rs"]
mod tests;
