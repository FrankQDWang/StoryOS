//! The final answer of a Run at its active RunStep (ADR 0111): the argument `answer` of the
//! `finish` call that counted, or the text of the `advisory` Decision of the last RunStep. Each
//! reader of the final answer reads it from `final_answer_rows`, so the two sources stay in one
//! place.

use storyos_application::{AgentRunDecisionInspect, CreateAgentRunError, ProjectScope};

use crate::create_agent_run::agent_run_database_error;

/// The rows `(model_attempt_id, decision_id, answer)` of the `finish` call that counted in the
/// active RunStep of the Run with the alias `$run`. A `finish` call counts when it settled and
/// no other call of its response was refused (ADR 0091 section 4). The answer can be blank.
macro_rules! counted_finish_rows {
    ($run:literal) => {
        concat!(
            "SELECT finish.model_attempt_id, finish.decision_id,
                    finish.arguments ->> 'answer' AS answer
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
                  SELECT 1 FROM storyos.tool_calls AS refused
                   WHERE (refused.owner_user_id, refused.project_id, refused.model_attempt_id) =
                         (finish.owner_user_id, finish.project_id, finish.model_attempt_id)
                     AND refused.state = 'refused')"
        )
    };
}
pub(crate) use counted_finish_rows;

/// The rows `(model_attempt_id, text)` of the final answer of the Run with the alias `$run` at
/// its active RunStep: the text of the selected `advisory` Decision of the last RunStep, or the
/// answer of the `finish` call that counted when that answer is not blank. A blank answer gives
/// no row, as a last RunStep with no text gives no Decision.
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
              WHERE counted.answer !~ '^[[:space:]]*$'"
        )
    };
}
pub(crate) use final_answer_rows;

/// Whether a `finish` call counted in the active RunStep of the Run of `claim`. The Run then
/// completes, and the Host sends no closing request (ADR 0111).
pub(crate) async fn finish_counted(
    client: &crate::statement_cache::Client,
    claim: &storyos_application::ClaimedAgentRun,
) -> Result<bool, storyos_application::CompleteAgentRunError> {
    client
        .query_one(
            concat!(
                "SELECT EXISTS (",
                counted_finish_rows!("run"),
                ") FROM storyos.agent_runs AS run
                  WHERE (run.owner_user_id, run.project_id, run.run_id) =
                        ($1::text::uuid, $2::text::uuid, $3::text::uuid)"
            ),
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &claim.run_id,
            ],
        )
        .await
        .map(|row| row.get(/*idx*/ 0))
        .map_err(crate::agent_run_work::complete_unavailable)
}

/// Gives the completed Run `run_id` whose active RunStep has a `finish` call that counted the
/// public Decision of its final answer: the `advisory` Decision with the answer of that call, or
/// no Decision when the answer is blank (ADR 0111). Each later read of the Decision, the results
/// of the Run, and the panel then read the answer as they read the text of a last RunStep.
pub(crate) async fn public_decision(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    run_id: &str,
    continuation_binding_id: Option<String>,
    decision: &mut AgentRunDecisionInspect,
) -> Result<(), CreateAgentRunError> {
    if !matches!(decision, AgentRunDecisionInspect::ToolRequest { .. }) {
        return Ok(());
    }
    let Some(row) = client
        .query_opt(
            concat!(
                "SELECT counted.decision_id::text, counted.answer,
                        counted.answer ~ '^[[:space:]]*$'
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
        .map_err(agent_run_database_error)?
    else {
        return Ok(());
    };
    *decision = match row.get::<_, Option<bool>>(/*idx*/ 2) {
        Some(false) => AgentRunDecisionInspect::Advisory {
            decision_id: row.get(/*idx*/ 0),
            selected: true,
            text: row.get(/*idx*/ 1),
            continuation_binding_id,
        },
        // A blank answer.
        Some(true) | None => AgentRunDecisionInspect::Absent,
    };
    Ok(())
}
