//! The optional, local reader of Agent Trace. It has no route on the Web listener.

use std::os::unix::fs::DirBuilderExt;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::http::{HeaderMap, header};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{UnixListener, UnixStream};

use crate::create_agent_run::admit_agent_run_read;
use crate::{ServerConfig, ServerState, WebAssetSet, canonical_uuid, project_reader};

/// The same Server and Client Session Bindings for the Web and the local reader.
pub fn router_with_agent_trace(
    config: ServerConfig,
    assets: WebAssetSet,
    directory: &Path,
) -> std::io::Result<Router> {
    std::fs::DirBuilder::new().mode(0o700).create(directory)?;
    let listener = UnixListener::bind(directory.join("reader"))?;
    let state = Arc::new(ServerState::new(config));
    let router = crate::web_host::web_router(Arc::clone(&state), assets);
    tokio::spawn(async move {
        // Only one local read can compete with the author for the pool.
        while let Ok((stream, _)) = listener.accept().await {
            let _ = tokio::time::timeout(Duration::from_secs(15), answer(&state, stream)).await;
        }
    });
    Ok(router)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, tag = "operation", rename_all = "snake_case")]
enum Request {
    Summary {
        origin: String,
        session: String,
        project_id: String,
        run_id: String,
    },
}

// A refusal closes the stream without any bytes, including for a missing Run.
async fn answer(state: &ServerState, mut stream: UnixStream) -> Option<()> {
    let size = stream.read_u16().await.ok()?;
    let mut bytes = vec![0; usize::from(size)];
    stream.read_exact(&mut bytes).await.ok()?;
    let request = serde_json::from_slice(&bytes).ok()?;
    let mut extra = [0];
    let record = tokio::select! {
        _ = stream.read(&mut extra) => return None,
        value = read(state, request) => value?,
    };
    let mut line = serde_json::to_vec(&record).ok()?;
    line.push(b'\n');
    stream.write_all(&line).await.ok()
}

async fn read(state: &ServerState, request: Request) -> Option<Value> {
    let Request::Summary {
        origin,
        session,
        project_id,
        run_id,
    } = request;
    let mut headers = HeaderMap::new();
    let (_, host) = origin.split_once("://")?;
    headers.insert(header::HOST, host.parse().ok()?);
    headers.insert(header::ORIGIN, origin.parse().ok()?);
    headers.insert(
        header::COOKIE,
        format!("storyos_session={session}").parse().ok()?,
    );
    if crate::session_cookie(&headers)? != session {
        return None;
    }
    let project_id = canonical_uuid(&project_id).ok()?;
    let run_id = canonical_uuid(&run_id).ok()?;
    let scope = admit_agent_run_read(state, &headers, &project_id).ok()?;
    let reader = project_reader(state).await.ok()?;
    let run = reader.agent_trace_summary(&scope, &run_id).await.ok()??;
    Some(json!({
        "kind": "run",
        "project_id": project_id,
        "run_id": run_id,
        "run_kind": run.kind.name(),
        "state": storyos_application::wire_agent_run_status(run.state),
        "task_outcome": run.task_outcome,
        "evidence": run.evidence,
        "parent_run_id": run.parent_run_id,
    }))
}
