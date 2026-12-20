//! An Agent Trace distinguishes the state of a Run from the result of its task.

use crate::start_subrun::{SubrunResultKind, subrun_result_kind};
use crate::{
    AgentRunKind, AgentRunStatus, CaptureOutcome, ConsolidationOutcome, IntentPassOutcome,
};

/// The evidence of a Run. A counted blank answer has zero bytes. A missing answer has no size.
pub struct AgentTraceFacts<'a> {
    pub kind: AgentRunKind,
    pub state: AgentRunStatus,
    pub answer_bytes: Option<usize>,
    pub request_too_long: bool,
    pub has_proposal: bool,
    pub has_research_artifact: bool,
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
                if !self.has_background_record {
                    missing
                } else if let Some(label) = self.background_outcome {
                    background_label(self.kind, label)
                        .map(available)
                        .unwrap_or(missing)
                } else {
                    match self.state {
                        AgentRunStatus::Queued | AgentRunStatus::Claimed => pending,
                        AgentRunStatus::Completed
                        | AgentRunStatus::Cancelled
                        | AgentRunStatus::Refused
                        | AgentRunStatus::Waiting
                        | AgentRunStatus::Paused => missing,
                    }
                }
            }
        };
        AgentTraceTask {
            outcome,
            evidence,
            result_kinds,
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
