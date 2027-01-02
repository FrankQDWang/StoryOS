//! Why a Run ended with no final answer, from its stored records. A Run of the author and a Subrun
//! use the same rule. A cause that no record proves gives no reason.

use serde::Deserialize;

use crate::{AgentRunKind, AgentRunStatus, BudgetBounds, RunStepLimit};

/// The proved cause of a Run with no final answer. The cancellation of the author is no such cause.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum StopReason {
    /// The last request did not leave StoryOS: no connection to the model service. A repeated request
    /// has another cause, because the first request left.
    NotSent,
    /// A request left StoryOS, and no complete answer came, also after the recovery. A broken
    /// connection and a server error give the same record.
    NoCompleteAnswer,
    /// The model service refused the last request.
    DestinationRefused,
    /// The last response used all its output tokens and is cut.
    OutputLimit,
    /// The response of the last RunStep has no text.
    StepLimit,
    /// The `finish` call of a Subrun has a blank answer. A Run of the author ends at such a call only
    /// with a result for the author.
    NoText,
    /// The request was too long.
    TooLong,
}

/// The stored facts of the end of one Run. The store gives them as one JSON value.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq)]
pub struct StopFacts {
    /// The `kind` and the `capability` of the settlement of the Run.
    pub settlement: Option<String>,
    pub capability: Option<String>,
    pub decision_position: u64,
    /// The bounds of the pinned use binding.
    pub budget_bounds: Option<String>,
    /// The `finish` call that counted has a blank answer. Only the reads of a Subrun give this fact.
    #[serde(default)]
    pub blank_finish: bool,
    /// The newest Model Attempt of the active RunStep.
    pub attempt: Option<StopAttempt>,
}

/// The facts of a Model Attempt. An Attempt with an Agent Decision has only `decided`.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq)]
pub struct StopAttempt {
    pub decided: bool,
    /// The Attempt repeats a request whose outcome stayed unknown.
    pub repeated: bool,
    pub not_submitted: bool,
    pub rejected: bool,
    /// The reported output tokens, reasoning tokens included.
    pub output_tokens: Option<u64>,
    /// The response is complete, and the next Run can continue it.
    pub bound: bool,
}

/// The proved cause of a Run of `kind` that ended in `status` with no final answer. The Decision of a
/// refused Run of the author can name its suggestion and not the refusal, so the rule gives the
/// cause of the refusal also for such a Run.
pub fn stop_reason(
    kind: AgentRunKind,
    status: AgentRunStatus,
    facts: &StopFacts,
) -> Option<StopReason> {
    let settlement = facts.settlement.as_deref();
    match status {
        AgentRunStatus::Waiting => {
            (settlement == Some("outcome_unknown")).then_some(StopReason::NoCompleteAnswer)
        }
        // The author can also pause a Run, and then the Run has no such settlement.
        AgentRunStatus::Paused => {
            (settlement == Some("unknown_create_successor")).then_some(StopReason::NoCompleteAnswer)
        }
        AgentRunStatus::Refused => match facts.capability.as_deref() {
            Some("conversation_too_long") => Some(StopReason::TooLong),
            Some("destination_refused") => Some(StopReason::DestinationRefused),
            _ => None,
        },
        AgentRunStatus::Completed if facts.blank_finish => Some(StopReason::NoText),
        AgentRunStatus::Completed => attempt_reason(kind, facts, facts.attempt.as_ref()?),
        AgentRunStatus::Queued | AgentRunStatus::Claimed | AgentRunStatus::Cancelled => None,
    }
}

/// The cause of a completed Run from its last Model Attempt, which made no Agent Decision.
fn attempt_reason(
    kind: AgentRunKind,
    facts: &StopFacts,
    attempt: &StopAttempt,
) -> Option<StopReason> {
    let max_output_tokens = (facts.budget_bounds.as_deref())
        .and_then(BudgetBounds::parse)
        .and_then(BudgetBounds::request_bounds)
        .map(|bounds| u64::from(bounds.max_output_tokens));
    if attempt.decided {
        None
    } else if attempt.not_submitted {
        Some(match attempt.repeated {
            true => StopReason::NoCompleteAnswer,
            false => StopReason::NotSent,
        })
    } else if attempt.rejected {
        Some(StopReason::DestinationRefused)
    } else if (attempt.output_tokens.zip(max_output_tokens)).is_some_and(|(used, max)| used >= max)
    {
        Some(StopReason::OutputLimit)
    } else if attempt.bound && kind.run_step_limit(facts.decision_position) == RunStepLimit::Last {
        Some(StopReason::StepLimit)
    } else {
        None
    }
}

#[cfg(test)]
#[path = "stop_reason_tests.rs"]
mod tests;
