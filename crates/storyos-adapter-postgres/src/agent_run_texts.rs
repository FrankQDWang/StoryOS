//! The texts of the responses of a Run of the author: each Work Note (ADR 0172) and each Kept Text
//! (ADR 0177). A response with a stored call has its text at a call, and another response has it
//! only in its items.

use serde_json::Value;
use storyos_application::{
    CallPlace, CreateAgentRunError, PlacedKeptText, PlacedWorkNote, ProjectScope,
};
use storyos_core::{AgentRunKind, TextCall, ToolCallState};

use crate::create_agent_run::{agent_run_database_error, agent_run_parse_error};

/// The rows `(model_attempt_id, decision_position, call_position, tool_call_id, work_note, items,
/// calls)` of the RunSteps of the Run `$run`, each of its successor attempt, else of its decision
/// attempt: one row for each stored call with a text, which is the first call in each Run from
/// ADR 0172 on, or one row for a response with no stored call. `calls` has the facts of a `TextCall`
/// for each stored call. `items` has the messages of a response with no stored call: the ones that
/// the response confirmed, and the ones that only its stream gave.
macro_rules! response_text_rows {
    ($owner:literal, $project:literal, $run:literal) => {
        concat!(
            "SELECT attempt.model_attempt_id, attempt.decision_position, noted.call_position,
                    noted.tool_call_id, noted.work_note,
                    CASE WHEN noted.tool_call_id IS NULL THEN jsonb_build_array(
                      jsonb_path_query_array(attempt.payload,
                        '$.items[*] ? (@.role == \"assistant\")'),
                      jsonb_path_query_array(attempt.payload,
                        '$.unconfirmed_stream_items[*] ? (@.role == \"assistant\")')) END AS items,
                    (SELECT COALESCE(jsonb_agg(jsonb_build_array(
                                       call.function_name, call.state, call.refusal,
                                       call.arguments ? 'answer')), '[]'::jsonb)
                       FROM storyos.tool_calls AS call
                      WHERE (call.owner_user_id, call.project_id, call.model_attempt_id) =
                            (attempt.owner_user_id, attempt.project_id, attempt.model_attempt_id)
                    ) AS calls
               FROM storyos.model_attempts AS attempt
               LEFT JOIN storyos.tool_calls AS noted
                 ON (noted.owner_user_id, noted.project_id, noted.model_attempt_id) =
                    (attempt.owner_user_id, attempt.project_id, attempt.model_attempt_id)
                AND noted.work_note IS NOT NULL
              WHERE (attempt.owner_user_id, attempt.project_id, attempt.run_id) =
                    (",
            $owner,
            ", ",
            $project,
            ", ",
            $run,
            ")
                AND (attempt.attempt_role = 'successor'
                     OR (attempt.attempt_role = 'decision' AND NOT EXISTS (
                           SELECT 1 FROM storyos.model_attempts AS successor
                            WHERE (successor.owner_user_id, successor.project_id, successor.run_id,
                                   successor.attempt_role, successor.decision_position) =
                                  (attempt.owner_user_id, attempt.project_id, attempt.run_id,
                                   'successor', attempt.decision_position))))
                AND (noted.tool_call_id IS NOT NULL OR NOT EXISTS (
                       SELECT 1 FROM storyos.tool_calls AS call
                        WHERE (call.owner_user_id, call.project_id, call.model_attempt_id) =
                              (attempt.owner_user_id, attempt.project_id,
                               attempt.model_attempt_id)))"
        )
    };
}
pub(crate) use response_text_rows;

/// The text of a response.
pub(crate) enum ResponseText {
    WorkNote(String),
    /// A text for the author by the Core rule `text_is_for_author`.
    ForAuthor(String),
}

impl ResponseText {
    /// The text from the columns `work_note`, `items`, and `calls` of `response_text_rows`, as JSON
    /// texts. `None` when the response has no text.
    pub(crate) fn of_columns(
        work_note: Option<String>,
        items: Option<&str>,
        calls: &str,
    ) -> Result<Option<Self>, CreateAgentRunError> {
        let text = match items {
            None => work_note,
            Some(items) => {
                let sources: [Value; 2] =
                    serde_json::from_str(items).map_err(agent_run_parse_error)?;
                sources.iter().find_map(|items| {
                    storyos_core::stored_work_note(
                        AgentRunKind::Author,
                        &crate::agent_run_preview::preview_items(Some(items)),
                    )
                })
            }
        };
        let Some(text) = text else {
            return Ok(None);
        };
        let calls: Vec<(String, String, Option<String>, bool)> =
            serde_json::from_str(calls).map_err(agent_run_parse_error)?;
        let calls = (calls.iter())
            .map(|(function_name, state, refusal, has_answer)| {
                Ok(TextCall {
                    function_name,
                    state: ToolCallState::parse(state)
                        .ok_or_else(crate::agent_run_tool_call::damaged_call)?,
                    refusal: refusal.as_deref(),
                    has_answer: *has_answer,
                })
            })
            .collect::<Result<Vec<_>, CreateAgentRunError>>()?;
        Ok(Some(match storyos_core::text_is_for_author(&calls) {
            true => Self::ForAuthor(text),
            false => Self::WorkNote(text),
        }))
    }
}

/// The Work Notes and the Kept Texts of a Run, in the order of their RunSteps.
#[derive(Default)]
pub(crate) struct RunTexts {
    pub(crate) notes: Vec<PlacedWorkNote>,
    pub(crate) kept: Vec<PlacedKeptText>,
}

/// The texts of the Run `run_id`. `previewed` is the active RunStep of a Run that works: the Run
/// Preview gives its text until a call is stored.
pub(crate) async fn load(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    run_id: &str,
    previewed: Option<&str>,
) -> Result<RunTexts, CreateAgentRunError> {
    let rows = client
        .query(
            concat!(
                "SELECT response.model_attempt_id::text, response.decision_position::text,
                        response.call_position::text, response.tool_call_id::text,
                        response.work_note, response.items::text, response.calls::text
                   FROM (",
                response_text_rows!("$1::text::uuid", "$2::text::uuid", "$3::text::uuid"),
                "
                     AND (noted.tool_call_id IS NOT NULL
                          OR attempt.decision_position IS DISTINCT FROM $4::text::numeric)
                   ) AS response
                  ORDER BY response.decision_position, response.call_position"
            ),
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
                &previewed,
            ],
        )
        .await
        .map_err(agent_run_database_error)?;
    let mut texts = RunTexts::default();
    for row in rows {
        let decision_position =
            (row.get::<_, &str>(/*idx*/ 1).parse()).map_err(agent_run_parse_error)?;
        let text =
            ResponseText::of_columns(row.get(/*idx*/ 4), row.get(/*idx*/ 5), row.get(/*idx*/ 6))?;
        let call = row
            .get::<_, Option<&str>>(/*idx*/ 2)
            .zip(row.get(/*idx*/ 3));
        match (text, call) {
            (Some(ResponseText::ForAuthor(text)), _) => texts.kept.push(PlacedKeptText {
                decision_position,
                model_attempt_id: row.get(/*idx*/ 0),
                text,
            }),
            (Some(ResponseText::WorkNote(text)), Some((call_position, tool_call_id))) => {
                texts.notes.push(PlacedWorkNote {
                    place: CallPlace {
                        decision_position,
                        call_position: call_position.parse().map_err(agent_run_parse_error)?,
                    },
                    tool_call_id,
                    text,
                });
            }
            (Some(ResponseText::WorkNote(_)) | None, _) => {}
        }
    }
    Ok(texts)
}

#[cfg(test)]
#[path = "agent_run_texts_tests.rs"]
mod tests;
