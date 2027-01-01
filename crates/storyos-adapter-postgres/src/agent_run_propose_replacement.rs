//! The Host Tool `propose_replacement` in the store (ADR 0170). An accepted call writes no text and no
//! Proposal: it keeps its record on the Model Attempt of the call, and the card of the author reads
//! that record.

use std::collections::HashMap;

use storyos_application::{ClaimedAgentRun, CompleteAgentRunError};
use storyos_core::{ProposedReplacement, REPLACEMENT_WAITS_RESULT, ToolCallState};

use crate::agent_run_tool_authority::{Resolution, ToolCallRow, resolve};
use crate::agent_run_work::complete_unavailable;

/// Checks the pending call `row` against the manuscript of its time, and settles it with its record
/// or refuses it. The screen of the Decision applied the limits of the Run.
pub(crate) async fn execute(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    row: &ToolCallRow,
    proposed: &ProposedReplacement,
) -> Result<(), CompleteAgentRunError> {
    let run = crate::agent_run_work::load_run_phase(client, claim).await?;
    let read_texts: HashMap<String, String> =
        crate::agent_run_propose_edit::open_set(client, claim, &run)
            .await?
            .locations
            .into_iter()
            .filter_map(|location| Some((location.block_id, location.block_text?)))
            .collect();
    let Some(live) = Box::pin(crate::agent_run_manuscript::read(client, claim)).await? else {
        return crate::agent_run_manuscript::refuse(client, claim, row).await;
    };
    let chapters = live.chapters.clone();
    let suggestion = match proposed.admit(&chapters, &live.readable(), &read_texts) {
        Ok(suggestion) => suggestion,
        Err(refusal) => {
            let result = refusal.result(&row.call_id);
            let refused =
                Resolution::host(ToolCallState::Refused, Some(refusal.label()), Some(&result));
            return resolve(client, claim, row, refused).await;
        }
    };
    let record = serde_json::to_string(&suggestion).map_err(complete_unavailable)?;
    client
        .execute(
            "UPDATE storyos.model_attempts AS attempt
                SET payload = jsonb_set(attempt.payload, '{proposed_replacement}',
                      $4::text::jsonb || jsonb_build_object('tool_call_id', $3::text))
               FROM storyos.tool_calls AS call
              WHERE call.owner_user_id = $1::text::uuid AND call.project_id = $2::text::uuid
                AND call.tool_call_id = $3::text::uuid
                AND (attempt.owner_user_id, attempt.project_id, attempt.model_attempt_id) =
                    (call.owner_user_id, call.project_id, call.model_attempt_id)",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &row.tool_call_id,
                &record,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    let result = storyos_core::host_tool_result(REPLACEMENT_WAITS_RESULT);
    resolve(client, claim, row, Resolution::settled(&result)).await
}

#[cfg(test)]
#[path = "agent_run_propose_replacement_tests.rs"]
pub(crate) mod tests;
