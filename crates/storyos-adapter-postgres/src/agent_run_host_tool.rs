//! The in-process execution of a Host ToolCall (ADR 0091). It runs in the Tool Gateway
//! transaction that checked the Run Lease fence, and it skips each destination step: no Context
//! Assembly, no Destination Attempt, no Outbound Disclosure Event, and no source capture.

use storyos_application::{ClaimedAgentRun, CompleteAgentRunError};
use storyos_core::{AUTHOR_RESULT_FUNCTIONS, FinishAnswerPlace, FinishFacts, ToolIntake, ToolSpec};

use crate::agent_run_tool_authority::{Resolution, ToolCallRow, damaged, resolve};

/// Executes the pending Host ToolCall `row` of the Host Tool `spec`, and settles it with its
/// result and its one `tool_call_settled` Activity Run Event. The Tool Gateway executes a Host
/// ToolCall after each other ToolCall of its response, and `finish` last, so the refusals of the
/// response are known.
pub(crate) async fn execute(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    row: &ToolCallRow,
    spec: &ToolSpec,
) -> Result<(), CompleteAgentRunError> {
    let intake = spec
        .intake(&row.arguments)
        .map_err(|_| damaged("The Host ToolCall is damaged"))?;
    match &intake {
        ToolIntake::SubmitResearch { summary, claims } => {
            crate::agent_run_submit_research::execute(client, claim, row, summary, claims).await
        }
        ToolIntake::ProposeEdit(edit) => {
            crate::agent_run_propose_edit::execute(client, claim, row, edit).await
        }
        ToolIntake::ProposeReplacement(proposed) => {
            crate::agent_run_propose_replacement::execute(client, claim, row, proposed).await
        }
        ToolIntake::ReadToolResult { call_id } => {
            crate::agent_run_read_tool_result::execute(client, claim, row, call_id).await
        }
        ToolIntake::LoadSkill { skill, .. } => {
            crate::agent_run_load_skill::execute(client, claim, row, skill).await
        }
        ToolIntake::ReadSkillResource { skill, path } => {
            crate::agent_run_read_skill_resource::execute(client, claim, row, skill, path).await
        }
        ToolIntake::ReadChapter {
            chapter,
            first_block,
            last_block,
        } => {
            let range = storyos_core::BlockRange {
                first: *first_block,
                last: *last_block,
            };
            crate::agent_run_read_chapter::execute(client, claim, row, *chapter, range).await
        }
        ToolIntake::SearchManuscript {
            query,
            after_block_id,
        } => {
            let after = after_block_id.as_deref();
            crate::agent_run_search_manuscript::execute(client, claim, row, query, after).await
        }
        ToolIntake::HybridSearchManuscript { .. } => {
            crate::agent_run_hybrid_search::execute(client, claim, row).await
        }
        ToolIntake::WriteMemory(write) => {
            crate::agent_run_write_memory::execute(client, claim, row, write).await
        }
        ToolIntake::ReadMemoryEntry { entry } => {
            crate::agent_run_read_memory_entry::execute(client, claim, row, *entry).await
        }
        ToolIntake::SearchMemory { query } => {
            crate::agent_run_search_memory::execute(client, claim, row, query).await
        }
        ToolIntake::RecordMemoryObservations(observations) => {
            crate::agent_run_record_observations::execute(client, claim, row, observations).await
        }
        ToolIntake::ApplyMemoryOperations(operations) => {
            crate::memory_consolidation::execute(client, claim, row, operations).await
        }
        ToolIntake::RecordCharacterIntent { intent, questions } => {
            crate::intent_pass::execute(client, claim, row, intent, questions).await
        }
        // A call that breaks a rule of a plan is refused, and the newest settled call is the plan
        // of the Run (ADR 0103).
        ToolIntake::UpdatePlan { steps } => {
            let (state, refusal, result) = storyos_core::settle_plan_call(steps);
            resolve(
                client,
                claim,
                row,
                Resolution::host(state, refusal, Some(&result)),
            )
            .await
        }
        // `next_tool_call` resolves a `start_subrun` call with its Subrun (ADR 0103).
        ToolIntake::StartSubrun { .. }
        | ToolIntake::WebSearch { .. }
        | ToolIntake::WebFetch { .. } => Err(damaged("The Host ToolCall is damaged")),
        ToolIntake::Finish {
            answer: Some(_), ..
        } => finish(client, claim, row, FinishAnswerPlace::Argument).await,
        ToolIntake::Finish { answer: None, .. } => {
            finish(client, claim, row, FinishAnswerPlace::Text).await
        }
    }
}

/// Settles the `finish` call `row` with the facts of its response and of its Run. The first call of
/// a response keeps its text (ADR 0174).
async fn finish(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    row: &ToolCallRow,
    answer: FinishAnswerPlace,
) -> Result<(), CompleteAgentRunError> {
    let position = crate::agent_run_work::load_run_phase(client, claim)
        .await?
        .decision_position;
    // A result from before a steering input does not answer it.
    let steered = crate::agent_run_steering::last_read_position(client, claim, &position).await?;
    let facts = client
        .query_one(
            "SELECT bool_or(other.decision_id = call.decision_id AND other.state = 'refused'),
                    bool_or(other.decision_id = call.decision_id AND other.work_note IS NOT NULL),
                    bool_or(other.state = 'settled' AND other.function_name = ANY($4)
                            AND other.decision_position >= $5::text::numeric)
               FROM storyos.tool_calls AS call
               JOIN storyos.tool_calls AS other
                 ON (other.owner_user_id, other.project_id, other.run_id) =
                    (call.owner_user_id, call.project_id, call.run_id)
              WHERE call.owner_user_id = $1::text::uuid AND call.project_id = $2::text::uuid
                AND call.tool_call_id = $3::text::uuid",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &row.tool_call_id,
                &&AUTHOR_RESULT_FUNCTIONS[..],
                &steered,
            ],
        )
        .await
        .map_err(crate::agent_run_work::complete_unavailable)?;
    let (state, refusal, result) = storyos_core::settle_finish_call(
        answer,
        FinishFacts {
            refused_beside: facts.get(/*idx*/ 0),
            text_beside: facts.get(/*idx*/ 1),
            author_result: facts.get(/*idx*/ 2),
        },
    );
    resolve(
        client,
        claim,
        row,
        Resolution::host(state, refusal, Some(&result)),
    )
    .await
}

#[cfg(test)]
#[path = "agent_run_host_tool_tests.rs"]
mod tests;
