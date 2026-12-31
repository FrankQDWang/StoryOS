//! The Work Note (ADR 0172): the text that the model writes for the author beside the calls of a
//! response of a Run of the author.

use crate::tool_exposure::is_function_call;
use crate::{AgentRunKind, NativeStreamItem, ToolOperation};

/// The Work Note that the first stored call of the complete response `items` of a Run of `kind`
/// keeps. A Subrun and a background Run have none, because no author reads their work while it runs.
pub fn stored_work_note(kind: AgentRunKind, items: &[NativeStreamItem]) -> Option<String> {
    match kind {
        AgentRunKind::Author => work_note(items),
        AgentRunKind::Subrun
        | AgentRunKind::MemoryCapture
        | AgentRunKind::MemoryConsolidation
        | AgentRunKind::IntentPass => None,
    }
}

/// The Work Note of the items of one response, complete or started: its message text, when its first
/// function call is not `finish`. A text of white space is none. The store cannot keep U+0000, so
/// U+FFFD replaces it.
///
/// Before the first call the result is a started note. A complete text with no call is the final
/// answer (ADR 0111), so a caller asks only for a response that has a call or that still grows.
pub(crate) fn work_note(items: &[NativeStreamItem]) -> Option<String> {
    let finishes = first_function_call(items)
        .is_some_and(|call| call.name.as_deref() == Some(ToolOperation::Finish.function_name()));
    let text = crate::finish_rule::message_text(items).replace('\0', "\u{fffd}");
    (!finishes && !crate::is_blank_answer(&text)).then_some(text)
}

/// The first function call item of a response, complete or started.
pub(crate) fn first_function_call(items: &[NativeStreamItem]) -> Option<&NativeStreamItem> {
    items.iter().find(|item| is_function_call(item))
}

#[cfg(test)]
#[path = "work_note_tests.rs"]
mod tests;
