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
    /// The started Work Note of the newest function call (ADR 0144).
    pub work_note: Option<String>,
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

    /// The Run Preview of the items of one Model Attempt: the text of its message items in item
    /// order and then the started `answer` of its first `finish` call, the only one that can
    /// count (ADR 0111), the change texts of its newest `propose_edit` function call, and the
    /// Work Note of its newest function call (ADR 0144). No reasoning summary, no refusal, no
    /// JSON syntax, and no other Tool arguments. `None` when no text is there.
    pub fn of_items(items: &[NativeStreamItem]) -> Option<Self> {
        Self::of_attempt(items, &[])
    }

    /// The Run Preview of the items of one Model Attempt whose calls `stored_calls` (their
    /// `call_id`) are stored. The Run Timeline gives the Work Note of a stored call, so the Run
    /// Preview gives no Work Note when the newest function call is stored.
    pub fn of_attempt(items: &[NativeStreamItem], stored_calls: &[String]) -> Option<Self> {
        let is_call = |item: &&NativeStreamItem, operation: ToolOperation| {
            item.role == StreamItemRole::Tool
                && item.native_type.as_deref() == Some(FUNCTION_CALL_NATIVE_TYPE)
                && item.name.as_deref() == Some(operation.function_name())
        };
        let newest_call = |operation: ToolOperation| {
            (items.iter().rev())
                .find(|item| is_call(item, operation))
                .and_then(|item| item.arguments.as_deref())
        };
        let answer = (items.iter())
            .find(|item| is_call(item, ToolOperation::Finish))
            .and_then(|item| item.arguments.as_deref())
            .and_then(crate::propose_edit_preview::started_answer);
        // The message text is also the final answer of a response with no function call (ADR
        // 0142).
        let answer_text = [crate::message_text(items), answer.unwrap_or_default()]
            .into_iter()
            .filter(|text| !text.is_empty())
            .collect::<Vec<_>>()
            .join("\n\n");
        let change_texts = newest_call(ToolOperation::ProposeEdit)
            .map(crate::propose_edit_preview::started_candidate_texts)
            .unwrap_or_default();
        let work_note = (items.iter().rev())
            .find(|item| {
                item.role == StreamItemRole::Tool
                    && item.native_type.as_deref() == Some(FUNCTION_CALL_NATIVE_TYPE)
            })
            .filter(|item| !(item.call_id.as_ref()).is_some_and(|id| stored_calls.contains(id)))
            .and_then(|item| item.arguments.as_deref())
            .and_then(crate::propose_edit_preview::started_note)
            .filter(|note| !note.trim().is_empty());
        let has_text = !answer_text.is_empty()
            || change_texts.iter().any(|text| !text.is_empty())
            || work_note.is_some();
        has_text.then(|| Self {
            answer_text: (!answer_text.is_empty()).then_some(answer_text),
            change_texts: (!change_texts.is_empty()).then_some(change_texts),
            work_note,
        })
    }
}

#[cfg(test)]
#[path = "run_preview_tests.rs"]
mod tests;
