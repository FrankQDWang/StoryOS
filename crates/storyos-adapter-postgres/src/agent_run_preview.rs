//! The Run Preview of the Run read (ADR 0109): the provisional text of the Model
//! Attempt that runs now for the active decision position. It is a display only.

use serde_json::Value;
use storyos_application::{CreateAgentRunError, ProjectScope};
use storyos_contracts::RunPreviewInspect;
use storyos_core::{NativeStreamItem, RunPreview, StreamItemRole, StreamItemState};

use crate::create_agent_run::{agent_run_database_error, agent_run_parse_error};

/// The Run Preview of the successor attempt of `decision_position`, else of its decision attempt.
/// `None` when no text is there.
pub(crate) async fn load(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    run_id: &str,
    decision_position: &str,
) -> Result<Option<RunPreviewInspect>, CreateAgentRunError> {
    let row = client
        .query_opt(
            "SELECT (payload->'items')::text
               FROM storyos.model_attempts
              WHERE owner_user_id = $1::text::uuid
                AND project_id = $2::text::uuid
                AND run_id = $3::text::uuid
                AND decision_position = $4::text::numeric
                AND attempt_role IN ('decision', 'successor')
              ORDER BY attempt_role = 'successor' DESC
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
    let items: Option<Value> = row
        .and_then(|row| row.get::<_, Option<String>>(0))
        .as_deref()
        .map(serde_json::from_str)
        .transpose()
        .map_err(agent_run_parse_error)?;
    let items = preview_items(items.as_ref());
    Ok(
        RunPreview::of_items(&items).map(|preview| RunPreviewInspect {
            answer_text: preview.answer_text,
            change_texts: preview.change_texts,
        }),
    )
}

/// The items of the stored `items` value that the Run Preview reads.
pub(crate) fn preview_items(items: Option<&Value>) -> Vec<NativeStreamItem> {
    (items.and_then(Value::as_array).into_iter())
        .flatten()
        .filter_map(stored_item)
        .collect()
}

/// The fields of one stored item that the Run Preview reads, in their original form. `None` for
/// an item with an unknown role.
fn stored_item(item: &Value) -> Option<NativeStreamItem> {
    Some(NativeStreamItem {
        item_id: stored_field(item, "item_id").unwrap_or_default(),
        role: match item.get("role").and_then(Value::as_str) {
            Some("assistant") => StreamItemRole::Assistant,
            Some("tool") => StreamItemRole::Tool,
            _ => return None,
        },
        state: StreamItemState::Provisional,
        text: stored_field(item, "text"),
        summary: None,
        call_id: None,
        arguments: stored_field(item, "arguments"),
        refusal: None,
        native_type: stored_field(item, "native_type"),
        name: stored_field(item, "name"),
    })
}

/// The original text of one stored item field. A field that `escaped_fields` names is in the
/// escaped form of `agent_run_observation::storable_text`.
fn stored_field(item: &Value, field: &str) -> Option<String> {
    let text = item.get(field)?.as_str()?;
    let escaped = item
        .get("escaped_fields")
        .and_then(Value::as_array)
        .is_some_and(|fields| fields.iter().any(|name| name == field));
    if !escaped {
        return Some(text.to_owned());
    }
    let mut original = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(index) = rest.find('\\') {
        original.push_str(&rest[..index]);
        rest = &rest[index..];
        let (decoded, length) = if rest.starts_with("\\\\") {
            ('\\', 2)
        } else if rest.starts_with("\\u0000") {
            ('\0', 6)
        } else {
            ('\\', 1)
        };
        original.push(decoded);
        rest = &rest[length..];
    }
    original.push_str(rest);
    Some(original)
}

#[cfg(test)]
#[path = "agent_run_preview_tests.rs"]
mod tests;
