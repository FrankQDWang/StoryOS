//! Agent Trace records. An explanation uses the same facts as a comparison or a page of steps.

use serde_json::{Value, json};
use storyos_adapter_postgres::{
    AgentTraceCandidate, AgentTraceEvidence, AgentTraceSteps, AgentTraceSummary,
};

use super::{attempt, candidate, relation, tool_call};

pub(super) fn comparison(
    project_id: &str,
    left: &str,
    runs: &[AgentTraceCandidate],
) -> Option<Value> {
    let [a, b] = runs else { return None };
    let (a, b) = if a.run_id == left { (a, b) } else { (b, a) };
    Some(json!({
        "kind": "run_comparison", "project_id": project_id, "relation": relation(a, b),
        "candidates": [candidate(a), candidate(b)],
    }))
}

pub(super) fn steps(
    project_id: &str,
    run_id: &str,
    after: Option<u64>,
    page: AgentTraceSteps,
) -> Value {
    let mut inputs = Vec::new();
    if page.initial {
        inputs.push(json!({"kind": "initial", "position": null, "input_id": run_id}));
    }
    for (position, id) in page.steering {
        inputs.push(json!({"kind": "steering", "position": position.to_string(), "input_id": id}));
    }
    json!({
        "kind": "run_steps", "project_id": project_id, "run_id": run_id,
        "item_access": storyos_core::AgentTraceAccess::steps(page.kind).label(),
        "run_kind": page.kind.name(), "state": storyos_application::wire_agent_run_status(page.state),
        "after": after.map(|n| n.to_string()), "next": page.next.map(|n| n.to_string()),
        "truncated": page.next.is_some(), "inputs": inputs,
        "creation_activity": page.creation_activity,
        "attempts": page.attempts.iter().map(attempt).collect::<Vec<_>>(),
    })
}

pub(super) fn summary(project_id: &str, run_id: &str, run: AgentTraceSummary) -> Value {
    let mut record = json!({
        "kind": "run",
        "project_id": project_id,
        "run_id": run_id,
        "run_kind": run.kind.name(),
        "state": storyos_application::wire_agent_run_status(run.state),
        "task_outcome": run.task.outcome,
        "evidence": run.task.evidence,
        "parent_run_id": run.parent_run_id,
    });
    if !run.task.result_kinds.is_empty() {
        record["result_kinds"] = json!(run.task.result_kinds);
    }
    record
}

pub(super) fn evidence(
    project_id: &str,
    left: &str,
    after: Option<u64>,
    evidence: AgentTraceEvidence,
) -> Option<Value> {
    let mut record = evidence
        .pair
        .as_ref()
        .and_then(|pair| comparison(project_id, left, pair));
    let mut sources = Vec::new();
    for view in evidence.views {
        let mut source = summary(project_id, &view.run_id, view.summary);
        source["next_step"] = json!(view.steps.next.map(|position| position.to_string()));
        source["next_call"] = json!(view.calls.next);
        source["calls"] = Value::Array(
            view.calls
                .calls
                .iter()
                .map(|call| {
                    let mut item = tool_call(call);
                    item["same_read_as"] = json!(call.same_read_as);
                    item
                })
                .collect(),
        );
        if evidence.pair.is_some() {
            source["attempts"] = Value::Array(view.steps.attempts.iter().map(attempt).collect());
        } else {
            record = Some(steps(project_id, left, after, view.steps));
        }
        sources.push(source);
    }
    let mut record = record?;
    record["sources"] = Value::Array(sources);
    Some(record)
}
