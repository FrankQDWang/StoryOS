use storyos_core::{NativeStreamItem, StreamItemRole, StreamItemState};

use super::{ItemText, StoredItem, StoredRole, StoredState, encode_items, items_of};

/// The item of the model that `item` holds, or `None` when its role or state is not one that the
/// writer writes, or when its phase is not its state.
fn model_item(item: &StoredItem) -> Option<NativeStreamItem> {
    let state = match item.state.as_ref()? {
        StoredState::Known(state) => *state,
        StoredState::Other(_) => return None,
    };
    if item.phase != Some(StoredState::Known(state)) {
        return None;
    }
    let text = |field: &Option<ItemText>| field.as_ref().map(|text| text.original().to_owned());
    Some(NativeStreamItem {
        item_id: text(&item.item_id)?,
        role: match item.role.as_ref()? {
            StoredRole::Known(role) => *role,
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
        .iter()
        .map(model_item)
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
fn the_stored_form_of_a_text_with_u0000_is_the_escaped_form() {
    let stored = items_of(Some(&encode_items(&[item(
        StreamItemRole::Assistant,
        StreamItemState::Complete,
        Some("a\\b\0c"),
    )])));
    let text = stored[0].text.as_ref().unwrap();
    assert_eq!(text.original(), "a\\b\0c");
    assert_eq!(text.stored_form(), "a\\\\b\\u0000c");
    let plain = items_of(Some(&encode_items(&[item(
        StreamItemRole::Assistant,
        StreamItemState::Complete,
        Some("a\\b"),
    )])));
    let text = plain[0].text.as_ref().unwrap();
    assert_eq!((text.original(), text.stored_form()), ("a\\b", "a\\b"));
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
