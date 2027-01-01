//! The input items that one model request sends, from the facts of the request (ADR 0085,
//! ADR 0089, ADR 0091, ADR 0102, ADR 0111). A Model Provider Adapter changes each item
//! into its wire form, and it decides nothing about which item goes.

use crate::{PriorInput, PriorResponseCalls};

/// The first paragraph of a current input that an incremental continuation sends again, so that
/// the model reads the current input in place of the input of its earlier steps (ADR 0085).
pub const REPLACED_INPUT_LABEL: &str = "\
The input of this author request changed after your last step. This input replaces the earlier \
input of this author request: read the working text, the references, and the target blocks only \
from this input. A suggestion that you made for this request has the mark (open suggestion) in the \
target blocks. When the text under \"Author request\" is the same as in the earlier input, the \
author sent no new message and made no new selection.";

/// Where the native function call of one Tool output is. The response that the prior binding of
/// the request names decides it, not a RunStep position.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ToolOutputOrigin {
    /// The response that the prior response reference names: an incremental request sends only
    /// the output.
    PriorResponse,
    /// An earlier RunStep of the Run: only a full input sends it again, with its call.
    EarlierStep,
}

/// The facts of one request that decide its input items.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RequestInputFacts {
    /// Whether the request names a prior response reference.
    pub names_prior_response: bool,
    pub prior_input: PriorInput,
    pub prior_response: PriorResponseCalls,
    /// The origin of each Tool output of the request, in item order.
    pub output_origins: Vec<ToolOutputOrigin>,
    /// The count of the calls of the prior response that the Host did not execute.
    pub unexecuted_calls: usize,
    /// The `full_input_only` mark of each Context item of the request, in item order.
    pub context_full_input_only: Vec<bool>,
    /// Whether the request has earlier turns that its prior response does not have.
    pub earlier_turns: bool,
    /// Whether the text of a Chapter that the model read, in the Run or in an earlier Run that the
    /// request continues, changed (`changed_chapters_of`).
    pub changed_chapters: bool,
    /// Whether the request is a Tool qualification probe, which sends its own body.
    pub probe: bool,
}

/// One input item of a request. A position names a Tool output or an unexecuted call of the
/// request, in item order.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RequestInputItem {
    /// The current input. `replaces_earlier` says that it replaces the input that the prior
    /// response read.
    CurrentInput {
        replaces_earlier: bool,
    },
    HostSentence(&'static str),
    /// The function call of the Tool output at this position.
    FunctionCall(usize),
    /// The Tool output at this position.
    CallOutput(usize),
    /// The output `RunStepPlace::unexecuted_call_output` of the unexecuted call at this position.
    UnexecutedCallOutput(usize),
    /// The sentence `changed_chapters_sentence`.
    ChangedChapters,
}

/// The ordered input items of one request, and the parts that its current input holds.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RequestInput {
    pub items: Vec<RequestInputItem>,
    /// The positions of the Context items that the current input holds, in item order.
    pub context_items: Vec<usize>,
    /// Whether the current input holds the earlier turns of the request.
    pub earlier_turns: bool,
}

impl RequestInput {
    /// The `replaces_earlier` mark of the current input, or `None` when the request does not send
    /// the current input.
    pub fn current_input(&self) -> Option<bool> {
        self.items.iter().find_map(|item| match item {
            RequestInputItem::CurrentInput { replaces_earlier } => Some(*replaces_earlier),
            RequestInputItem::HostSentence(_)
            | RequestInputItem::FunctionCall(_)
            | RequestInputItem::CallOutput(_)
            | RequestInputItem::UnexecutedCallOutput(_)
            | RequestInputItem::ChangedChapters => None,
        })
    }

    /// The Host sentence that the request sends, or `None`.
    pub fn host_sentence(&self) -> Option<&'static str> {
        self.items.iter().find_map(|item| match item {
            RequestInputItem::HostSentence(sentence) => Some(*sentence),
            RequestInputItem::CurrentInput { .. }
            | RequestInputItem::FunctionCall(_)
            | RequestInputItem::CallOutput(_)
            | RequestInputItem::UnexecutedCallOutput(_)
            | RequestInputItem::ChangedChapters => None,
        })
    }
}

/// The input items that a request with `facts` sends, in order:
///
/// 1. After a response of the Run with no function call, the Host sentence takes the place of the
///    outputs. The current input goes before it only when it replaces the earlier input.
/// 2. With no Tool output: the current input, then the output of each unexecuted call.
/// 3. With a prior response and Tool outputs: the current input only when it replaces the earlier
///    input or when the prior response is the response with the `finish` call of an earlier Run,
///    then each output of a call of the prior response, then the output of each unexecuted call.
/// 4. A full input: the current input, then each call, then each output.
///
/// The sentence of the changed Chapters is the last item, and it changes no other item (ADR 0173).
/// The current input holds each Context item and the earlier turns that the prior response does
/// not have. A prior response holds the `full_input_only` items, and a probe sends no earlier turns.
pub fn request_input(facts: &RequestInputFacts) -> RequestInput {
    let continues = facts.names_prior_response;
    let replaces_earlier = continues && facts.prior_input == PriorInput::Replaced;
    let current = RequestInputItem::CurrentInput { replaces_earlier };
    let unexecuted = (0..facts.unexecuted_calls).map(RequestInputItem::UnexecutedCallOutput);
    let outputs = || 0..facts.output_origins.len();
    let host_sentence = facts.prior_response.host_sentence().filter(|_| continues);
    let mut items: Vec<RequestInputItem> = match host_sentence {
        Some(sentence) => (replaces_earlier.then_some(current).into_iter())
            .chain([RequestInputItem::HostSentence(sentence)])
            .collect(),
        None if facts.output_origins.is_empty() => {
            std::iter::once(current).chain(unexecuted).collect()
        }
        None if continues => {
            let new_input =
                replaces_earlier || facts.prior_response == PriorResponseCalls::EarlierRun;
            let prior_outputs = outputs()
                .filter(|&index| facts.output_origins[index] == ToolOutputOrigin::PriorResponse)
                .map(RequestInputItem::CallOutput);
            (new_input.then_some(current).into_iter())
                .chain(prior_outputs)
                .chain(unexecuted)
                .collect()
        }
        None => std::iter::once(current)
            .chain(outputs().map(RequestInputItem::FunctionCall))
            .chain(outputs().map(RequestInputItem::CallOutput))
            .collect(),
    };
    items.extend((facts.changed_chapters).then_some(RequestInputItem::ChangedChapters));
    let context_items = (facts.context_full_input_only.iter().enumerate())
        .filter(|(_, full_input_only)| !continues || !**full_input_only)
        .map(|(index, _)| index)
        .collect();
    RequestInput {
        items,
        context_items,
        earlier_turns: facts.earlier_turns && !facts.probe,
    }
}

#[cfg(test)]
#[path = "request_input_tests.rs"]
mod tests;
