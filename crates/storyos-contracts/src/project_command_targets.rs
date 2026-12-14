use crate::command_kind::CommandKind;
use crate::release1_operation_registry::OperationKind;
use crate::release1_operation_table::registered_operations;

/// Gives the kind of the Project command with this method, route template, and request schema, or none.
pub fn project_command_kind(
    method: &str,
    route_template: &str,
    command_schema: &str,
) -> Option<CommandKind> {
    registered_operations()
        .filter(|registered| registered.kind == OperationKind::Command)
        .map(|registered| registered.operation)
        .find(|operation| {
            operation.path.contains("{project_id}")
                && operation.method.as_str() == method
                && operation.path == route_template
                && operation.request_schema == command_schema
        })
        .and_then(|operation| CommandKind::parse(operation.operation_id))
}

#[cfg(test)]
#[path = "project_command_targets_tests.rs"]
mod tests;
