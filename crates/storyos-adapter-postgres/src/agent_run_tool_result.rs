//! The continuation RunStep of a durable function request Decision (S5-05, ADR 0033, ADR 0084).
//! When each ToolCall of the Decision is resolved, the store opens the next RunStep: a new
//! Operation Requirement `tool_result_continuation` with one `tool_result` Context Candidate for
//! each resolved ToolCall of the Run, and then the ordinary Create path of the Model Gateway. The
//! output text of a request always comes from the stored ToolCall; a delivery never starts a Tool
//! exchange.

use storyos_application::{ClaimedAgentRun, CompleteAgentRunError};
use storyos_core::AgentRunKind;

use crate::agent_run_tool_authority::damaged;
use crate::agent_run_work::{RunPhaseRow, WorkPhase, complete_unavailable};
use crate::create_agent_run::context::{
    PassageContextInput, RunFacts, persist_current_passage_assembly,
};
use crate::run_tool_results::RunToolResults;

/// Opens the continuation RunStep after the last ToolCall of the active Decision resolved: binds
/// the response of the function request as the prior response of the continuation, commits gates
/// one to six of its Context Assembly, and makes it the active RunStep. The next work phase
/// admits its Create.
pub(crate) async fn open_continuation(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &RunPhaseRow,
) -> Result<WorkPhase, CompleteAgentRunError> {
    let (Some(attempt_id), Some(_)) = (&run.attempt_id, &run.decision_id) else {
        return Err(damaged("The function request Decision is missing"));
    };
    let payload: serde_json::Value =
        serde_json::from_str(run.attempt_payload.as_deref().unwrap_or("null"))
            .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
    crate::agent_run_continuation::bind_produced_continuation(
        client, claim, attempt_id, &payload, &payload,
    )
    .await?;
    open_next_step(client, claim, run).await
}

/// Commits gates one to six of the next Context Assembly and makes it the active RunStep. The
/// next RunStep also reads the steering input that waits for it. A successor Decision
/// calls this directly: its Attempt already holds the produced binding of its
/// function request, so the next RunStep continues the successor response (ADR 0088). After a
/// `finish` call that counted, the Run completes in place of a next RunStep, and a steering input
/// that waits opens the Run again (ADR 0111).
pub(crate) async fn open_next_step(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &RunPhaseRow,
) -> Result<WorkPhase, CompleteAgentRunError> {
    if run.kind.ends_at_finish()
        && crate::agent_run_final_answer::finish_counted(client, claim).await?
    {
        return crate::agent_run_work::complete(client, claim).await;
    }
    let retained = run
        .disclosure_request
        .as_ref()
        .ok_or_else(|| damaged("The Context Assembly of the function request is damaged"))?;
    // A background Run has no steering input, no Chapter, and no Receipt. After its last
    // RunStep, the Run completes, and Core gives the outcome of its capture.
    if !run.kind.reads_steering() {
        if crate::agent_run_finish_rule::run_step_limit(run)? == storyos_core::RunStepLimit::Last {
            let end = storyos_core::CaptureRunEnd::LastRunStepEnded;
            crate::memory_capture::settle_end(client, claim, end).await?;
            crate::memory_consolidation::settle_end(client, claim, end).await?;
            crate::intent_pass::settle_end(client, claim, end).await?;
            return crate::agent_run_work::complete(client, claim).await;
        }
        let results = RunToolResults::load(client, claim).await?;
        let next_position = crate::agent_run_steering::next_position(&run.decision_position)?;
        let (candidates, position) = (results.candidates(), next_position.as_str());
        match run.kind {
            AgentRunKind::IntentPass => {
                // Only a refused call gives the second request. A reply with no call ends the
                // pass, as its last RunStep does (ADR 0101).
                let states = candidates.iter().map(|candidate| candidate.state);
                if !storyos_core::intent_pass_sends_again(states) {
                    let end = storyos_core::CaptureRunEnd::LastRunStepEnded;
                    crate::intent_pass::settle_end(client, claim, end).await?;
                    return crate::agent_run_work::complete(client, claim).await;
                }
                crate::intent_pass::persist_next_step(
                    client,
                    claim,
                    retained,
                    position,
                    &candidates,
                )
                .await?;
            }
            AgentRunKind::Subrun => {
                crate::subrun::persist_next_step(client, claim, retained, position, &candidates)
                    .await?;
            }
            AgentRunKind::MemoryCapture
            | AgentRunKind::MemoryConsolidation
            | AgentRunKind::Author => {
                crate::memory_capture::persist_next_step(
                    client,
                    claim,
                    retained,
                    position,
                    &candidates,
                )
                .await?;
            }
        }
        return activate_step(client, claim, &next_position).await;
    }
    let mut retained = retained.clone();
    let steering =
        crate::agent_run_steering::read_next(client, claim, &run.decision_position, &mut retained)
            .await?;
    let requirement = &retained.operation_requirement;
    let receipt_id: String = match &steering {
        Some(input) => input.receipt_id.clone(),
        None => client
            .query_one(
                "SELECT receipt_id::text FROM storyos.context_assembly_manifests
                  WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                    AND context_assembly_manifest_id = $3::text::uuid",
                &[
                    &claim.project_scope.owner_user_id.as_ref(),
                    &claim.project_scope.project_id.as_ref(),
                    &run.assembly_manifest_id,
                ],
            )
            .await
            .map_err(complete_unavailable)?
            .get(/*idx*/ 0),
    };
    let results = RunToolResults::load(client, claim).await?;
    let candidates = results.candidates();
    let next_position = crate::agent_run_steering::next_position(&run.decision_position)?;
    let (author_message, references) = match steering {
        Some(input) => (input.author_message, input.references),
        None => (
            run.author_message.clone(),
            requirement.selection_references.as_ref().map(|references| {
                references
                    .iter()
                    .map(|admitted| admitted.reference.clone())
                    .collect()
            }),
        ),
    };
    persist_current_passage_assembly(
        client,
        &PassageContextInput {
            project_scope: &claim.project_scope,
            run_id: &claim.run_id,
            chapter_id: run.chapter()?,
            author_message: &author_message,
            receipt_id: &receipt_id,
            decision_position: &next_position,
            passage_targets: requirement.passage_targets.as_deref(),
            limited_blocks: &requirement.limited_blocks,
            place: storyos_core::GivenPlace::StepBefore(requirement.writing_scope.as_ref()),
            skill_requirements: requirement
                .skill_requirements
                .as_deref()
                .unwrap_or_default(),
            memory_revision: requirement.memory_revision,
            selection_references: references.as_deref(),
            tool_results: Some(&candidates),
            shown_chapters: &results.shown_chapters(),
            run_facts: RunFacts::Stored,
        },
        &requirement.destination_identity,
    )
    .await
    .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
    activate_step(client, claim, &next_position).await
}

/// Makes the RunStep at `next_position` the active RunStep of the Run.
async fn activate_step(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    next_position: &str,
) -> Result<WorkPhase, CompleteAgentRunError> {
    client
        .execute(
            "UPDATE storyos.agent_runs SET active_decision_position = $4::text::numeric
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND run_id = $3::text::uuid AND fence_token = $5",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &claim.run_id,
                &next_position,
                &claim.fence_token,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    Ok(WorkPhase::Hold("tool_result_continuation"))
}

/// True when the request of the active RunStep continues the response of `prior_binding_id` of
/// the same Run, and its current input differs from the input of the Attempt of that response.
/// The input is all that the model reads: the selected Context text, the declared targets, the
/// selection references, and the passage input. `author_message` is the message that the RunStep
/// reads, with each Steering Input. A request that continues a response of an earlier Run, or no
/// response, sends the current input as the input of the Run (ADR 0085, #2158).
pub(crate) async fn continuation_input_changed(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    prior_binding_id: Option<&str>,
    author_message: &str,
) -> Result<bool, CompleteAgentRunError> {
    let Some(row) = client
        .query_opt(
            "SELECT requirement.payload::text, run.chapter_id::text,
                    attempt.payload #>> '{wire,current_input_digest}'
               FROM storyos.agent_runs AS run
               JOIN storyos.operation_requirements AS requirement
                 ON (requirement.owner_user_id, requirement.project_id, requirement.run_id,
                     requirement.decision_position) =
                    (run.owner_user_id, run.project_id, run.run_id, run.active_decision_position)
                AND requirement.requirement_role = 'primary'
               JOIN storyos.model_attempts AS attempt
                 ON (attempt.owner_user_id, attempt.project_id, attempt.run_id) =
                    (run.owner_user_id, run.project_id, run.run_id)
                AND attempt.continuation_binding_id = $4::text::uuid
              WHERE run.owner_user_id = $1::text::uuid
                AND run.project_id = $2::text::uuid
                AND run.run_id = $3::text::uuid",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &claim.run_id,
                &prior_binding_id,
            ],
        )
        .await
        .map_err(complete_unavailable)?
    else {
        return Ok(false);
    };
    let record: serde_json::Value = serde_json::from_str(row.get::<_, &str>(/*idx*/ 0))
        .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
    let assembly = storyos_core::decode_assembly_record(&record)
        .ok_or_else(|| damaged("The continuation Context is invalid"))?;
    let chapter_id: String = row.get(/*idx*/ 1);
    let declared_targets =
        crate::agent_run_create_dispatch::declared_targets(client, claim, &chapter_id).await?;
    let input = crate::agent_run_create_dispatch::record_input(
        &record,
        assembly,
        author_message,
        storyos_core::HeldTurns::All,
    );
    let current = storyos_application::CurrentInput {
        author_message,
        chapter_id: &chapter_id,
        passage_input: input.passage_input.as_ref(),
        context: &input.context,
        declared_targets: &declared_targets,
        selection_references: &input.selection_references,
    };
    let prior: Option<String> = row.get(/*idx*/ 2);
    Ok(prior.as_deref() != Some(current.digest().as_str()))
}

/// The lineage of a Proposal that the active RunStep opens, when that RunStep is a
/// `tool_result_continuation`: the Run, the RunStep (its position and Operation Requirement), the
/// Model Attempt, and the ToolCall identities. Otherwise, the lineage names the Research Artifact
/// whose response the request continues, if any (ADR 0087).
pub(crate) async fn proposal_source_lineage(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
) -> Result<Option<String>, tokio_postgres::Error> {
    let lineage = client
        .query_opt(
            "SELECT jsonb_build_object(
                      'kind', 'tool_result_continuation',
                      'run_id', run.run_id::text,
                      'decision_position', run.active_decision_position,
                      'operation_requirement_id', requirement.operation_requirement_id::text,
                      'model_attempt_id', attempt.model_attempt_id::text,
                      'tool_call_ids', (SELECT jsonb_agg(source->'tool_call_id')
                                          FROM jsonb_array_elements(requirement.payload
                                            #> '{operation_requirement,tool_results}') AS source)
                    )::text
               FROM storyos.agent_runs AS run
               JOIN storyos.operation_requirements AS requirement
                 ON (requirement.owner_user_id, requirement.project_id, requirement.run_id,
                     requirement.decision_position) =
                    (run.owner_user_id, run.project_id, run.run_id, run.active_decision_position)
                AND requirement.requirement_role = 'primary'
               -- A successor Attempt holds the Decision of the RunStep when it exists.
               CROSS JOIN LATERAL (
                 SELECT attempt.model_attempt_id FROM storyos.model_attempts AS attempt
                  WHERE (attempt.owner_user_id, attempt.project_id, attempt.run_id,
                         attempt.decision_position) =
                        (run.owner_user_id, run.project_id, run.run_id,
                         run.active_decision_position)
                    AND attempt.attempt_role IN ('decision', 'successor')
                  ORDER BY attempt.attempt_role = 'successor' DESC LIMIT 1) AS attempt
              WHERE run.owner_user_id = $1::text::uuid AND run.project_id = $2::text::uuid
                AND run.run_id = $3::text::uuid
                AND requirement.payload #> '{operation_requirement,tool_results}' IS NOT NULL",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &claim.run_id,
            ],
        )
        .await?
        .map(|row| row.get(/*idx*/ 0));
    match lineage {
        Some(lineage) => Ok(Some(lineage)),
        None => crate::research_artifact::proposal_lineage(client, claim).await,
    }
}

#[cfg(test)]
#[path = "agent_run_tool_result_tests.rs"]
mod tests;
