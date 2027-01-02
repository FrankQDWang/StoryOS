//! The Host Tool `propose_edit` in the store (ADR 0091). The Decision transaction refuses each
//! call that a limit or the prose change validation refuses. The Tool Gateway revises each open
//! suggestion of an accepted call, opens a Proposal for its other changes, and keeps its record on
//! the Model Attempt of the call. The read gives a Run that made a Proposal the public
//! `prose_change` of that record.

use std::collections::{BTreeMap, BTreeSet};

use storyos_application::{
    AgentRunDecisionInspect, ChapterId, ClaimedAgentRun, CompleteAgentRunError,
    CreateAgentRunError, DeclaredTarget, ProjectScope,
};
use storyos_core::{
    DeclaredLocation, DeclaredTargetKind, LocationRefusal, ProposeEditHistory, ProposeEditRefusal,
    ProposedEdit, ProseChangeCandidate, RequestedToolCall, ToolCallBatch, ToolCallState,
    ValidatedEdit,
};

use crate::admitted_proposal_target::AdmittedTarget;
use crate::agent_run_tool_authority::{Resolution, ToolCallRow, resolve};
use crate::agent_run_work::complete_unavailable;
use crate::create_agent_run::{agent_run_database_error, agent_run_parse_error};
use crate::manuscript_search::{LiveChapterReadExtent, read_live_chapter_blocks};
use crate::revise_open_candidates::{Joined, Revision};

/// Refuses each `propose_edit` and `propose_replacement` call of `batch` from `response` that the
/// limits of the Run refuse, and each `propose_edit` call that the prose change validation against
/// `declared` refuses.
pub(crate) async fn screen(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    declared: &[DeclaredLocation],
    response: &storyos_application::ModelResponse,
    batch: ToolCallBatch,
) -> Result<ToolCallBatch, CompleteAgentRunError> {
    let names = [
        storyos_core::ToolOperation::ProposeEdit.function_name(),
        storyos_core::ToolOperation::ProposeReplacement.function_name(),
    ];
    let ToolCallBatch::Valid(calls) = &batch else {
        return Ok(batch);
    };
    if !calls.iter().any(|call| match call {
        RequestedToolCall::Validated(call) => names.contains(&&*call.name),
        RequestedToolCall::Refused(call) => names.contains(&&*call.name),
    }) {
        return Ok(batch);
    }
    // A steering input permits the next call, as a steering decision does.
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
    let open = crate::open_blocks::open_set(client, claim, declared.to_vec()).await?;
    let row = client
        .query_one(
            "SELECT count(*) FILTER (WHERE call.state = 'refused'),
                    COALESCE(bool_or(call.state = 'settled'
                                     AND call.decision_position >= $5::text::numeric), false)
               FROM storyos.tool_calls AS call
              WHERE call.owner_user_id = $1::text::uuid AND call.project_id = $2::text::uuid
                AND call.run_id = $3::text::uuid AND call.tool_spec_revision = ANY($4)",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &claim.run_id,
                &&storyos_core::CHANGE_SPEC_REVISIONS[..],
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
        &open.locations,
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
            "SELECT call.model_attempt_id::text, call.decision_id::text,
                    earlier.refused, earlier.for_change
               FROM storyos.tool_calls AS call,
                    LATERAL (SELECT count(*) AS refused,
                                    COALESCE(bool_or(other.refusal = ANY($5)), false) AS for_change
                               FROM storyos.tool_calls AS other
                              WHERE (other.owner_user_id, other.project_id, other.run_id) =
                                    (call.owner_user_id, call.project_id, call.run_id)
                                AND other.state = 'refused'
                                AND other.tool_spec_revision = ANY($4)) AS earlier
              WHERE call.owner_user_id = $1::text::uuid AND call.project_id = $2::text::uuid
                AND call.tool_call_id = $3::text::uuid",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &row.tool_call_id,
                &&storyos_core::CHANGE_SPEC_REVISIONS[..],
                &&CHANGED_PARAGRAPH[..],
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    let (attempt_id, decision_id): (String, String) = (owner.get(0), owner.get(1));
    let refused = usize::try_from(owner.get::<_, i64>(/*idx*/ 2)).unwrap_or(usize::MAX);
    let refused_for_change: bool = owner.get(/*idx*/ 3);
    // The limit of the Run permits one more call after a refusal of this one.
    let can_call_again = refused.saturating_add(1) < storyos_core::MAX_REFUSED_PROPOSE_EDIT_CALLS;
    let whole = can_call_again && !refused_for_change;
    let open_set = open_set(client, claim, &run).await?;
    let opened = match edit.validate(&open_set.locations) {
        Err(refusal) => Err((refusal, Vec::new())),
        Ok(validated) => {
            open(
                client,
                claim,
                &run,
                (&attempt_id, &decision_id),
                edit,
                &validated,
                (&open_set, whole),
            )
            .await?
        }
    };
    let text = match &opened {
        Ok(places) => storyos_core::opened_proposal_result(places),
        Err((refusal, changed)) => storyos_core::changed_paragraphs_result(*refusal, changed),
    };
    let refusal = opened.err().map(|(refusal, _)| refusal);
    let result = storyos_core::host_tool_result(&text);
    let state = match refusal {
        Some(_) => ToolCallState::Refused,
        None => ToolCallState::Settled,
    };
    let resolution = Resolution::host(state, refusal.map(ProposeEditRefusal::label), Some(&result));
    resolve(client, claim, row, resolution).await
}

/// The reasons of a change whose paragraph does not have the text or the open suggestion that the model
/// read last. The model gets them with a new read.
const CHANGED_PARAGRAPH: [&str; 2] = ["stale_candidate", "changed_head"];

/// The address of the Chapter and the number of each Block of `changed`, a Chapter ID and a Block ID, in
/// the manuscript now. A Block that is not in its live Chapter has none.
async fn block_numbers(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    changed: &[(&str, &str)],
) -> Result<Vec<(i64, usize)>, CompleteAgentRunError> {
    if changed.is_empty() {
        return Ok(Vec::new());
    }
    let titles = (crate::listed_chapters::live_chapter_titles(client, scope).await)
        .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
    let mut numbers = Vec::with_capacity(changed.len());
    for (chapter_id, title) in &titles {
        let named = || (changed.iter()).filter(|(chapter, _)| *chapter == chapter_id);
        if named().next().is_none() {
            continue;
        }
        let extent = LiveChapterReadExtent::CurrentChapter {
            chapter_id: &ChapterId::new(chapter_id.as_str()),
        };
        let chapters = (read_live_chapter_blocks(client, scope, extent).await)
            .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
        let blocks = chapters.iter().flat_map(|chapter| &chapter.blocks);
        numbers.extend(
            (blocks.enumerate())
                .filter(|(_, block)| named().any(|(_, id)| *id == block.manuscript_block_id))
                .map(|(index, _)| (title.address, index + 1)),
        );
    }
    Ok(numbers)
}

/// The Blocks and the open suggestions as the Run `run` got them last.
async fn open_set(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &crate::agent_run_work::RunPhaseRow,
) -> Result<crate::open_blocks::OpenSet, CompleteAgentRunError> {
    let declared: Vec<DeclaredLocation> =
        crate::agent_run_create_dispatch::declared_targets(client, claim, run.chapter()?)
            .await?
            .iter()
            .map(DeclaredTarget::location)
            .collect();
    crate::open_blocks::open_set(client, claim, declared).await
}

/// Why a call opened no change, and the `block_numbers` of each changed paragraph.
type NoneOpened = (ProposeEditRefusal, Vec<(i64, usize)>);

/// Applies the `candidates` of the validated call and keeps their record on the Model Attempt `attempt.0` of
/// the Decision `attempt.1`. It gives each change of `edit` by its 1-based place, with the refusal
/// of a change that did not open (issue 2527). `StaleCandidate` when the author changed an open
/// suggestion of the call after the model read it, `ChangedBlock` when the text of a target Block
/// changed after the model read it, and `NotOpened` when no other block opened. The first such changed
/// paragraph of the Run refuses the whole call, so the model can give all its changes again in one
/// Proposal. Without `whole`, an earlier call of the Run got that refusal or the Run can not call again, and
/// the other changes open.
async fn open(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &crate::agent_run_work::RunPhaseRow,
    (attempt_id, decision_id): (&str, &str),
    edit: &ProposedEdit,
    ValidatedEdit {
        candidates,
        refused: left_out,
    }: &ValidatedEdit,
    (open, whole): (&crate::open_blocks::OpenSet, bool),
) -> Result<Result<Vec<(usize, Option<LocationRefusal>)>, NoneOpened>, CompleteAgentRunError> {
    use storyos_contracts::ProseChangeLocationOutcome as Outcome;
    let whole = whole && candidates.len() > 1;
    if whole {
        (client.batch_execute("SAVEPOINT propose_edit_start").await)
            .map_err(complete_unavailable)?;
    }
    let (locations, replaced) = apply(client, claim, run, decision_id, candidates, open).await?;
    // The new Proposal of the call, or else the first one that it revised.
    let proposal = |opened: bool| {
        locations
            .iter()
            .find_map(|location| match &location.outcome {
                Outcome::Opened { proposal_id, .. } if opened => Some(proposal_id.clone()),
                Outcome::Revised { proposal_id, .. } if !opened => Some(proposal_id.clone()),
                Outcome::Opened { .. } | Outcome::Revised { .. } | Outcome::Refused { .. } => None,
            })
    };
    let proposal_id = proposal(true).or_else(|| proposal(false));
    let refused = |labels: &[&str]| -> Vec<(&str, &str)> {
        (locations.iter())
            .filter(|location| {
                matches!(&location.outcome, Outcome::Refused { reason } if labels.contains(&&**reason))
            })
            .map(|location| (&*location.chapter_id, &*location.manuscript_block_id))
            .collect()
    };
    let changed = match whole || proposal_id.is_none() {
        true => block_numbers(client, &claim.project_scope, &refused(&CHANGED_PARAGRAPH)).await?,
        false => Vec::new(),
    };
    let Some(proposal_id) = proposal_id.filter(|_| changed.is_empty()) else {
        if whole {
            (client
                .batch_execute("ROLLBACK TO SAVEPOINT propose_edit_start")
                .await)
                .map_err(complete_unavailable)?;
        }
        let refusal = if !refused(&["stale_candidate"]).is_empty() {
            ProposeEditRefusal::StaleCandidate
        } else if !refused(&["changed_head"]).is_empty() {
            ProposeEditRefusal::ChangedBlock
        } else {
            ProposeEditRefusal::NotOpened
        };
        return Ok(Err((refusal, changed)));
    };
    let refusal_of = |block_id: &str| {
        let of_opening = || {
            (locations.iter())
                .find(|location| location.manuscript_block_id == block_id)
                .and_then(|location| match &location.outcome {
                    Outcome::Refused { reason } => Some(LocationRefusal::of_reason(reason)),
                    Outcome::Opened { .. } | Outcome::Revised { .. } => None,
                })
        };
        (left_out.iter())
            .find(|(left_out, _)| left_out == block_id)
            .map(|(_, refusal)| *refusal)
            .or_else(of_opening)
    };
    let places = (edit.changes.iter().enumerate())
        .map(|(index, change)| (index + 1, refusal_of(&change.block_id)))
        .collect();
    let record = serde_json::json!({
        "decision_id": decision_id,
        "text": edit.summary,
        "producer_input": storyos_core::canonical_json(&serde_json::json!(candidates)),
        "proposal_id": proposal_id,
        "locations": locations,
        "replaced": replaced,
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

/// Applies each change of `candidates`: a change of an open suggestion revises its Proposal, a
/// joinable Block joins the Proposal of a referenced suggestion that the call changes (ADR 0071), and each other
/// change opens in a new Proposal. It gives the locations in the order of the open set `open`, and the
/// state that each change of an open suggestion replaced.
async fn apply(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    run: &crate::agent_run_work::RunPhaseRow,
    decision_id: &str,
    candidates: &[ProseChangeCandidate],
    open: &crate::open_blocks::OpenSet,
) -> Result<
    (
        Vec<storyos_contracts::ProseChangeLocationInspect>,
        Vec<storyos_core::ReplacedState>,
    ),
    CompleteAgentRunError,
> {
    let ordered = storyos_core::in_open_set_order(candidates, &open.locations);
    let location = |change: &ProseChangeCandidate| {
        (open.locations.iter()).find(|target| {
            target.chapter_id == change.chapter_id && target.block_id == change.manuscript_block_id
        })
    };
    let kind = |change: &ProseChangeCandidate| location(change).map(|target| target.kind);
    let read_text = |change: &ProseChangeCandidate| {
        (location(change).and_then(|target| target.block_text.as_deref())).unwrap_or_default()
    };
    let mut revised: BTreeMap<&str, Vec<Revision<'_>>> = BTreeMap::new();
    let mut distances = BTreeSet::new();
    for change in &ordered {
        match kind(change) {
            Some(DeclaredTargetKind::PendingCandidate) => {
                let read = (open.candidates.iter())
                    .find(|read| read.manuscript_block_id == change.manuscript_block_id)
                    .expect("the open suggestion of the location");
                revised
                    .entry(&read.proposal_id)
                    .or_default()
                    .push((change, read));
            }
            Some(DeclaredTargetKind::JoinableBlock { distance }) => {
                distances.insert(distance);
            }
            Some(DeclaredTargetKind::ChapterBlock) | None => {}
        }
    }
    let growing = match distances.is_empty() {
        true => None,
        false => crate::admitted_proposal_target::active_record(client, claim)
            .await?
            .and_then(|record| {
                let changed: Vec<_> = revised.values().flatten().map(|(_, read)| *read).collect();
                storyos_core::growing_proposal(&record, &changed).map(str::to_owned)
            }),
    };
    let joins = |change: &ProseChangeCandidate| {
        growing.is_some()
            && matches!(kind(change), Some(DeclaredTargetKind::JoinableBlock { distance })
                if storyos_core::joins_with_no_gap(distance, &distances))
    };
    let mut locations = Vec::with_capacity(ordered.len());
    let mut replaced = Vec::new();
    for (proposal_id, changes) in &revised {
        let joined: Vec<Joined<'_>> = (ordered.iter().copied())
            .filter(|change| growing.as_deref() == Some(*proposal_id) && joins(change))
            .map(|change| (change, read_text(change)))
            .collect();
        let applied = crate::revise_open_candidates::apply(client, claim, changes, &joined).await?;
        locations.extend(applied.0);
        replaced.extend(applied.1);
    }
    let targets: Vec<AdmittedTarget> = (ordered.iter())
        .filter(|change| kind(change) != Some(DeclaredTargetKind::PendingCandidate))
        .filter(|change| !joins(change))
        .map(|change| AdmittedTarget {
            chapter_id: change.chapter_id.clone(),
            collection: false,
            block_id: change.manuscript_block_id.clone(),
            revision_id: change.base_authoritative_revision_id.clone(),
            block_text: read_text(change).to_owned(),
        })
        .collect();
    let message = &run.author_message;
    locations.extend(
        crate::open_block_proposal::open(client, claim, decision_id, message, candidates, &targets)
            .await?,
    );
    locations.sort_by_key(|location| {
        (ordered.iter())
            .position(|change| change.manuscript_block_id == location.manuscript_block_id)
    });
    Ok((locations, replaced))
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
#[path = "agent_run_new_version_tests.rs"]
mod new_version_tests;

#[cfg(test)]
#[path = "agent_run_propose_removal_tests.rs"]
mod removal_tests;

#[cfg(test)]
#[path = "agent_run_propose_removal_undo_tests.rs"]
mod removal_undo_tests;

#[cfg(test)]
#[path = "manuscript_one_paragraph_payload_tests.rs"]
mod one_paragraph_payload_tests;
