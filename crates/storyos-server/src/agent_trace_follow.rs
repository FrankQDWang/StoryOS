//! One local follow. The client accepts one snapshot at a time.

use axum::http::{HeaderMap, StatusCode};
use serde_json::{Value, json};
use storyos_application::CreateAgentRunError;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::UnixStream;
use tokio::time::{Instant, sleep_until, timeout};

use super::{LOCAL_TIMEOUT, Reader, admit_agent_run_read, attempt, project_reader, tool_call};
use crate::run_watch::{QUIET_WATCH, RunWatches};

enum Failure {
    Denied,
    Unavailable,
}

/// Register before the first read. A disconnect drops the registration, even during a checkout.
pub(super) async fn send(
    reader: &Reader,
    mut stream: UnixStream,
    headers: HeaderMap,
    project_id: String,
    run_id: String,
) -> Option<()> {
    let state = &reader.state;
    let admit = || admit_agent_run_read(state, &headers, &project_id).map_err(|_| Failure::Denied);
    let Ok(scope) = admit() else {
        let _ = timeout(LOCAL_TIMEOUT, stream.write_all(b"\n")).await;
        return None;
    };
    let registration = RunWatches::register(&state.run_watches);
    let mut last = None;
    let mut quiet = Instant::now();
    loop {
        let reason = if last.is_none() {
            "initial"
        } else {
            tokio::select! {
                biased;
                _ = stream.read_u8() => return None,
                () = sleep_until(quiet) => "refresh",
                () = registration.notified() => "change",
            }
        };
        let advance = async {
            let _read = reader.checkout.lock().await;
            if admit()? != scope {
                return Err(Failure::Denied);
            }
            let store = project_reader(state).await.map_err(|error| {
                if error.0.is_server_error() || error.0 == StatusCode::TOO_MANY_REQUESTS {
                    Failure::Unavailable
                } else {
                    Failure::Denied
                }
            })?;
            let page = store
                .agent_trace_progress(&scope, &run_id)
                .await
                .map_err(|error| match error {
                    CreateAgentRunError::BindingConflict => Failure::Denied,
                    CreateAgentRunError::Unavailable(_) => Failure::Unavailable,
                })?
                .ok_or(Failure::Denied)?;
            if admit()? != scope {
                return Err(Failure::Denied);
            }
            Ok(page)
        };
        let read = tokio::select! {
            biased;
            _ = stream.read_u8() => return None,
            result = timeout(LOCAL_TIMEOUT, advance) => result.ok()?,
        };
        let page = match read {
            Ok(page) => page,
            Err(Failure::Unavailable) => return None,
            Err(Failure::Denied) => {
                // Only an explicit refusal sends a blank line. A transport or store failure closes the stream.
                let _ = timeout(LOCAL_TIMEOUT, stream.write_all(b"\n")).await;
                return None;
            }
        };
        let terminal = page.steps.kind.trace_finished(page.steps.state);
        let view = snapshot(&project_id, &run_id, page);
        if reason == "change" && last.as_ref() == Some(&view) {
            continue;
        }
        let mut record = view.clone();
        record["snapshot"] = json!(reason);
        record["terminal"] = json!(terminal);
        let mut gaps = Vec::new();
        if !view["steps_after"].is_null() {
            gaps.push("earlier_steps");
        }
        if !view["calls_after"].is_null() {
            gaps.push("earlier_calls");
        }
        // A notification has no Run ID and can coalesce. A read cannot prove each intervening change.
        if last.is_some() {
            gaps.push("unobserved_interval");
        }
        record["gaps"] = json!(gaps);
        let mut line = serde_json::to_vec(&record).ok()?;
        line.push(b'\n');
        timeout(LOCAL_TIMEOUT, stream.write_all(&line))
            .await
            .ok()?
            .ok()?;
        if terminal {
            return Some(());
        }
        last = Some(view);
        quiet = Instant::now() + QUIET_WATCH;
        // Only the acknowledgement has a read deadline. A quiet watch has its own time to read.
        if timeout(LOCAL_TIMEOUT, stream.read_u8()).await.ok()?.ok()? != b'\n' {
            return None;
        }
    }
}

fn snapshot(
    project_id: &str,
    run_id: &str,
    page: storyos_adapter_postgres::AgentTraceProgress,
) -> Value {
    let steps = page.steps;
    let calls = page.calls;
    json!({
        "kind": "run_progress", "project_id": project_id, "run_id": run_id,
        "run_kind": steps.kind.name(), "state": storyos_application::wire_agent_run_status(steps.state),
        "steps_after": page.steps_after, "calls_after": page.calls_after,
        "parent_run_id": calls.parent_run_id, "parent_tool_call_id": calls.parent_tool_call_id,
        "attempts": steps.attempts.iter().map(attempt).collect::<Vec<_>>(),
        "calls": calls.calls.iter().map(tool_call).collect::<Vec<_>>(),
        "background": calls.background.as_ref().map(|task| json!({
            "outcome": task.outcome, "evidence": task.evidence, "run_effect": task.background_effect(calls.kind),
        })),
    })
}
