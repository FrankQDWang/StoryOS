//! The final answer of a Run at its active RunStep (ADR 0111): the answer of the `finish` call that
//! counted, or the text of the `advisory` Decision of a response with no
//! function call: a text before the last RunStep, or the text of the last RunStep. Each
//! reader of the final answer reads it from `final_answer_rows` or `counted_finish_rows`, so the
//! two sources, the selection of one `finish` call, and the blank rule stay in one place. A later
//! request and the admission of a branch read `turn_answer_rows`, which also takes the summary of
//! an accepted result (ADR 0174).

use storyos_application::{AgentRunDecisionInspect, CreateAgentRunError, ProjectScope};

use crate::create_agent_run::agent_run_database_error;

/// The SQL pattern of a blank answer: only characters with the Unicode property `White_Space`,
/// as `storyos_core::is_blank_answer` (ADR 0111). The pattern names each character, so
/// the database locale does not change it.
macro_rules! blank_answer_pattern {
    () => {
        "'^[\\t-\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]*$'"
    };
}
pub(crate) use blank_answer_pattern;

/// The row `(model_attempt_id, decision_id, answer, answer_is_text, arguments, decision_position,
/// call_position)` of the `finish` call that counted in the active RunStep of the Run with the
/// alias `$run`. A `finish` call counts when it settled and no other call of its response was
/// refused (ADR 0111). When a response has more than one `finish` call, only the first in item
/// order can count, so each reader gets the same answer. The answer is the argument `answer`, or
/// for a call with no such argument the text that the first call of its response keeps (ADR 0174).
/// Then `answer_is_text` is true, and that text is no Work Note. The answer can be blank.
macro_rules! counted_finish_rows {
    ($run:literal) => {
        concat!(
            "SELECT finish.model_attempt_id, finish.decision_id,
                    COALESCE(finish.arguments ->> 'answer',
                             (SELECT first.work_note FROM storyos.tool_calls AS first
                               WHERE (first.owner_user_id, first.project_id,
                                      first.model_attempt_id, first.call_position) =
                                     (finish.owner_user_id, finish.project_id,
                                      finish.model_attempt_id, 0)),
                             '') AS answer,
                    NOT finish.arguments ? 'answer' AS answer_is_text,
                    finish.arguments,
                    finish.decision_position, finish.call_position
               FROM storyos.tool_calls AS finish
              WHERE (finish.owner_user_id, finish.project_id, finish.run_id) =
                    (",
            $run,
            ".owner_user_id, ",
            $run,
            ".project_id, ",
            $run,
            ".run_id)
                AND finish.decision_position = ",
            $run,
            ".active_decision_position
                AND finish.function_name = 'finish' AND finish.state = 'settled'
                AND NOT EXISTS (
                  SELECT 1 FROM storyos.tool_calls AS earlier
                   WHERE (earlier.owner_user_id, earlier.project_id, earlier.model_attempt_id) =
                         (finish.owner_user_id, finish.project_id, finish.model_attempt_id)
                     AND earlier.function_name = 'finish'
                     AND earlier.call_position < finish.call_position)
                AND NOT EXISTS (
                  SELECT 1 FROM storyos.tool_calls AS refused
                   WHERE (refused.owner_user_id, refused.project_id, refused.model_attempt_id) =
                         (finish.owner_user_id, finish.project_id, finish.model_attempt_id)
                     AND refused.state = 'refused')"
        )
    };
}
pub(crate) use counted_finish_rows;

/// The rows `(model_attempt_id, text)` of the final answer of the Run with the alias `$run` at
/// its active RunStep: the text of the selected `advisory` Decision of a response with no function
/// call, or the answer of the `finish` call that counted when that answer is not blank. A blank
/// answer gives no row, as a response with no text gives no Decision.
macro_rules! final_answer_rows {
    ($run:literal) => {
        concat!(
            "SELECT attempt.model_attempt_id, attempt.payload #>> '{decision,text}' AS text
               FROM storyos.model_attempts AS attempt
              WHERE (attempt.owner_user_id, attempt.project_id, attempt.run_id) =
                    (",
            $run,
            ".owner_user_id, ",
            $run,
            ".project_id, ",
            $run,
            ".run_id)
                AND attempt.attempt_role IN ('decision', 'successor')
                AND attempt.decision_position = ",
            $run,
            ".active_decision_position
                AND attempt.payload #>> '{decision,kind}' = 'advisory'
                AND attempt.payload #> '{decision,selected}' = 'true'::jsonb
             UNION ALL
             SELECT counted.model_attempt_id, counted.answer
               FROM (",
            $crate::agent_run_final_answer::counted_finish_rows!($run),
            ") AS counted
              WHERE counted.answer !~ ",
            $crate::agent_run_final_answer::blank_answer_pattern!()
        )
    };
}
pub(crate) use final_answer_rows;

/// The row `(model_attempt_id, text)` of what the assistant gave in the turn of the completed Run
/// with the alias `$run`: its final answer text, or else the `summary` of its last accepted
/// result, which can be empty (ADR 0174). A later request sends this text, and a branch can start
/// only after a Run with it. `$functions` is the SQL text array `AUTHOR_RESULT_FUNCTIONS`.
macro_rules! turn_answer_rows {
    ($run:literal, $functions:literal) => {
        concat!(
            "SELECT given.model_attempt_id, given.text
               FROM (SELECT final.model_attempt_id, final.text, true AS written,
                            0::numeric AS step, 0::numeric AS place
                       FROM (",
            $crate::agent_run_final_answer::final_answer_rows!($run),
            ") AS final
                      WHERE COALESCE(final.text, '') <> ''
                     UNION ALL
                     SELECT accepted.model_attempt_id, accepted.arguments ->> 'summary', false,
                            accepted.decision_position, accepted.call_position
                       FROM storyos.tool_calls AS accepted
                      WHERE (accepted.owner_user_id, accepted.project_id, accepted.run_id) = (",
            $run,
            ".owner_user_id, ",
            $run,
            ".project_id, ",
            $run,
            ".run_id)
                        AND accepted.state = 'settled'
                        AND accepted.function_name = ANY(",
            $functions,
            ")) AS given
              WHERE ",
            $run,
            ".status = 'completed'
              ORDER BY given.written DESC, given.step DESC, given.place DESC LIMIT 1"
        )
    };
}
pub(crate) use turn_answer_rows;

/// Whether a `finish` call counted in the active RunStep of the Run of `claim`, by the Core rule
/// `finish_counts`. The Run then completes, and the Host sends no closing request (ADR 0111).
pub(crate) async fn finish_counted(
    client: &crate::statement_cache::Client,
    claim: &storyos_application::ClaimedAgentRun,
) -> Result<bool, storyos_application::CompleteAgentRunError> {
    let rows = client
        .query(
            "SELECT call.tool_spec_revision, call.state
               FROM storyos.tool_calls AS call
               JOIN storyos.agent_runs AS run
                 ON (run.owner_user_id, run.project_id, run.run_id) =
                    (call.owner_user_id, call.project_id, call.run_id)
              WHERE (run.owner_user_id, run.project_id, run.run_id) =
                    ($1::text::uuid, $2::text::uuid, $3::text::uuid)
                AND call.decision_position = run.active_decision_position
              ORDER BY call.call_position",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &claim.run_id,
            ],
        )
        .await
        .map_err(crate::agent_run_work::complete_unavailable)?;
    let mut calls = Vec::with_capacity(rows.len());
    for row in rows {
        let state = storyos_core::ToolCallState::parse(row.get(/*idx*/ 1)).ok_or_else(|| {
            crate::agent_run_work::complete_unavailable(std::io::Error::other(
                "A ToolCall state is damaged",
            ))
        })?;
        let operation = row
            .get::<_, Option<&str>>(/*idx*/ 0)
            .and_then(storyos_core::tool_spec)
            .map(|spec| spec.operation);
        calls.push(storyos_core::StepCall { operation, state });
    }
    Ok(storyos_core::finish_counts(&calls))
}

/// The row `(decision_id, answer, blank, decision_position, call_position, used, answer_is_text)` of
/// the `finish` call that counted in the active RunStep of the completed Run `run_id`. `used` is the
/// JSON list of its checked Memory uses (ADR 0131).
pub(crate) async fn counted_answer(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    run_id: &str,
) -> Result<Option<tokio_postgres::Row>, CreateAgentRunError> {
    client
        .query_opt(
            concat!(
                "SELECT counted.decision_id::text, counted.answer,
                        counted.answer ~ ",
                blank_answer_pattern!(),
                ", counted.decision_position::bigint, counted.call_position, (",
                crate::agent_run_memory_uses::memory_use_rows!("run", "counted"),
                "), counted.answer_is_text
                   FROM storyos.agent_runs AS run
                  CROSS JOIN LATERAL (",
                counted_finish_rows!("run"),
                ") AS counted
                  WHERE (run.owner_user_id, run.project_id, run.run_id) =
                        ($1::text::uuid, $2::text::uuid, $3::text::uuid)
                    AND run.status = 'completed'
                  LIMIT 1"
            ),
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
            ],
        )
        .await
        .map_err(agent_run_database_error)
}

/// Gives a tool request `decision` of a Run with the `counted_answer` row the public Decision of
/// its final answer: the `advisory` Decision with the answer of that call, or no Decision when the
/// answer is blank (ADR 0111). Each later read of the Decision, the results of the Run, and the
/// panel then read the answer as they read the text of a last RunStep.
pub(crate) fn public_decision(
    counted_answer: Option<&tokio_postgres::Row>,
    continuation_binding_id: Option<String>,
    decision: &mut AgentRunDecisionInspect,
) {
    if !matches!(decision, AgentRunDecisionInspect::ToolRequest { .. }) {
        return;
    }
    let Some(row) = counted_answer else {
        return;
    };
    *decision = match row.get(/*idx*/ 2) {
        false => AgentRunDecisionInspect::Advisory {
            decision_id: row.get(/*idx*/ 0),
            selected: true,
            text: row.get(/*idx*/ 1),
            continuation_binding_id,
        },
        // A blank answer.
        true => AgentRunDecisionInspect::Absent,
    };
}

#[cfg(test)]
#[path = "agent_run_final_answer_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "agent_run_text_answer_tests.rs"]
mod text_answer_tests;
