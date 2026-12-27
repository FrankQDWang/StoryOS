//! The generated route catalog: the name, the route, and the response schema of each operation, and
//! the schemas of each Event kind. The identity of the storage activation has its digest.

use serde_json::{Value, json};

use crate::release1_operation_table::registered_operations;
use crate::release1_project_activity::ProjectActivityKind;
use crate::release1_wire::json_bytes;

pub(super) const ROUTE_CATALOG_PATH: &str =
    "generated/route-catalog/versioned-protocol-release-1-route-catalog.json";

pub(super) fn route_catalog_bytes() -> Vec<u8> {
    let operations = registered_operations().map(|registered| {
        let operation = registered.operation;
        json!({
            "operation_id": operation.operation_id, "method": operation.method.as_str(),
            "path": operation.path, "response_schema": operation.response_schema,
        })
    });
    let events = ProjectActivityKind::ALL
        .iter()
        .map(|kind| json!({ "event_kind": kind.as_str(), "schema_ids": kind.event_schemas() }));
    json_bytes(&json!({
        "catalog_id": "storyos.public.route-catalog.release-1.v1",
        "operations": operations.collect::<Vec<Value>>(),
        "events": events.collect::<Vec<Value>>(),
    }))
}
