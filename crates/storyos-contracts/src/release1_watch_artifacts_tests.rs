use super::release1_operation_writer::table_source;
use super::release1_typescript_client::{client_source, declaration_source};
use super::{OPENAPI_PATH, contract_graph_bytes};
use crate::digest::sha256_prefixed;
use crate::release1_operation_registry::OperationKind;

/// The digest of the OpenAPI method, the client function, and its declaration of the Project
/// Activity Stream before the watch form (ADR 0112 section 5: the stream form does not change).
const ACTIVITY_STREAM_WIRE_SHA256: &str =
    "sha256:f09674a3f7e0589b569ddbd87ea15bf98ca7b6c0c41ba8380813c5a0ed7099c0";

#[test]
fn the_stream_form_of_the_project_activity_stream_keeps_its_bytes() {
    let source = table_source();
    let (method, registered) = source
        .openapi_methods
        .iter()
        .zip(&source.operations)
        .find(|(_, registered)| registered.operation.operation_id == "activityStream")
        .expect("the Project Activity Stream is registered");
    let wire = [
        method.yaml.clone(),
        client_source(registered),
        declaration_source(registered),
    ]
    .concat();
    assert_eq!(sha256_prefixed(wire), ACTIVITY_STREAM_WIRE_SHA256);
}

#[test]
fn each_watch_operation_pushes_the_response_of_its_query_with_no_stream_binding() {
    let source = table_source();
    let generated = super::generated_files()
        .into_iter()
        .collect::<std::collections::BTreeMap<_, _>>();
    let openapi = String::from_utf8(generated[OPENAPI_PATH].clone()).expect("UTF-8 OpenAPI");
    let graph: serde_json::Value =
        serde_json::from_slice(&contract_graph_bytes()).expect("contract graph must be JSON");
    let watches = source
        .openapi_methods
        .iter()
        .zip(&source.operations)
        .filter_map(|(method, registered)| match registered.kind {
            OperationKind::Watch(query) => Some((method, registered, query)),
            OperationKind::Query
            | OperationKind::Command
            | OperationKind::Challenge
            | OperationKind::Stream => None,
        })
        .collect::<Vec<_>>();
    assert_eq!(
        watches
            .iter()
            .map(|(_, registered, query)| (registered.operation.operation_id, query.operation_id))
            .collect::<Vec<_>>(),
        [("watchAgentRun", "getAgentRun")]
    );
    for (method, registered, query) in watches {
        let operation = registered.operation;
        let id = operation.operation_id;
        assert_eq!(operation.response_schema, query.response_schema, "{id}");
        assert_eq!(operation.path, format!("{}/watch", query.path), "{id}");
        let query_schema = source
            .schemas
            .iter()
            .filter(|schema| schema.schema_id == query.response_schema)
            .map(|schema| schema.path)
            .collect::<Vec<_>>();
        assert_eq!(
            query_schema.len(),
            1,
            "{id}: only the query emits its schema"
        );
        let reference = format!(
            "$ref: '../{}'",
            query_schema[0]
                .strip_prefix("generated/")
                .expect("generated")
        );
        let yaml = &method.yaml;
        assert!(openapi.contains(yaml.as_str()), "{id}");
        assert!(
            yaml.contains(&format!(
                "          content:\n            text/event-stream:\n              schema:\n                {reference}\n"
            )),
            "{id}: {yaml}"
        );
        assert!(!yaml.contains("application/json"), "{id}");
        for absent in [
            "snapshot_id",
            "protocol_release",
            "Last-Event-ID",
            "requestBody",
        ] {
            assert!(!yaml.contains(absent), "{id}: {absent}");
        }
        let responses = yaml.matches("\n          description: ").count();
        assert_eq!(
            yaml.matches("            Cache-Control:\n").count(),
            responses,
            "{id}: each response is never stored"
        );
        let graph_entry = graph["operations"]
            .as_array()
            .expect("graph operations")
            .iter()
            .find(|entry| entry["operation_id"] == id)
            .expect("the contract graph has the watch");
        assert_eq!(graph_entry["kind"], "watch", "{id}");
        let client = client_source(registered);
        assert!(!client.contains("EventSource"), "{id}");
        assert_eq!(
            declaration_source(registered),
            format!(
                "export declare function {id}(options: StoryOSQueryOptions & {{ projectId: string; runId: string; onAnswer: (answer: {}Response) => void }}): Promise<void>;\n",
                pascal_case(query.operation_id)
            ),
        );
    }
}

fn pascal_case(id: &str) -> String {
    let mut name = id[..1].to_ascii_uppercase();
    name.push_str(&id[1..]);
    name
}
