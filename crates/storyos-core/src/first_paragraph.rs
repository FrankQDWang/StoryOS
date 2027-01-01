//! Whether the model has written the first paragraph of a text for the author. The stream of a response
//! asks it after each part, so the store can keep the time.

use crate::tool_exposure::is_function_call;
use crate::{NativeStreamItem, StreamItemState, ToolOperation};

/// The texts of one response whose first paragraph is complete.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct FirstParagraphs {
    /// A `candidate_text` of a `propose_edit` call.
    pub change: bool,
    /// The text of the messages, which is a Work Note or the final answer (ADR 0172).
    pub message: bool,
}

impl FirstParagraphs {
    pub fn of(items: &[NativeStreamItem]) -> Self {
        let change = (items.iter())
            .filter(|item| {
                is_function_call(item)
                    && item.name.as_deref() == Some(ToolOperation::ProposeEdit.function_name())
            })
            .filter_map(|item| item.arguments.as_deref())
            .flat_map(crate::propose_edit_preview::candidate_texts)
            .any(|(text, complete)| has_paragraph(&text, complete));
        let message_ended = items.iter().any(|item| {
            is_function_call(item)
                || (item.state == StreamItemState::Complete && item.text.is_some())
        });
        Self {
            change,
            message: has_paragraph(&crate::finish_rule::message_text(items), message_ended),
        }
    }
}

/// Whether `text` has a paragraph with its end: a line end, or the end of the text.
fn has_paragraph(text: &str, complete: bool) -> bool {
    let text = text.trim_start();
    text.contains('\n') || (complete && !text.is_empty())
}

#[cfg(test)]
#[path = "first_paragraph_tests.rs"]
mod tests;
