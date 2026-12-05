//! The row of the Run Watch in the operation table (ADR 0112 section 5).

use super::agent_run_rows::{AGENT_RUN_FIXTURE, AGENT_RUN_RESPONSE};
use super::{Fixture, Headers, OperationRow, SchemaSources};
use crate::release1_agent_run::{GET_AGENT_RUN, WATCH_AGENT_RUN};
use crate::release1_operation_registry::RegisteredOperation;
use crate::release1_route_catalog::{Binding, OperationCatalog, Owner};

pub(super) const WATCH_AGENT_RUN_ROW: OperationRow = OperationRow {
    operation: RegisteredOperation::watch(
        &WATCH_AGENT_RUN,
        &GET_AGENT_RUN,
        &["run_scope_join", "reauthorize_before_each_event"],
        OperationCatalog::new("agent-run:watch", Owner::Context, Binding::PROJECTION_QUERY)
            .notes(WATCH_AGENT_RUN_NOTES),
    ),
    summary: "Push the Run read of one AgentRun again while it works",
    headers: Headers::NONE.no_store(),
    schemas: SchemaSources::get(AGENT_RUN_RESPONSE),
    // The Run read row declares each type of an event.
    typescript: &[],
    fixture: Fixture::Json(AGENT_RUN_FIXTURE),
};

const WATCH_AGENT_RUN_NOTES: &str = "Each event is one getAgentRun response after a comment line with the send time. The Server admits the kept request again before each event, reads the Run again 15 seconds after the last event, and ends the response after a Run that works no more. No cursor, no position, no replay.";
