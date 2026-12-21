//! The records for one local explanation. All pages in the explanation see the same snapshot.

use storyos_application::{CreateAgentRunError, ProjectScope};

use super::{
    AgentTraceCalls, AgentTraceCandidate, AgentTraceSelection, AgentTraceSteps, AgentTraceSummary,
    agent_trace, agent_trace_calls, agent_trace_steps, end_agent_run_read,
};
use crate::PostgresProjectReader;
use crate::statement_cache::Client;

pub struct AgentTraceView {
    pub run_id: String,
    pub summary: AgentTraceSummary,
    pub steps: AgentTraceSteps,
    pub calls: AgentTraceCalls,
}

impl AgentTraceView {
    /// The last capture step can settle with a Decision or continue a text response.
    /// A missing or ambiguous binding gives no Attempt reference.
    pub fn capture_limit_attempt_id(&self) -> Option<&str> {
        use storyos_core::{AgentRunKind, AgentRunStatus, CaptureOutcome, RunStepLimit};
        let kind = self.summary.kind;
        if kind != AgentRunKind::MemoryCapture
            || self.summary.state != AgentRunStatus::Completed
            || self.summary.task.outcome != CaptureOutcome::StepLimit.label()
            || self.steps.next.is_some()
        {
            return None;
        }
        let mut results = self.steps.attempts.iter().filter(|attempt| {
            attempt.active_result
                && attempt.position < kind.max_run_steps()
                && kind.run_step_limit(attempt.position) == RunStepLimit::Last
        });
        let result = results.next()?;
        results
            .next()
            .is_none()
            .then_some(result.attempt_id.as_str())
    }
}

pub struct AgentTraceEvidence {
    pub pair: Option<Vec<AgentTraceCandidate>>,
    pub views: Vec<AgentTraceView>,
}

impl PostgresProjectReader {
    /// One window per selected Run. A failed read of either Run gives no comparison.
    pub async fn agent_trace_evidence(
        &self,
        scope: &ProjectScope,
        left: &str,
        right: Option<&str>,
        after: Option<u64>,
    ) -> Result<Option<AgentTraceEvidence>, CreateAgentRunError> {
        let client = self.begin_agent_run_read(scope).await?;
        let result = evidence(&client, scope, left, right, after).await;
        end_agent_run_read(&client, result).await
    }
}

async fn evidence(
    client: &Client,
    scope: &ProjectScope,
    left: &str,
    right: Option<&str>,
    after: Option<u64>,
) -> Result<Option<AgentTraceEvidence>, CreateAgentRunError> {
    let pair = if let Some(right) = right {
        match agent_trace::candidates(client, scope, AgentTraceSelection::Pair { left, right })
            .await?
        {
            Some(pair) if pair.len() == 2 => Some(pair),
            _ => return Ok(None),
        }
    } else {
        None
    };
    let mut views = Vec::new();
    let cursor = after.map(|n| n.to_string());
    // The comparison needs no input references from Project Activity.
    let start = if pair.is_some() {
        Some("-1")
    } else {
        cursor.as_deref()
    };
    for run_id in std::iter::once(left).chain(right) {
        let Some(summary) = agent_trace::summary(client, scope, run_id).await? else {
            return Ok(None);
        };
        let Some(steps) = agent_trace_steps::steps(client, scope, run_id, start).await? else {
            return Ok(None);
        };
        let window = agent_trace_calls::Window::Steps {
            after,
            through: steps.next,
        };
        let Some(calls) = agent_trace_calls::calls(client, scope, run_id, window).await? else {
            return Ok(None);
        };
        views.push(AgentTraceView {
            run_id: run_id.to_owned(),
            summary,
            steps,
            calls,
        });
    }
    Ok(Some(AgentTraceEvidence { pair, views }))
}
