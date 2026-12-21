use serde_json::{Value, json};
use storyos_core::{
    ContractCheck, ContractDifference, EXA_TOOL_REGISTRATION, InputSchemaChange, RegisteredTool,
    ToolRegistration,
};

use super::input_contract_digest;
use crate::ToolDiscoveryRecord;
use crate::record::{digest, tools_page};

type Edit = fn(&mut Value);

/// The Discovery Record that the research Registration pins.
const PINNED_REPORT: &str = include_str!("../../../docs/research/exa-mcp-discovery-2026-12-21.md");
/// The Discovery Record that the earlier research Registration pinned. The instance quarantined
/// that Registration on 2026-12-21.
const EARLIER_REPORT: &str = include_str!("../../../docs/research/exa-mcp-discovery-2026-11-03.md");

/// The appendix record of a Discovery Record report.
fn appendix(report: &str) -> Value {
    let appendix = &report[report.find("## Appendix").unwrap()..];
    let start = appendix.find("```json\n").unwrap() + "```json\n".len();
    let end = start + appendix[start..].find("\n```").unwrap();
    serde_json::from_str(&appendix[start..end]).unwrap()
}

/// Parses an appendix record as the client parses a `tools/list` page.
fn record_of(recorded: &Value) -> ToolDiscoveryRecord {
    let listed: Vec<Value> = recorded["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| {
            let mut listed = json!({
                "name": tool["name"],
                "description": tool["description"],
                "inputSchema": tool["input_schema"],
                "annotations": tool["annotations"],
            });
            if !tool["output_schema"].is_null() {
                listed["outputSchema"] = tool["output_schema"].clone();
            }
            listed
        })
        .collect();
    let mut tools = Vec::new();
    tools_page(&json!({ "tools": listed }), &mut tools).unwrap();
    let text = |field: &str| recorded[field].as_str().unwrap().to_owned();
    ToolDiscoveryRecord {
        server_url: text("server_url"),
        server_name: text("server_name"),
        server_version: text("server_version"),
        protocol_revision: text("protocol_revision"),
        tools,
    }
}

fn edited_from(report: &str, edit: Edit) -> ToolDiscoveryRecord {
    let mut recorded = appendix(report);
    edit(&mut recorded);
    record_of(&recorded)
}

fn edited(edit: Edit) -> ToolDiscoveryRecord {
    edited_from(PINNED_REPORT, edit)
}

fn tool<'a>(recorded: &'a mut Value, name: &str) -> &'a mut Value {
    recorded["tools"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|tool| tool["name"] == name)
        .unwrap()
}

fn leak(text: String) -> &'static str {
    Box::leak(text.into_boxed_str())
}

/// A Registration that pins the record of `report` as the research Registration pins its own
/// record: the same tools and arguments, with the digests of `report`.
fn pinned_by(report: &str) -> ToolRegistration {
    let record = record_of(&appendix(report));
    let tools: Vec<RegisteredTool> = EXA_TOOL_REGISTRATION
        .tools
        .iter()
        .map(|registered| {
            let observed = record
                .tools
                .iter()
                .find(|tool| tool.name == registered.name)
                .unwrap();
            let arguments = registered.arguments.clone();
            let provenance = json!({
                "annotations": observed.annotations,
                "description": observed.description,
            });
            RegisteredTool {
                name: registered.name,
                spec: registered.spec,
                result_format: registered.result_format,
                input_schema_digest: leak(observed.input_schema_digest.clone()),
                input_contract_digest: leak(input_contract_digest(
                    &observed.input_schema,
                    &arguments,
                )),
                output_schema_digest: observed
                    .output_schema
                    .as_ref()
                    .map(|schema| leak(digest(schema))),
                provenance_digest: leak(digest(&provenance)),
                arguments,
            }
        })
        .collect();
    ToolRegistration {
        server_version: leak(record.server_version),
        tools: Box::leak(tools.into_boxed_slice()),
        ..EXA_TOOL_REGISTRATION
    }
}

#[test]
fn the_pinned_digests_match_the_discovery_record_and_an_extra_unapproved_tool_is_not_drift() {
    let recorded = appendix(PINNED_REPORT);
    let record = record_of(&recorded);
    let names: Vec<&str> = record.tools.iter().map(|tool| tool.name.as_str()).collect();
    let recorded_digests: Vec<Value> = recorded["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| tool["input_schema_digest"].clone())
        .collect();
    let computed_digests: Vec<Value> = record
        .tools
        .iter()
        .map(|tool| json!(tool.input_schema_digest))
        .collect();

    assert_eq!(
        names,
        [
            "web_search_exa",
            "web_fetch_exa",
            "agent_run",
            "agent_run_status"
        ]
    );
    assert_eq!(recorded_digests, computed_digests);
    assert_eq!(pinned_by(PINNED_REPORT), EXA_TOOL_REGISTRATION);
    assert_eq!(
        record.check(&EXA_TOOL_REGISTRATION),
        ContractCheck::Unchanged
    );
    for unapproved in ["agent_run", "agent_run_status", "web_search_advanced_exa"] {
        assert_eq!(EXA_TOOL_REGISTRATION.tool(unapproved), None);
    }
}

fn remove_fetch(recorded: &mut Value) {
    recorded["tools"]
        .as_array_mut()
        .unwrap()
        .retain(|tool| tool["name"] != "web_fetch_exa");
}

fn widen_query(recorded: &mut Value) {
    tool(recorded, "web_search_exa")["input_schema"]["properties"]["query"]["maxLength"] =
        json!(9000);
}

fn remove_urls(recorded: &mut Value) {
    let schema = &mut tool(recorded, "web_fetch_exa")["input_schema"];
    schema["properties"].as_object_mut().unwrap().remove("urls");
    schema["required"] = json!([]);
}

fn require_category(recorded: &mut Value) {
    let schema = &mut tool(recorded, "web_search_exa")["input_schema"];
    schema["properties"]["category"] = json!({"type": "string"});
    schema["required"] = json!(["query", "objective", "category"]);
}

fn require_result_count(recorded: &mut Value) {
    tool(recorded, "web_search_exa")["input_schema"]["required"] =
        json!(["query", "objective", "numResults"]);
}

fn require_category_in_all_of(recorded: &mut Value) {
    let schema = &mut tool(recorded, "web_search_exa")["input_schema"];
    schema["properties"]["category"] = json!({"type": "string"});
    schema["allOf"] = json!([{"required": ["category"]}]);
}

fn add_fetch_output_schema(recorded: &mut Value) {
    tool(recorded, "web_fetch_exa")["output_schema"] = json!({"type": "object"});
}

/// The input contract digest of the tool `name` of `record`, with the pinned arguments.
fn contract_of(record: &ToolDiscoveryRecord, name: &str) -> String {
    let observed = record.tools.iter().find(|tool| tool.name == name).unwrap();
    let pinned = EXA_TOOL_REGISTRATION.tool(name).unwrap();
    input_contract_digest(&observed.input_schema, &pinned.arguments)
}

fn input_schema_drift(edit: Edit, name: &str) -> ContractDifference {
    ContractDifference::InputSchema {
        tool: name.to_owned(),
        pinned: EXA_TOOL_REGISTRATION
            .tool(name)
            .unwrap()
            .input_contract_digest
            .to_owned(),
        observed: contract_of(&edited(edit), name),
    }
}

#[test]
fn a_changed_identity_output_schema_removed_tool_or_input_that_storyos_cannot_send_is_drift() {
    let cases: [(Edit, ContractDifference); 9] = [
        (
            remove_fetch,
            ContractDifference::ToolRemoved {
                tool: "web_fetch_exa".to_owned(),
            },
        ),
        // A changed schema of a property that StoryOS sends.
        (
            widen_query,
            input_schema_drift(widen_query, "web_search_exa"),
        ),
        // An absent property that StoryOS sends.
        (
            remove_urls,
            input_schema_drift(remove_urls, "web_fetch_exa"),
        ),
        // A required property that StoryOS does not send.
        (
            require_category,
            input_schema_drift(require_category, "web_search_exa"),
        ),
        // Another top-level keyword that requires a property that StoryOS does not send.
        (
            require_category_in_all_of,
            input_schema_drift(require_category_in_all_of, "web_search_exa"),
        ),
        // A required property that StoryOS sends only with a result count.
        (
            require_result_count,
            input_schema_drift(require_result_count, "web_search_exa"),
        ),
        (
            add_fetch_output_schema,
            ContractDifference::OutputSchema {
                tool: "web_fetch_exa".to_owned(),
                pinned: None,
                observed: Some(digest(&json!({"type": "object"}))),
            },
        ),
        (
            |recorded| recorded["server_name"] = json!("other-server"),
            ContractDifference::ServerName {
                pinned: "exa-search-server".to_owned(),
                observed: "other-server".to_owned(),
            },
        ),
        (
            |recorded| recorded["protocol_revision"] = json!("2026-06-18"),
            ContractDifference::ProtocolRevision {
                pinned: "2025-11-25".to_owned(),
                observed: "2026-06-18".to_owned(),
            },
        ),
    ];
    for (edit, difference) in cases {
        assert_eq!(
            edited(edit).check(&EXA_TOOL_REGISTRATION),
            ContractCheck::Drift {
                differences: vec![difference],
                changes: Vec::new(),
            }
        );
    }
}

#[test]
fn a_changed_tool_description_annotation_or_server_version_is_provenance_only() {
    let cases: [Edit; 3] = [
        |recorded| tool(recorded, "web_search_exa")["description"] = json!("Changed text."),
        |recorded| {
            tool(recorded, "web_fetch_exa")["annotations"] =
                json!({"destructiveHint": true, "readOnlyHint": false});
        },
        |recorded| recorded["server_version"] = json!("3.8.0"),
    ];
    for edit in cases {
        assert_eq!(
            edited(edit).check(&EXA_TOOL_REGISTRATION),
            ContractCheck::ProvenanceChange
        );
    }
}

/// The recorded change of the tool `name` of the record `report` after `edit`, with the observed
/// digest of its input schema.
fn changed_input(report: &str, edit: Edit, name: &'static str) -> ContractCheck {
    let record = edited_from(report, edit);
    let observed = record.tools.iter().find(|tool| tool.name == name).unwrap();
    ContractCheck::InputSchemaChange(vec![InputSchemaChange {
        tool: name,
        observed: observed.input_schema_digest.clone(),
    }])
}

#[test]
fn each_other_change_of_an_input_schema_is_a_recorded_change() {
    let cases: [(Edit, &str); 6] = [
        (
            |recorded| {
                tool(recorded, "web_fetch_exa")["input_schema"]["properties"]["urls"]["description"] =
                    json!("Changed text.");
            },
            "web_fetch_exa",
        ),
        (
            |recorded| {
                tool(recorded, "web_fetch_exa")["input_schema"]["properties"]["livecrawl"] =
                    json!({"type": "string"});
            },
            "web_fetch_exa",
        ),
        (
            |recorded| {
                tool(recorded, "web_fetch_exa")["input_schema"]["properties"]["maxCharacters"]["minimum"] =
                    json!(100);
            },
            "web_fetch_exa",
        ),
        (
            |recorded| {
                let schema = &mut tool(recorded, "web_fetch_exa")["input_schema"];
                schema["properties"]
                    .as_object_mut()
                    .unwrap()
                    .remove("offset");
            },
            "web_fetch_exa",
        ),
        (
            |recorded| {
                tool(recorded, "web_search_exa")["input_schema"]["required"] = json!(["query"]);
            },
            "web_search_exa",
        ),
        (
            |recorded| {
                tool(recorded, "web_search_exa")["input_schema"]["additionalProperties"] =
                    json!(true);
            },
            "web_search_exa",
        ),
    ];
    for (edit, name) in cases {
        assert_eq!(
            edited(edit).check(&EXA_TOOL_REGISTRATION),
            changed_input(PINNED_REPORT, edit, name),
            "{name}"
        );
    }
}

/// The record of 2026-11-03 with the optional `offset` property of the server of 2026-12-21.
fn add_offset(recorded: &mut Value) {
    tool(recorded, "web_fetch_exa")["input_schema"]["properties"]["offset"] =
        json!({"minimum": 0, "type": "integer"});
}

fn require_format(recorded: &mut Value) {
    let schema = &mut tool(recorded, "web_fetch_exa")["input_schema"];
    schema["properties"]["format"] = json!({"type": "string"});
    schema["required"] = json!(["urls", "format"]);
}

#[test]
fn the_added_offset_against_the_record_of_2026_11_03_is_recorded_and_a_new_required_input_is_drift()
{
    let earlier = pinned_by(EARLIER_REPORT);
    let required = edited_from(EARLIER_REPORT, require_format);
    let fetch = required
        .tools
        .iter()
        .find(|tool| tool.name == "web_fetch_exa")
        .unwrap();

    assert_eq!(
        edited_from(EARLIER_REPORT, add_offset).check(&earlier),
        changed_input(EARLIER_REPORT, add_offset, "web_fetch_exa")
    );
    // The record of the server of 2026-12-21 against the earlier pin, as the instance saw it.
    assert_eq!(
        record_of(&appendix(PINNED_REPORT)).check(&earlier),
        changed_input(PINNED_REPORT, |_| {}, "web_fetch_exa")
    );
    assert_eq!(
        required.check(&earlier),
        ContractCheck::Drift {
            differences: vec![ContractDifference::InputSchema {
                tool: "web_fetch_exa".to_owned(),
                pinned: earlier.tools[1].input_contract_digest.to_owned(),
                observed: input_contract_digest(&fetch.input_schema, &earlier.tools[1].arguments),
            }],
            changes: Vec::new(),
        }
    );
}

/// Issue 2524, finding 6: a compatible change of one tool beside a drift of another tool stays in
/// the check, so the Worker records it too.
#[test]
fn a_compatible_change_beside_a_drift_of_another_tool_stays_in_the_check() {
    let both: Edit = |recorded| {
        require_category(recorded);
        tool(recorded, "web_fetch_exa")["input_schema"]["properties"]["livecrawl"] =
            json!({"type": "string"});
    };
    let record = edited(both);
    let fetch = record
        .tools
        .iter()
        .find(|tool| tool.name == "web_fetch_exa");

    assert_eq!(
        record.check(&EXA_TOOL_REGISTRATION),
        ContractCheck::Drift {
            differences: vec![input_schema_drift(both, "web_search_exa")],
            changes: vec![InputSchemaChange {
                tool: "web_fetch_exa",
                observed: fetch.unwrap().input_schema_digest.clone(),
            }],
        }
    );
}
