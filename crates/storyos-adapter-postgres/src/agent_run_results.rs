//! The results of a Run in the order in which the model made them (ADR 0091): the
//! Proposal of each `propose_edit` call and the replacement of each `propose_replacement` call that
//! settled, the Research Artifact of the
//! `submit_research` call that settled, the Memory Entry change of each `write_memory` call that
//! settled, then the final answer text of a completed Run. No result replaces another.

use storyos_application::{
    AgentRunDecisionInspect, CreateAgentRunError, ProjectScope, memory_entry_type_inspect,
};
use storyos_contracts::{
    AgentRunResultInspect, MemoryWriteActionInspect, ProseChangeLocationInspect,
};
use storyos_core::{
    AgentRunStatus, MemoryEntryState, MemoryEntryType, MemoryWriteAction, RunCallPosition,
};

use crate::create_agent_run::{agent_run_database_error, agent_run_parse_error};

/// One result of a Run at the position of its call.
pub(crate) type CallResult = (RunCallPosition, AgentRunResultInspect);

/// The results of the calls of the Run `run_id`. `hydrate` gives each Proposal location its
/// current state.
pub(crate) async fn call_results(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    run_id: &str,
) -> Result<Vec<CallResult>, CreateAgentRunError> {
    let (owner_user_id, project_id) = (scope.owner_user_id.as_ref(), scope.project_id.as_ref());
    let params: [&(dyn tokio_postgres::types::ToSql + Sync); 3] =
        [&owner_user_id, &project_id, &run_id];
    // One response accepts one call of each Host Tool, so each row is one result.
    let (rows, memory_writes) = tokio::join!(biased;
        client.query(
            concat!("SELECT call.decision_position::bigint, call.call_position, call.decision_id::text,
                    artifact.research_artifact_id::text, (attempt.payload -> 'proposed_edit')::text,
                    (attempt.payload -> 'proposed_replacement')::text,
                    CASE WHEN call.function_name = 'propose_replacement' THEN ",
                crate::replacement_card::replacement_decisions!(
                    "call.owner_user_id",
                    "call.project_id",
                    "call.tool_call_id::text"
                ),
                "::text END, call.tool_call_id::text
               FROM storyos.tool_calls AS call
               JOIN storyos.model_attempts AS attempt
                 ON (attempt.owner_user_id, attempt.project_id, attempt.model_attempt_id) =
                    (call.owner_user_id, call.project_id, call.model_attempt_id)
               LEFT JOIN storyos.research_artifacts AS artifact
                 ON (artifact.owner_user_id, artifact.project_id, artifact.model_attempt_id) =
                    (call.owner_user_id, call.project_id, call.model_attempt_id)
                AND call.function_name = 'submit_research'
              WHERE call.owner_user_id = $1::text::uuid AND call.project_id = $2::text::uuid
                AND call.run_id = $3::text::uuid AND call.state = 'settled'
                AND ((call.function_name = 'propose_edit' AND attempt.payload ? 'proposed_edit')
                     OR (call.function_name = 'propose_replacement'
                         AND attempt.payload ? 'proposed_replacement')
                     OR artifact.research_artifact_id IS NOT NULL)"),
            &params,
        ),
        memory_writes(client, scope, run_id),
    );
    let rows = crate::create_agent_run::own_failure(rows.map_err(agent_run_database_error))?;
    let memory_writes = crate::create_agent_run::own_failure(memory_writes)?;
    let rows = rows?;
    let mut results = memory_writes?;
    for row in rows {
        let position = RunCallPosition {
            decision_position: row.get(/*idx*/ 0),
            call_position: row.get(/*idx*/ 1),
        };
        let decision_id: String = row.get(/*idx*/ 2);
        let tool_call_id: String = row.get(/*idx*/ 7);
        if let Some(research_artifact_id) = row.get::<_, Option<String>>(/*idx*/ 3) {
            let artifact = AgentRunResultInspect::ResearchArtifact {
                decision_id,
                tool_call_id,
                research_artifact_id,
            };
            results.push((position, artifact));
            continue;
        }
        if let Some(decisions) = row.get::<_, Option<&str>>(/*idx*/ 6) {
            let replacement =
                crate::replacement_card::result(decision_id, row.get(/*idx*/ 5), decisions)
                    .map_err(agent_run_parse_error)?;
            results.push((position, replacement));
            continue;
        }
        let record: serde_json::Value =
            serde_json::from_str(row.get(/*idx*/ 4)).map_err(agent_run_parse_error)?;
        let locations: Vec<ProseChangeLocationInspect> =
            serde_json::from_value::<Option<_>>(record["locations"].clone())
                .map_err(agent_run_parse_error)?
                .unwrap_or_default();
        let proposal = AgentRunResultInspect::Proposal {
            decision_id,
            tool_call_id,
            proposal_id: record["proposal_id"]
                .as_str()
                .unwrap_or_default()
                .to_owned(),
            locations,
        };
        results.push((position, proposal));
    }
    Ok(results)
}

/// Gives each location of each Proposal of `results` the current state of its Proposal operation.
/// The reads of all locations go together.
pub(crate) async fn hydrate(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    results: &mut [CallResult],
) -> Result<(), CreateAgentRunError> {
    let proposals = results.iter_mut().filter_map(|(_, result)| match result {
        AgentRunResultInspect::Proposal {
            decision_id,
            locations,
            ..
        } => Some(crate::prose_change_location_read::hydrate(
            client,
            scope,
            decision_id,
            locations,
        )),
        AgentRunResultInspect::ResearchArtifact { .. }
        | AgentRunResultInspect::Replacement { .. }
        | AgentRunResultInspect::MemoryWrite { .. }
        | AgentRunResultInspect::MemoryUse { .. }
        | AgentRunResultInspect::Answer { .. } => None,
    });
    crate::create_agent_run::in_statement_order(crate::statement_cache::together(proposals).await)
        .map(|_| ())
}

/// The final answer result of a Run with the status `status`. `closing` is the Decision of its
/// active RunStep, which gives the final answer text.
pub(crate) fn answer(
    status: AgentRunStatus,
    closing: &AgentRunDecisionInspect,
) -> Option<AgentRunResultInspect> {
    match closing {
        AgentRunDecisionInspect::Advisory {
            decision_id, text, ..
        } if status == AgentRunStatus::Completed && !text.is_empty() => {
            Some(AgentRunResultInspect::Answer {
                decision_id: decision_id.clone(),
                text: text.clone(),
            })
        }
        _ => None,
    }
}

/// The change of each settled `write_memory` call of the Run, from the version row that the call
/// wrote, with its entry, its type, and whether the entry exists now (ADR 0130). A refused call
/// wrote no version. A version of background work can keep the source of the call from its
/// entry, so only a version with the cause kind `author_request` is a write of the call:
/// `write_memory` is the one writer of that cause (ADR 0091, #1692).
async fn memory_writes(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    run_id: &str,
) -> Result<Vec<(RunCallPosition, AgentRunResultInspect)>, CreateAgentRunError> {
    let rows = client
        .query(
            "SELECT call.decision_position::bigint, call.call_position, call.decision_id::text,
                    version.state, version.version = 1, version.title,
                    version.memory_entry_id::text, version.entry_type,
                    (SELECT latest.state = 'current' FROM storyos.memory_entry_versions AS latest
                      WHERE (latest.owner_user_id, latest.project_id, latest.memory_entry_id) =
                            (version.owner_user_id, version.project_id, version.memory_entry_id)
                      ORDER BY latest.version DESC LIMIT 1)
               FROM storyos.tool_calls AS call
               JOIN storyos.memory_entry_versions AS version
                 ON (version.owner_user_id, version.project_id) =
                    (call.owner_user_id, call.project_id)
                AND version.cause ->> 'kind' = 'author_request'
                AND version.source_references @>
                    jsonb_build_array(jsonb_build_object('tool_call_id', call.tool_call_id::text))
              WHERE call.owner_user_id = $1::text::uuid AND call.project_id = $2::text::uuid
                AND call.run_id = $3::text::uuid AND call.state = 'settled'
                AND call.function_name = 'write_memory'",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
            ],
        )
        .await
        .map_err(agent_run_database_error)?;
    rows.iter()
        .map(|row| {
            let state = MemoryEntryState::parse(row.get(/*idx*/ 3)).ok_or_else(|| {
                agent_run_parse_error(std::io::Error::other("The Memory Entry state is unknown"))
            })?;
            let entry_type = MemoryEntryType::parse(row.get(/*idx*/ 7)).ok_or_else(|| {
                agent_run_parse_error(std::io::Error::other("The Memory Entry type is unknown"))
            })?;
            let action = match MemoryWriteAction::of_version(state, row.get(/*idx*/ 4)) {
                MemoryWriteAction::Create => MemoryWriteActionInspect::Create,
                MemoryWriteAction::Change => MemoryWriteActionInspect::Change,
                MemoryWriteAction::Delete => MemoryWriteActionInspect::Delete,
            };
            let position = RunCallPosition {
                decision_position: row.get(/*idx*/ 0),
                call_position: row.get(/*idx*/ 1),
            };
            let write = AgentRunResultInspect::MemoryWrite {
                decision_id: row.get(/*idx*/ 2),
                action,
                memory_entry_id: row.get(/*idx*/ 6),
                entry_type: memory_entry_type_inspect(entry_type),
                title: row.get(/*idx*/ 5),
                current: row.get(/*idx*/ 8),
            };
            Ok((position, write))
        })
        .collect()
}

#[cfg(test)]
#[path = "agent_run_results_tests.rs"]
mod tests;
