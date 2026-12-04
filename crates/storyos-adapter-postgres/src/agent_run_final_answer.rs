//! The final answer of a Run at its active RunStep (ADR 0111): the argument `answer` of the
//! `finish` call that counted, or the text of the `advisory` Decision of the last RunStep. Each
//! reader of the final answer reads it from `final_answer_rows` or `counted_finish_rows`, so the
//! two sources, the selection of one `finish` call, and the blank rule stay in one place.

use storyos_application::{AgentRunDecisionInspect, CreateAgentRunError, ProjectScope};

use crate::create_agent_run::agent_run_database_error;

/// The SQL pattern of a blank answer: only characters with the Unicode property `White_Space`,
/// as `storyos_core::is_blank_answer` (ADR 0111 section 3). The pattern names each character, so
/// the database locale does not change it.
macro_rules! blank_answer_pattern {
    () => {
        "'^[\\t-\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]*$'"
    };
}
pub(crate) use blank_answer_pattern;

/// The row `(model_attempt_id, decision_id, answer)` of the `finish` call that counted in the
/// active RunStep of the Run with the alias `$run`. A `finish` call counts when it settled and
/// no other call of its response was refused (ADR 0091 section 4). When a response has more than
/// one `finish` call, only the first in item order can count, so each reader gets the same
/// answer. The answer can be blank.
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
              WHERE counted.answer !~ ",
            $crate::agent_run_final_answer::blank_answer_pattern!()
        )
    };
}
pub(crate) use final_answer_rows;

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
                        counted.answer ~ ",
                blank_answer_pattern!(),
                "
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

#[cfg(test)]
mod tests {
    /// The first character of `rest`, a literal or an escape of the pattern, and the text after it.
    fn next_character(rest: &str) -> (char, &str) {
        match rest.strip_prefix('\\') {
            Some(escape) if escape.starts_with('t') => ('\t', &escape[1..]),
            Some(escape) if escape.starts_with('r') => ('\r', &escape[1..]),
            Some(escape) => {
                let code = u32::from_str_radix(&escape[1..5], 16).unwrap();
                (char::from_u32(code).unwrap(), &escape[5..])
            }
            None => (rest.chars().next().unwrap(), &rest[1..]),
        }
    }

    /// The character ranges of the bracket expression of the SQL pattern of a blank answer.
    fn pattern_ranges() -> Vec<(char, char)> {
        let pattern = blank_answer_pattern!();
        let mut rest = &pattern[pattern.find('[').unwrap() + 1..pattern.rfind(']').unwrap()];
        let mut ranges = Vec::new();
        while !rest.is_empty() {
            let (first, after) = next_character(rest);
            let (last, after) = match after.strip_prefix('-') {
                Some(range) => next_character(range),
                None => (first, after),
            };
            ranges.push((first, last));
            rest = after;
        }
        ranges
    }

    /// ADR 0111 section 3: the SQL readers and the last RunStep use one blank rule. The SQL
    /// pattern holds exactly the characters for which `storyos_core::is_blank_answer` is true.
    #[test]
    fn the_sql_blank_pattern_holds_the_characters_of_the_core_rule() {
        let ranges = pattern_ranges();
        let differences: Vec<char> = (0..=u32::from(char::MAX))
            .filter_map(char::from_u32)
            .filter(|character| {
                let in_pattern = ranges
                    .iter()
                    .any(|(first, last)| (*first..=*last).contains(character));
                in_pattern != storyos_core::is_blank_answer(&character.to_string())
            })
            .collect();
        assert_eq!(differences, Vec::<char>::new());
    }
}
