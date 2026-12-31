//! The Run Preview of the Run read (ADR 0109): the provisional text of the Model
//! Attempt that runs now for the active decision position. It is a display only.

use serde_json::Value;
use storyos_application::{AgentRunDecisionInspect, CreateAgentRunError, ProjectScope};
use storyos_contracts::RunPreviewInspect;
use storyos_core::{
    AgentRunKind, AttemptDecision, NativeStreamItem, RunPreview, RunStepLimit, StreamItemState,
};

use crate::model_attempt_items::{ItemText, StoredRole};

use crate::create_agent_run::{agent_run_database_error, agent_run_parse_error};

/// The stored parts of the Run Preview of one Model Attempt: the limit of its RunStep, its items, the
/// `call_id` of each of its stored calls and of each of its resolved calls, and its stored Decision.
pub(crate) struct LoadedPreview {
    limit: RunStepLimit,
    items: Vec<NativeStreamItem>,
    stored_calls: Vec<String>,
    resolved_calls: Vec<String>,
    decision_id: Option<String>,
}

/// The stored parts of the Run Preview of the successor attempt of `decision_position`, else of its
/// decision attempt. The statement goes after the read of the stored calls of the Run, so a call
/// that this read finds stored is in the Run Timeline of the same Run read.
pub(crate) async fn load(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    run_id: &str,
    decision_position: &str,
) -> Result<Option<LoadedPreview>, CreateAgentRunError> {
    let row = client
        .query_opt(
            "SELECT (attempt.payload->'items')::text,
                    ARRAY(SELECT call.call_id
                            FROM storyos.tool_calls AS call
                           WHERE call.owner_user_id = attempt.owner_user_id
                             AND call.project_id = attempt.project_id
                             AND call.model_attempt_id = attempt.model_attempt_id),
                    ARRAY(SELECT call.call_id
                            FROM storyos.tool_calls AS call
                           WHERE call.owner_user_id = attempt.owner_user_id
                             AND call.project_id = attempt.project_id
                             AND call.model_attempt_id = attempt.model_attempt_id
                             AND call.state NOT IN ('pending', 'dispatched')),
                    attempt.decision_id::text
               FROM storyos.model_attempts AS attempt
              WHERE attempt.owner_user_id = $1::text::uuid
                AND attempt.project_id = $2::text::uuid
                AND attempt.run_id = $3::text::uuid
                AND attempt.decision_position = $4::text::numeric
                AND attempt.attempt_role IN ('decision', 'successor')
              ORDER BY attempt.attempt_role = 'successor' DESC
              LIMIT 1",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
                &decision_position,
            ],
        )
        .await
        .map_err(agent_run_database_error)?;
    let Some(row) = row else {
        return Ok(None);
    };
    let items: Option<Value> = (row.get::<_, Option<String>>(0))
        .as_deref()
        .map(serde_json::from_str)
        .transpose()
        .map_err(agent_run_parse_error)?;
    // Only the read of a Run of the author has a Run Preview.
    let limit = (decision_position.parse())
        .map(|position| AgentRunKind::Author.run_step_limit(position))
        .map_err(agent_run_parse_error)?;
    Ok(Some(LoadedPreview {
        limit,
        items: preview_items(items.as_ref()),
        stored_calls: row.get(1),
        resolved_calls: row.get(2),
        decision_id: row.get(3),
    }))
}

/// The Run Preview of `loaded` beside the public Decision `decision` of the same Run read, or
/// `None` when no text is there.
pub(crate) fn inspect(
    loaded: LoadedPreview,
    decision: &AgentRunDecisionInspect,
) -> Option<RunPreviewInspect> {
    let decision = match (&loaded.decision_id, decision) {
        (None, _) => AttemptDecision::Absent,
        (Some(of_attempt), AgentRunDecisionInspect::Advisory { decision_id, .. })
            if of_attempt == decision_id =>
        {
            AttemptDecision::Shown
        }
        (Some(_), _) => AttemptDecision::NotShown,
    };
    RunPreview::of_attempt(
        &loaded.items,
        loaded.limit,
        &loaded.stored_calls,
        &loaded.resolved_calls,
        decision,
    )
    .map(|preview| RunPreviewInspect {
        answer_text: preview.answer_text,
        change_texts: preview.change_texts,
        work_notes: preview.work_notes,
    })
}

/// The items of the stored `items` value that the Run Preview reads, with the original text of
/// each field. An item with an unknown role gives no item.
pub(crate) fn preview_items(items: Option<&Value>) -> Vec<NativeStreamItem> {
    crate::model_attempt_items::items_of(items)
        .filter_map(|item| {
            let text = |field: Option<ItemText>| field.map(|text| text.original().into_owned());
            Some(NativeStreamItem {
                role: match item.role? {
                    StoredRole::Known(role) => role,
                    StoredRole::Other(_) => return None,
                },
                item_id: text(item.item_id).unwrap_or_default(),
                state: StreamItemState::Provisional,
                text: text(item.text),
                summary: None,
                call_id: text(item.call_id),
                arguments: text(item.arguments),
                refusal: None,
                native_type: text(item.native_type),
                name: text(item.name),
            })
        })
        .collect()
}

#[cfg(test)]
#[path = "agent_run_preview_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "agent_run_preview_change_tests.rs"]
mod change_tests;

#[cfg(test)]
#[path = "agent_run_work_note_tests.rs"]
mod work_note_tests;
