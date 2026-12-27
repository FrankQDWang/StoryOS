//! The row of the Run Watch in the operation table (ADR 0112).

use super::agent_run_rows::{AGENT_RUN_FIXTURE, AGENT_RUN_RESPONSE};
use super::{Fixture, Headers, OperationRow, SchemaSources};
use crate::release1_agent_run::{GET_AGENT_RUN, WATCH_AGENT_RUN};
use crate::release1_operation_registry::RegisteredOperation;

pub(super) const WATCH_AGENT_RUN_ROW: OperationRow = OperationRow {
    operation: RegisteredOperation::watch(&WATCH_AGENT_RUN, &GET_AGENT_RUN),
    summary: "Push the Run read of one AgentRun again while it works",
    headers: Headers::NONE.no_store(),
    schemas: SchemaSources::get(AGENT_RUN_RESPONSE),
    // The Run read row declares each type of an event.
    typescript: &[],
    fixture: Fixture::Json(AGENT_RUN_FIXTURE),
};
