//! Whether the model has written the first paragraph of a text for the author. The stream of a response
//! asks it after each part, so the store can keep the time.

use crate::tool_exposure::is_function_call;
use crate::{NativeStreamItem, StreamItemRole, StreamItemState, ToolOperation};

/// The texts of one response whose first paragraph is complete.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct FirstParagraphs {
    /// A `candidate_text` of a `propose_edit` call.
    pub change: bool,
    /// The text of a message, which is a Work Note or the final answer (ADR 0172).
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
        // The next item shows that a message with no final state is at its end.
        let message = (items.iter().enumerate())
            .filter(|(_, item)| item.role == StreamItemRole::Assistant)
            .any(|(index, item)| {
                let ended = item.state == StreamItemState::Complete || index + 1 < items.len();
                (item.text.as_deref()).is_some_and(|text| has_paragraph(text, ended))
            });
        Self { change, message }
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
