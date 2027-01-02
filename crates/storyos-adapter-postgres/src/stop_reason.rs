//! The stored facts of the end of a Run, for the Core rule `stop_reason`.

use storyos_application::CreateAgentRunError;
use storyos_core::{AgentRunKind, AgentRunStatus, StopReason};

use crate::create_agent_run::agent_run_parse_error;

/// The column of the `StopFacts` of the Run with the alias `$run` as JSON text, or NULL for a Run that
/// works or that the author cancelled. `$more` is the text of more facts, each with a comma after
/// it. The read opens the payload of the newest Attempt of the active RunStep one time, and only when
/// the Attempt made no Agent Decision.
macro_rules! stop_facts {
    ($run:literal) => {
        crate::stop_reason::stop_facts!($run, "")
    };
    ($run:literal, $more:expr) => {
        concat!(
            "CASE WHEN ",
            $run,
            ".status IN ('completed', 'waiting', 'paused', 'refused') THEN jsonb_build_object(
               'settlement', ",
            $run,
            ".settlement->>'kind', 'capability', ",
            $run,
            ".settlement->>'capability',
               'decision_position', ",
            $run,
            ".active_decision_position,
               'budget_bounds', (
                 SELECT binding.budget_bounds FROM storyos.project_external_use_binding_revisions AS binding
                  WHERE (binding.owner_user_id, binding.project_id,
                         binding.project_model_use_binding_revision) =
                        (",
            $run,
            ".owner_user_id, ",
            $run,
            ".project_id, ",
            $run,
            ".project_model_use_binding_revision)),
               ",
            $more,
            "
               'attempt', (
                 SELECT jsonb_build_object(
                          'decided', last.decision_id IS NOT NULL,
                          'repeated', last.attempt_role = 'successor',
                          'not_submitted', record.submission IS NOT DISTINCT FROM 'not_submitted',
                          'rejected', record.rejection IS NOT NULL,
                          'output_tokens', CASE WHEN record.usage->>'kind' = 'reported'
                                                THEN record.usage->'output_tokens' END,
                          'bound', last.continuation_binding_id IS NOT NULL)
                   FROM storyos.model_attempts AS last
                  CROSS JOIN LATERAL jsonb_to_record(
                    CASE WHEN last.decision_id IS NULL THEN last.payload ELSE '{}'::jsonb END)
                    AS record(submission text, rejection text, usage jsonb)
                  WHERE (last.owner_user_id, last.project_id, last.run_id, last.decision_position) =
                        (",
            $run,
            ".owner_user_id, ",
            $run,
            ".project_id, ",
            $run,
            ".run_id, ",
            $run,
            ".active_decision_position)
                    AND last.attempt_role IN ('decision', 'successor')
                  ORDER BY last.attempt_role = 'successor' DESC LIMIT 1))::text END"
        )
    };
}
pub(crate) use stop_facts;

/// The fact of `stop_facts` that only a Subrun has: its `finish` call has a blank answer. A Run of the
/// author ends at such a call only with a result for the author.
macro_rules! blank_finish {
    ($run:literal) => {
        concat!(
            "'blank_finish', EXISTS (SELECT 1 FROM (",
            crate::agent_run_final_answer::counted_finish_rows!($run),
            ") AS counted WHERE counted.answer ~ ",
            crate::agent_run_final_answer::blank_answer_pattern!(),
            "),"
        )
    };
}
pub(crate) use blank_finish;

/// The cause of the end of a Run from its `stop_facts` column.
pub(crate) fn stop_reason(
    kind: AgentRunKind,
    status: AgentRunStatus,
    facts: Option<&str>,
) -> Result<Option<StopReason>, CreateAgentRunError> {
    let facts = facts.map(serde_json::from_str).transpose();
    Ok((facts.map_err(agent_run_parse_error)?)
        .and_then(|facts| storyos_core::stop_reason(kind, status, &facts)))
}

#[cfg(test)]
#[path = "stop_reason_tests.rs"]
mod tests;
