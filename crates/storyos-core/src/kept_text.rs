//! The Kept Text (ADR 0176): the text of a response of a Run of the author with no Tool call after it
//! that is not the final answer of a completed Run.

use crate::{ToolCallState, ToolOperation};

/// The refusal of a pending call at the cancellation of its Run.
pub const RUN_CANCELLED_REFUSAL: &str = "run_cancelled";

/// One stored call of the response of a text.
#[derive(Clone, Copy, Debug)]
pub struct TextCall<'a> {
    pub function_name: &'a str,
    pub state: ToolCallState,
    pub refusal: Option<&'a str>,
    /// Whether the call has the argument `answer`: then the text beside it is no answer (ADR 0174).
    pub has_answer: bool,
}

impl TextCall<'_> {
    fn refused(&self) -> bool {
        self.state == ToolCallState::Refused && self.refusal != Some(RUN_CANCELLED_REFUSAL)
    }
}

/// Whether the text of a response with the stored `calls` is for the author and not progress of the
/// work: no call is stored, or the `finish` call ends the Run, or would end it without a
/// cancellation or a steering input.
pub fn text_is_for_author(calls: &[TextCall<'_>]) -> bool {
    calls.is_empty()
        || (!calls.iter().any(TextCall::refused)
            && calls.iter().any(|call| {
                call.function_name == ToolOperation::Finish.function_name() && !call.has_answer
            }))
}

#[cfg(test)]
#[path = "kept_text_tests.rs"]
mod tests;
