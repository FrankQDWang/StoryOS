//! The stream preview script of the fake model (ADR 0109). A decision request with no function
//! output, whose author message ends with `SCRIPT:stream_preview`, gets one message item before
//! its calls. Before its complete items, the fake commits a partial form of them: the first half
//! of the characters of the message text, the newest `propose_edit` call with its arguments up to
//! the first half of the characters of its last `candidate_text`, and the newest `finish` call
//! with its arguments up to the first half of the characters of its `answer` (ADR 0111). A test
//! that holds the Worker at that first commit with `STORYOS_TEST_FAKE_STREAM_HOLD_PATH` reads a
//! Run that works with a Run Preview.

use std::iter::once;

use storyos_application::{CreatePurpose, CreateRequest};
use storyos_core::{NativeStreamItem, StreamItemState, ToolOperation};

use crate::create_plan::{FakeCreate, assistant_item};

const STREAM_PREVIEW_SCRIPT: &str = "SCRIPT:stream_preview";
const STREAM_PREVIEW_ANSWER: &str = "I revise the passage and keep the narrator voice.";

/// Adds the message item of the script to `planned`, and returns the partial items that the
/// fake commits first: none when the script does not apply.
pub(crate) fn apply(request: &CreateRequest, planned: &mut FakeCreate) -> Vec<NativeStreamItem> {
    if request.purpose != CreatePurpose::Decision
        || !request.tool_outputs.is_empty()
        || !request.author_message.ends_with(STREAM_PREVIEW_SCRIPT)
    {
        return Vec::new();
    }
    let message = assistant_item(
        "msg_stream_preview",
        StreamItemState::Complete,
        STREAM_PREVIEW_ANSWER,
    );
    let proposed = (planned.items.iter().rev())
        .find(|item| item.name.as_deref() == Some(ToolOperation::ProposeEdit.function_name()))
        .and_then(partial_call);
    let finish = (planned.items.iter().rev())
        .find(|item| item.name.as_deref() == Some(ToolOperation::Finish.function_name()))
        .and_then(partial_answer);
    planned.items.insert(0, message.clone());
    once(NativeStreamItem {
        state: StreamItemState::Provisional,
        text: Some(first_half(STREAM_PREVIEW_ANSWER)),
        ..message
    })
    .chain(proposed)
    .chain(finish)
    .collect()
}

/// The `finish` call `call` with its arguments up to the first half of the decoded characters of
/// its `answer`.
fn partial_answer(call: &NativeStreamItem) -> Option<NativeStreamItem> {
    let parsed: serde_json::Value = serde_json::from_str(call.arguments.as_deref()?).ok()?;
    let encoded = serde_json::to_string(&first_half(parsed["answer"].as_str()?)).ok()?;
    Some(NativeStreamItem {
        state: StreamItemState::Provisional,
        arguments: Some(format!(r#"{{"answer":{}"#, encoded.strip_suffix('"')?)),
        ..call.clone()
    })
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
