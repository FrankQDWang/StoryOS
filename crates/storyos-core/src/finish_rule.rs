//! The finish rule (ADR 0091, ADR 0111): a Run of the author or a Subrun ends at the response with
//! a `finish` call that counted. The final answer of a Run of the author is the text of that
//! response (ADR 0174), and of a Subrun the argument `answer` of the call. It also ends at a
//! complete response with a text that is not blank and with no function call, and that text is the
//! final answer. Each request before the last RunStep has `tool_choice: "required"`, which the
//! route does not enforce. The RunStep limit ends a Run at its last RunStep, whose request has
//! `tool_choice: "none"`.

use crate::{
    AgentDecisionKind, AgentDecisionOutcome, NativeStreamItem, StreamItemRole, StreamItemState,
    ToolCallState, ToolOperation, requests_function,
};

/// The `tool_choice` of one decision request.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ToolChoice {
    /// A request before the last RunStep. The route does not enforce it, so a response can have
    /// a text and no function call (ADR 0111).
    Required,
    /// The request of the last RunStep and a compaction summary request. The route does not
    /// enforce it.
    None,
}

impl ToolChoice {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Required => "required",
            Self::None => "none",
        }
    }
}

/// The two facts of the Host sentence after a response of a Run of the author with no function
/// call and no final answer. They say nothing about what the author sees (ADR 0111).
macro_rules! no_answer_facts {
    () => {
        "Your last response had no function call and no answer"
    };
}

/// The one input of a request of a Run of the author after a response of its Run with no function
/// call and no final answer, after the current input when that input replaced the earlier input
/// (ADR 0111). A Subrun and a background Run name no prior response, so they get no Host
/// sentence: each of their requests sends the full input again.
pub const NO_FUNCTION_CALL_INPUT: &str = concat!(
    no_answer_facts!(),
    ": call a Tool, or write the complete final answer as text and call finish in the same response."
);

/// The Host sentence of the last RunStep: only the two facts, because the instructions of that
/// request give the one action that is left (ADR 0111).
pub const NO_FUNCTION_CALL_FACTS: &str = concat!(no_answer_facts!(), ".");

/// The output of a call other than `finish` in the response with the `finish` call that ended
/// an earlier Run, in the first request of the next Run that names that response (ADR 0111).
pub const EARLIER_RUN_CALL_OUTPUT: &str = "StoryOS executed this call for an earlier author \
request. Its result is not repeated here.";

/// The output of the call of `function_name` in the response with the `finish` call that ended
/// an earlier Run. The `finish` call gets its own empty result.
pub fn earlier_run_call_output(function_name: &str) -> &'static str {
    match function_name == ToolOperation::Finish.function_name() {
        true => "",
        false => EARLIER_RUN_CALL_OUTPUT,
    }
}

/// The most RunSteps of one Run (ADR 0103).
pub const MAX_RUN_STEPS: u64 = 24;

/// The count of the last RunSteps of a Run whose decision request has a sentence near the limit
/// (ADR 0103).
const NOTICE_RUN_STEPS: u64 = 4;

/// The place of the RunStep of one request against the limit of RunSteps of its Run (ADR 0103).
/// `AgentRunKind::run_step_place` gives it.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RunStepPlace {
    pub max_run_steps: u64,
    pub decision_position: u64,
    /// The one operation that the Host executes in the last RunStep: the output Tool of a
    /// background Run. `None` when the Host executes no call of the last RunStep.
    pub last_step_operation: Option<ToolOperation>,
    /// Whether the Run ends at a `finish` call or at a text: a Run of the author and a Subrun
    /// (ADR 0111). `AgentRunKind::ends_at_finish` gives it.
    pub ends_at_finish: bool,
}

/// What the sentence near the limit of one decision request says (ADR 0103).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum StepLimitNotice {
    /// A RunStep before the last: the count of the RunSteps after it.
    StepsLeft(u64),
    LastStep,
}

impl RunStepPlace {
    /// The rule that the finish rule applies to a response at this place. A background Run
    /// requires its output call also in its last RunStep, so the rule reads each of its RunSteps
    /// as a background RunStep (ADR 0111).
    pub fn finish_rule_limit(self) -> FinishRuleLimit {
        match (
            self.ends_at_finish,
            RunStepLimit::within(self.max_run_steps, self.decision_position),
        ) {
            (false, _) => FinishRuleLimit::Background,
            (true, RunStepLimit::Open) => FinishRuleLimit::Open,
            (true, RunStepLimit::Last) => FinishRuleLimit::Last,
        }
    }

    /// The sentence near the limit of the decision request at this place. Only the last 4
    /// RunSteps of a Run with more than 2 RunSteps have one.
    pub fn notice(self) -> Option<StepLimitNotice> {
        if self.max_run_steps <= 2 {
            return None;
        }
        if RunStepLimit::within(self.max_run_steps, self.decision_position) == RunStepLimit::Last {
            return Some(StepLimitNotice::LastStep);
        }
        let left = self.max_run_steps - 1 - self.decision_position;
        (left < NOTICE_RUN_STEPS).then_some(StepLimitNotice::StepsLeft(left))
    }

    /// The output of each function call of a response of the last RunStep. The request that
    /// names that response sends it, because each function call needs an output.
    pub fn unexecuted_call_output(self) -> String {
        format!(
            "StoryOS did not execute this call, because the Run reached its limit of {} \
             RunSteps. No result is available, and this is not an empty result.",
            self.max_run_steps
        )
    }
}

/// The rule that `apply_finish_rule` applies to a response, from the kind of its Run and the place
/// of its RunStep. `RunStepPlace::finish_rule_limit` gives it.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum FinishRuleLimit {
    /// A RunStep before the last of a Run that ends at its `finish` call.
    Open,
    /// The last RunStep of a Run that ends at its `finish` call.
    Last,
    /// A RunStep of a background Run. Such a Run requires its output call also in its last
    /// RunStep, and a response with no call opens the next RunStep (ADR 0111).
    Background,
}

/// The place of the active RunStep against `MAX_RUN_STEPS`.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RunStepLimit {
    Open,
    /// The request has `tool_choice: "none"`, the text of its response is the final answer, and
    /// the Host executes no function call of that response.
    Last,
}

impl RunStepLimit {
    /// The limit of the RunStep at `decision_position`, from 0. A steering input opens no new
    /// count, so each RunStep at or after the limit is the last.
    pub fn at(decision_position: u64) -> Self {
        Self::within(MAX_RUN_STEPS, decision_position)
    }

    /// The limit of the RunStep at `decision_position` of a Run with at most `max_run_steps`
    /// RunSteps. `AgentRunKind::run_step_limit` gives the limit of a Run of each kind.
    pub fn within(max_run_steps: u64, decision_position: u64) -> Self {
        if decision_position.saturating_add(1) >= max_run_steps {
            Self::Last
        } else {
            Self::Open
        }
    }

    /// Whether the Host executes the function calls of a response of this RunStep. It executes
    /// none in the last RunStep, also when a recovery path settles the response.
    pub fn executes_calls(self) -> bool {
        self == Self::Open
    }

    /// The `tool_choice` of the decision request of a RunStep with this limit. A request before
    /// the last RunStep requires a call, also after a `finish` call that did not count (ADR 0111).
    pub fn tool_choice(self) -> ToolChoice {
        match self {
            Self::Open => ToolChoice::Required,
            Self::Last => ToolChoice::None,
        }
    }
}

/// Whether a final answer is blank: each of its characters is white space by the Unicode
/// property `White_Space`. A blank answer gives no result (ADR 0111). The SQL readers of
/// the final answer use the same set of characters.
pub fn is_blank_answer(text: &str) -> bool {
    text.chars().all(char::is_whitespace)
}

/// One resolved ToolCall of a RunStep.
#[derive(Clone, Copy, Debug)]
pub struct StepCall {
    /// `None` for a refused call whose name the Run does not expose.
    pub operation: Option<ToolOperation>,
    pub state: ToolCallState,
}

/// The text of the messages of a response: each text of its message items that is not empty, in
/// item order, with a blank line between two texts. The Run Preview shows this text, so a final
/// answer from it is the text that the author saw while it grew (ADR 0111).
pub(crate) fn message_text(items: &[NativeStreamItem]) -> String {
    (items.iter())
        .filter(|item| item.role == StreamItemRole::Assistant)
        .filter_map(|item| item.text.as_deref())
        .filter(|text| !text.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n")
}

/// Whether the resolved calls of one response end the Run: a `finish` call counts when it settled
/// and no other call of that response was refused (ADR 0091, ADR 0111).
pub fn finish_counts(calls: &[StepCall]) -> bool {
    let finished = calls.iter().any(|call| {
        call.operation == Some(ToolOperation::Finish) && call.state == ToolCallState::Settled
    });
    finished
        && !calls
            .iter()
            .any(|call| call.state == ToolCallState::Refused)
}

/// What one terminal response does to its Run under the finish rule.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum FinishRuleOutcome {
    /// The response settles with this outcome: the Agent Decision of a function request, a
    /// response with function calls that makes no Agent Decision, or the final answer.
    Settle(AgentDecisionOutcome),
    /// A response with no function call and no final answer before the last RunStep, or a
    /// response of a background Run with no function call: it makes no Agent Decision, and the
    /// Host opens the next RunStep.
    NextRunStep,
    /// A complete response of the last RunStep with no text: the Run completes with no result,
    /// and the next Run of the Conversation continues from this response.
    NoResult,
}

/// Applies the finish rule to the outcome of one terminal response in `response_state` of a
/// RunStep with `limit`. A function request continues to its ToolCalls in each state before the
/// last RunStep. In the last RunStep, the text of a complete response is the final answer as an
/// Advisory, and a final answer with no text gives no result. Before the last RunStep, a complete
/// response of a Run of the author or of a Subrun with a text that is not blank and with no Tool
/// item settles in the same way, and ends the Run (ADR 0111). A response with a Tool item that no
/// function output can answer is never a prior response (ADR 0091).
pub fn apply_finish_rule(
    limit: FinishRuleLimit,
    outcome: AgentDecisionOutcome,
    response_state: StreamItemState,
    items: &[NativeStreamItem],
) -> FinishRuleOutcome {
    let function_request = matches!(
        outcome,
        AgentDecisionOutcome::Decision {
            kind: AgentDecisionKind::ToolRequest { .. },
            ..
        }
    ) || requests_function(items);
    let tool_item = items.iter().any(|item| item.role == StreamItemRole::Tool);
    match limit {
        // The Host executes no call of the last RunStep. A later request gives each call of a
        // valid batch the output `RunStepPlace::unexecuted_call_output`. A batch with a
        // structural fault has a call that no output can name, so its response does not advance
        // the continuation.
        FinishRuleLimit::Last => {
            let answer: Vec<_> = items
                .iter()
                .filter(|item| item.role != StreamItemRole::Tool)
                .cloned()
                .collect();
            let answerable = !tool_item
                || matches!(
                    outcome,
                    AgentDecisionOutcome::Decision {
                        kind: AgentDecisionKind::ToolRequest { .. },
                        ..
                    }
                );
            match closing_answer(response_state, &answer) {
                FinishRuleOutcome::Settle(AgentDecisionOutcome::Decision { kind, .. })
                    if !answerable =>
                {
                    FinishRuleOutcome::Settle(AgentDecisionOutcome::Decision {
                        kind,
                        advances_continuation: false,
                    })
                }
                FinishRuleOutcome::NoResult if !answerable => {
                    FinishRuleOutcome::Settle(AgentDecisionOutcome::NoDecision)
                }
                rule => rule,
            }
        }
        FinishRuleLimit::Open | FinishRuleLimit::Background if function_request => {
            FinishRuleOutcome::Settle(outcome)
        }
        // A Tool item that is not a complete function call is a structural fault.
        FinishRuleLimit::Open | FinishRuleLimit::Background if tool_item => {
            FinishRuleOutcome::Settle(outcome)
        }
        // A response that is cut before its first Tool item, or that has an incomplete item,
        // makes no Agent Decision, as such a response of the last RunStep, and opens no next
        // RunStep (ADR 0111).
        FinishRuleLimit::Open
            if response_state != StreamItemState::Complete
                || items
                    .iter()
                    .any(|item| item.state != StreamItemState::Complete) =>
        {
            FinishRuleOutcome::Settle(AgentDecisionOutcome::NoDecision)
        }
        // A text that is not blank is the final answer. A response with no text, a refusal, or a
        // text that the store cannot hold gets the Host sentence and the next RunStep (ADR 0111).
        FinishRuleLimit::Open => match closing_answer(response_state, items) {
            answer @ FinishRuleOutcome::Settle(AgentDecisionOutcome::Decision { .. }) => answer,
            _ => FinishRuleOutcome::NextRunStep,
        },
        FinishRuleLimit::Background => FinishRuleOutcome::NextRunStep,
    }
}

/// The final answer of a complete response with no Tool item: the text of its messages. A
/// response that is not complete, or that has an incomplete item, a refusal, or a Tool item,
/// makes no Agent Decision.
fn closing_answer(
    response_state: StreamItemState,
    items: &[NativeStreamItem],
) -> FinishRuleOutcome {
    if response_state != StreamItemState::Complete
        || items.iter().any(|item| {
            item.state != StreamItemState::Complete
                || item.refusal.is_some()
                || item.role != StreamItemRole::Assistant
        })
    {
        return FinishRuleOutcome::Settle(AgentDecisionOutcome::NoDecision);
    }
    let text = message_text(items);
    // PostgreSQL refuses U+0000 in `text` and `jsonb`.
    if is_blank_answer(&text) || text.contains('\0') {
        return FinishRuleOutcome::NoResult;
    }
    FinishRuleOutcome::Settle(AgentDecisionOutcome::Decision {
        kind: AgentDecisionKind::Advisory { text },
        advances_continuation: true,
    })
}

#[cfg(test)]
#[path = "finish_rule_tests.rs"]
mod tests;
