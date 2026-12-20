//! An Agent Trace distinguishes the state of a Run from the result of its task.

use crate::start_subrun::{SubrunResultKind, subrun_result_kind};
use crate::{
    AgentRunKind, AgentRunStatus, CaptureOutcome, ConsolidationOutcome, IntentPassOutcome,
};

/// Three independent records of output. Only a confirmed response can prove an empty output.
pub struct AgentTraceOutput {
    pub items: Option<i32>,
    pub unconfirmed_items: Option<i32>,
    pub observed_items: Option<i32>,
    pub observed_after_cancellation: bool,
    pub complete_items: bool,
    pub incomplete: bool,
    pub confirmed: bool,
}

impl AgentTraceOutput {
    /// A committed Decision can precede the settlement of its dispatch.
    pub fn state(&self) -> &'static str {
        match self.items {
            None => "missing",
            Some(_) if self.incomplete => "partial",
            Some(0) if self.observed_after_cancellation && self.observed_items.is_some() => {
                "observed_after_cancellation"
            }
            Some(0) if self.unconfirmed_items.is_some_and(|count| count > 0) => "unconfirmed",
            Some(0) if self.confirmed => "empty",
            Some(0) => "unknown",
            Some(_) if !self.complete_items => "unknown",
            Some(_) if self.confirmed => "stored",
            Some(_) => "unconfirmed",
        }
    }
}

/// The evidence of a Run. A counted blank answer has zero bytes. A missing answer has no size.
pub struct AgentTraceFacts<'a> {
    pub kind: AgentRunKind,
    pub state: AgentRunStatus,
    pub answer_bytes: Option<usize>,
    /// The active step of a settled response with a continuation and no Decision.
    pub bound_step_without_decision: Option<u64>,
    pub request_too_long: bool,
    pub has_proposal: bool,
    pub has_research_artifact: bool,
    pub has_memory_write: bool,
    /// A settled call lacks its result or the link to its effect.
    pub missing_result: bool,
    pub has_background_record: bool,
    pub background_outcome: Option<&'a str>,
}

/// The outcome and the available kinds of authored work, without any content.
pub struct AgentTraceTask {
    pub outcome: &'static str,
    pub evidence: &'static str,
    pub result_kinds: Vec<&'static str>,
}

impl AgentTraceFacts<'_> {
    fn known_empty_end(&self) -> bool {
        !self.missing_result
            && self.bound_step_without_decision.is_some_and(|position| {
                position < self.kind.max_run_steps()
                    && self.kind.finish_rule_limit(position) == crate::FinishRuleLimit::Last
            })
    }

    /// Reports only supported outcomes. An absent record cannot prove that work is pending.
    pub fn task(self) -> AgentTraceTask {
        let mut result_kinds = Vec::new();
        if self.kind == AgentRunKind::Author {
            if self.has_proposal {
                result_kinds.push("proposal");
            }
            if self.has_research_artifact {
                result_kinds.push("research_artifact");
            }
            if self.has_memory_write {
                result_kinds.push("memory_write");
            }
        }
        let pending = ("pending", "pending");
        let missing = ("unknown", "missing");
        let available = |outcome| (outcome, "available");
        let (outcome, evidence) = match self.kind {
            AgentRunKind::Author => match self.state {
                AgentRunStatus::Queued
                | AgentRunStatus::Claimed
                | AgentRunStatus::Paused
                | AgentRunStatus::Waiting => pending,
                AgentRunStatus::Cancelled => available("cancelled"),
                AgentRunStatus::Refused => available("refused"),
                AgentRunStatus::Completed => match self.answer_bytes {
                    Some(0) => available("empty_answer"),
                    Some(_) => available("answer_recorded"),
                    None if !result_kinds.is_empty() => available("result_recorded"),
                    None if self.known_empty_end() => available("no_result"),
                    None => missing,
                },
            },
            AgentRunKind::Subrun => {
                match subrun_result_kind(self.state, self.answer_bytes, self.request_too_long) {
                    SubrunResultKind::Working => pending,
                    SubrunResultKind::Answer => available("answer_recorded"),
                    SubrunResultKind::TooLong => available("conversation_too_long"),
                    SubrunResultKind::NoResult => available("no_result"),
                }
            }
            AgentRunKind::MemoryCapture
            | AgentRunKind::MemoryConsolidation
            | AgentRunKind::IntentPass => {
                return AgentTraceTask::background(
                    self.kind,
                    self.state,
                    self.has_background_record,
                    self.background_outcome,
                );
            }
        };
        AgentTraceTask {
            outcome,
            evidence: if self.missing_result {
                "missing"
            } else {
                evidence
            },
            result_kinds,
        }
    }
}

impl AgentTraceTask {
    /// The summary and the search use the same allowed outcomes and the same evidence of a gap.
    pub fn background(
        kind: AgentRunKind,
        state: AgentRunStatus,
        has_record: bool,
        stored: Option<&str>,
    ) -> Self {
        let missing = ("unknown", "missing");
        let (outcome, evidence) = if !has_record {
            missing
        } else if let Some(label) = stored {
            background_label(kind, label)
                .map(|value| (value, "available"))
                .unwrap_or(missing)
        } else {
            match state {
                AgentRunStatus::Queued | AgentRunStatus::Claimed => ("pending", "pending"),
                AgentRunStatus::Completed
                | AgentRunStatus::Cancelled
                | AgentRunStatus::Refused
                | AgentRunStatus::Waiting
                | AgentRunStatus::Paused => missing,
            }
        };
        Self {
            outcome,
            evidence,
            result_kinds: Vec::new(),
        }
    }
}

fn background_label(kind: AgentRunKind, stored: &str) -> Option<&'static str> {
    let labels: &[&'static str] = match kind {
        AgentRunKind::MemoryCapture => &[
            CaptureOutcome::ObservationsRecorded.label(),
            CaptureOutcome::NoObservation.label(),
            CaptureOutcome::StepLimit.label(),
            CaptureOutcome::Failed.label(),
        ],
        AgentRunKind::MemoryConsolidation => &[
            ConsolidationOutcome::Applied.label(),
            ConsolidationOutcome::NoOperation.label(),
            ConsolidationOutcome::Stale.label(),
            "failed",
        ],
        AgentRunKind::IntentPass => &[
            IntentPassOutcome::Recorded.label(),
            IntentPassOutcome::NotKept.label(),
            "failed",
        ],
        AgentRunKind::Author | AgentRunKind::Subrun => return None,
    };
    labels.iter().copied().find(|label| *label == stored)
}

#[cfg(test)]
#[path = "agent_trace_tests.rs"]
mod tests;
