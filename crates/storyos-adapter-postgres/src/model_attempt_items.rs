//! The stored form of the output items of a Model Attempt: the one writer and the one reader of
//! an item at the key `items` of the stored record.

use std::borrow::Cow;

use serde_json::Value;
use storyos_core::{NativeStreamItem, StreamItemRole, StreamItemState};

const ROLES: [StreamItemRole; 2] = [StreamItemRole::Assistant, StreamItemRole::Tool];

const STATES: [StreamItemState; 6] = [
    StreamItemState::Provisional,
    StreamItemState::Complete,
    StreamItemState::Incomplete,
    StreamItemState::Failed,
    StreamItemState::Cancelled,
    StreamItemState::Unknown,
];

fn role_name(role: StreamItemRole) -> &'static str {
    match role {
        StreamItemRole::Assistant => "assistant",
        StreamItemRole::Tool => "tool",
    }
}

fn state_name(state: StreamItemState) -> &'static str {
    match state {
        StreamItemState::Provisional => "provisional",
        StreamItemState::Complete => "complete",
        StreamItemState::Incomplete => "incomplete",
        StreamItemState::Failed => "failed",
        StreamItemState::Cancelled => "cancelled",
        StreamItemState::Unknown => "unknown",
    }
}

/// Keeps the committed stream items in order. An item with a known item ID replaces that item.
pub(crate) fn merge_items(committed: Value, events: &[NativeStreamItem]) -> Value {
    let mut items = match committed {
        Value::Array(items) => items,
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) | Value::Object(_) => {
            Vec::new()
        }
    };
    for event in events.iter().map(encode_item) {
        match items
            .iter_mut()
            .find(|item| item["item_id"] == event["item_id"])
        {
            Some(item) => *item = event,
            None => items.push(event),
        }
    }
    Value::Array(items)
}

/// Whether the original item ID of the stored item `item` is `item_id`.
fn has_item_id(item: &Value, item_id: &str) -> bool {
    stored_item(item)
        .item_id
        .is_some_and(|stored| stored.original() == item_id)
}

/// The item ID of `item` in its stored form, which `merge_items` compares.
fn stored_item_id(item: &NativeStreamItem) -> Option<String> {
    storable_text(Some(&item.item_id)).map(|(text, _)| text)
}

/// Merges `events` into the items of the stored Model Attempt record `record`.
pub(crate) fn merge_record_items(record: &mut Value, events: &[NativeStreamItem]) {
    record["items"] = merge_items(record["items"].take(), events);
}

/// Settles the items of the stored Model Attempt record `record` with the terminal response, or
/// the retrieved response (#2176). `response` is each item of the response, and `items` is the
/// part of it that the record takes: a recovery keeps some calls out of it by its finish rule.
/// A stream item whose original item ID `response` does not have moves to
/// `unconfirmed_stream_items`: it stays as evidence, and a reader of `items` does not read it. So
/// a request answers only the calls that the response confirms. The other stream items merge, as
/// before, with `items` and with each response item outside `items` that replaces one of them and
/// has no item of `items` with the same stored item ID.
pub(crate) fn settle_record_items(
    record: &mut Value,
    items: &[NativeStreamItem],
    response: &[NativeStreamItem],
) {
    let (kept, unconfirmed): (Vec<Value>, Vec<Value>) = match record["items"].take() {
        Value::Array(items) => items,
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) | Value::Object(_) => {
            Vec::new()
        }
    }
    .into_iter()
    .partition(|stored| {
        response
            .iter()
            .any(|item| has_item_id(stored, &item.item_id))
    });
    let events: Vec<NativeStreamItem> = response
        .iter()
        .filter(|item| {
            items.contains(item)
                || (kept.iter().any(|stored| has_item_id(stored, &item.item_id))
                    && !items
                        .iter()
                        .any(|other| stored_item_id(other) == stored_item_id(item)))
        })
        .cloned()
        .collect();
    record["items"] = merge_items(Value::Array(kept), &events);
    if !unconfirmed.is_empty() {
        record["unconfirmed_stream_items"] = Value::Array(unconfirmed);
    }
}

pub(crate) fn encode_items(items: &[NativeStreamItem]) -> Value {
    items.iter().map(encode_item).collect()
}

fn encode_item(item: &NativeStreamItem) -> Value {
    let phase = state_name(item.state);
    let mut escaped_fields = Vec::new();
    let mut field = |name: &'static str, value: Option<&str>| {
        storable_text(value).map(|(text, escaped)| {
            if escaped {
                escaped_fields.push(name);
            }
            text
        })
    };
    let mut encoded = serde_json::json!({
        "item_id": field("item_id", Some(item.item_id.as_str())),
        "role": role_name(item.role),
        "state": phase,
        "phase": phase,
        "text": field("text", item.text.as_deref()),
        "summary": field("summary", item.summary.as_deref()),
        "call_id": field("call_id", item.call_id.as_deref()),
        "arguments": field("arguments", item.arguments.as_deref()),
        "refusal": field("refusal", item.refusal.as_deref()),
        "native_type": field("native_type", item.native_type.as_deref()),
        "name": field("name", item.name.as_deref())
    });
    if !escaped_fields.is_empty() {
        encoded["escaped_fields"] = serde_json::json!(escaped_fields);
    }
    encoded
}

/// The text of one native item field in a form that a `jsonb` value can keep, and whether the
/// form is escaped. PostgreSQL refuses U+0000 in `jsonb`, so a model text with U+0000 is kept
/// as evidence in an escaped form: each backslash becomes two backslashes, and each U+0000
/// becomes the six characters `\u0000`. The item names each escaped field in
/// `escaped_fields`, so the original text stays recoverable.
fn storable_text(text: Option<&str>) -> Option<(String, bool)> {
    let text = text?;
    if !text.contains('\0') {
        return Some((text.to_owned(), false));
    }
    Some((text.replace('\\', "\\\\").replace('\0', "\\u0000"), true))
}

/// The role of a stored item. An older writer wrote other roles.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum StoredRole<'a> {
    Known(StreamItemRole),
    Other(&'a str),
}

/// The state or the phase of a stored item.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum StoredState<'a> {
    Known(StreamItemState),
    Other(&'a str),
}

impl<'a> StoredRole<'a> {
    /// The role as the record stores it.
    pub(crate) fn stored_form(&self) -> &'a str {
        match *self {
            Self::Known(role) => role_name(role),
            Self::Other(name) => name,
        }
    }
}

impl<'a> StoredState<'a> {
    /// The state as the record stores it.
    pub(crate) fn stored_form(&self) -> &'a str {
        match *self {
            Self::Known(state) => state_name(state),
            Self::Other(name) => name,
        }
    }
}

/// One text field of a stored item.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct ItemText<'a> {
    stored: &'a str,
    escaped: bool,
}

impl<'a> ItemText<'a> {
    /// The text of the model, with the escape undone.
    pub(crate) fn original(&self) -> Cow<'a, str> {
        if self.escaped {
            Cow::Owned(unescape(self.stored))
        } else {
            Cow::Borrowed(self.stored)
        }
    }

    /// The text as the record stores it: the escaped form for a text with U+0000.
    pub(crate) fn stored_form(&self) -> &'a str {
        self.stored
    }
}

/// One stored item. A field that is missing or that does not have the type that the writer
/// writes is `None`.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct StoredItem<'a> {
    pub item_id: Option<ItemText<'a>>,
    pub role: Option<StoredRole<'a>>,
    pub state: Option<StoredState<'a>>,
    pub phase: Option<StoredState<'a>>,
    pub text: Option<ItemText<'a>>,
    pub summary: Option<ItemText<'a>>,
    pub call_id: Option<ItemText<'a>>,
    pub arguments: Option<ItemText<'a>>,
    pub refusal: Option<ItemText<'a>>,
    pub native_type: Option<ItemText<'a>>,
    pub name: Option<ItemText<'a>>,
}

/// The items of the stored Model Attempt record `record`, in item order. Missing items, or items
/// that are not an array, give no item.
pub(crate) fn stored_items(record: &Value) -> impl Iterator<Item = StoredItem<'_>> {
    items_of(record.get("items"))
}

/// The items of the stored `items` value, in item order.
pub(crate) fn items_of(items: Option<&Value>) -> impl Iterator<Item = StoredItem<'_>> {
    items
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(stored_item)
}

/// The SQL expression of the fields of the stored item `item` that `sql_field_text` reads: the
/// field, and only the string entries of `escaped_fields`. A strict path does not unwrap a nested
/// list, as the reader does not.
macro_rules! sql_item_fields {
    ($field:literal) => {
        concat!(
            "jsonb_build_object('",
            $field,
            "', item->'",
            $field,
            "', 'escaped_fields',
               CASE WHEN jsonb_typeof(item->'escaped_fields') = 'array'
                    THEN jsonb_path_query_array(item->'escaped_fields',
                                                'strict $[*] ? (@.type() == \"string\")')
               END)::text"
        )
    };
}
pub(crate) use sql_item_fields;

/// The text that a SQL reader gives for one field of a stored item. `fields` is the JSON text of
/// the item fields that `field` reads, with only the string entries of `escaped_fields`, and
/// `sql_text` is the text of the field from the SQL operator `->>`. A string field gives the text of the model. Another value, or fields that do
/// not parse, give `sql_text`.
pub(crate) fn sql_field_text(
    fields: &str,
    field: for<'a> fn(StoredItem<'a>) -> Option<ItemText<'a>>,
    sql_text: String,
) -> String {
    (serde_json::from_str::<Value>(fields).ok())
        .and_then(|item| field(stored_item(&item)).map(|text| text.original().into_owned()))
        .unwrap_or(sql_text)
}

/// The typed item of one stored item. An item that is not an object has no field.
pub(crate) fn stored_item(item: &Value) -> StoredItem<'_> {
    let string = |field: &str| item.get(field).and_then(Value::as_str);
    let escaped_fields = item.get("escaped_fields").and_then(Value::as_array);
    let text = |field: &str| {
        Some(ItemText {
            stored: string(field)?,
            escaped: escaped_fields.is_some_and(|fields| fields.iter().any(|name| name == field)),
        })
    };
    let state = |field: &str| {
        string(field).map(|name| {
            STATES
                .into_iter()
                .find(|state| state_name(*state) == name)
                .map_or(StoredState::Other(name), StoredState::Known)
        })
    };
    StoredItem {
        item_id: text("item_id"),
        role: string("role").map(|name| {
            ROLES
                .into_iter()
                .find(|role| role_name(*role) == name)
                .map_or(StoredRole::Other(name), StoredRole::Known)
        }),
        state: state("state"),
        phase: state("phase"),
        text: text("text"),
        summary: text("summary"),
        call_id: text("call_id"),
        arguments: text("arguments"),
        refusal: text("refusal"),
        native_type: text("native_type"),
        name: text("name"),
    }
}

/// The original text of an escaped form of `storable_text`. A backslash before another
/// character stays one backslash.
fn unescape(text: &str) -> String {
    let mut original = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(index) = rest.find('\\') {
        original.push_str(&rest[..index]);
        rest = &rest[index..];
        let (decoded, length) = if rest.starts_with("\\\\") {
            ('\\', 2)
        } else if rest.starts_with("\\u0000") {
            ('\0', 6)
        } else {
            ('\\', 1)
        };
        original.push(decoded);
        rest = &rest[length..];
    }
    original.push_str(rest);
    original
}

#[cfg(test)]
#[path = "model_attempt_items_tests.rs"]
mod tests;
