use std::collections::BTreeSet;

use super::registered_operations;
use crate::release1::RELEASE_IDENTITY_SCHEMA_ID;
use crate::release1_operation_registry::OperationKind;
use crate::release1_project_activity::ProjectActivityKind;

fn assert_unique(label: &str, values: impl IntoIterator<Item = String>) {
    let mut seen = BTreeSet::new();
    let duplicates = values
        .into_iter()
        .filter(|value| !seen.insert(value.clone()))
        .collect::<Vec<_>>();
    assert_eq!(duplicates, Vec::<String>::new(), "duplicate {label}");
}

#[test]
fn each_operation_has_its_own_name_route_schemas_and_fixture() {
    let operations = || registered_operations().map(|registered| registered.operation);
    for operation in operations() {
        let path = operation.path;
        assert!(
            path.starts_with("/api/v1/") && !path.contains('?'),
            "{path}"
        );
    }
    assert_unique(
        "operation ID",
        operations().map(|operation| operation.operation_id.to_owned()),
    );
    assert_unique(
        "method and path",
        operations().map(|operation| format!("{} {}", operation.method.as_str(), operation.path)),
    );
    assert_unique(
        "fixture ID",
        operations().map(|operation| operation.fixture.to_owned()),
    );
    // Each event of a watch is the response of its query, so the watch names that schema again.
    let responses = registered_operations().filter_map(|registered| match registered.kind {
        OperationKind::Watch(query) => {
            let of_table = registered_operations()
                .find(|other| std::ptr::eq(other.operation, query))
                .map(|other| other.kind == OperationKind::Query);
            assert_eq!(of_table, Some(true), "{}", query.operation_id);
            assert_eq!(registered.operation.response_schema, query.response_schema);
            None
        }
        OperationKind::Query
        | OperationKind::Command
        | OperationKind::CommandKey
        | OperationKind::Stream => Some(registered.operation.response_schema),
    });
    let requests = operations().map(|operation| operation.request_schema);
    let events = ProjectActivityKind::ALL
        .iter()
        .flat_map(|kind| kind.event_schemas().iter().copied());
    assert_unique(
        "schema ID",
        requests
            .chain(responses)
            .chain(events)
            .chain([RELEASE_IDENTITY_SCHEMA_ID])
            .map(str::to_owned),
    );
}
