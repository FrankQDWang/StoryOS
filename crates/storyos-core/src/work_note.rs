//! The Work Note (ADR 0172): the text that the model writes for the author beside the calls of a
//! response of a Run of the author.

use crate::{AgentRunKind, NativeStreamItem};

/// The text that the first stored call of the complete response `items` of a Run of `kind` keeps:
/// the Work Note, or the final answer when a `finish` call of the response ends the Run (ADR 0174).
/// A Subrun and a background Run have none, because no author reads their work while it runs.
pub fn stored_work_note(kind: AgentRunKind, items: &[NativeStreamItem]) -> Option<String> {
    match kind {
        AgentRunKind::Author => work_note(items),
        AgentRunKind::Subrun
        | AgentRunKind::MemoryCapture
        | AgentRunKind::MemoryConsolidation
        | AgentRunKind::IntentPass => None,
    }
}

/// The Work Note of the items of one response, complete or started: its message text, also beside
/// `finish`. A text of white space is none. The store cannot keep U+0000, so U+FFFD replaces it.
///
/// Before the first call the result is a started note. A complete text with no call is the final
/// answer (ADR 0111), so a caller asks only for a response that has a call or that still grows.
pub(crate) fn work_note(items: &[NativeStreamItem]) -> Option<String> {
    let text = crate::finish_rule::message_text(items).replace('\0', "\u{fffd}");
    (!crate::is_blank_answer(&text)).then_some(text)
}

#[cfg(test)]
#[path = "work_note_tests.rs"]
mod tests;
