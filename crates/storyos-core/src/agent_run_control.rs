//! Pure Core classification for AgentRun control.

use std::convert::Infallible;

use super::TransitionOutcome;
use crate::RunStepLimit;
use crate::transition_outcome::reason_codes;

/// The durable status of one AgentRun.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AgentRunStatus {
    Queued,
    Claimed,
    Waiting,
    Paused,
    Completed,
    Refused,
    Cancelled,
}

impl AgentRunStatus {
    /// The Run has reached its final state. A pause or a wait can still end.
    pub fn terminal(self) -> bool {
        match self {
            Self::Completed | Self::Refused | Self::Cancelled => true,
            Self::Queued | Self::Claimed | Self::Waiting | Self::Paused => false,
        }
    }

    /// Parses one durable AgentRun status token.
    pub fn parse(status: &str) -> Option<Self> {
        Some(match status {
            "queued" => Self::Queued,
            "claimed" => Self::Claimed,
            "waiting" => Self::Waiting,
            "paused" => Self::Paused,
            "completed" => Self::Completed,
            "refused" => Self::Refused,
            "cancelled" => Self::Cancelled,
            _ => return None,
        })
    }
}

/// The place of a Run of the author among the Runs of its Conversation.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ConversationPlace {
    Newest,
    /// The Conversation has a newer Run, so this Run ended: nothing starts it again.
    BeforeNewerRun,
}

/// The `no_effect` reason of a pauseAgentRun.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PauseAgentRunNoEffect {
    AlreadyPaused,
}

/// The `conflicted` reason of a pauseAgentRun.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PauseAgentRunConflict {
    TerminalRun,
}

reason_codes!(PauseAgentRunNoEffect { AlreadyPaused => "already_paused" });
reason_codes!(PauseAgentRunConflict { TerminalRun => "terminal_run" });

/// The `no_effect` reason of a cancelAgentRun.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CancelAgentRunNoEffect {
    AlreadyCancelled,
}

/// The `conflicted` reason of a cancelAgentRun.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CancelAgentRunConflict {
    TerminalRun,
}

reason_codes!(CancelAgentRunNoEffect { AlreadyCancelled => "already_cancelled" });
reason_codes!(CancelAgentRunConflict { TerminalRun => "terminal_run" });

/// The `no_effect` reason of a steerAgentRun.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SteerAgentRunNoEffect {
    SteeringRetained,
}

/// The `conflicted` reason of a steerAgentRun.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SteerAgentRunConflict {
    TerminalRun,
}

reason_codes!(SteerAgentRunNoEffect { SteeringRetained => "steering_retained" });
reason_codes!(SteerAgentRunConflict { TerminalRun => "terminal_run" });

/// Classifies pause without treating it as cancellation. A paused Run holds its Conversation, so a
/// waiting Run beside a newer Run has the answer of a Run that ended.
pub fn classify_pause_agent_run(
    lifecycle: AgentRunStatus,
    place: ConversationPlace,
) -> TransitionOutcome<(), PauseAgentRunNoEffect, PauseAgentRunConflict, Infallible> {
    match (lifecycle, place) {
        (AgentRunStatus::Queued | AgentRunStatus::Claimed, _)
        | (AgentRunStatus::Waiting, ConversationPlace::Newest) => TransitionOutcome::Applied(()),
        (AgentRunStatus::Paused, _) => {
            TransitionOutcome::NoEffect(PauseAgentRunNoEffect::AlreadyPaused)
        }
        (AgentRunStatus::Waiting, ConversationPlace::BeforeNewerRun)
        | (AgentRunStatus::Completed | AgentRunStatus::Refused | AgentRunStatus::Cancelled, _) => {
            TransitionOutcome::Conflicted(PauseAgentRunConflict::TerminalRun)
        }
    }
}

/// Classifies cancel as the irreversible fence, including a paused Run.
pub fn classify_cancel_agent_run(
    lifecycle: AgentRunStatus,
) -> TransitionOutcome<(), CancelAgentRunNoEffect, CancelAgentRunConflict, Infallible> {
    match lifecycle {
        AgentRunStatus::Queued
        | AgentRunStatus::Claimed
        | AgentRunStatus::Waiting
        | AgentRunStatus::Paused => TransitionOutcome::Applied(()),
        AgentRunStatus::Cancelled => {
            TransitionOutcome::NoEffect(CancelAgentRunNoEffect::AlreadyCancelled)
        }
        AgentRunStatus::Completed | AgentRunStatus::Refused => {
            TransitionOutcome::Conflicted(CancelAgentRunConflict::TerminalRun)
        }
    }
}

/// The RunStep that would read a steering input.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SteeringReader {
    OrdinaryRunStep,
    /// Only the last RunStep of the limit, which can reply with text only, or no RunStep. The input
    /// becomes the message of the next Run.
    NoOrdinaryRunStep,
}

impl SteeringReader {
    /// The reader of an input at `input_position` of a Run at `place` of its Conversation.
    pub fn at(input_position: u64, place: ConversationPlace) -> Self {
        match (place, RunStepLimit::at(input_position)) {
            (ConversationPlace::BeforeNewerRun, _) | (_, RunStepLimit::Last) => {
                Self::NoOrdinaryRunStep
            }
            (ConversationPlace::Newest, _) => Self::OrdinaryRunStep,
        }
    }
}

/// Classifies steering. A Run that is not terminal retains an input that an ordinary RunStep can
/// read and changes no authority. Each other input has the answer of a Run that ended.
pub fn classify_steer_agent_run(
    lifecycle: AgentRunStatus,
    reader: SteeringReader,
) -> TransitionOutcome<Infallible, SteerAgentRunNoEffect, SteerAgentRunConflict, Infallible> {
    match (lifecycle.terminal(), reader) {
        (false, SteeringReader::OrdinaryRunStep) => {
            TransitionOutcome::NoEffect(SteerAgentRunNoEffect::SteeringRetained)
        }
        (true, _) | (false, SteeringReader::NoOrdinaryRunStep) => {
            TransitionOutcome::Conflicted(SteerAgentRunConflict::TerminalRun)
        }
    }
}

#[cfg(test)]
#[path = "agent_run_control_tests.rs"]
mod tests;
