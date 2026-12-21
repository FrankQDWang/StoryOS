//! The Run Preview (ADR 0109): the provisional text of the Model Attempt that
//! runs now. It is a display only: not a result, not a Proposal, and not evidence.

use crate::{
    AgentRunStatus, FUNCTION_CALL_NATIVE_TYPE, NativeStreamItem, StreamItemRole, ToolOperation,
};

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RunPreview {
    pub answer_text: Option<String>,
    /// The text of each started `candidate_text` of the newest `propose_edit` call, in item order.
    pub change_texts: Option<Vec<String>>,
    /// The started Work Note of each function call that is not stored, in the order of the calls
    /// (ADR 0144, issue 2524). A call with no note gives none.
    pub work_notes: Option<Vec<String>>,
}

impl RunPreview {
    /// Whether the Run read of a Run in `status` gives a Run Preview: only while the Run works.
    pub fn shown_for(status: AgentRunStatus) -> bool {
        match status {
            AgentRunStatus::Queued
            | AgentRunStatus::Claimed
            | AgentRunStatus::Waiting
            | AgentRunStatus::Paused => true,
            AgentRunStatus::Completed | AgentRunStatus::Refused | AgentRunStatus::Cancelled => {
                false
            }
        }
    }

    /// The Run Preview of the items of one Model Attempt whose calls `stored_calls` (their
    /// `call_id`) are stored, with `decision_stored` when the Decision of the attempt is stored.
    /// It gives the text of the message items while the attempt has no function call item, else
    /// the started `answer` of its first `finish` call, the only one that can count (ADR 0111): a
    /// text beside a function call reaches the author in no place (issue 2524). It also gives the
    /// change texts of the newest `propose_edit` call, and the Work Note of each function call in
    /// call order (ADR 0144). No reasoning summary, no refusal, no JSON syntax, and no other Tool
    /// arguments. The Run Timeline gives the Work Note of a stored call, so the Run Preview gives
    /// no Work Note of a stored call (issue 2524, finding 10). When the Decision is stored, the
    /// result of the Decision shows its answer and its Proposals, so the Run Preview gives no
    /// answer text and no change texts. `None` when no text is there.
    pub fn of_attempt(
        items: &[NativeStreamItem],
        stored_calls: &[String],
        decision_stored: bool,
    ) -> Option<Self> {
        let is_function_call = |item: &&NativeStreamItem| {
            item.role == StreamItemRole::Tool
                && item.native_type.as_deref() == Some(FUNCTION_CALL_NATIVE_TYPE)
        };
        let is_call = |item: &&NativeStreamItem, operation: ToolOperation| {
            is_function_call(item) && item.name.as_deref() == Some(operation.function_name())
        };
        let newest_call = |operation: ToolOperation| {
            (items.iter().rev())
                .find(|item| is_call(item, operation))
                .and_then(|item| item.arguments.as_deref())
        };
        // The message text is the final answer only of a response with no function call (ADR
        // 0142).
        let answer_text = match items.iter().any(|item| is_function_call(&item)) {
            false => crate::message_text(items),
            true => (items.iter())
                .find(|item| is_call(item, ToolOperation::Finish))
                .and_then(|item| item.arguments.as_deref())
                .and_then(crate::propose_edit_preview::started_answer)
                .unwrap_or_default(),
        };
        let answer_text = if decision_stored {
            String::new()
        } else {
            answer_text
        };
        let change_texts = newest_call(ToolOperation::ProposeEdit)
            .filter(|_| !decision_stored)
            .map(crate::propose_edit_preview::started_candidate_texts)
            .unwrap_or_default();
        let work_notes: Vec<String> = (items.iter())
            .filter(is_function_call)
            .filter(|item| !(item.call_id.as_ref()).is_some_and(|id| stored_calls.contains(id)))
            .filter_map(|item| item.arguments.as_deref())
            .filter_map(crate::propose_edit_preview::started_note)
            .filter(|note| !note.trim().is_empty())
            .collect();
        let has_text = !answer_text.is_empty()
            || change_texts.iter().any(|text| !text.is_empty())
            || !work_notes.is_empty();
        has_text.then(|| Self {
            answer_text: (!answer_text.is_empty()).then_some(answer_text),
            change_texts: (!change_texts.is_empty()).then_some(change_texts),
            work_notes: (!work_notes.is_empty()).then_some(work_notes),
        })
    }
}

#[cfg(test)]
#[path = "run_preview_tests.rs"]
mod tests;
