//! The state of an earlier suggestion of before a replaced answer, which each `propose_edit` call
//! records and the admission of a version of the turn puts back (ADR 0139).

use std::collections::{BTreeMap, BTreeSet};

use storyos_application::{ProjectCommandError, ProjectScope, RunPlace};
use storyos_core::{ProposalOperationKind, ReplacedState, SuggestionState, state_before};

use crate::command_sequence::{one_row, unavailable};
use crate::open_candidates::ReservedBlocks;
use crate::revise_open_candidates::{ProposalHead, insert_revision};
use crate::statement_cache::{Client, together};

/// What the admission of a version puts back in one Proposal, in one new Proposal Revision.
#[derive(Debug)]
pub(crate) struct PutBack {
    head: ProposalHead,
    revision_id: String,
    /// The bundle policy of before the first join, when no Block that joined in a replaced answer
    /// stays.
    bundle_policy: Option<String>,
    /// The Block and the earlier state of each Operation. `None` takes the Block out of the Proposal.
    operations: BTreeMap<String, (String, Option<SuggestionState>)>,
}

/// What a version puts back, by the identity of the Proposal.
pub(crate) type PutBacks = BTreeMap<String, PutBack>;

/// Reads what a version at `place` puts back: each open suggestion of another turn that still has
/// the state that a version of this turn gave it.
pub(crate) async fn read(
    client: &Client,
    scope: &ProjectScope,
    place: &RunPlace,
) -> Result<PutBacks, ProjectCommandError> {
    let RunPlace::VersionOf { run_id } = place else {
        return Ok(PutBacks::new());
    };
    let rows = client
        .query(
            concat!(
                "WITH version AS MATERIALIZED (SELECT turn.run_id FROM ",
                crate::agent_run_path::turn_versions!(
                    "$1::text::uuid",
                    "$2::text::uuid",
                    "$3::text::uuid"
                ),
                " AS turn)
                 SELECT operation.proposal_id::text, operation.operation_id::text,
                        operation.manuscript_block_id::text, operation.candidate_text,
                        operation.operation_kind,
                        jsonb_agg(replaced ORDER BY attempt.run_id DESC,
                                  attempt.decision_position DESC)::text,
                        revision.revision_id::text, revision.base_authoritative_revision_id::text,
                        proposal.manuscript_block_id::text, revision.candidate_text
                   FROM storyos.model_attempts AS attempt
                  CROSS JOIN LATERAL jsonb_array_elements(
                     attempt.payload #> '{proposed_edit,replaced}') AS replaced
                   JOIN storyos.proposal_operations AS operation
                     ON (operation.owner_user_id, operation.project_id, operation.proposal_id,
                         operation.operation_id) =
                        (attempt.owner_user_id, attempt.project_id,
                         (replaced ->> 'proposal_id')::uuid, (replaced ->> 'operation_id')::uuid)
                   JOIN storyos.proposals AS proposal
                     ON (proposal.owner_user_id, proposal.project_id, proposal.proposal_id) =
                        (operation.owner_user_id, operation.project_id, operation.proposal_id)
                   JOIN storyos.proposal_heads AS head
                     ON (head.owner_user_id, head.project_id, head.proposal_id) =
                        (operation.owner_user_id, operation.project_id, operation.proposal_id)
                   JOIN storyos.proposal_revisions AS revision
                     ON (revision.owner_user_id, revision.project_id, revision.proposal_id,
                         revision.revision_id) =
                        (head.owner_user_id, head.project_id, head.proposal_id, head.current_revision_id)
                  WHERE attempt.owner_user_id = $1::text::uuid AND attempt.project_id = $2::text::uuid
                    AND attempt.run_id IN (SELECT run_id FROM version)
                    AND proposal.source_run_id NOT IN (SELECT run_id FROM version)
                    AND ",
                crate::open_candidates::open_candidate_condition!(),
                " GROUP BY operation.owner_user_id, operation.project_id, operation.proposal_id,
                           operation.operation_id, revision.revision_id,
                           revision.base_authoritative_revision_id, revision.candidate_text,
                           proposal.manuscript_block_id
                  ORDER BY operation.operation_id"
            ),
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
            ],
        )
        .await
        .map_err(unavailable)?;
    let mut backs = PutBacks::new();
    let mut keep_joined = BTreeSet::new();
    for row in rows {
        let proposal_id: String = row.get(/*idx*/ 0);
        let present = SuggestionState {
            candidate_text: row.get(/*idx*/ 3),
            operation_kind: row.get(/*idx*/ 4),
        };
        let changes: Vec<ReplacedState> =
            serde_json::from_str(row.get(/*idx*/ 5)).map_err(unavailable)?;
        let before = state_before(&present, &changes);
        let joined = changes.iter().find(|change| change.before.is_none());
        if joined.is_some() && before.is_some() {
            keep_joined.insert(proposal_id.clone());
        }
        if before == Some(&present) {
            continue;
        }
        let back = backs.entry(proposal_id).or_insert_with(|| PutBack {
            head: ProposalHead {
                revision_id: row.get(/*idx*/ 6),
                base_revision_id: row.get(/*idx*/ 7),
                summary: (row.get(/*idx*/ 8), row.get(/*idx*/ 9)),
            },
            revision_id: uuid::Uuid::now_v7().to_string(),
            bundle_policy: None,
            operations: BTreeMap::new(),
        });
        if let (None, Some(joined)) = (before, joined) {
            // The identity of an Operation is a UUIDv7, so the first join comes first.
            (back.bundle_policy).get_or_insert_with(|| joined.bundle_policy.clone());
        }
        let state = (row.get(/*idx*/ 2), before.cloned());
        back.operations.insert(row.get(/*idx*/ 1), state);
    }
    for (_, back) in (backs.iter_mut()).filter(|(id, _)| keep_joined.contains(*id)) {
        back.bundle_policy = None;
    }
    Ok(backs)
}

/// Gives the open suggestions of `reserved` their state after `backs`, and gives the Blocks that go
/// out of a Proposal.
pub(crate) fn apply(backs: &PutBacks, reserved: &mut ReservedBlocks) -> BTreeSet<String> {
    let mut freed = BTreeSet::new();
    for candidate in &mut reserved.candidates {
        let Some(back) = backs.get(&candidate.proposal_id) else {
            continue;
        };
        candidate.revision_id.clone_from(&back.revision_id);
        match back.operations.get(&candidate.operation_id) {
            Some((_, Some(state))) => {
                candidate.candidate_text.clone_from(&state.candidate_text);
                reserved.removals.remove(&candidate.operation_id);
                if state.operation_kind == ProposalOperationKind::Removal.code() {
                    reserved.removals.insert(candidate.operation_id.clone());
                }
            }
            Some((block_id, None)) => drop(freed.insert(block_id.clone())),
            None => {}
        }
    }
    freed
}

/// Whether a version of a turn made the Proposal Revision `$revision_id` of the scope `$1` and `$2`, to
/// put suggestions back. The Proposal Generation of its Run then has the identity of that Revision.
macro_rules! put_back_revision {
    ($revision_id:literal) => {
        concat!(
            "EXISTS (SELECT 1 FROM storyos.proposal_generations AS put_back
                      WHERE put_back.owner_user_id = $1::text::uuid
                        AND put_back.project_id = $2::text::uuid
                        AND put_back.generation_id = ",
            $revision_id,
            ")"
        )
    };
}
pub(crate) use put_back_revision;

/// Writes `backs` of the Run `run_id` in one group: for each Proposal the new Revision, its bundle
/// policy, and the state of each Operation. A Block that goes out leaves a rejected Operation.
pub(crate) async fn write(
    client: &Client,
    scope: &ProjectScope,
    run_id: &str,
    backs: &PutBacks,
) -> Result<(), ProjectCommandError> {
    let written = (backs.iter())
        .map(|(proposal_id, back)| write_one(client, scope, run_id, proposal_id, back));
    together(written).await.into_iter().collect()
}

async fn write_one(
    client: &Client,
    scope: &ProjectScope,
    run_id: &str,
    proposal_id: &str,
    back: &PutBack,
) -> Result<(), ProjectCommandError> {
    let (owner, project) = (scope.owner_user_id.as_ref(), scope.project_id.as_ref());
    let column = |value: fn(&SuggestionState) -> &str| -> Vec<Option<&str>> {
        (back.operations.values())
            .map(|(_, before)| before.as_ref().map(value))
            .collect()
    };
    let texts = column(|state| &state.candidate_text);
    let kinds = column(|state| &state.operation_kind);
    let ids: Vec<&String> = back.operations.keys().collect();
    let (summary_block, summary_text) = &back.head.summary;
    let summary = (back.operations.values().zip(&texts))
        .find(|((block_id, _), _)| block_id == summary_block)
        .and_then(|(_, text)| *text)
        .unwrap_or(summary_text);
    let validation_id = uuid::Uuid::now_v7().to_string();
    let revision = [back.revision_id.as_str(), validation_id.as_str()];
    let (revised, generated, policy, restored) = tokio::join!(
        biased;
        insert_revision(client, scope, proposal_id, &back.head, revision, summary),
        async { client.execute(
            "INSERT INTO storyos.proposal_generations
               (owner_user_id, project_id, generation_id, proposal_id, last_applied_stream_seq,
                run_id)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid, 0,
                     $5::text::uuid)",
            &[&owner, &project, &back.revision_id, &proposal_id, &run_id],
        ).await },
        async { client.execute(
            "UPDATE storyos.proposals SET bundle_policy = COALESCE($4, bundle_policy)
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND proposal_id = $3::text::uuid",
            &[&owner, &project, &proposal_id, &back.bundle_policy],
        ).await },
        async { client.execute(
            "UPDATE storyos.proposal_operations AS operation
                SET candidate_text = COALESCE(back.text, operation.candidate_text),
                    operation_kind = COALESCE(back.kind, operation.operation_kind),
                    resolution = CASE WHEN back.text IS NULL THEN 'rejected' ELSE 'pending' END,
                    reservation_state = CASE WHEN back.text IS NULL THEN 'resolved'
                                             ELSE 'unresolved' END
               FROM unnest($4::text[], $5::text[], $6::text[]) AS back(operation_id, text, kind)
              WHERE operation.owner_user_id = $1::text::uuid
                AND operation.project_id = $2::text::uuid
                AND operation.proposal_id = $3::text::uuid
                AND operation.operation_id = back.operation_id::uuid
                AND operation.resolution = 'pending'
                AND operation.reservation_state = 'unresolved'",
            &[&owner, &project, &proposal_id, &ids, &texts, &kinds],
        ).await },
    );
    revised?;
    one_row(generated, "the Proposal Generation has no row")?;
    one_row(
        policy,
        "the Proposal of a suggestion that goes back has no row",
    )?;
    if restored.map_err(unavailable)? != back.operations.len() as u64 {
        return Err(unavailable("a suggestion did not go back"));
    }
    Ok(())
}
