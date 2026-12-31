//! The Run Preview (ADR 0109): the provisional text of the Model Attempt that
//! runs now. It is a display only: not a result, not a Proposal, and not evidence.

use crate::tool_exposure::is_function_call;
use crate::work_note::work_note;
use crate::{AgentRunStatus, NativeStreamItem, RunStepLimit, ToolOperation};

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RunPreview {
    pub answer_text: Option<String>,
    /// The text of each started `candidate_text` of each `propose_edit` call by the rule of ADR
    /// 0109, in call order, with no empty lines, as its candidate.
    pub change_texts: Option<Vec<String>>,
    /// The started Work Note, when the first call of the response is not stored (ADR 0172).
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

    /// The Run Preview of the items of one Model Attempt of a RunStep at `limit`, whose calls
    /// `stored_calls` (their `call_id`) are stored and whose calls `resolved_calls` are resolved,
    /// with the stored `decision` of the attempt.
    ///
    /// The message text is the answer when no call can follow it: in the last RunStep, whose
    /// request permits none (ADR 0111), and with a stored Decision and no function call. Else it is
    /// the Work Note until the Run Timeline gives it with its stored call, also beside `finish`,
    /// whose started `answer` is the answer (ADR 0172). A Decision of the Run read that shows the
    /// answer leaves the two out (issue 2524). The change texts are those of each `propose_edit`
    /// call that is not resolved, in call order (ADR 0109), because the results give the Proposal
    /// of a call that settled. `None` when no text is there.
    pub fn of_attempt(
        items: &[NativeStreamItem],
        limit: RunStepLimit,
        stored_calls: &[String],
        resolved_calls: &[String],
        decision: AttemptDecision,
    ) -> Option<Self> {
        let calls = |operation: ToolOperation| {
            (items.iter()).filter(move |item| {
                is_function_call(item) && item.name.as_deref() == Some(operation.function_name())
            })
        };
        let listed = |item: &NativeStreamItem, ids: &[String]| {
            (item.call_id.as_ref()).is_some_and(|id| ids.contains(id))
        };
        let first_call = items.iter().find(|item| is_function_call(item));
        let (answer_text, work_note) = match (decision, limit, first_call) {
            (AttemptDecision::Shown, _, _) => (None, None),
            (AttemptDecision::Absent | AttemptDecision::NotShown, RunStepLimit::Last, _)
            | (AttemptDecision::NotShown, RunStepLimit::Open, None) => {
                (Some(crate::finish_rule::message_text(items)), None)
            }
            (AttemptDecision::Absent | AttemptDecision::NotShown, RunStepLimit::Open, _) => (
                (calls(ToolOperation::Finish).next())
                    .and_then(|item| item.arguments.as_deref())
                    .and_then(crate::propose_edit_preview::started_answer),
                match first_call {
                    Some(call) if listed(call, stored_calls) => None,
                    Some(_) | None => work_note(items),
                },
            ),
        };
        let answer_text = answer_text.filter(|text| !text.is_empty());
        let change_texts: Vec<String> = calls(ToolOperation::ProposeEdit)
            .filter(|item| !listed(item, resolved_calls))
            .filter_map(|item| item.arguments.as_deref())
            .flat_map(crate::propose_edit_preview::started_candidate_texts)
            .map(|text| crate::accept_proposal::without_empty_lines(&text))
            .collect();
        let has_text = answer_text.is_some()
            || change_texts.iter().any(|text| !text.is_empty())
            || work_note.is_some();
        has_text.then(|| Self {
            answer_text,
            change_texts: (!change_texts.is_empty()).then_some(change_texts),
            work_notes: work_note.map(|note| vec![note]),
        })
    }
}

/// The stored Decision of the Model Attempt of a Run Preview, beside the Decision of the Run read.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AttemptDecision {
    /// The attempt has no Decision: the model can still write.
    Absent,
    /// The Run read gives another Decision (the `prose_change` of an earlier Proposal of the Run),
    /// or one that shows no text (a `tool_request`, also of a `finish` call before the Run settles).
    NotShown,
    /// The Run read gives the `advisory` of the attempt: it shows the answer.
    Shown,
}

#[cfg(test)]
#[path = "run_preview_tests.rs"]
mod tests;
