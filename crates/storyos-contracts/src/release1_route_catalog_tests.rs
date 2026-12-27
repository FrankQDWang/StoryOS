use std::collections::BTreeSet;

use crate::release1_operation_registry::OperationKind;
use crate::release1_operation_table::registered_operations;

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
            assert_eq!(registered.operation.response_schema, query.response_schema);
            None
        }
        _ => Some(registered.operation.response_schema),
    });
    let requests = operations().map(|operation| operation.request_schema);
    assert_unique("schema ID", requests.chain(responses).map(str::to_owned));
}
