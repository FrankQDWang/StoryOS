//! An Agent Trace distinguishes the state of a Run from the result of its task.

use crate::start_subrun::{SubrunResultKind, subrun_result_kind};
use crate::{
    AgentRunKind, AgentRunStatus, CaptureOutcome, ConsolidationOutcome, EffectOutcome,
    IntentPassOutcome, ToolAttemptSettlement, ToolCallState, ToolOperation,
};

impl AgentRunKind {
    /// Only an author Run can resume after it pauses or waits for a decision.
    pub fn trace_finished(self, state: AgentRunStatus) -> bool {
        match self {
            Self::Author => state.terminal(),
            Self::Subrun => !crate::subrun_works(state),
            Self::MemoryCapture | Self::MemoryConsolidation | Self::IntentPass => {
                !matches!(state, AgentRunStatus::Queued | AgentRunStatus::Claimed)
            }
        }
    }
}

/// The private sources on a page. Each read must still establish the current access to its source.
#[derive(Clone, Copy, Eq, PartialEq)]
pub enum AgentTraceAccess {
    Author,
    SubrunText,
    None,
}

impl AgentTraceAccess {
    /// A Subrun can give only an entry of text from its dedicated read (ADR 0103).
    pub fn steps(kind: AgentRunKind) -> Self {
        match kind {
            AgentRunKind::Author => Self::Author,
            AgentRunKind::Subrun => Self::SubrunText,
            AgentRunKind::MemoryCapture
            | AgentRunKind::MemoryConsolidation
            | AgentRunKind::IntentPass => Self::None,
        }
    }

    /// The Subrun read gives a description of a call without the private arguments or result.
    pub fn calls(kind: AgentRunKind) -> Self {
        match Self::steps(kind) {
            Self::Author => Self::Author,
            Self::SubrunText | Self::None => Self::None,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Author => "author",
            Self::SubrunText => "subrun_text",
            Self::None => "none",
        }
    }
}

/// The recorded outcome of one ToolCall. A late observation cannot settle the call a second time.
pub struct AgentTraceTool {
    pub operation: Option<ToolOperation>,
    pub state: ToolCallState,
    pub settlement: Option<ToolAttemptSettlement>,
    pub late: Option<ToolAttemptSettlement>,
    pub external_read: Option<EffectOutcome>,
    pub outbound_disclosure: Option<EffectOutcome>,
    pub result_bytes: Option<i32>,
    pub refusal_without_result: bool,
    pub late_result: bool,
    pub proposal: bool,
    pub revised: bool,
    pub artifact: bool,
    pub subrun: bool,
}

impl AgentTraceTool {
    /// Only return names from the pinned Registration. A refused name can be private input.
    pub fn registered_operation(
        registration: &str,
        revision: &str,
        spec: &str,
        name: &str,
    ) -> Option<ToolOperation> {
        let operation = if registration == crate::HOST_TOOL_REGISTRATION.id {
            crate::host_tool(revision, spec)?.operation
        } else {
            crate::tool_registration(revision)
                .filter(|tool| tool.id == registration)?
                .tools
                .iter()
                .find(|entry| entry.spec.revision == spec)?
                .spec
                .operation
        };
        (operation.function_name() == name).then_some(operation)
    }

    /// A Step Snapshot pins the earlier Host Registration. Show only a supported ToolSpec.
    pub fn recorded_host_operation(spec: &str, name: &str) -> Option<ToolOperation> {
        let tool = crate::tool_spec(spec).filter(|tool| tool.envelope.is_none())?;
        (tool.operation.function_name() == name).then_some(tool.operation)
    }

    /// A read with a result. A late observation does not give another read to the Run.
    pub fn confirmed_read(&self) -> Option<ToolOperation> {
        if self.state != ToolCallState::Settled || self.result_bytes.is_none() {
            return None;
        }
        match self.operation? {
            ToolOperation::ReadToolResult
            | ToolOperation::ReadSkillResource
            | ToolOperation::ReadChapter
            | ToolOperation::SearchManuscript
            | ToolOperation::HybridSearchManuscript
            | ToolOperation::ReadMemoryEntry
            | ToolOperation::SearchMemory => self.operation,
            ToolOperation::WebSearch | ToolOperation::WebFetch => self.effect().and(self.operation),
            ToolOperation::Finish
            | ToolOperation::LoadSkill
            | ToolOperation::ProposeEdit
            | ToolOperation::ProposeReplacement
            | ToolOperation::SubmitResearch
            | ToolOperation::WriteMemory
            | ToolOperation::UpdatePlan
            | ToolOperation::StartSubrun
            | ToolOperation::RecordMemoryObservations
            | ToolOperation::ApplyMemoryOperations
            | ToolOperation::RecordCharacterIntent => None,
        }
    }

    /// The class of a Destination Attempt (ADR 0086). Host Tools have no such Attempt.
    pub fn destination_class(&self) -> Option<crate::ToolCallClass> {
        if self.settlement.is_none()
            && !(matches!(
                self.operation,
                Some(ToolOperation::WebSearch | ToolOperation::WebFetch)
            ) && matches!(
                self.state,
                ToolCallState::Refused | ToolCallState::AwaitingApproval
            ))
        {
            return None;
        }
        crate::tool_call_class(self.state, self.settlement, self.late)
    }

    pub fn result(&self) -> &'static str {
        match self.state {
            ToolCallState::Pending | ToolCallState::Dispatched => "pending",
            ToolCallState::Refused
                if self.result_bytes.is_none() && self.refusal_without_result =>
            {
                "unavailable"
            }
            ToolCallState::Settled | ToolCallState::Refused => match self.result_bytes {
                None => "missing",
                Some(0) => "empty",
                Some(_) => "stored",
            },
            ToolCallState::Unknown | ToolCallState::Failed | ToolCallState::AwaitingApproval => {
                "unavailable"
            }
        }
    }

    /// The Host writes a Memory version before it settles write_memory in the same transaction.
    /// A late read is evidence of the original request. It gives no new result or effect.
    pub fn effect(&self) -> Option<&'static str> {
        if self.operation == Some(ToolOperation::StartSubrun) && self.subrun {
            return Some("subrun");
        }
        if self.state != ToolCallState::Settled {
            return None;
        }
        match self.operation? {
            ToolOperation::ProposeEdit if self.revised => Some("proposal_revision"),
            ToolOperation::ProposeEdit => self.proposal.then_some("proposal"),
            ToolOperation::ProposeReplacement => Some("replacement_suggestion"),
            ToolOperation::SubmitResearch => self.artifact.then_some("research_artifact"),
            ToolOperation::WriteMemory => Some("memory_write"),
            ToolOperation::UpdatePlan => Some("plan_update"),
            ToolOperation::WebSearch | ToolOperation::WebFetch => (self.settlement
                == Some(ToolAttemptSettlement::TerminalResult)
                && self.external_read == Some(EffectOutcome::Confirmed)
                && self.outbound_disclosure == Some(EffectOutcome::Confirmed))
            .then_some("external_read"),
            ToolOperation::Finish
            | ToolOperation::ReadToolResult
            | ToolOperation::LoadSkill
            | ToolOperation::ReadSkillResource
            | ToolOperation::ReadChapter
            | ToolOperation::SearchManuscript
            | ToolOperation::HybridSearchManuscript
            | ToolOperation::ReadMemoryEntry
            | ToolOperation::SearchMemory
            | ToolOperation::RecordMemoryObservations
            | ToolOperation::ApplyMemoryOperations
            | ToolOperation::RecordCharacterIntent
            | ToolOperation::StartSubrun => None,
        }
    }
}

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
    /// StoryOS accepted a replacement suggestion, which has a card and no Proposal (ADR 0170).
    pub has_replacement: bool,
    pub has_research_artifact: bool,
    pub has_memory_write: bool,
    /// A settled call lacks its result or the link to its effect.
    pub missing_result: bool,
    pub has_background_record: bool,
    pub background_outcome: Option<&'a str>,
}

/// The task result that the Host can establish. Recording an output says nothing about its quality.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AgentTraceAssessment {
    Pending,
    Recorded,
    NoChange,
    NoResult,
    Failed,
    Cancelled,
    Unknown,
}

impl AgentTraceAssessment {
    pub fn label(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Recorded => "recorded",
            Self::NoChange => "no_change",
            Self::NoResult => "no_result",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
            Self::Unknown => "unknown",
        }
    }
}

/// The outcome and the available kinds of authored work, without any content.
pub struct AgentTraceTask {
    pub assessment: AgentTraceAssessment,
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
            if self.has_replacement {
                result_kinds.push("replacement");
            }
            if self.has_research_artifact {
                result_kinds.push("research_artifact");
            }
            if self.has_memory_write {
                result_kinds.push("memory_write");
            }
        }
        use AgentTraceAssessment as Assessment;
        let pending = ("pending", "pending", Assessment::Pending);
        let missing = ("unknown", "missing", Assessment::Unknown);
        let available = |outcome, assessment| (outcome, "available", assessment);
        let (outcome, evidence, assessment) = match self.kind {
            AgentRunKind::Author => match self.state {
                AgentRunStatus::Queued
                | AgentRunStatus::Claimed
                | AgentRunStatus::Paused
                | AgentRunStatus::Waiting => pending,
                AgentRunStatus::Cancelled => available("cancelled", Assessment::Cancelled),
                AgentRunStatus::Refused => available("refused", Assessment::Failed),
                AgentRunStatus::Completed => match self.answer_bytes {
                    Some(0) if !result_kinds.is_empty() => {
                        available("empty_answer", Assessment::Recorded)
                    }
                    Some(0) => available("empty_answer", Assessment::NoResult),
                    Some(_) => available("answer_recorded", Assessment::Recorded),
                    None if !result_kinds.is_empty() => {
                        available("result_recorded", Assessment::Recorded)
                    }
                    None if self.known_empty_end() => available("no_result", Assessment::NoResult),
                    None => missing,
                },
            },
            AgentRunKind::Subrun => {
                match subrun_result_kind(self.state, self.answer_bytes, self.request_too_long) {
                    SubrunResultKind::Working => pending,
                    SubrunResultKind::Answer => available("answer_recorded", Assessment::Recorded),
                    SubrunResultKind::TooLong => {
                        available("conversation_too_long", Assessment::Failed)
                    }
                    SubrunResultKind::NoResult if self.state == AgentRunStatus::Cancelled => {
                        available("no_result", Assessment::Cancelled)
                    }
                    SubrunResultKind::NoResult => available("no_result", Assessment::NoResult),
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
            assessment,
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
    /// These writes have a capture or pass as their cause. They identify no individual ToolCall.
    pub fn background_effect(&self, kind: AgentRunKind) -> Option<&'static str> {
        match kind {
            AgentRunKind::MemoryCapture => (self.outcome
                == CaptureOutcome::ObservationsRecorded.label())
            .then_some("memory_observations"),
            AgentRunKind::MemoryConsolidation => {
                (self.outcome == ConsolidationOutcome::Applied.label()).then_some("memory_write")
            }
            AgentRunKind::IntentPass => {
                (self.outcome == IntentPassOutcome::Recorded.label()).then_some("character_intent")
            }
            AgentRunKind::Author | AgentRunKind::Subrun => None,
        }
    }

    /// The summary and the search use the same allowed outcomes and the same evidence of a gap.
    pub fn background(
        kind: AgentRunKind,
        state: AgentRunStatus,
        has_record: bool,
        stored: Option<&str>,
    ) -> Self {
        let missing = ("unknown", "missing", AgentTraceAssessment::Unknown);
        let (outcome, evidence, assessment) = if !has_record {
            missing
        } else if let Some(label) = stored {
            background_label(kind, label)
                .map(|(value, assessment)| (value, "available", assessment))
                .unwrap_or(missing)
        } else if kind.trace_finished(state) {
            missing
        } else {
            ("pending", "pending", AgentTraceAssessment::Pending)
        };
        Self {
            assessment,
            outcome,
            evidence,
            result_kinds: Vec::new(),
        }
    }
}

fn background_label(
    kind: AgentRunKind,
    stored: &str,
) -> Option<(&'static str, AgentTraceAssessment)> {
    use AgentTraceAssessment as Assessment;
    let labels: &[(&'static str, AgentTraceAssessment)] = match kind {
        AgentRunKind::MemoryCapture => &[
            (
                CaptureOutcome::ObservationsRecorded.label(),
                Assessment::Recorded,
            ),
            (CaptureOutcome::NoObservation.label(), Assessment::NoChange),
            (CaptureOutcome::StepLimit.label(), Assessment::Failed),
            (CaptureOutcome::Failed.label(), Assessment::Failed),
        ],
        AgentRunKind::MemoryConsolidation => &[
            (ConsolidationOutcome::Applied.label(), Assessment::Recorded),
            (
                ConsolidationOutcome::NoOperation.label(),
                Assessment::NoChange,
            ),
            (ConsolidationOutcome::Stale.label(), Assessment::NoChange),
            ("failed", Assessment::Failed),
        ],
        AgentRunKind::IntentPass => &[
            (IntentPassOutcome::Recorded.label(), Assessment::Recorded),
            (IntentPassOutcome::NotKept.label(), Assessment::NoChange),
            ("failed", Assessment::Failed),
        ],
        AgentRunKind::Author | AgentRunKind::Subrun => return None,
    };
    labels.iter().copied().find(|(label, _)| *label == stored)
}

#[cfg(test)]
#[path = "agent_trace_tests.rs"]
mod tests;
