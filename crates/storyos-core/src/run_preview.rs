//! The Run Preview (ADR 0109): the provisional text of the Model Attempt that
//! runs now. It is a display only: not a result, not a Proposal, and not evidence.

use crate::{
    AgentRunStatus, FUNCTION_CALL_NATIVE_TYPE, NativeStreamItem, StreamItemRole, ToolOperation,
};

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RunPreview {
    pub answer_text: Option<String>,
    /// The text of each started `candidate_text` of one `propose_edit` call by the rule of ADR
    /// 0109, in item order.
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
    /// `call_id`) are stored and whose calls `refused_calls` are refused, beside a Run read whose
    /// Decision `shown` gives a text of this attempt. The answer text is the answer of the attempt
    /// by the rule of ADR 0142. It also gives the change texts of the newest `propose_edit` call
    /// that is not refused (issue 2527), and the Work Note of each function call in
    /// call order that is not stored, because the Run Timeline gives the note of a stored call
    /// (ADR 0144). No reasoning summary, no refusal, no JSON syntax, and no other Tool arguments.
    /// A text that the Decision of the read gives is not in the Run Preview (issue 2524). `None`
    /// when no text is there.
    pub fn of_attempt(
        items: &[NativeStreamItem],
        stored_calls: &[String],
        refused_calls: &[String],
        shown: DecisionShows,
    ) -> Option<Self> {
        let is_function_call = |item: &&NativeStreamItem| {
            item.role == StreamItemRole::Tool
                && item.native_type.as_deref() == Some(FUNCTION_CALL_NATIVE_TYPE)
        };
        let is_call = |item: &&NativeStreamItem, operation: ToolOperation| {
            is_function_call(item) && item.name.as_deref() == Some(operation.function_name())
        };
        // The message text is the final answer only of a response with no function call (ADR
        // 0142).
        let answer_text = match (shown, items.iter().any(|item| is_function_call(&item))) {
            (DecisionShows::Answer, _) => String::new(),
            (_, false) => crate::message_text(items),
            (_, true) => (items.iter())
                .find(|item| is_call(item, ToolOperation::Finish))
                .and_then(|item| item.arguments.as_deref())
                .and_then(crate::propose_edit_preview::started_answer)
                .unwrap_or_default(),
        };
        let refused = |item: &&NativeStreamItem| {
            (item.call_id.as_ref()).is_some_and(|id| refused_calls.contains(id))
        };
        let change_texts = (items.iter().rev())
            .find(|item| is_call(item, ToolOperation::ProposeEdit) && !refused(item))
            .and_then(|item| item.arguments.as_deref())
            .filter(|_| shown != DecisionShows::Changes)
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

/// What the Decision of a Run read gives of the texts of the Model Attempt of its Run Preview.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DecisionShows {
    /// The Decision of the read is not of this attempt, or it shows no text of it (for example a
    /// `tool_request`, also of a `finish` call before the Run settles).
    Nothing,
    /// The Decision of the read is the `advisory` of this attempt: it shows the answer.
    Answer,
    /// The Decision of the read is the `prose_change` of this attempt: its Proposals show the
    /// change texts.
    Changes,
}

#[cfg(test)]
#[path = "run_preview_tests.rs"]
mod tests;
