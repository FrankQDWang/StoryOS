use std::future::Future;

use storyos_core::ModelAdapter;

use crate::{ProjectReadError, ProjectScope};

/// One fenced Worker claim of a queued AgentRun.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ClaimedAgentRun {
    pub project_scope: ProjectScope,
    pub run_id: String,
    pub fence_token: i64,
}

/// Settlement of one claimed AgentRun.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CompleteAgentRun {
    Settled,
    AlreadySettled,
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

/// The claim and the state of the Project commands at the start of the turn.
pub struct AgentRunClaim {
    pub run: Option<ClaimedAgentRun>,
    pub command_waiting: bool,
}

/// Claims one queued or lease-expired AgentRun for the Worker.
pub trait AgentRunWorkStore: Sync {
    /// Checks for a waiting Project command between two steps of a one-shot index claim.
    fn command_waiting(&self) -> impl Future<Output = Result<bool, ProjectReadError>> + Send;

    /// Claims only an AgentRun whose Model Registration binds one of `adapters`.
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
