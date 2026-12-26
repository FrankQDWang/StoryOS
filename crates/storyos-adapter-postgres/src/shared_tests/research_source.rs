//! The shared test support from `research_source_tests.rs`.

use crate::PostgresProjectReader;
use crate::create_agent_run::agent_run_database_error;
use crate::research_source::{GAP_COLUMNS, SNAPSHOT_COLUMNS, gap, snapshot};
use crate::shared_tests::agent_run_tool_exposure::sse;
use serde_json::{Value, json};
use storyos_application::ProjectScope;
use storyos_contracts::{SourceGapInspect, SourceSnapshotInspect};

/// A search result in the text format of the research Tool: two entries with a URL each.
pub(crate) const SEARCH_TEXT: &str = "Title: Liverpool tide table 1890\nURL: https://example.org/tides\n\
Published: 1890-01-01T00:00:00.000Z\nAuthor: N/A\nHighlights:\nHigh water at 10.42.\n\n---\n\n\
Title: Port log\nURL: https://example.org/port\nPublished: N/A\nAuthor: N/A\nHighlights:\n\
The port log.";

/// One response that requests each `(call_id, name, arguments)` call in order.
pub(crate) fn calls_stream(reference: &str, calls: &[(&str, &str, &str)]) -> String {
    calls_stream_in(reference, calls, "completed")
}

/// As `calls_stream`, with the terminal event and the response in `status`.
pub(crate) fn calls_stream_in(
    reference: &str,
    calls: &[(&str, &str, &str)],
    status: &str,
) -> String {
    let items: Vec<Value> = calls
        .iter()
        .enumerate()
        .map(|(index, (call_id, name, arguments))| {
            json!({"id": format!("fc_{index}"), "type": "function_call", "status": "completed",
                   "call_id": call_id, "name": name, "arguments": arguments})
        })
        .collect();
    let mut events = vec![json!({"type": "response.created",
        "response": {"id": reference, "status": "in_progress", "output": []}})];
    events.extend(items.iter().enumerate().map(|(index, item)| {
        json!({"type": "response.output_item.done", "output_index": index, "item": item})
    }));
    events.push(json!({"type": format!("response.{status}"), "response": {
        "id": reference, "status": status, "output": items,
        "usage": {"input_tokens": 90, "output_tokens": 30}}}));
    sse(&events)
}

/// The stored Source Snapshots of one Run in ToolCall order and then in result order, each with its
/// text, and the stored Source Gaps in the order of the requests.
#[derive(Debug, PartialEq)]
pub(crate) struct StoredSources {
    pub(crate) snapshots: Vec<(SourceSnapshotInspect, String)>,
    pub(crate) gaps: Vec<SourceGapInspect>,
}

pub(crate) async fn stored_sources(
    store: &PostgresProjectReader,
    scope: &ProjectScope,
    run_id: &str,
) -> StoredSources {
    store
        .in_read_transaction(scope, async |client| {
            let snapshots = client
                .query(
                    &format!(
                        "SELECT {SNAPSHOT_COLUMNS}, snapshot.text
                           FROM storyos.source_snapshots AS snapshot
                           JOIN storyos.tool_calls AS call
                             USING (owner_user_id, project_id, tool_call_id)
                          WHERE snapshot.run_id = $1::text::uuid
                          ORDER BY call.decision_position, call.call_position,
                                   snapshot.entry_position"
                    ),
                    &[&run_id],
                )
                .await
                .map_err(agent_run_database_error)?
                .iter()
                .map(|row| Ok((snapshot(row)?, row.get(/*idx*/ 10))))
                .collect::<Result<_, storyos_application::CreateAgentRunError>>()?;
            let gaps = client
                .query(
                    &format!(
                        "SELECT {GAP_COLUMNS}
                           FROM storyos.source_gaps AS gap
                           JOIN storyos.tool_calls AS call
                             USING (owner_user_id, project_id, tool_call_id)
                          WHERE gap.run_id = $1::text::uuid
                          ORDER BY call.decision_position, call.call_position, gap.gap_position"
                    ),
                    &[&run_id],
                )
                .await
                .map_err(agent_run_database_error)?
                .iter()
                .map(gap)
                .collect::<Result<_, _>>()?;
            Ok(StoredSources { snapshots, gaps })
        })
        .await
        .unwrap()
}
