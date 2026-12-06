//! The public `decision` of a completed Run that recorded a Research
//! Artifact (ADR 0091 section 6): `research_synthesis` with that Artifact, in place of the final
//! answer text or of no result. The continuation binding stays the one of the last response of
//! the Run, which the next Run of the Conversation continues from (ADR 0111).

use storyos_application::{AgentRunDecisionInspect, CreateAgentRunError, ProjectScope};

use crate::create_agent_run::agent_run_database_error;

/// The rows `(research_artifact_id, decision_id, continuation_binding_id)` of the Research
/// Artifacts of the completed Run with the parameters `(owner_user_id, project_id, run_id)`.
const RESEARCH_ARTIFACTS: &str = "SELECT artifact.research_artifact_id::text, artifact.decision_id::text, last.continuation_binding_id::text
               FROM storyos.agent_runs AS run
               JOIN storyos.research_artifacts AS artifact
                 ON (artifact.owner_user_id, artifact.project_id, artifact.run_id) =
                    (run.owner_user_id, run.project_id, run.run_id)
               -- The Attempt that ended the Run holds the binding: the successor, when the
               -- recovery of an unknown Attempt settled the response (ADR 0088).
               LEFT JOIN LATERAL (
                 SELECT attempt.continuation_binding_id FROM storyos.model_attempts AS attempt
                  WHERE (attempt.owner_user_id, attempt.project_id, attempt.run_id,
                         attempt.decision_position) =
                        (run.owner_user_id, run.project_id, run.run_id,
                         run.active_decision_position)
                    AND attempt.attempt_role IN ('decision', 'successor')
                    AND attempt.continuation_binding_id IS NOT NULL
                  ORDER BY attempt.attempt_role = 'successor' DESC LIMIT 1) AS last ON true
              WHERE run.owner_user_id = $1::text::uuid AND run.project_id = $2::text::uuid
                AND run.run_id = $3::text::uuid AND run.status = 'completed'";

/// The rows of the Research Artifacts of the completed Run `run_id`. `derive` checks their count
/// only when the decision uses them.
pub(crate) async fn research_artifacts(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    run_id: &str,
) -> Result<Vec<tokio_postgres::Row>, CreateAgentRunError> {
    let (owner_user_id, project_id) = (scope.owner_user_id.as_ref(), scope.project_id.as_ref());
    client
        .query(RESEARCH_ARTIFACTS, &[&owner_user_id, &project_id, &run_id])
        .await
        .map_err(agent_run_database_error)
}

/// Replaces the final answer `decision`, or the absent decision, of a completed Run with the
/// research synthesis of its one `research_artifacts` row, when the Run has one.
pub(crate) async fn derive(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    run_id: &str,
    research_artifacts: &[tokio_postgres::Row],
    decision: &mut AgentRunDecisionInspect,
) -> Result<(), CreateAgentRunError> {
    let answer_binding = match decision {
        AgentRunDecisionInspect::Advisory {
            continuation_binding_id,
            ..
        } => Some(continuation_binding_id.clone()),
        AgentRunDecisionInspect::Absent => None,
        AgentRunDecisionInspect::ProseChange { .. }
        | AgentRunDecisionInspect::ResearchSynthesis { .. }
        | AgentRunDecisionInspect::ToolRequest { .. }
        | AgentRunDecisionInspect::ExecutionRefused { .. } => return Ok(()),
    };
    let row = match research_artifacts {
        [] => return Ok(()),
        [row] => row,
        // Before the reads went together, the read took one row, and the driver refused more
        // rows. Only in this case the read sends that read again, so that it gives the same
        // error of the driver (#2117). The transaction reads one snapshot, so the read fails.
        [_, _, ..] => {
            let (owner_user_id, project_id) =
                (scope.owner_user_id.as_ref(), scope.project_id.as_ref());
            let one_row = client
                .query_opt(RESEARCH_ARTIFACTS, &[&owner_user_id, &project_id, &run_id])
                .await;
            return Err(match one_row {
                Err(error) => agent_run_database_error(error),
                Ok(_) => CreateAgentRunError::Unavailable(Box::new(std::io::Error::other(
                    "The completed Run has more than one Research Artifact",
                ))),
            });
        }
    };
    *decision = AgentRunDecisionInspect::ResearchSynthesis {
        decision_id: row.get(/*idx*/ 1),
        selected: true,
        research_artifact_id: row.get(/*idx*/ 0),
        continuation_binding_id: answer_binding.unwrap_or_else(|| row.get(/*idx*/ 2)),
    };
    Ok(())
}
