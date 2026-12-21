use std::future::Future;

use storyos_core::{AgentRunKind, ModelAdapter};

use crate::{ProjectReadError, ProjectScope};

/// One fenced Worker claim of a queued AgentRun.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ClaimedAgentRun {
    pub project_scope: ProjectScope,
    pub run_id: String,
    pub fence_token: i64,
}

/// Result of one Worker claim. A deferred Run stays queued at the same RunStep.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CompleteAgentRun {
    Settled,
    AlreadySettled,
    DeferredForCommand,
    DeferredForAuthorRun,
}

/// Failure while completing one claimed AgentRun.
#[derive(Debug)]
pub enum CompleteAgentRunError {
    StaleFence,
    /// A serialization failure or a deadlock. The same transaction can run again.
    Contended(Box<dyn std::error::Error + Send + Sync>),
    Unavailable(Box<dyn std::error::Error + Send + Sync>),
}

impl std::fmt::Display for CompleteAgentRunError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::StaleFence => formatter.write_str("The AgentRun fence is stale"),
            Self::Contended(_) => formatter.write_str("AgentRun work met a concurrent transaction"),
            Self::Unavailable(_) => formatter.write_str("AgentRun work is unavailable"),
        }
    }
}

impl std::error::Error for CompleteAgentRunError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Contended(source) | Self::Unavailable(source) => Some(source.as_ref()),
            Self::StaleFence => None,
        }
    }
}

/// Whether the Worker can start a background Run, a new RunStep, a due schedule or an index step.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum BackgroundWork {
    #[default]
    Ready,
    DeferredForCommand,
}

impl BackgroundWork {
    /// Only an active Project command that waits for a database lock delays new work.
    pub fn for_command_lock_wait(waiting: bool) -> Self {
        if waiting {
            Self::DeferredForCommand
        } else {
            Self::Ready
        }
    }

    /// A command wait already delays any new request, including the first request after
    /// recovery. Otherwise check the queue only if an author Run could delay this step.
    pub fn checks_author_queue(self, decision_position: u64) -> bool {
        self == Self::Ready
            && self.defers_request(decision_position, /*author_run_queued*/ true)
    }

    /// Applies only before a request with no Attempt. Recovery of an Attempt and
    /// cancellation duties do not pass through this check.
    pub fn defers_request(self, decision_position: u64, author_run_queued: bool) -> bool {
        self == Self::DeferredForCommand
            || storyos_core::yields_to_author(decision_position, author_run_queued)
    }

    /// Restricts queued Runs to one kind, or permits all dispatched kinds. Lease recovery
    /// and cancellation duties stay eligible in both cases.
    pub fn queued_run_filter(self) -> Option<AgentRunKind> {
        match self {
            Self::Ready => None,
            Self::DeferredForCommand => Some(AgentRunKind::Author),
        }
    }
}

/// The Run claim and the work permitted at the time of the claim.
pub struct AgentRunClaim {
    pub run: Option<ClaimedAgentRun>,
    pub background: BackgroundWork,
}

/// Claims one queued or lease-expired AgentRun for the Worker.
pub trait AgentRunWorkStore: Sync {
    /// Reports the same permission as the Run claim between steps of a one-shot index claim.
    fn background_work(
        &self,
    ) -> impl Future<Output = Result<BackgroundWork, ProjectReadError>> + Send;

    /// Applies the queued Run filter in the claim and selects only a Run that matches `adapters`.
    fn claim_next_agent_run(
        &self,
        adapters: &[ModelAdapter],
    ) -> impl Future<Output = Result<AgentRunClaim, ProjectReadError>> + Send;
}

pub async fn claim_next_agent_run(
    store: &impl AgentRunWorkStore,
    adapters: &[ModelAdapter],
) -> Result<AgentRunClaim, ProjectReadError> {
    store.claim_next_agent_run(adapters).await
}
