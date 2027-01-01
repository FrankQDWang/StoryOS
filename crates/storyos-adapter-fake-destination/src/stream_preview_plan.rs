//! The stream preview script of the fake model (ADR 0109). For a decision request with no function
//! output, whose author message ends with `SCRIPT:stream_preview`, the fake commits a partial form
//! of its items before the complete items: the first half of the characters of its text, and the
//! newest `propose_edit` call with its arguments up to the first half of the characters of its last
//! `candidate_text`. A test that holds the Worker at that first commit with
//! `STORYOS_TEST_FAKE_STREAM_HOLD_PATH` reads a Run that works with a Run Preview.

use storyos_application::{CreatePurpose, CreateRequest};
use storyos_core::{NativeStreamItem, StreamItemState, ToolOperation};

use crate::create_plan::FakeCreate;

const STREAM_PREVIEW_SCRIPT: &str = "SCRIPT:stream_preview";

/// The partial items of `planned` that the fake commits first: none when the script does not apply.
pub(crate) fn partial_items(
    request: &CreateRequest,
    planned: &FakeCreate,
) -> Vec<NativeStreamItem> {
    if request.purpose != CreatePurpose::Decision
        || !request.tool_outputs.is_empty()
        || !request.author_message.ends_with(STREAM_PREVIEW_SCRIPT)
    {
        return Vec::new();
    }
    let text = (planned.items.iter()).find_map(|item| {
        Some(NativeStreamItem {
            state: StreamItemState::Provisional,
            text: Some(first_half(item.text.as_deref()?)),
            ..item.clone()
        })
    });
    let proposed = (planned.items.iter().rev())
        .find(|item| item.name.as_deref() == Some(ToolOperation::ProposeEdit.function_name()))
        .and_then(partial_call);
    text.into_iter().chain(proposed).collect()
}

/// `call` with its arguments up to the first half of the decoded characters of its last
/// `candidate_text`. The JSON writer of the fake encodes that half as the start of the value.
fn partial_call(call: &NativeStreamItem) -> Option<NativeStreamItem> {
    const KEY: &str = r#""candidate_text":"#;
    let arguments = call.arguments.as_deref()?;
    let parsed: serde_json::Value = serde_json::from_str(arguments).ok()?;
    let text = parsed["changes"].as_array()?.last()?["candidate_text"].as_str()?;
    let encoded = serde_json::to_string(&first_half(text)).ok()?;
    let key_end = arguments.rfind(KEY)? + KEY.len();
    let start = key_end + arguments[key_end..].find('"')?;
    Some(NativeStreamItem {
        state: StreamItemState::Provisional,
        arguments: Some(format!(
            "{}{}",
            &arguments[..start],
            encoded.strip_suffix('"')?
        )),
        ..call.clone()
    })
}

fn first_half(text: &str) -> String {
    text.chars().take(text.chars().count() / 2).collect()
}

#[cfg(test)]
#[path = "stream_preview_plan_tests.rs"]
mod tests;
