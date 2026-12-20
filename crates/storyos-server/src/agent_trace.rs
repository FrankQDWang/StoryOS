//! The optional, local reader of Agent Trace. It has no route on the Web listener.

use std::os::unix::fs::DirBuilderExt;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::http::{HeaderMap, header};
use serde::Deserialize;
use serde_json::{Value, json};
use storyos_adapter_postgres::{AgentTraceCandidate, AgentTraceSelection};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{UnixListener, UnixStream};
use tokio::sync::{Mutex, Semaphore};

use crate::create_agent_run::admit_agent_run_read;
use crate::{ServerConfig, ServerState, WebAssetSet, canonical_uuid, project_reader};

#[path = "agent_trace_follow.rs"]
mod follow;

const LOCAL_TIMEOUT: Duration = Duration::from_secs(15);

struct Reader {
    state: Arc<ServerState>,
    checkout: Mutex<()>,
    followers: Arc<Semaphore>,
}

/// The same Server and Client Session Bindings for the Web and the local reader.
pub fn router_with_agent_trace(
    config: ServerConfig,
    assets: WebAssetSet,
    directory: &Path,
) -> Router {
    let listener = std::fs::DirBuilder::new()
        .mode(0o700)
        .create(directory)
        .and_then(|()| UnixListener::bind(directory.join("reader")));
    let Ok(listener) = listener else {
        tracing::warn!("the Agent Trace listener is unavailable");
        return crate::router_with_web(config, assets);
    };
    let state = Arc::new(ServerState::new(config));
    let router = crate::web_host::web_router(Arc::clone(&state), assets);
    tokio::spawn(async move {
        // Only one local read can compete with the author for the pool.
        let reader = Arc::new(Reader {
            state,
            checkout: Mutex::new(()),
            followers: Arc::new(Semaphore::new(4)),
        });
        let mut waiting = false;
        loop {
            let Ok((stream, _)) = listener.accept().await else {
                if !waiting {
                    tracing::warn!("the Agent Trace listener cannot accept a connection");
                    waiting = true;
                }
                tokio::time::sleep(Duration::from_secs(1)).await;
                continue;
            };
            waiting = false;
            let _ = tokio::time::timeout(LOCAL_TIMEOUT, answer(&reader, stream)).await;
        }
    });
    router
}

#[derive(Deserialize)]
struct Request {
    origin: String,
    session: String,
    project_id: String,
    #[serde(flatten)]
    operation: Operation,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, tag = "operation", rename_all = "snake_case")]
enum Operation {
    Follow {
        run_id: String,
    },
    Item {
        run_id: String,
        source: String,
        id: Option<String>,
        index: Option<u32>,
        field: Option<String>,
    },
    Calls {
        run_id: String,
        after: Option<String>,
    },
    Steps {
        run_id: String,
        after: Option<u64>,
    },
    Summary {
        run_id: String,
    },
    Compare {
        left: String,
        right: String,
    },
    Find {
        from_us: i64,
        until_us: i64,
        symptom: Symptom,
        after: Option<String>,
    },
}

#[derive(Deserialize, serde::Serialize)]
#[serde(rename_all = "snake_case")]
enum Symptom {
    All,
    Refused,
    UnsuccessfulCapture,
}

impl Symptom {
    // None means that the evidence cannot establish whether the symptom applies.
    fn matches(&self, run: &AgentTraceCandidate) -> Option<bool> {
        use storyos_core::{AgentRunStatus, CaptureOutcome};
        match self {
            Self::All => Some(true),
            Self::Refused => Some(run.state == AgentRunStatus::Refused),
            Self::UnsuccessfulCapture => match &run.capture {
                None => Some(false),
                Some(task) if task.evidence == "missing" => None,
                Some(task) => Some(
                    task.outcome == CaptureOutcome::StepLimit.label()
                        || task.outcome == CaptureOutcome::Failed.label(),
                ),
            },
        }
    }
}

// A refused follow gets a stop signal. A refused one-time read gets no bytes.
async fn answer(reader: &Arc<Reader>, mut stream: UnixStream) -> Option<()> {
    let size = stream.read_u16().await.ok()?;
    let mut bytes = vec![0; usize::from(size)];
    stream.read_exact(&mut bytes).await.ok()?;
    let request: Request = serde_json::from_slice(&bytes).ok()?;
    let (headers, project_id) = source(&request)?;
    if let Operation::Follow { run_id } = request.operation {
        let run_id = canonical_uuid(&run_id).ok()?;
        let permit = Arc::clone(&reader.followers).try_acquire_owned().ok()?;
        let reader = Arc::clone(reader);
        tokio::spawn(async move {
            let _slot = permit;
            follow::send(&reader, stream, headers, project_id, run_id).await;
        });
        return Some(());
    }
    let mut extra = [0];
    let record = tokio::select! {
        _ = stream.read(&mut extra) => return None,
        value = async {
            let _read = reader.checkout.lock().await;
            read(&reader.state, headers, project_id, request.operation).await
        } => value?,
    };
    let mut line = serde_json::to_vec(&record).ok()?;
    line.push(b'\n');
    stream.write_all(&line).await.ok()
}

fn source(request: &Request) -> Option<(HeaderMap, String)> {
    let Request {
        origin,
        session,
        project_id,
        ..
    } = request;
    let mut headers = HeaderMap::new();
    let (_, host) = origin.split_once("://")?;
    headers.insert(header::HOST, host.parse().ok()?);
    headers.insert(header::ORIGIN, origin.parse().ok()?);
    headers.insert(
        header::COOKIE,
        format!("storyos_session={session}").parse().ok()?,
    );
    if crate::session_cookie(&headers)? != *session {
        return None;
    }
    Some((headers, canonical_uuid(project_id).ok()?))
}

async fn read(
    state: &ServerState,
    headers: HeaderMap,
    project_id: String,
    operation: Operation,
) -> Option<Value> {
    let scope = admit_agent_run_read(state, &headers, &project_id).ok()?;
    let reader = project_reader(state).await.ok()?;
    let run_id = match operation {
        Operation::Follow { .. } => return None,
        Operation::Item {
            run_id,
            source,
            id,
            index,
            field,
        } => {
            use storyos_adapter_postgres::AgentTraceItem;
            let run_id = canonical_uuid(&run_id).ok()?;
            let item = match (source.as_str(), id.is_some(), index, field.as_deref()) {
                ("initial", false, None, None) => AgentTraceItem::Initial,
                ("steering", true, None, None) => AgentTraceItem::Steering,
                ("request", true, None, None) => AgentTraceItem::Request,
                ("output", true, Some(i), Some("text")) => AgentTraceItem::OutputText(i),
                ("output", true, Some(i), Some("summary")) => AgentTraceItem::OutputSummary(i),
                ("output", true, Some(i), Some("refusal")) => AgentTraceItem::OutputRefusal(i),
                ("arguments", true, None, None) => AgentTraceItem::Arguments,
                ("result", true, None, None) => AgentTraceItem::Result,
                _ => return None,
            };
            let id = canonical_uuid(id.as_deref().unwrap_or(&run_id)).ok()?;
            let selected = reader
                .agent_trace_item(&scope, &run_id, &id, item)
                .await
                .ok()??;
            // A session can end while the reader waits for the pool.
            if admit_agent_run_read(state, &headers, &project_id).ok()? != scope {
                return None;
            }
            let mut record = json!({
                "kind": "private_item", "project_id": project_id, "run_id": run_id,
                "source": source, "id": id, "index": index, "field": field,
                "evidence": if selected.content.is_some() { "available" } else { "unavailable" },
            });
            record["content"] = selected.content.map_or(Value::Null, Value::String);
            return Some(record);
        }
        Operation::Compare { left, right } => {
            let left = canonical_uuid(&left).ok()?;
            let right = canonical_uuid(&right).ok()?;
            let runs = reader
                .agent_trace_candidates(
                    &scope,
                    AgentTraceSelection::Pair {
                        left: &left,
                        right: &right,
                    },
                )
                .await
                .map_err(crate::create_agent_run::agent_run_read_error)
                .ok()??;
            let [a, b] = runs.as_slice() else { return None };
            let (a, b) = if a.run_id == left { (a, b) } else { (b, a) };
            return Some(json!({
                "kind": "run_comparison", "project_id": project_id, "relation": relation(a, b),
                "candidates": [candidate(a), candidate(b)],
            }));
        }
        Operation::Find {
            from_us,
            until_us,
            symptom,
            after,
        } => {
            if from_us >= until_us {
                return None;
            }
            let after = after.as_deref().map(canonical_uuid).transpose().ok()?;
            let mut page = reader
                .agent_trace_candidates(
                    &scope,
                    AgentTraceSelection::Page {
                        after: after.as_deref(),
                    },
                )
                .await
                .map_err(crate::create_agent_run::agent_run_read_error)
                .ok()??;
            let next = if page.len() > AgentTraceSelection::PAGE_SIZE {
                page.pop();
                Some(page.last()?.run_id.clone())
            } else {
                None
            };
            let mut candidates = Vec::new();
            let mut unknown_time = Vec::new();
            let mut unknown_outcome = Vec::new();
            for run in &page {
                if run
                    .time_us
                    .is_some_and(|time| !(from_us..until_us).contains(&time))
                {
                    continue;
                }
                match symptom.matches(run) {
                    None => unknown_outcome.push(candidate(run)),
                    Some(false) => (),
                    Some(true) if run.time_us.is_none() => unknown_time.push(candidate(run)),
                    Some(true) => candidates.push(candidate(run)),
                }
            }
            let incomplete = after.is_some()
                || next.is_some()
                || !unknown_time.is_empty()
                || !unknown_outcome.is_empty();
            return Some(json!({
                "kind": "run_candidates", "project_id": project_id, "symptom": symptom,
                "from_us": from_us, "until_us": until_us, "after": after, "next": next,
                "scanned": page.len(), "truncated": next.is_some(),
                "coverage": if incomplete { "incomplete" } else { "complete" },
                "matches_on_page": match candidates.len() {0 => "none", 1 => "one", _ => "multiple"},
                "candidates": candidates, "unknown_time": unknown_time, "unknown_outcome": unknown_outcome,
            }));
        }
        Operation::Calls { run_id, after } => {
            let run_id = canonical_uuid(&run_id).ok()?;
            let after = after.as_deref().map(canonical_uuid).transpose().ok()?;
            let page = reader
                .agent_trace_calls(&scope, &run_id, after.as_deref())
                .await
                .map_err(crate::create_agent_run::agent_run_read_error)
                .ok()??;
            return Some(json!({
                "kind": "tool_calls", "project_id": project_id, "run_id": run_id, "run_kind": page.kind.name(),
                "item_access": storyos_core::AgentTraceAccess::calls(page.kind).label(),
                "parent_run_id": page.parent_run_id, "parent_tool_call_id": page.parent_tool_call_id,
                "after": after, "next": page.next, "truncated": page.next.is_some(),
                "background": page.background.as_ref().map(|task| json!({
                    "outcome": task.outcome, "evidence": task.evidence, "run_effect": task.background_effect(page.kind),
                })),
                "calls": page.calls.iter().map(tool_call).collect::<Vec<_>>(),
            }));
        }
        Operation::Steps { run_id, after } => {
            let run_id = canonical_uuid(&run_id).ok()?;
            let page = reader
                .agent_trace_steps(&scope, &run_id, after)
                .await
                .map_err(crate::create_agent_run::agent_run_read_error)
                .ok()??;
            let mut inputs = Vec::new();
            if page.initial {
                inputs.push(json!({"kind": "initial", "position": null, "input_id": run_id}));
            }
            for (position, id) in page.steering {
                inputs.push(
                    json!({"kind": "steering", "position": position.to_string(), "input_id": id}),
                );
            }
            return Some(json!({
                "kind": "run_steps", "project_id": project_id, "run_id": run_id,
                "item_access": storyos_core::AgentTraceAccess::steps(page.kind).label(),
                "run_kind": page.kind.name(), "state": storyos_application::wire_agent_run_status(page.state),
                "after": after.map(|n| n.to_string()), "next": page.next.map(|n| n.to_string()),
                "truncated": page.next.is_some(), "inputs": inputs,
                "creation_activity": page.creation_activity,
                "attempts": page.attempts.iter().map(attempt).collect::<Vec<_>>(),
            }));
        }
        Operation::Summary { run_id } => canonical_uuid(&run_id).ok()?,
    };
    let run = reader
        .agent_trace_summary(&scope, &run_id)
        .await
        .map_err(crate::create_agent_run::agent_run_read_error)
        .ok()??;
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
    Some(record)
}

fn tool_call(item: &storyos_adapter_postgres::AgentTraceCall) -> Value {
    use storyos_core::{EffectOutcome, ToolAttemptSettlement, ToolCallClass, ToolOperation};
    let tool = &item.tool;
    json!({
        "kind": "tool_call", "position": item.position, "call_position": item.call_position,
        "tool_call_id": item.tool_call_id, "attempt_id": item.attempt_id, "decision_id": item.decision_id,
        "operation": tool.operation.map(ToolOperation::function_name), "state": tool.state.as_str(),
        "arguments": if item.arguments { "stored" } else { "missing" }, "result": tool.result(),
        "settlement": tool.settlement.map(ToolAttemptSettlement::as_str),
        "destination_class": tool.destination_class().map(ToolCallClass::as_str),
        "external_read": tool.external_read.map(EffectOutcome::as_str),
        "outbound_disclosure": tool.outbound_disclosure.map(EffectOutcome::as_str),
        "late_observation": tool.late.map(ToolAttemptSettlement::as_str),
        "late_result": tool.late.map(|_| if tool.late_result { "evidence_only" } else { "unavailable" }),
        "effect": tool.effect(), "subrun_id": item.subrun_id, "prior_refusal_id": item.prior_refusal_id,
        "argument_digest_changed": item.argument_digest_changed, "multiple_refusals": item.multiple_refusals,
    })
}

fn attempt(item: &storyos_adapter_postgres::AgentTraceAttempt) -> Value {
    use storyos_application::ModelUsage;
    let usage = match item.usage {
        ModelUsage::Reported {
            input_tokens,
            output_tokens,
        } => {
            json!({"kind":"reported", "input_tokens":input_tokens, "output_tokens":output_tokens})
        }
        ModelUsage::Estimated {
            input_tokens,
            output_tokens,
        } => {
            json!({"kind":"estimated", "input_tokens":input_tokens, "output_tokens":output_tokens})
        }
        ModelUsage::Unknown => json!({"kind":"unknown"}),
    };
    json!({
        "kind": "model_attempt", "position": item.position.to_string(), "role": item.role,
        "attempt_id": item.attempt_id, "invocation_id": item.invocation_id,
        "dispatch": item.dispatch, "observation": item.observation, "decision_id": item.decision_id,
        "related_attempt_id": item.related_attempt_id, "retrieval": item.retrieval,
        "late_evidence": item.late_evidence, "rebuilt": item.rebuilt,
        "rebuilt_after": item.rebuilt_after,
        "compaction": item.compaction, "installed_from": item.installed_from,
        "prior_attempt_id": item.prior_attempt_id, "prior_run_id": item.prior_run_id,
        "request": if item.request { "stored" } else { "missing" },
        "output": item.output.state(), "output_items": item.output.items,
        "unconfirmed_items": item.output.unconfirmed_items, "observed_items": item.output.observed_items,
        "observed_after_cancellation": item.output.observed_after_cancellation,
        "usage": usage, "cost": null, "duration_us": null,
        "gateway_elapsed_us": null,
    })
}

fn candidate(run: &AgentTraceCandidate) -> Value {
    let mut record = json!({
        "run_id": run.run_id,
        "run_kind": run.kind.name(),
        "state": storyos_application::wire_agent_run_status(run.state),
        "conversation_id": run.conversation_id,
        "predecessor_run_id": run.predecessor_run_id,
        "version_of_run_id": run.version_of_run_id,
        "parent_run_id": run.parent_run_id,
        "capture_outcome": run.capture.as_ref().map(|capture| capture.outcome),
        "time_kind": run.time_kind,
        "time_us": run.time_us,
        "interval": "unknown",
    });
    if let (Some(first), Some(last)) = (&run.first_source_run_id, &run.last_source_run_id) {
        record["first_source_run_id"] = json!(first);
        record["last_source_run_id"] = json!(last);
    }
    record
}

// Each link in a comparison is explicit. Two neighbours on a page need not be related.
fn relation(left: &AgentTraceCandidate, right: &AgentTraceCandidate) -> &'static str {
    if left.conversation_id.is_some()
        && left.conversation_id == right.conversation_id
        && left.version_of_run_id.as_ref().unwrap_or(&left.run_id)
            == right.version_of_run_id.as_ref().unwrap_or(&right.run_id)
    {
        return "versions_of_turn";
    }
    for (from, to) in [(left, right), (right, left)] {
        if from.first_source_run_id.as_ref() == Some(&to.run_id)
            || from.last_source_run_id.as_ref() == Some(&to.run_id)
        {
            return "capture_source";
        }
        if from.parent_run_id.as_ref() == Some(&to.run_id) {
            return "parent_and_subrun";
        }
        if from.predecessor_run_id.as_ref() == Some(&to.run_id) {
            return if from.conversation_id == to.conversation_id {
                "predecessor"
            } else {
                "branch_point"
            };
        }
    }
    "no_direct_link"
}
