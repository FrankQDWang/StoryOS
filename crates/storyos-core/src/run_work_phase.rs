//! The work phase of a claimed AgentRun, from the facts of its row and of its stored Model
//! Attempt record.

use crate::{AgentRunKind, AgentRunStatus};

/// The facts of the stored record of the active decision Model Attempt that select a work phase.
/// With no Attempt, each fact is absent.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct AttemptRecordFacts {
    /// The record has a retrieval subject of an unknown Create (ADR 0088).
    pub retrieval_subject: bool,
    /// The record has a marker of an automatic successor of an unknown Create.
    pub successor_subject: bool,
    /// The decision of the record is a Tool request.
    pub tool_request: bool,
    /// The decision of the record advances the continuation.
    pub advances_continuation: bool,
    /// The duties of a cancelled Run are refused for the record.
    pub cancellation_duties_refused: bool,
    /// The Create of the record was observed after the cancellation of its Run.
    pub observed_after_cancellation: bool,
}

/// The facts of one claimed AgentRun that select its work phase.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RunWorkFacts {
    pub status: AgentRunStatus,
    pub kind: AgentRunKind,
    /// The active Decision position.
    pub decision_position: u64,
    /// The RunStep position at which the claim already checked for work of the author.
    pub checked_step: Option<u64>,
    /// The active RunStep has a decision Model Attempt.
    pub attempt: bool,
    /// The active Context Assembly has a Destination Context Manifest.
    pub destination_context_manifest: bool,
    /// The Attempt has an Agent Decision.
    pub decision: bool,
    /// The Attempt has a continuation binding.
    pub continuation_binding: bool,
    pub record: AttemptRecordFacts,
}

/// The duties of a cancelled Run. The adapter does them in this order.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CancellationDuties {
    /// Reconcile the retrieval subject first.
    pub reconcile_retrieval: bool,
    /// Read the pending Abort.
    pub read_pending_abort: bool,
    /// The Create of the Attempt of the pending Abort can be observed one new time.
    pub observe_create: bool,
}

/// The work phase of a claimed AgentRun.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RunWorkPhase {
    Cancelled(CancellationDuties),
    /// The Run is settled or gave its claim back.
    Settled,
    /// A background Run can give way before a new request, also at position zero.
    BetweenSteps(u64),
    /// The active RunStep has no Attempt: the work before its request.
    BeforeRequest,
    /// The work of the decision Model Attempt of the active RunStep.
    Attempt(AttemptPhase),
}

/// The recovery subjects of the stored record of the decision Model Attempt.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RecoverySubjects {
    /// The record has a retrieval subject.
    pub retrieval: bool,
    /// The record has a successor marker.
    pub successor: bool,
}

/// The work phase of a claimed AgentRun whose active RunStep has a decision Model Attempt.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AttemptPhase {
    /// The Attempt has no Destination Context Manifest.
    DestinationContextManifestMissing,
    /// The recovery of an unknown Create with no Decision.
    Recovery(RecoverySubjects),
    /// Send the claimed Create again.
    ClaimedCreate,
    /// The Decision has ToolCalls for the Tool Gateway.
    ToolCalls,
    /// Bind the continuation of the Decision, then complete.
    BindContinuation,
    Complete,
}

/// The first condition that holds selects the work phase.
pub fn run_work_phase(facts: &RunWorkFacts) -> RunWorkPhase {
    match facts.status {
        AgentRunStatus::Cancelled => return RunWorkPhase::Cancelled(cancellation_duties(facts)),
        AgentRunStatus::Queued
        | AgentRunStatus::Completed
        | AgentRunStatus::Waiting
        | AgentRunStatus::Refused
        | AgentRunStatus::Paused => return RunWorkPhase::Settled,
        AgentRunStatus::Claimed => {}
    }
    if !facts.attempt
        && facts.kind.gives_way_to_author()
        && facts.checked_step != Some(facts.decision_position)
    {
        return RunWorkPhase::BetweenSteps(facts.decision_position);
    }
    if !facts.attempt {
        return RunWorkPhase::BeforeRequest;
    }
    RunWorkPhase::Attempt(attempt_phase(facts))
}

fn attempt_phase(facts: &RunWorkFacts) -> AttemptPhase {
    let record = &facts.record;
    if !facts.destination_context_manifest {
        return AttemptPhase::DestinationContextManifestMissing;
    }
    if !facts.decision && (record.retrieval_subject || record.successor_subject) {
        return AttemptPhase::Recovery(RecoverySubjects {
            retrieval: record.retrieval_subject,
            successor: record.successor_subject,
        });
    }
    if !facts.decision {
        return AttemptPhase::ClaimedCreate;
    }
    if record.tool_request {
        return AttemptPhase::ToolCalls;
    }
    if !facts.continuation_binding && record.advances_continuation {
        return AttemptPhase::BindContinuation;
    }
    AttemptPhase::Complete
}

fn cancellation_duties(facts: &RunWorkFacts) -> CancellationDuties {
    let record = &facts.record;
    let refused = record.cancellation_duties_refused;
    CancellationDuties {
        reconcile_retrieval: record.retrieval_subject && !refused,
        read_pending_abort: !refused,
        observe_create: !record.retrieval_subject
            && !record.observed_after_cancellation
            && facts.decision_position == 0,
    }
}

#[cfg(test)]
#[path = "run_work_phase_tests.rs"]
mod tests;
