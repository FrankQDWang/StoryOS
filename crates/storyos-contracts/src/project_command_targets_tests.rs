use crate::command_kind::CommandKind;
use crate::project_command_targets::project_command_kind;
use crate::release1::QueryOperation;
use crate::release1_operation_table::registered_operations;

fn operation(kind: CommandKind) -> &'static QueryOperation {
    registered_operations()
        .map(|registered| registered.operation)
        .find(|operation| operation.operation_id == kind.as_str())
        .unwrap()
}

fn target(operation: &QueryOperation) -> Option<CommandKind> {
    project_command_kind(
        operation.method.as_str(),
        operation.path,
        operation.request_schema,
    )
}

#[test]
fn each_command_but_create_project_is_the_target_of_its_own_operation() {
    let mut found = registered_operations()
        .filter_map(|registered| {
            target(registered.operation).map(|kind| (registered.operation.operation_id, kind))
        })
        .collect::<Vec<_>>();
    let mut commands = CommandKind::ALL
        .iter()
        .filter(|kind| **kind != CommandKind::CreateProject)
        .map(|kind| (kind.as_str(), *kind))
        .collect::<Vec<_>>();
    found.sort_by_key(|(id, _)| *id);
    commands.sort_by_key(|(id, _)| *id);

    assert_eq!(found, commands);
}

#[test]
fn a_target_matches_its_method_route_template_and_request_schema_exactly() {
    let apply = operation(CommandKind::ApplyAuthorEdit);
    let (schema_family, _version) = apply.request_schema.rsplit_once('.').unwrap();
    let other_version = format!("{schema_family}.v0");
    let other_path = format!("{}/x", apply.path);

    assert_eq!(
        [
            target(apply),
            project_command_kind("GET", apply.path, apply.request_schema),
            project_command_kind(apply.method.as_str(), &other_path, apply.request_schema),
            project_command_kind(apply.method.as_str(), apply.path, &other_version),
            target(operation(CommandKind::CreateProject)),
        ],
        [Some(CommandKind::ApplyAuthorEdit), None, None, None, None]
    );
}
