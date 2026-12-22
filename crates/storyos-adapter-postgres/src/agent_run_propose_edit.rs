//! The Host Tool `propose_edit` in the store (ADR 0091). The Decision transaction refuses each
//! call that a limit or the prose change validation refuses. The Tool Gateway opens the Proposal
//! of an accepted call with the code of the prose change reply, and keeps its record on the
//! Model Attempt of the call. The read gives a Run that made a Proposal the public
//! `prose_change` of that record.

use storyos_application::{
    AgentRunDecisionInspect, ClaimedAgentRun, CompleteAgentRunError, CreateAgentRunError,
    DeclaredTarget, ProjectScope,
};
use storyos_core::{
    DeclaredLocation, LocationRefusal, PROPOSE_EDIT_TOOL_SPEC, ProposeEditHistory,
    ProposeEditRefusal, ProposedEdit, RequestedToolCall, ToolCallBatch, ToolCallState,
};

use crate::agent_run_observation::open_selected_proposal;
use crate::agent_run_tool_authority::{Resolution, ToolCallRow, resolve};
use crate::agent_run_work::complete_unavailable;
use crate::create_agent_run::{agent_run_database_error, agent_run_parse_error};

/// Refuses each `propose_edit` call of `batch` from `response` that the limits of the Run or the
/// prose change validation against `declared` refuse.
pub(crate) async fn screen(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    declared: &[DeclaredLocation],
    response: &storyos_application::ModelResponse,
    batch: ToolCallBatch,
) -> Result<ToolCallBatch, CompleteAgentRunError> {
    let name = storyos_core::ToolOperation::ProposeEdit.function_name();
    let ToolCallBatch::Valid(calls) = &batch else {
        return Ok(batch);
    };
    if !calls.iter().any(|call| match call {
        RequestedToolCall::Validated(call) => call.name == name,
        RequestedToolCall::Refused(call) => call.name == name,
    }) {
        return Ok(batch);
    }
    // A steering input permits the next call, as a steering decision does (ADR 0091).
    let active: String = client
        .query_one(
            "SELECT active_decision_position::text FROM storyos.agent_runs
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND run_id = $3::text::uuid",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &claim.run_id,
            ],
        )
        .await
        .map_err(complete_unavailable)?
        .get(/*idx*/ 0);
    let steered = crate::agent_run_steering::last_read_position(client, claim, &active).await?;
    let open = crate::open_blocks::open_locations(client, claim, declared.to_vec()).await?;
    let row = client
        .query_one(
            "SELECT count(*) FILTER (WHERE call.state = 'refused'),
                    COALESCE(bool_or(call.state = 'settled'
                                     AND call.decision_position >= $5::text::numeric), false)
               FROM storyos.tool_calls AS call
              WHERE call.owner_user_id = $1::text::uuid AND call.project_id = $2::text::uuid
                AND call.run_id = $3::text::uuid AND call.tool_spec_revision = $4",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &claim.run_id,
                &PROPOSE_EDIT_TOOL_SPEC.revision,
                &steered,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    let history = ProposeEditHistory {
        refused: usize::try_from(row.get::<_, i64>(/*idx*/ 0)).unwrap_or(usize::MAX),
        proposal_open: row.get(/*idx*/ 1),
    };
    Ok(storyos_core::screen_proposed_edits(
        batch,
        &response.items,
        &open,
        history,
    ))
}

/// Opens the Proposal of the pending `propose_edit` call `row` of the active RunStep and settles
/// the call. The Proposal source is the Decision that holds the call. A call that opens no
/// Proposal is refused.
pub(crate) async fn execute(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    row: &ToolCallRow,
    edit: &ProposedEdit,
) -> Result<(), CompleteAgentRunError> {
    let run = crate::agent_run_work::load_run_phase(client, claim).await?;
    // The Attempt of the call can be a successor of the Attempt of the RunStep.
    let owner = client
        .query_one(
            "SELECT model_attempt_id::text, decision_id::text FROM storyos.tool_calls
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND tool_call_id = $3::text::uuid",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &row.tool_call_id,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    let (attempt_id, decision_id): (String, String) = (owner.get(0), owner.get(1));
    let declared: Vec<DeclaredLocation> =
        crate::agent_run_create_dispatch::declared_targets(client, claim, run.chapter()?)
            .await?
            .iter()
            .map(DeclaredTarget::location)
            .collect();
    let open_set = crate::open_blocks::open_locations(client, claim, declared).await?;
    let opened = match edit.validate(&open_set) {
        Err(refusal) => Err(refusal),
        Ok(candidates) => {
            open(
                client,
                claim,
                &run,
                (&attempt_id, &decision_id),
                edit,
                &candidates,
                &open_set,
            )
            .await?
        }
    };
    let text = match &opened {
        Ok(places) => storyos_core::opened_proposal_result(places),
        Err(refusal) => refusal.result_text(),
    };
    let refusal = opened.err();
    let result = storyos_core::ToolResultText {
        digest: format!("sha256:{}", storyos_core::hex_sha256(text.as_bytes())),
        bytes: text.len(),
        text,
        shown_chapters: Vec::new(),
    };
    let state = match refusal {
        Some(_) => ToolCallState::Refused,
        None => ToolCallState::Settled,
    };
    let resolution = Resolution::host(state, refusal.map(ProposeEditRefusal::label), Some(&result));
    resolve(client, claim, row, resolution).await
}

/// Opens the Proposal of the validated `candidates` and keeps its record on the Model Attempt
/// `attempt.0` of the Decision `attempt.1`. It gives each change of `edit` by its 1-based place,
/// with the refusal of a change that did not open (issue 2527). `StaleCandidate` when the
/// referenced candidate changed after the request read it, `ChangedHead` when a target Chapter
/// head changed after its base, and `NotOpened` when no other block opened.
async fn open(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &crate::agent_run_work::RunPhaseRow,
    (attempt_id, decision_id): (&str, &str),
    edit: &ProposedEdit,
    candidates: &[storyos_core::ProseChangeCandidate],
    open: &[DeclaredLocation],
) -> Result<Result<Vec<(usize, Option<LocationRefusal>)>, ProposeEditRefusal>, CompleteAgentRunError>
{
    let opening = open_selected_proposal(
        client,
        claim,
        run,
        decision_id,
        &edit.summary,
        Some(candidates),
        opening_targets(candidates, open),
    )
    .await?;
    let Some(proposal_id) = opening.proposal_id else {
        let refused = |label: &str| {
            opening.locations.iter().flatten().any(|location| {
                matches!(&location.outcome,
                    storyos_contracts::ProseChangeLocationOutcome::Refused { reason }
                        if reason == label)
            })
        };
        return Ok(Err(if refused("stale_candidate") {
            ProposeEditRefusal::StaleCandidate
        } else if refused("changed_head") {
            ProposeEditRefusal::ChangedHead
        } else {
            ProposeEditRefusal::NotOpened
        }));
    };
    let refusal_of = |block_id: &str| {
        (opening.locations.iter().flatten())
            .find(|location| location.manuscript_block_id == block_id)
            .and_then(|location| match &location.outcome {
                storyos_contracts::ProseChangeLocationOutcome::Refused { reason } => {
                    Some(LocationRefusal::of_reason(reason))
                }
                storyos_contracts::ProseChangeLocationOutcome::Opened { .. }
                | storyos_contracts::ProseChangeLocationOutcome::Revised { .. } => None,
            })
    };
    let places = (edit.changes.iter().enumerate())
        .map(|(index, change)| (index + 1, refusal_of(&change.block_id)))
        .collect();
    let record = serde_json::json!({
        "decision_id": decision_id,
        "text": edit.summary,
        "producer_input": storyos_core::canonical_json(&serde_json::json!(candidates)),
        "proposal_id": proposal_id,
        "locations": opening.locations,
    });
    client
        .execute(
            "UPDATE storyos.model_attempts
                SET payload = jsonb_set(payload, '{proposed_edit}', $4::text::jsonb)
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND model_attempt_id = $3::text::uuid",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &attempt_id,
                &record.to_string(),
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    Ok(Ok(places))
}

/// The targets of the changes `candidates` in the order of the open set `open`
/// (`storyos_core::in_open_set_order`).
fn opening_targets(
    candidates: &[storyos_core::ProseChangeCandidate],
    open: &[DeclaredLocation],
) -> Vec<crate::admitted_proposal_target::AdmittedTarget> {
    (storyos_core::in_open_set_order(candidates, open).into_iter())
        .map(
            |candidate| crate::admitted_proposal_target::AdmittedTarget {
                chapter_id: candidate.chapter_id.clone(),
                collection: false,
                block_id: candidate.manuscript_block_id.clone(),
                revision_id: candidate.base_authoritative_revision_id.clone(),
                block_text: String::new(),
            },
        )
        .collect()
}

/// The row of the record of the last `propose_edit` call of the Run `run_id` that made a
/// Proposal. `public_decision` decodes it only when the decision uses it.
pub(crate) async fn last_proposed_edit(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    run_id: &str,
) -> Result<Option<tokio_postgres::Row>, CreateAgentRunError> {
    client
        .query_opt(
            "SELECT (payload -> 'proposed_edit')::text FROM storyos.model_attempts
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND run_id = $3::text::uuid AND payload ? 'proposed_edit'
              ORDER BY decision_position DESC LIMIT 1",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
            ],
        )
        .await
        .map_err(agent_run_database_error)
}

/// Gives a Run that made a Proposal with `propose_edit` the public `prose_change` of its last
/// such call, the `last_proposed_edit` record, in place of its final answer or of a later
/// refusal. A Run with ToolCalls in progress keeps its `decision`.
pub(crate) fn public_decision(
    last_proposed_edit: Option<&tokio_postgres::Row>,
    decision: &mut AgentRunDecisionInspect,
) -> Result<(), CreateAgentRunError> {
    let continuation_binding_id = match decision {
        AgentRunDecisionInspect::Absent | AgentRunDecisionInspect::ExecutionRefused { .. } => None,
        AgentRunDecisionInspect::Advisory {
            continuation_binding_id,
            ..
        } => continuation_binding_id.clone(),
        AgentRunDecisionInspect::ProseChange { .. }
        | AgentRunDecisionInspect::ToolRequest { .. }
        | AgentRunDecisionInspect::ResearchSynthesis { .. } => return Ok(()),
    };
    let Some(row) = last_proposed_edit else {
        return Ok(());
    };
    let record: serde_json::Value =
        serde_json::from_str(row.get(/*idx*/ 0)).map_err(agent_run_parse_error)?;
    let text = |field: &str| record[field].as_str().unwrap_or_default().to_owned();
    *decision = AgentRunDecisionInspect::ProseChange {
        decision_id: text("decision_id"),
        selected: true,
        text: text("text"),
        producer_input: text("producer_input"),
        locations: serde_json::from_value(record["locations"].clone())
            .map_err(agent_run_parse_error)?,
        continuation_binding_id,
        opened_proposal_id: Some(text("proposal_id")),
    };
    Ok(())
}

#[cfg(test)]
#[path = "agent_run_propose_edit_tests.rs"]
pub(crate) mod tests;

#[cfg(test)]
#[path = "agent_run_propose_edit_revise_tests.rs"]
pub(crate) mod revise_tests;

#[cfg(test)]
#[path = "agent_run_propose_removal_tests.rs"]
mod removal_tests;

#[cfg(test)]
#[path = "agent_run_propose_removal_undo_tests.rs"]
mod removal_undo_tests;

#[cfg(test)]
#[path = "manuscript_one_paragraph_payload_tests.rs"]
mod one_paragraph_payload_tests;
