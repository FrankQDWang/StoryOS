use storyos_core::{NativeStreamItem, StreamItemRole, StreamItemState};

use serde_json::json;

use super::{
    ItemText, StoredItem, StoredRole, StoredState, encode_items, items_of, merge_items,
    settle_record_items,
};

/// The item of the model that `item` holds, or `None` when its role or state is not one that the
/// writer writes, or when its phase is not its state.
fn model_item(item: &StoredItem) -> Option<NativeStreamItem> {
    let state = match item.state? {
        StoredState::Known(state) => state,
        StoredState::Other(_) => return None,
    };
    if item.phase != Some(StoredState::Known(state)) {
        return None;
    }
    let text = |field: &Option<ItemText>| field.map(|text| text.original().into_owned());
    Some(NativeStreamItem {
        item_id: text(&item.item_id)?,
        role: match item.role? {
            StoredRole::Known(role) => role,
            StoredRole::Other(_) => return None,
        },
        state,
        text: text(&item.text),
        summary: text(&item.summary),
        call_id: text(&item.call_id),
        arguments: text(&item.arguments),
        refusal: text(&item.refusal),
        native_type: text(&item.native_type),
        name: text(&item.name),
    })
}

fn round_trip(items: &[NativeStreamItem]) -> Vec<Option<NativeStreamItem>> {
    items_of(Some(&encode_items(items)))
        .map(|item| model_item(&item))
        .collect()
}

fn item(role: StreamItemRole, state: StreamItemState, text: Option<&str>) -> NativeStreamItem {
    let text = text.map(str::to_owned);
    NativeStreamItem {
        item_id: "i1".to_owned(),
        role,
        state,
        text: text.clone(),
        summary: text.clone(),
        call_id: text.clone(),
        arguments: text.clone(),
        refusal: text.clone(),
        native_type: text.clone(),
        name: text,
    }
}

#[test]
fn the_reader_gives_each_role_and_each_state_that_the_writer_got() {
    let mut items = Vec::new();
    for role in [StreamItemRole::Assistant, StreamItemRole::Tool] {
        for state in [
            StreamItemState::Provisional,
            StreamItemState::Complete,
            StreamItemState::Incomplete,
            StreamItemState::Failed,
            StreamItemState::Cancelled,
            StreamItemState::Unknown,
        ] {
            items.push(item(role, state, Some("Tide.")));
        }
    }
    assert_eq!(items.len(), 12);
    assert_eq!(
        round_trip(&items),
        items.into_iter().map(Some).collect::<Vec<_>>()
    );
}

#[test]
fn the_reader_gives_each_text_field_that_the_writer_got() {
    for (case, text) in [
        ("a plain text", Some("Tide.")),
        ("an empty text", Some("")),
        ("U+0000", Some("a\0b")),
        ("a backslash", Some("a\\b")),
        ("U+0000 and a backslash", Some("a\\\0b\\u0000")),
        ("an absent field", None),
    ] {
        let given = item(StreamItemRole::Tool, StreamItemState::Complete, text);
        assert_eq!(
            round_trip(std::slice::from_ref(&given)),
            vec![Some(given)],
            "{case}"
        );
    }
    let escaped_id = NativeStreamItem {
        item_id: "i\0\\1".to_owned(),
        ..item(StreamItemRole::Assistant, StreamItemState::Complete, None)
    };
    assert_eq!(
        round_trip(std::slice::from_ref(&escaped_id)),
        vec![Some(escaped_id)],
        "an item_id with U+0000 and a backslash"
    );
}

#[test]
fn the_reader_gives_each_text_field_its_own_value() {
    // Only `text` and `arguments` have U+0000, so only they are escaped. `summary` has the literal
    // characters of an escape, and `refusal` has a lone backslash: they stay as they are.
    let given = NativeStreamItem {
        item_id: "item".to_owned(),
        role: StreamItemRole::Tool,
        state: StreamItemState::Incomplete,
        text: Some("text\0\\".to_owned()),
        summary: Some("summary\\u0000".to_owned()),
        call_id: Some("call".to_owned()),
        arguments: Some("\0arguments".to_owned()),
        refusal: Some("refusal\\".to_owned()),
        native_type: Some("function_call".to_owned()),
        name: Some("name".to_owned()),
    };
    let record = encode_items(std::slice::from_ref(&given));
    let stored = items_of(Some(&record)).next().unwrap();
    assert_eq!(model_item(&stored), Some(given));
    let stored_form = |text: Option<ItemText<'_>>| text.map(|text| text.stored_form().to_owned());
    assert_eq!(stored_form(stored.text).as_deref(), Some("text\\u0000\\\\"));
    assert_eq!(
        stored_form(stored.summary).as_deref(),
        Some("summary\\u0000")
    );
    assert_eq!(
        stored_form(stored.arguments).as_deref(),
        Some("\\u0000arguments")
    );
    assert_eq!(stored_form(stored.refusal).as_deref(), Some("refusal\\"));
}

#[test]
fn the_stored_form_of_a_text_with_u0000_is_the_escaped_form() {
    let escaped = encode_items(&[item(
        StreamItemRole::Assistant,
        StreamItemState::Complete,
        Some("a\\b\0c"),
    )]);
    let text = items_of(Some(&escaped)).next().unwrap().text.unwrap();
    assert_eq!(text.original(), "a\\b\0c");
    assert_eq!(text.stored_form(), "a\\\\b\\u0000c");
    let plain = encode_items(&[item(
        StreamItemRole::Assistant,
        StreamItemState::Complete,
        Some("a\\b"),
    )]);
    let text = items_of(Some(&plain)).next().unwrap().text.unwrap();
    assert_eq!((&*text.original(), text.stored_form()), ("a\\b", "a\\b"));
}

#[test]
fn the_writer_keeps_the_bytes_of_the_stored_form() {
    // The bytes that the writer wrote before it moved to this module (#2168).
    let escaped = NativeStreamItem {
        item_id: "e1".to_owned(),
        role: StreamItemRole::Tool,
        state: StreamItemState::Complete,
        text: Some("a\\b\0c".to_owned()),
        summary: Some("s".to_owned()),
        call_id: Some("a\\b\0c".to_owned()),
        arguments: Some("a\\b\0c".to_owned()),
        refusal: Some("r".to_owned()),
        native_type: Some("function_call".to_owned()),
        name: Some("a\\b\0c".to_owned()),
    };
    assert_eq!(
        encode_items(&[escaped]).to_string(),
        r#"[{"arguments":"a\\\\b\\u0000c","call_id":"a\\\\b\\u0000c","escaped_fields":["text","call_id","arguments","name"],"item_id":"e1","name":"a\\\\b\\u0000c","native_type":"function_call","phase":"complete","refusal":"r","role":"tool","state":"complete","summary":"s","text":"a\\\\b\\u0000c"}]"#
    );
    let plain = NativeStreamItem {
        item_id: "m1".to_owned(),
        role: StreamItemRole::Assistant,
        state: StreamItemState::Provisional,
        text: Some("Tide.".to_owned()),
        summary: None,
        call_id: None,
        arguments: None,
        refusal: None,
        native_type: None,
        name: None,
    };
    assert_eq!(
        encode_items(&[plain]).to_string(),
        r#"[{"arguments":null,"call_id":null,"item_id":"m1","name":null,"native_type":null,"phase":"provisional","refusal":null,"role":"assistant","state":"provisional","summary":null,"text":"Tide."}]"#
    );
}

/// The item `item_id` with `role`, `state`, and `text`.
fn item_of(
    item_id: &str,
    role: StreamItemRole,
    state: StreamItemState,
    text: &str,
) -> NativeStreamItem {
    NativeStreamItem {
        item_id: item_id.to_owned(),
        ..item(role, state, Some(text))
    }
}

/// #2176: the settlement keeps in `items` only the items that the response has. A response item
/// replaces the stream item of its original item ID, and each other stream item moves to
/// `unconfirmed_stream_items`. An item that the finish rule of a recovery keeps out of the items
/// of the record still replaces its stream item.
#[test]
fn the_settlement_moves_each_stream_item_that_the_terminal_response_does_not_have() {
    use StreamItemRole::{Assistant, Tool};
    use StreamItemState::{Complete, Provisional};
    let streamed_call = item_of("fc_stream", Tool, Provisional, "call");
    let stream = encode_items(&[
        streamed_call.clone(),
        item_of("msg_01", Assistant, Provisional, "Mara"),
    ]);
    let text = item_of("msg_01", Assistant, Complete, "Mara waits.");
    let call = item_of("fc_stream", Tool, Complete, "call");
    // Two original item IDs with the same escaped form: U+0000, and the six characters `\u0000`.
    let escaped_call = item_of("x\0", Tool, Provisional, "call");
    let message = item_of("x\\u0000", Assistant, Complete, "Mara waits.");
    let escaped_message = item_of("x\0", Assistant, Complete, "Mara");
    // Two items with the same item ID: an item with no ID at output index 0, and the ID `0`.
    let first = item_of("0", Assistant, Complete, "Mara");
    let last = item_of("0", Assistant, Complete, "Mara waits.");
    // A recovery keeps the Tool item `tool` out of the items of the record, and the text item
    // `answer` has the same stored item ID.
    let answer = item_of("a", Assistant, Complete, "Mara waits.");
    let tool = item_of("a", Tool, Complete, "call");
    let escaped_answer = item_of("x\0", Assistant, Complete, "Mara waits.");
    let escaped_tool = item_of("x\\u0000", Tool, Complete, "call");
    let cases = [
        // The same item IDs: the stored items are the items of the merge, and no item moves.
        (
            "same item IDs",
            stream.clone(),
            vec![call.clone(), text.clone()],
            vec![call.clone(), text.clone()],
            encode_items(&[call.clone(), text.clone()]),
            None,
        ),
        (
            "a call only in the stream",
            stream.clone(),
            vec![text.clone()],
            vec![text.clone()],
            encode_items(std::slice::from_ref(&text)),
            Some(encode_items(std::slice::from_ref(&streamed_call))),
        ),
        (
            "no response item",
            stream.clone(),
            vec![],
            vec![],
            json!([]),
            Some(stream.clone()),
        ),
        // The finish rule of a recovery kept the call out of the items of the record: the
        // response has it, so the response call replaces its provisional stream item.
        (
            "a call that a recovery keeps out of the items",
            stream.clone(),
            vec![text.clone()],
            vec![call.clone(), text.clone()],
            encode_items(&[call.clone(), text.clone()]),
            None,
        ),
        (
            "item IDs with the same escaped form",
            encode_items(std::slice::from_ref(&escaped_call)),
            vec![message.clone()],
            vec![message.clone()],
            encode_items(std::slice::from_ref(&message)),
            Some(encode_items(std::slice::from_ref(&escaped_call))),
        ),
        // The stream and the response have the same two items: the stored items are the items
        // of the merge of before, so the last item of the same stored form stays.
        (
            "the same two item IDs with the same escaped form",
            encode_items(std::slice::from_ref(&message)),
            vec![escaped_message.clone(), message.clone()],
            vec![escaped_message.clone(), message.clone()],
            encode_items(std::slice::from_ref(&message)),
            None,
        ),
        (
            "a repeated item ID that the stream has",
            encode_items(std::slice::from_ref(&first)),
            vec![first.clone(), last.clone()],
            vec![first.clone(), last.clone()],
            encode_items(std::slice::from_ref(&last)),
            None,
        ),
        (
            "a repeated item ID that the stream does not have",
            json!([]),
            vec![first.clone(), last.clone()],
            vec![first.clone(), last.clone()],
            encode_items(std::slice::from_ref(&last)),
            None,
        ),
        // The merge of before: the item of `items` stays.
        (
            "a recovery, a repeated item ID",
            encode_items(&[item_of("a", Assistant, Provisional, "Mara")]),
            vec![answer.clone()],
            vec![answer.clone(), tool.clone()],
            encode_items(std::slice::from_ref(&answer)),
            None,
        ),
        // The merge of before: the item of `items` stays.
        (
            "a recovery, a repeated item ID, the Tool item first",
            encode_items(&[item_of("a", Assistant, Provisional, "Mara")]),
            vec![answer.clone()],
            vec![tool.clone(), answer.clone()],
            encode_items(std::slice::from_ref(&answer)),
            None,
        ),
        // The merge of before: the item of `items` stays.
        (
            "a recovery, two item IDs with the same escaped form",
            encode_items(&[item_of("x\\u0000", Tool, Provisional, "call")]),
            vec![escaped_answer.clone()],
            vec![escaped_answer.clone(), escaped_tool.clone()],
            encode_items(std::slice::from_ref(&escaped_answer)),
            None,
        ),
        // The merge of before: the item of `items` stays.
        (
            "a recovery, two item IDs with the same escaped form, the Tool item first",
            encode_items(&[item_of("x\\u0000", Tool, Provisional, "call")]),
            vec![escaped_answer.clone()],
            vec![escaped_tool.clone(), escaped_answer.clone()],
            encode_items(std::slice::from_ref(&escaped_answer)),
            None,
        ),
    ];
    for (case, stored, items, response, expected, unconfirmed) in cases {
        let mut record = json!({"items": stored});

        settle_record_items(&mut record, &items, &response);

        assert_eq!(
            (&record["items"], record.get("unconfirmed_stream_items")),
            (&expected, unconfirmed.as_ref()),
            "{case}"
        );
    }
    // The stream writer does not change: it compares the stored form, as before.
    assert_eq!(
        merge_items(
            encode_items(std::slice::from_ref(&escaped_call)),
            std::slice::from_ref(&message)
        ),
        encode_items(std::slice::from_ref(&message))
    );
}
