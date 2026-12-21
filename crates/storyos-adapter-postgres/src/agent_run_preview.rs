//! The Run Preview of the Run read (ADR 0109): the provisional text of the Model
//! Attempt that runs now for the active decision position. It is a display only.

use serde_json::Value;
use storyos_application::{CreateAgentRunError, ProjectScope};
use storyos_contracts::RunPreviewInspect;
use storyos_core::{NativeStreamItem, RunPreview, StreamItemState};

use crate::model_attempt_items::{ItemText, StoredRole};

use crate::create_agent_run::{agent_run_database_error, agent_run_parse_error};

/// The Run Preview of the successor attempt of `decision_position`, else of its decision attempt.
/// `None` when no text is there. When the Decision of the attempt is stored, the Run Preview has no
/// answer text and no change texts: the result of the Decision shows them. The statement goes after the read of the stored calls of the Run,
/// so a call that this read finds stored is in the Run Timeline of the same Run read.
pub(crate) async fn load(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    run_id: &str,
    decision_position: &str,
) -> Result<Option<RunPreviewInspect>, CreateAgentRunError> {
    let row = client
        .query_opt(
            "SELECT (attempt.payload->'items')::text,
                    ARRAY(SELECT call.call_id
                            FROM storyos.tool_calls AS call
                           WHERE call.owner_user_id = attempt.owner_user_id
                             AND call.project_id = attempt.project_id
                             AND call.model_attempt_id = attempt.model_attempt_id),
                    attempt.decision_id IS NOT NULL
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
    let stored_calls: Vec<String> = (row.as_ref()).map(|row| row.get(1)).unwrap_or_default();
    let decision_stored = (row.as_ref()).is_some_and(|row| row.get::<_, bool>(2));
    let items: Option<Value> = row
        .and_then(|row| row.get::<_, Option<String>>(0))
        .as_deref()
        .map(serde_json::from_str)
        .transpose()
        .map_err(agent_run_parse_error)?;
    let items = preview_items(items.as_ref());
    Ok(
        RunPreview::of_attempt(&items, &stored_calls, decision_stored).map(|preview| {
            RunPreviewInspect {
                answer_text: preview.answer_text,
                change_texts: preview.change_texts,
                work_notes: preview.work_notes,
            }
        }),
    )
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
