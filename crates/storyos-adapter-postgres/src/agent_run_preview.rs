//! The Run Preview of the Run read (ADR 0109 section 1): the provisional text of the Model
//! Attempt that runs now for the active decision position. It is a display only (section 4).

use serde_json::Value;
use storyos_application::{CreateAgentRunError, ProjectScope};
use storyos_contracts::RunPreviewInspect;
use storyos_core::ToolOperation;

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
    Ok(preview(
        items
            .as_ref()
            .and_then(Value::as_array)
            .map_or(&[], Vec::as_slice),
    ))
}

/// The answer text of the message items in item order, and the started change texts of the
/// newest `propose_edit` call. No reasoning summary and no other Tool arguments.
fn preview(items: &[Value]) -> Option<RunPreviewInspect> {
    let role = |item: &&Value, role: &str| item.get("role").and_then(Value::as_str) == Some(role);
    let answer_text = items
        .iter()
        .filter(|item| role(item, "assistant"))
        .filter_map(|item| stored_field(item, "text"))
        .filter(|text| !text.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n");
    let change_texts = items
        .iter()
        .rev()
        .filter(|item| role(item, "tool"))
        .find(|item| {
            stored_field(item, "name").as_deref()
                == Some(ToolOperation::ProposeEdit.function_name())
        })
        .and_then(|item| stored_field(item, "arguments"))
        .map(|arguments| storyos_core::started_candidate_texts(&arguments))
        .unwrap_or_default();
    let answer_text = (!answer_text.is_empty()).then_some(answer_text);
    let change_texts = change_texts
        .iter()
        .any(|text| !text.is_empty())
        .then_some(change_texts);
    (answer_text.is_some() || change_texts.is_some()).then_some(RunPreviewInspect {
        answer_text,
        change_texts,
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
