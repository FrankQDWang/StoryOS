//! The continuation RunStep of a durable function request Decision (S5-05, ADR 0033, ADR 0084).
//! When each ToolCall of the Decision is resolved, the store opens the next RunStep: a new
//! Operation Requirement `tool_result_continuation` with one `tool_result` Context Candidate for
//! each resolved ToolCall of the Run, and then the ordinary Create path of the Model Gateway. The
//! output text of a request always comes from the stored ToolCall; a delivery never starts a Tool
//! exchange.

use storyos_application::{ClaimedAgentRun, CompleteAgentRunError, ToolOutput, ToolOutputOrigin};
use storyos_core::{
    AgentRunKind, CurrentPassageAssemblyRecord, ToolCallState, ToolResultCandidate, ToolResultForm,
    ToolResultOutput,
};

use crate::agent_run_tool_authority::damaged;
use crate::agent_run_work::{RunPhaseRow, WorkPhase, complete_unavailable};
use crate::create_agent_run::context::{
    PassageContextInput, RunFacts, persist_current_passage_assembly,
};

/// One stored ToolCall of the Run.
struct StoredToolCall {
    tool_call_id: String,
    call_id: String,
    owner_user_id: String,
    project_id: String,
    run_id: String,
    model_attempt_id: String,
    decision_id: String,
    state: ToolCallState,
    result_text: Option<String>,
    sources: Vec<storyos_core::CitableSource>,
    output: ToolResultOutput,
    function_name: String,
    /// The canonical arguments of the call.
    arguments: String,
    /// Whether an installed compaction of the Run sent this result as a stub (ADR 0093).
    installed_stub: bool,
    /// The Skill of the pinned catalog of the Run that a `load_skill` or a `read_skill_resource`
    /// call names.
    skill: Option<storyos_core::SkillPackageReference>,
    /// The path that a `read_skill_resource` call names.
    resource_path: Option<String>,
}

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
/// next RunStep also reads the steering input that waits for it (ADR 0062). A successor Decision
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
                // pass, as its last RunStep does (ADR 0101 section 4).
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
            candidate_target: requirement.candidate_target.as_ref(),
            skill_requirements: requirement
                .skill_requirements
                .as_deref()
                .unwrap_or_default(),
            memory_revision: requirement.memory_revision,
            selection_references: references.as_deref(),
            tool_results: Some(&candidates),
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

/// Each resolved ToolCall of the Run, in item order across its RunSteps.
pub(crate) struct RunToolResults(Vec<StoredToolCall>);

impl RunToolResults {
    pub(crate) async fn load(
        client: &crate::statement_cache::Client,
        claim: &ClaimedAgentRun,
    ) -> Result<Self, CompleteAgentRunError> {
        stored_tool_calls(client, claim).await.map(Self)
    }

    /// One `tool_result` Context Candidate for each ToolCall of a decision request. The Core
    /// rule gives the form of each result from its stored facts (ADR 0093 section 5).
    pub(crate) fn candidates(&self) -> Vec<ToolResultCandidate<'_>> {
        self.candidates_in(|call| ToolResultForm::in_decision_request(call.installed_stub))
    }

    /// The candidates of the later request of a compaction whose summary request continued the
    /// response of the Decision `waiting_decision_id` (ADR 0093 section 5).
    pub(crate) fn later_request_candidates(
        &self,
        waiting_decision_id: Option<&str>,
    ) -> Vec<ToolResultCandidate<'_>> {
        self.candidates_in(|call| {
            ToolResultForm::in_later_request(
                call.installed_stub,
                &call.decision_id,
                waiting_decision_id,
            )
        })
    }

    fn candidates_in(
        &self,
        form: impl Fn(&StoredToolCall) -> ToolResultForm,
    ) -> Vec<ToolResultCandidate<'_>> {
        self.0
            .iter()
            .map(|call| ToolResultCandidate {
                tool_call_id: &call.tool_call_id,
                call_id: &call.call_id,
                owner_user_id: &call.owner_user_id,
                project_id: &call.project_id,
                run_id: &call.run_id,
                model_attempt_id: &call.model_attempt_id,
                decision_id: &call.decision_id,
                state: call.state,
                result_text: call.result_text.as_deref(),
                sources: &call.sources,
                output: call.output,
                function_name: &call.function_name,
                arguments: &call.arguments,
                form: form(call),
                skill: call.skill.as_ref(),
                resource_path: call.resource_path.as_deref(),
            })
            .collect()
    }
}

async fn stored_tool_calls(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
) -> Result<Vec<StoredToolCall>, CompleteAgentRunError> {
    let rows = client
        .query(
            "SELECT call.tool_call_id::text, call.call_id, call.owner_user_id::text,
                    call.project_id::text, call.run_id::text, call.model_attempt_id::text,
                    call.decision_id::text, call.state, call.result_text,
                    call.tool_spec_revision, call.function_name, call.arguments::text,
                    EXISTS (SELECT 1 FROM storyos.active_context_compactions AS record
                             WHERE (record.owner_user_id, record.project_id, record.run_id) =
                                   (call.owner_user_id, call.project_id, call.run_id)
                               AND record.install_state = 'installed'
                               AND record.stub_tool_call_ids ? call.tool_call_id::text),
                    entry.skill_name, entry.package_digest,
                    CASE WHEN call.tool_spec_revision = $5 THEN call.arguments ->> 'path' END
               FROM storyos.tool_calls AS call
               -- The pinned catalog entry of the Skill that a `load_skill` or a
               -- `read_skill_resource` call names.
               LEFT JOIN storyos.agent_run_skill_catalog_entries AS entry
                 ON (entry.owner_user_id, entry.project_id, entry.run_id) =
                    (call.owner_user_id, call.project_id, call.run_id)
                AND call.tool_spec_revision IN ($4, $5)
                AND entry.skill_name = call.arguments ->> 'skill'
              WHERE call.owner_user_id = $1::text::uuid AND call.project_id = $2::text::uuid
                AND call.run_id = $3::text::uuid
              ORDER BY call.decision_position, call.call_position",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &claim.run_id,
                &storyos_core::LOAD_SKILL_TOOL_SPEC.revision,
                &storyos_core::READ_SKILL_RESOURCE_TOOL_SPEC.revision,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    let sources = crate::research_artifact::run_sources(client, claim).await?;
    rows.into_iter()
        .map(|row| {
            let tool_call_id: String = row.get(/*idx*/ 0);
            Ok(StoredToolCall {
                sources: sources
                    .iter()
                    .filter(|(call, _)| *call == tool_call_id)
                    .map(|(_, source)| source.clone())
                    .collect(),
                tool_call_id,
                call_id: row.get(/*idx*/ 1),
                owner_user_id: row.get(/*idx*/ 2),
                project_id: row.get(/*idx*/ 3),
                run_id: row.get(/*idx*/ 4),
                model_attempt_id: row.get(/*idx*/ 5),
                decision_id: row.get(/*idx*/ 6),
                state: ToolCallState::parse(row.get(/*idx*/ 7))
                    .ok_or_else(|| damaged("The ToolCall is damaged"))?,
                result_text: row.get(/*idx*/ 8),
                output: ToolResultOutput::of_spec(row.get(/*idx*/ 9)),
                function_name: row.get(/*idx*/ 10),
                arguments: canonical_arguments(row.get(/*idx*/ 11))?,
                installed_stub: row.get(/*idx*/ 12),
                skill: row.get::<_, Option<String>>(/*idx*/ 13).map(|name| {
                    storyos_core::SkillPackageReference {
                        name,
                        package_digest: row.get(/*idx*/ 14),
                    }
                }),
                resource_path: row.get(/*idx*/ 15),
            })
        })
        .collect()
}

/// The function outputs of `assembly`, in item order: each selected `tool_result` item and each
/// output of a load, by the Core role rule (ADR 0089 section 3). The
/// call of each output is the stored ToolCall that the item names. The outputs of the Decision
/// `prior_decision_id` of the prior response answer that response; the others belong to earlier
/// RunSteps (ADR 0085 section 3).
pub(crate) async fn tool_outputs(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    assembly: &CurrentPassageAssemblyRecord,
    prior_decision_id: Option<&str>,
) -> Result<Vec<ToolOutput>, CompleteAgentRunError> {
    let pairs = storyos_core::function_outputs(assembly);
    if pairs.is_empty() {
        return Ok(Vec::new());
    }
    let (tool_call_ids, call_ids): (Vec<&str>, Vec<&str>) = pairs
        .iter()
        .map(|(source, _)| (source.tool_call_id.as_str(), source.call_id.as_str()))
        .unzip();
    let mut stored: std::collections::BTreeMap<i64, tokio_postgres::Row> = client
        .query(
            "SELECT input.ordinal, call.function_name, call.arguments::text
               FROM unnest($4::text[], $5::text[]) WITH ORDINALITY
                    AS input(tool_call_id, call_id, ordinal)
               JOIN storyos.tool_calls AS call
                 ON call.owner_user_id = $1::text::uuid AND call.project_id = $2::text::uuid
                AND call.run_id = $3::text::uuid AND call.tool_call_id = input.tool_call_id::uuid
                AND call.call_id = input.call_id",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &claim.run_id,
                &tool_call_ids,
                &call_ids,
            ],
        )
        .await
        .map_err(complete_unavailable)?
        .into_iter()
        .map(|row| (row.get(/*idx*/ 0), row))
        .collect();
    let mut outputs = Vec::new();
    for (ordinal, (source, item)) in (1_i64..).zip(pairs) {
        if item.source_version != source.source_version() {
            return Err(damaged("The tool_result Context item is damaged"));
        }
        let row = stored
            .remove(&ordinal)
            .ok_or_else(|| damaged("The ToolCall of a tool_result is missing"))?;
        outputs.push(ToolOutput {
            call_id: source.call_id.clone(),
            name: row.get(/*idx*/ 1),
            arguments: canonical_arguments(row.get(/*idx*/ 2))?,
            output: item.content.clone(),
            origin: match prior_decision_id == Some(source.decision_id.as_str()) {
                true => ToolOutputOrigin::PriorResponse,
                false => ToolOutputOrigin::EarlierStep,
            },
        });
    }
    Ok(outputs)
}

/// The arguments of a stored call as the request sends them. A call that failed its validation
/// keeps its arguments text as a JSON string.
fn canonical_arguments(stored: &str) -> Result<String, CompleteAgentRunError> {
    let arguments: serde_json::Value = serde_json::from_str(stored)
        .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
    Ok(match arguments {
        serde_json::Value::String(text) => text,
        arguments => storyos_core::canonical_json(&arguments),
    })
}

/// True when the active RunStep is a `tool_result_continuation` and the input that its request
/// sends, other than its Tool outputs, differs from the input of the function request Attempt
/// before it. The input is all that the model reads: the selected Context text, the declared
/// targets, the selection references, and the passage input. `author_message` is the message that
/// the RunStep reads, with each steering input. The prior response read the input of that
/// Attempt, so an incremental request sends a changed input again (ADR 0085).
pub(crate) async fn continuation_input_changed(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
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
               LEFT JOIN storyos.model_attempts AS attempt
                 ON (attempt.owner_user_id, attempt.project_id, attempt.run_id) =
                    (run.owner_user_id, run.project_id, run.run_id)
                AND attempt.attempt_role = 'decision'
                AND attempt.decision_position = run.active_decision_position - 1
              WHERE run.owner_user_id = $1::text::uuid
                AND run.project_id = $2::text::uuid
                AND run.run_id = $3::text::uuid
                AND requirement.payload #> '{operation_requirement,tool_results}' IS NOT NULL",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &claim.run_id,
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
    let input = crate::agent_run_create_dispatch::record_input(&record, assembly, author_message);
    let current = storyos_application::CurrentInput {
        author_message,
        chapter_id: &chapter_id,
        passage_resolution: input.passage_resolution,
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
