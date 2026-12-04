//! The finish rule of ADR 0091 section 4: a Run ends only after a `finish` call that counted. Each request before such a call has `tool_choice: "required"`, and
//! the closing request after it has `tool_choice: "none"`. The RunStep limit of section 5 ends a
//! Run at its last RunStep.

use crate::{
    AgentDecisionKind, AgentDecisionOutcome, NativeStreamItem, StreamItemRole, StreamItemState,
    ToolCallState, ToolOperation, requests_function,
};

/// TRIAL-2067: the form of the probe of #2067 from the process variable `STORYOS_TRIAL_FINISH_FORM`
/// (`a`: text beside the `finish` call, `b`: an `answer` argument). `None` is the behaviour of `main`.
pub fn trial_finish_form() -> Option<char> {
    match std::env::var("STORYOS_TRIAL_FINISH_FORM").as_deref() {
        Ok("a") => Some('a'),
        Ok("b") => Some('b'),
        _ => None,
    }
}

/// The `tool_choice` of one decision request.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ToolChoice {
    /// A request before a `finish` call that counted: the response holds a function call.
    Required,
    /// The closing request after a `finish` call that counted, the request of the last RunStep,
    /// and a compaction summary request. The route does not enforce it.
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

/// The two facts of the Host sentence after a response of the Run with no function call.
macro_rules! no_function_call_facts {
    () => {
        "Your last response had no function call, and the author does not see its text"
    };
}

/// The one input of a request after a response of its Run with no function call, after the
/// current input when that input replaced the earlier input (ADR 0110 section 5).
pub const NO_FUNCTION_CALL_INPUT: &str = concat!(
    no_function_call_facts!(),
    ": call a Tool, or call finish and then write the final answer."
);

/// The Host sentence of the last RunStep: only the two facts, because the instructions of that
/// request give the one action that is left (ADR 0110 section 5).
pub const NO_FUNCTION_CALL_FACTS: &str = concat!(no_function_call_facts!(), ".");

/// The most RunSteps of one Run (ADR 0091 section 5).
pub const MAX_RUN_STEPS: u64 = 24;

/// The count of the last RunSteps of a Run whose decision request has a sentence near the limit
/// (ADR 0103 section 5).
const NOTICE_RUN_STEPS: u64 = 4;

/// The place of the RunStep of one request against the limit of RunSteps of its Run (ADR 0103
/// section 5). `AgentRunKind::run_step_place` gives it.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RunStepPlace {
    pub max_run_steps: u64,
    pub decision_position: u64,
    /// The one operation that the Host executes in the last RunStep: the output Tool of a
    /// background Run. `None` when the Host executes no call of the last RunStep.
    pub last_step_operation: Option<ToolOperation>,
}

/// What the sentence near the limit of one decision request says (ADR 0103 section 5).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum StepLimitNotice {
    /// A RunStep before the last: the count of the RunSteps after it.
    StepsLeft(u64),
    LastStep,
}

impl RunStepPlace {
    /// The sentence near the limit of the decision request with `tool_choice` at this place. Only
    /// the last 4 RunSteps of a Run with more than 2 RunSteps have one. A closing request before
    /// the last RunStep has none.
    pub fn notice(self, tool_choice: ToolChoice) -> Option<StepLimitNotice> {
        if self.max_run_steps <= 2 {
            return None;
        }
        if RunStepLimit::within(self.max_run_steps, self.decision_position) == RunStepLimit::Last {
            return Some(StepLimitNotice::LastStep);
        }
        let left = self.max_run_steps - 1 - self.decision_position;
        (left < NOTICE_RUN_STEPS && tool_choice == ToolChoice::Required)
            .then_some(StepLimitNotice::StepsLeft(left))
    }

    /// The output of each function call of a response of the last RunStep. The request that
    /// names that response sends it, because each function call needs an output (ADR 0091
    /// section 5).
    pub fn unexecuted_call_output(self) -> String {
        format!(
            "StoryOS did not execute this call, because the Run reached its limit of {} \
             RunSteps. No result is available, and this is not an empty result.",
            self.max_run_steps
        )
    }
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
}

/// One ToolCall of the RunStep before the active RunStep.
#[derive(Clone, Copy, Debug)]
pub struct PriorStepCall {
    /// `None` for a refused call whose name the Run does not expose.
    pub operation: Option<ToolOperation>,
    pub state: ToolCallState,
}

/// The `tool_choice` of the request of the active RunStep. The last RunStep sends `none`. A `finish` call of the prior RunStep counts when
/// it settled and no other call of that response was refused: then the request is the closing
/// request.
pub fn step_tool_choice(limit: RunStepLimit, prior_step: &[PriorStepCall]) -> ToolChoice {
    if limit == RunStepLimit::Last {
        return ToolChoice::None;
    }
    let finished = prior_step.iter().any(|call| {
        call.operation == Some(ToolOperation::Finish) && call.state == ToolCallState::Settled
    });
    let refused = prior_step
        .iter()
        .any(|call| call.state == ToolCallState::Refused);
    if finished && !refused {
        ToolChoice::None
    } else {
        ToolChoice::Required
    }
}

/// What one terminal response does to its Run under the finish rule.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum FinishRuleOutcome {
    /// The response settles with this outcome: the Agent Decision of a function request, a
    /// response with function calls that makes no Agent Decision, or the final answer.
    Settle(AgentDecisionOutcome),
    /// A response with no function call before a `finish` call that counted: it makes no Agent
    /// Decision, and the Host opens the next RunStep with the same `tool_choice`.
    NextRunStep,
    /// A complete closing response with no text: the Run completes with no result, and the
    /// next Run of the Conversation continues from this response.
    NoResult,
}

/// Applies the finish rule to the outcome of one terminal response in `response_state` of a
/// request with `tool_choice`. A function request continues to its ToolCalls in each state
/// before the last RunStep. In the closing RunStep, the text of a complete response is the final
/// answer as an Advisory, and a final answer with no text gives no result. A response with a Tool
/// item that no function output can answer is never a prior response (ADR 0091 section 5).
pub fn apply_finish_rule(
    tool_choice: ToolChoice,
    limit: RunStepLimit,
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
    match (tool_choice, limit) {
        // The Host executes no call of the last RunStep. A later request gives each call of a
        // valid batch the output `RunStepPlace::unexecuted_call_output`. A batch with a structural fault has a
        // call that no output can name, so its response does not advance the continuation.
        (ToolChoice::None, RunStepLimit::Last) => {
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
        _ if function_request => FinishRuleOutcome::Settle(outcome),
        // A Tool item that is not a complete function call is a structural fault (ADR 0091).
        (ToolChoice::Required, _) if tool_item => FinishRuleOutcome::Settle(outcome),
        (ToolChoice::Required, _) => FinishRuleOutcome::NextRunStep,
        (ToolChoice::None, RunStepLimit::Open) => closing_answer(response_state, items),
    }
}

/// The final answer of a closing response with no function call: the text of its messages. A
/// response that is not complete, or that has an incomplete item, a refusal, or a Tool item,
/// makes no Agent Decision (ADR 0052).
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
    let text = items
        .iter()
        .filter_map(|item| item.text.as_deref())
        .collect::<Vec<_>>()
        .join("\n\n");
    // PostgreSQL refuses U+0000 in `text` and `jsonb`.
    if text.trim().is_empty() || text.contains('\0') {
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
