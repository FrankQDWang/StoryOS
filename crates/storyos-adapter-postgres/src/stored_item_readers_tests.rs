//! The result of each Rust reader of the stored output items of a Model Attempt, for each stored
//! form: the forms that the writer writes, the forms of older writers, and damaged forms. Each
//! expected value is the result of the reader before its items had one reader (#2168), apart from
//! an escaped text: a reader whose value goes to the author or to the model gives the text of the
//! model, and a reader whose value goes into `jsonb` again or agrees with such a value gives the
//! stored form, as the `item_id` of the Run read (#2174).

use serde_json::{Value, json};
use storyos_application::AgentRunStreamItem;
use storyos_core::{NativeStreamItem, StreamItemRole, StreamItemState};

use crate::agent_run_compaction::item_ids;
use crate::agent_run_preview::preview_items;
use crate::agent_run_prior_response::prior_call;
use crate::agent_run_successor::tool_item;
use crate::agent_run_tool_probe::probe_call_id;
use crate::create_agent_run::run_read_items;
use crate::model_attempt_items::encode_items;
use crate::subrun_read::subrun_text;

/// A complete assistant message as the writer stores it.
fn message() -> Value {
    json!({
        "item_id": "m1", "role": "assistant", "state": "complete", "phase": "complete",
        "text": "Tide.", "summary": null, "call_id": null, "arguments": null, "refusal": null,
        "native_type": "message", "name": null
    })
}

/// A complete function call as the writer stores it.
fn call() -> Value {
    json!({
        "item_id": "c1", "role": "tool", "state": "complete", "phase": "complete",
        "text": null, "summary": null, "call_id": "call-1", "arguments": "{\"q\":1}",
        "refusal": null, "native_type": "function_call", "name": "search"
    })
}

fn with(mut item: Value, field: &str, value: Value) -> Value {
    item[field] = value;
    item
}

fn without(mut item: Value, field: &str) -> Value {
    item.as_object_mut().unwrap().remove(field);
    item
}

fn record(items: Vec<Value>) -> Value {
    json!({ "items": items })
}

/// The text of a model with a backslash and U+0000.
const MODEL_TEXT: &str = "a\\b\0c";
/// `MODEL_TEXT` in its stored, escaped form.
const STORED_TEXT: &str = "a\\\\b\\u0000c";

/// An item whose `text`, `call_id`, `arguments`, and `name` have U+0000 and a backslash, as the
/// writer stores it.
fn escaped_item() -> Value {
    encode_items(&[NativeStreamItem {
        item_id: "e1".to_owned(),
        role: StreamItemRole::Tool,
        state: StreamItemState::Complete,
        text: Some(MODEL_TEXT.to_owned()),
        summary: None,
        call_id: Some(MODEL_TEXT.to_owned()),
        arguments: Some(MODEL_TEXT.to_owned()),
        refusal: None,
        native_type: Some("function_call".to_owned()),
        name: Some(MODEL_TEXT.to_owned()),
    }])[0]
        .clone()
}

fn read_item(
    item_id: &str,
    role: &str,
    state: &str,
    phase: &str,
    text: Option<&str>,
) -> AgentRunStreamItem {
    AgentRunStreamItem {
        item_id: item_id.to_owned(),
        role: role.to_owned(),
        state: state.to_owned(),
        phase: phase.to_owned(),
        text: text.map(str::to_owned),
        summary: None,
        call_id: None,
        arguments: None,
        refusal: None,
    }
}

#[test]
fn reader_1_the_run_read_gives_each_field_as_it_is_stored() {
    let complete = read_item("m1", "assistant", "complete", "complete", Some("Tide."));
    let cases: Vec<(&str, Value, Vec<AgentRunStreamItem>)> = vec![
        (
            "the writer form",
            record(vec![message()]),
            vec![complete.clone()],
        ),
        (
            "a missing field",
            record(vec![without(message(), "text")]),
            vec![read_item("m1", "assistant", "complete", "complete", None)],
        ),
        (
            "a missing item_id and role",
            record(vec![without(without(message(), "item_id"), "role")]),
            vec![read_item("", "", "complete", "complete", Some("Tide."))],
        ),
        (
            "fields that are not strings",
            record(vec![with(
                with(message(), "text", json!(5)),
                "role",
                json!(7),
            )]),
            vec![read_item("m1", "", "complete", "complete", None)],
        ),
        (
            "a missing state",
            record(vec![without(message(), "state")]),
            vec![read_item("m1", "assistant", "", "complete", Some("Tide."))],
        ),
        (
            "a missing state and phase",
            record(vec![without(without(message(), "state"), "phase")]),
            vec![read_item("m1", "assistant", "", "", Some("Tide."))],
        ),
        (
            "a state that is not a string",
            record(vec![with(message(), "state", json!(7))]),
            vec![read_item("m1", "assistant", "", "complete", Some("Tide."))],
        ),
        (
            "a phase that is not a string",
            record(vec![with(
                with(message(), "state", json!("failed")),
                "phase",
                json!(7),
            )]),
            vec![read_item(
                "m1",
                "assistant",
                "failed",
                "failed",
                Some("Tide."),
            )],
        ),
        (
            "a role that is not assistant or tool",
            record(vec![with(message(), "role", json!("hosted"))]),
            vec![read_item(
                "m1",
                "hosted",
                "complete",
                "complete",
                Some("Tide."),
            )],
        ),
        (
            "a state that the writer does not write",
            record(vec![with(
                with(message(), "state", json!("streaming")),
                "phase",
                json!("streaming"),
            )]),
            vec![read_item(
                "m1",
                "assistant",
                "streaming",
                "streaming",
                Some("Tide."),
            )],
        ),
        (
            "an item with no phase",
            record(vec![without(
                with(message(), "state", json!("failed")),
                "phase",
            )]),
            vec![read_item(
                "m1",
                "assistant",
                "failed",
                "failed",
                Some("Tide."),
            )],
        ),
        (
            "a phase that is not the state",
            record(vec![with(message(), "phase", json!("commentary"))]),
            vec![read_item(
                "m1",
                "assistant",
                "complete",
                "commentary",
                Some("Tide."),
            )],
        ),
        (
            "an item that is not an object",
            record(vec![json!(7), message()]),
            vec![read_item("", "", "", "", None), complete.clone()],
        ),
        ("missing items", json!({}), vec![]),
        (
            "items that are not an array",
            json!({"items": message()}),
            vec![],
        ),
        ("no record", Value::Null, vec![]),
    ];
    for (form, payload, expected) in cases {
        assert_eq!(run_read_items(&payload), expected, "{form}");
    }
}

#[test]
fn reader_1_the_run_read_gives_the_text_of_the_model_and_the_stored_item_id() {
    let item = encode_items(&[NativeStreamItem {
        item_id: MODEL_TEXT.to_owned(),
        role: StreamItemRole::Tool,
        state: StreamItemState::Complete,
        text: Some(format!("text {MODEL_TEXT}")),
        summary: Some(format!("summary {MODEL_TEXT}")),
        call_id: Some(format!("call {MODEL_TEXT}")),
        arguments: Some(format!("arguments {MODEL_TEXT}")),
        refusal: Some(format!("refusal {MODEL_TEXT}")),
        native_type: Some("function_call".to_owned()),
        name: None,
    }])[0]
        .clone();
    let items = run_read_items(&record(vec![item]));
    let model = |field: &str| Some(format!("{field} {MODEL_TEXT}"));
    assert_eq!(
        items,
        vec![AgentRunStreamItem {
            // The identifier stays as the record stores it: the read also gives the preserved
            // item identifiers of a compaction in their stored form.
            item_id: STORED_TEXT.to_owned(),
            role: "tool".to_owned(),
            state: "complete".to_owned(),
            phase: "complete".to_owned(),
            text: model("text"),
            summary: model("summary"),
            call_id: model("call"),
            arguments: model("arguments"),
            refusal: model("refusal"),
        }]
    );
}

fn preview(item_id: &str, role: StreamItemRole, text: Option<&str>) -> NativeStreamItem {
    NativeStreamItem {
        item_id: item_id.to_owned(),
        role,
        state: StreamItemState::Complete,
        text: text.map(str::to_owned),
        summary: None,
        call_id: None,
        arguments: None,
        refusal: None,
        native_type: Some("message".to_owned()),
        name: None,
    }
}

#[test]
fn reader_2_the_run_preview_gives_the_original_text_and_drops_an_item_with_an_unknown_role() {
    let complete = preview("m1", StreamItemRole::Assistant, Some("Tide."));
    let cases: Vec<(&str, Value, Vec<NativeStreamItem>)> = vec![
        (
            "the writer form",
            json!([message()]),
            vec![complete.clone()],
        ),
        (
            "a missing field",
            json!([without(without(message(), "text"), "item_id")]),
            vec![preview("", StreamItemRole::Assistant, None)],
        ),
        (
            "a field that is not a string",
            json!([with(message(), "text", json!(5))]),
            vec![preview("m1", StreamItemRole::Assistant, None)],
        ),
        (
            "a role that is not a string",
            json!([with(message(), "role", json!(7))]),
            vec![],
        ),
        (
            "a missing role",
            json!([without(message(), "role")]),
            vec![],
        ),
        (
            "a role that is not assistant or tool",
            json!([with(message(), "role", json!("hosted"))]),
            vec![],
        ),
        (
            "a state that the writer does not write",
            json!([with(message(), "state", json!("streaming"))]),
            vec![NativeStreamItem {
                state: StreamItemState::Unknown,
                ..complete.clone()
            }],
        ),
        (
            "an item with no phase",
            json!([without(message(), "phase")]),
            vec![complete.clone()],
        ),
        (
            "an item that is not an object",
            json!([7, message()]),
            vec![complete.clone()],
        ),
        ("items that are not an array", message(), vec![]),
        ("JSON null items", Value::Null, vec![]),
    ];
    for (form, items, expected) in cases {
        assert_eq!(preview_items(Some(&items)), expected, "{form}");
    }
    assert_eq!(preview_items(None), vec![], "missing items");
}

#[test]
fn reader_2_the_run_preview_undoes_the_escape_and_keeps_a_lone_backslash() {
    let items = preview_items(Some(&json!([escaped_item()])));
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].text.as_deref(), Some(MODEL_TEXT));
    assert_eq!(items[0].arguments.as_deref(), Some(MODEL_TEXT));
    assert_eq!(items[0].name.as_deref(), Some(MODEL_TEXT));
    // The Run Preview compares the call identifier with the stored calls of the attempt.
    assert_eq!(items[0].call_id.as_deref(), Some(MODEL_TEXT));
    // A damaged escaped form: a backslash before another character stays one backslash.
    let damaged = with(
        with(message(), "text", json!("a\\x\\\\y")),
        "escaped_fields",
        json!(["text"]),
    );
    assert_eq!(
        preview_items(Some(&json!([damaged])))[0].text.as_deref(),
        Some("a\\x\\y")
    );
    // An `escaped_fields` value that is not an array names no field.
    let unnamed = with(
        with(message(), "text", json!("a\\\\y")),
        "escaped_fields",
        json!("text"),
    );
    assert_eq!(
        preview_items(Some(&json!([unnamed])))[0].text.as_deref(),
        Some("a\\\\y")
    );
}

/// The call identifier, the name, and the arguments of a prior call.
type Call = (String, String, String);

fn prior(call_id: &str, name: &str, arguments: &str) -> Option<Call> {
    Some((call_id.to_owned(), name.to_owned(), arguments.to_owned()))
}

#[test]
fn reader_3_a_prior_call_needs_a_call_identifier_and_reads_no_role_or_state() {
    let complete = prior("call-1", "search", "{\"q\":1}");
    let cases: Vec<(&str, Value, Option<Call>)> = vec![
        ("the writer form", call(), complete),
        (
            "a missing call identifier",
            without(call(), "call_id"),
            None,
        ),
        (
            "a call identifier that is not a string",
            with(call(), "call_id", json!(7)),
            None,
        ),
        (
            "a missing name and arguments",
            without(without(call(), "name"), "arguments"),
            prior("call-1", "", ""),
        ),
        (
            "arguments that are not a string",
            with(call(), "arguments", json!({"q": 1})),
            prior("call-1", "search", ""),
        ),
        (
            "a role that is not assistant or tool",
            with(call(), "role", json!("hosted")),
            prior("call-1", "search", "{\"q\":1}"),
        ),
        (
            "a state that the writer does not write",
            with(call(), "state", json!("streaming")),
            prior("call-1", "search", "{\"q\":1}"),
        ),
        (
            "an item with no phase",
            without(call(), "phase"),
            prior("call-1", "search", "{\"q\":1}"),
        ),
        ("an item that is not an object", json!(7), None),
    ];
    for (form, item, expected) in cases {
        assert_eq!(prior_call(&item), expected, "{form}");
    }
}

#[test]
fn reader_3_a_prior_call_gives_the_text_of_the_model() {
    let item = encode_items(&[NativeStreamItem {
        item_id: "e1".to_owned(),
        role: StreamItemRole::Tool,
        state: StreamItemState::Complete,
        text: None,
        summary: None,
        call_id: Some(format!("call {MODEL_TEXT}")),
        arguments: Some(format!("arguments {MODEL_TEXT}")),
        refusal: None,
        native_type: Some("function_call".to_owned()),
        name: Some(format!("name {MODEL_TEXT}")),
    }])[0]
        .clone();
    assert_eq!(
        prior_call(&item),
        prior(
            &format!("call {MODEL_TEXT}"),
            &format!("name {MODEL_TEXT}"),
            &format!("arguments {MODEL_TEXT}")
        )
    );
}

#[test]
fn the_tool_probe_gives_the_call_identifier_of_the_model_and_keeps_an_identifier_that_is_not_a_string()
 {
    // The fields that the SQL statement gives, from the writer form of `escaped_item`.
    let item = escaped_item();
    let fields = json!({"call_id": item["call_id"], "escaped_fields": item["escaped_fields"]});
    assert_eq!(
        probe_call_id(&fields.to_string(), STORED_TEXT.to_owned()),
        MODEL_TEXT
    );
    // The SQL statement gives the text of `->>` for a value that is not a string.
    assert_eq!(probe_call_id(r#"{"call_id": 7}"#, "7".to_owned()), "7");
}

#[test]
fn the_subrun_read_gives_the_text_of_the_model_and_keeps_a_text_that_is_not_a_string() {
    // The fields that the SQL statement gives, from the writer form of `escaped_item`.
    let item = escaped_item();
    let fields = json!({"text": item["text"], "escaped_fields": item["escaped_fields"]});
    assert_eq!(
        subrun_text(&fields.to_string(), STORED_TEXT.to_owned()),
        MODEL_TEXT
    );
    // The SQL statement gives the text of `->>` for a value that is not a string, also for a
    // number that serde_json does not parse.
    assert_eq!(subrun_text(r#"{"text": 7.50}"#, "7.50".to_owned()), "7.50");
    assert_eq!(
        subrun_text(r#"{"text": 1e400}"#, "1e400".to_owned()),
        "1e400"
    );
}

#[test]
fn reader_4_a_tool_item_is_an_item_whose_role_is_the_string_tool() {
    let cases: Vec<(&str, Value, bool)> = vec![
        ("the writer form of a tool item", record(vec![call()]), true),
        (
            "the writer form of a message",
            record(vec![message()]),
            false,
        ),
        (
            "a missing role",
            record(vec![without(call(), "role")]),
            false,
        ),
        (
            "a role that is not a string",
            record(vec![with(call(), "role", json!(7))]),
            false,
        ),
        (
            "a role that is not assistant or tool",
            record(vec![with(call(), "role", json!("hosted"))]),
            false,
        ),
        (
            "a state that the writer does not write",
            record(vec![with(call(), "state", json!("streaming"))]),
            true,
        ),
        (
            "an item with no phase",
            record(vec![without(call(), "phase")]),
            true,
        ),
        (
            "an item that is not an object",
            record(vec![json!(7)]),
            false,
        ),
        ("missing items", json!({}), false),
        (
            "items that are not an array",
            json!({"items": call()}),
            false,
        ),
        (
            "a tool item with escaped fields",
            record(vec![escaped_item()]),
            true,
        ),
        (
            "a message after a tool item",
            record(vec![call(), message()]),
            true,
        ),
    ];
    for (form, payload, expected) in cases {
        assert_eq!(tool_item(&payload), expected, "{form}");
    }
}

#[test]
fn reader_5_the_item_identifiers_keep_each_string_in_its_stored_form() {
    let cases: Vec<(&str, Value, Vec<&str>)> = vec![
        (
            "the writer form",
            record(vec![message(), call()]),
            vec!["m1", "c1"],
        ),
        (
            "a missing item_id",
            record(vec![without(message(), "item_id"), call()]),
            vec!["c1"],
        ),
        (
            "an item_id that is not a string",
            record(vec![with(message(), "item_id", json!(7))]),
            vec![],
        ),
        (
            "an empty item_id",
            record(vec![with(message(), "item_id", json!(""))]),
            vec![""],
        ),
        (
            "a role that is not assistant or tool",
            record(vec![with(message(), "role", json!("hosted"))]),
            vec!["m1"],
        ),
        (
            "a state that the writer does not write",
            record(vec![with(message(), "state", json!("streaming"))]),
            vec!["m1"],
        ),
        (
            "an item with no phase",
            record(vec![without(message(), "phase")]),
            vec!["m1"],
        ),
        (
            "an item that is not an object",
            record(vec![json!(7), call()]),
            vec!["c1"],
        ),
        ("missing items", json!({}), vec![]),
        (
            "items that are not an array",
            json!({"items": message()}),
            vec![],
        ),
    ];
    for (form, payload, expected) in cases {
        assert_eq!(item_ids(&payload), expected, "{form}");
    }
    let escaped = encode_items(&[NativeStreamItem {
        item_id: MODEL_TEXT.to_owned(),
        ..preview("", StreamItemRole::Assistant, Some("Tide."))
    }]);
    assert_eq!(
        item_ids(&json!({"items": escaped})),
        vec![STORED_TEXT],
        "an escaped item_id"
    );
}

/// The stored forms that the writer cannot write, as the JSON value of a field (#2174, point 6).
/// A number that Rust cannot parse (1e400) fails the parse of the record, which is the same code on
/// `main` for the Run read and `PriorCall::of`, so only the SQL readers have it.
fn damaged_values() -> Vec<(&'static str, Value)> {
    vec![
        ("a number", json!(7.5)),
        ("a boolean", json!(true)),
        ("an object", json!({"a": 1})),
        ("a list", json!([1, "x"])),
    ]
}

/// A named stored text whose escapes are not complete: the six characters of the escape of
/// U+0000 and a lone backslash. `main` gave these seven characters.
const INCOMPLETE_STORED: &str = "\\u0000\\";
/// `INCOMPLETE_STORED` through the reader: U+0000, and the lone backslash stays one backslash.
const INCOMPLETE_MODEL: &str = "\0\\";

/// The forms of `escaped_fields` beside the stored, escaped text of `field`, with the result of
/// `main` for a reader that gives the stored form, and whether `escaped_fields` names the field.
fn escaped_field_forms(field: &str) -> Vec<(&'static str, Option<Value>, bool)> {
    vec![
        ("escaped_fields missing", None, false),
        ("escaped_fields a string", Some(json!(field)), false),
        (
            "escaped_fields a nested list",
            Some(json!([[field]])),
            false,
        ),
        (
            "escaped_fields with a number",
            Some(json!([7, field])),
            true,
        ),
    ]
}

#[test]
fn the_run_read_and_a_prior_call_give_the_result_of_main_for_a_form_that_the_writer_cannot_write() {
    for (label, value) in damaged_values() {
        let items = run_read_items(&record(vec![with(message(), "text", value.clone())]));
        assert_eq!(items[0].text, None, "Run read: {label}");
        assert_eq!(
            prior_call(&with(call(), "call_id", value)),
            None,
            "prior call: {label}"
        );
    }
    let items = run_read_items(&record(vec![json!(7)]));
    assert_eq!(
        items,
        vec![read_item("", "", "", "", None)],
        "an item that is not an object"
    );
    assert_eq!(prior_call(&json!(7)), None, "an item that is not an object");
    let named = |field: &str, value: Value, escaped: Option<Value>| {
        let item = with(message(), field, value);
        match escaped {
            Some(escaped) => with(item, "escaped_fields", escaped),
            None => without(item, "escaped_fields"),
        }
    };
    for (label, escaped, names) in escaped_field_forms("text") {
        let expected = if names { MODEL_TEXT } else { STORED_TEXT };
        let item = named("text", json!(STORED_TEXT), escaped);
        let items = run_read_items(&record(vec![item]));
        assert_eq!(
            items[0].text.as_deref(),
            Some(expected),
            "Run read: {label}"
        );
    }
    for (label, escaped, names) in escaped_field_forms("call_id") {
        let expected = if names { MODEL_TEXT } else { STORED_TEXT };
        let item = named("call_id", json!(STORED_TEXT), escaped);
        assert_eq!(
            prior_call(&item).map(|call| call.0),
            Some(expected.to_owned()),
            "prior call: {label}"
        );
    }
    let incomplete = |field: &str| {
        with(
            with(message(), field, json!(INCOMPLETE_STORED)),
            "escaped_fields",
            json!([field]),
        )
    };
    let items = run_read_items(&record(vec![incomplete("text")]));
    assert_eq!(
        items[0].text.as_deref(),
        Some(INCOMPLETE_MODEL),
        "Run read: incomplete"
    );
    assert_eq!(
        prior_call(&incomplete("call_id")).map(|call| call.0),
        Some(INCOMPLETE_MODEL.to_owned()),
        "prior call: incomplete"
    );
    let item = with(
        with(message(), "text", json!(7)),
        "escaped_fields",
        json!(["text"]),
    );
    let items = run_read_items(&record(vec![item]));
    assert_eq!(
        items[0].text, None,
        "escaped_fields names a field that is not a string"
    );
}

/// The text that the SQL expression `sql_item_fields` and `sql_field_text` give for the field
/// `field` of the stored item with the JSON text `item`.
async fn sql_reader_text(
    admin: &crate::statement_cache::Client,
    field: &str,
    item: &str,
) -> String {
    let statement = match field {
        "text" => concat!(
            "SELECT ",
            crate::model_attempt_items::sql_item_fields!("text"),
            ", item->>'text' FROM (SELECT $1::text::jsonb AS item) AS row_item"
        ),
        _ => concat!(
            "SELECT ",
            crate::model_attempt_items::sql_item_fields!("call_id"),
            ", item->>'call_id' FROM (SELECT $1::text::jsonb AS item) AS row_item"
        ),
    };
    let row = admin.query_one(statement, &[&item]).await.unwrap();
    match field {
        "text" => subrun_text(row.get(0), row.get(1)),
        _ => probe_call_id(row.get(0), row.get(1)),
    }
}

/// The Subrun read and the Tool probe give the text of `->>` of `main` for each value that is not
/// a string, also a number that Rust cannot parse, and the text of the model only for a string
/// field that `escaped_fields` names (#2174, point 6). Their row filters are the filters of `main`.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_sql_readers_give_the_result_of_main_for_a_form_that_the_writer_cannot_write() {
    let _test_guard = crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK
        .lock()
        .await;
    let (_store, admin) = crate::shared_tests::command_sequence_support::stores().await;
    let stored = json!(STORED_TEXT);
    for field in ["text", "call_id"] {
        // Each item as JSON text, because serde_json cannot hold the number 1e400.
        let mut cases: Vec<(&str, String, String)> = vec![
            (
                "a number",
                format!(r#"{{"{field}": 7.50}}"#),
                "7.50".to_owned(),
            ),
            (
                "a number that Rust cannot parse",
                format!(r#"{{"{field}": 1e400}}"#),
                format!("1{}", "0".repeat(400)),
            ),
            (
                "a boolean",
                format!(r#"{{"{field}": true}}"#),
                "true".to_owned(),
            ),
            (
                "an object",
                format!(r#"{{"{field}": {{"a": 1}}}}"#),
                r#"{"a": 1}"#.to_owned(),
            ),
            (
                "a list",
                format!(r#"{{"{field}": [1, "x"]}}"#),
                r#"[1, "x"]"#.to_owned(),
            ),
            (
                "escaped_fields names a field that is not a string",
                format!(r#"{{"{field}": 7, "escaped_fields": ["{field}"]}}"#),
                "7".to_owned(),
            ),
            (
                "escaped_fields that Rust cannot parse",
                format!(r#"{{"{field}": {stored}, "escaped_fields": 1e400}}"#),
                STORED_TEXT.to_owned(),
            ),
            (
                "escaped_fields with a number that Rust cannot parse",
                format!(r#"{{"{field}": {stored}, "escaped_fields": ["{field}", 1e400]}}"#),
                MODEL_TEXT.to_owned(),
            ),
        ];
        cases.push((
            "a named text whose escapes are not complete",
            json!({ field: INCOMPLETE_STORED, "escaped_fields": [field] }).to_string(),
            INCOMPLETE_MODEL.to_owned(),
        ));
        for (label, escaped, names) in escaped_field_forms(field) {
            let mut item = json!({ field: STORED_TEXT });
            if let Some(escaped) = escaped {
                item["escaped_fields"] = escaped;
            }
            let expected = if names { MODEL_TEXT } else { STORED_TEXT };
            cases.push((label, item.to_string(), expected.to_owned()));
        }
        for (label, item, expected) in cases {
            assert_eq!(
                sql_reader_text(&admin, field, &item).await,
                expected,
                "{field}: {label}"
            );
        }
    }
}
