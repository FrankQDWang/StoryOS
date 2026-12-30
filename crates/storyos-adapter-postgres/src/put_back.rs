//! The state of an earlier suggestion of before a replaced answer (ADR 0139). Each accepted
//! `propose_edit` call records what it replaced, and the admission of a version of the turn puts it
//! back.

use std::collections::{BTreeMap, BTreeSet};

use storyos_application::{ProjectCommandError, ProjectScope, RunPlace};
use storyos_core::{OpenCandidate, ReplacedState, SuggestionState, SuggestionStep};

use crate::command_sequence::unavailable;
use crate::statement_cache::Client;

/// Whether `operation` is a part of its open Proposal. A version of a turn takes a Block that joined
/// in the replaced answer out of the Proposal: its Operation is pending with no reservation.
macro_rules! in_open_proposal {
    ($operation:literal) => {
        concat!(
            "NOT (",
            $operation,
            ".resolution = 'pending' AND ",
            $operation,
            ".reservation_state = 'resolved')"
        )
    };
}
pub(crate) use in_open_proposal;

/// What the admission of a version puts back in one Proposal, in one new Proposal Revision.
#[derive(Debug)]
pub(crate) struct PutBack {
    proposal_id: String,
    prior_revision_id: String,
    revision_id: String,
    validation_receipt_id: String,
    bundle_policy: Option<String>,
    operations: Vec<PutBackOperation>,
}

#[derive(Debug)]
struct PutBackOperation {
    operation_id: String,
    manuscript_block_id: String,
    /// `None` takes the Operation out of the Proposal: its Block joined in the replaced answer.
    before: Option<SuggestionState>,
    /// The Model Attempt and the Revision of each change that this takes back.
    undone: Vec<(String, String)>,
}

impl PutBack {
    /// Whether `operation_id` goes back, with its text, or `None` when this Proposal keeps it.
    pub(crate) fn text_of(&self, operation_id: &str) -> Option<&str> {
        let state = self.operation(operation_id)?.before.as_ref()?;
        Some(&state.candidate_text)
    }

    /// Whether `revision_id` is a change of `operation_id` that this takes back.
    pub(crate) fn takes_back(&self, operation_id: &str, revision_id: &str) -> bool {
        self.operation(operation_id).is_some_and(|operation| {
            operation
                .undone
                .iter()
                .any(|(_, undone)| undone == revision_id)
        })
    }

    pub(crate) fn revision_id(&self) -> &str {
        &self.revision_id
    }

    fn operation(&self, operation_id: &str) -> Option<&PutBackOperation> {
        (self.operations.iter()).find(|operation| operation.operation_id == operation_id)
    }
}

/// What `back` does to the Proposal `proposal_id`.
pub(crate) fn of_proposal<'a>(back: &'a [PutBack], proposal_id: &str) -> Option<&'a PutBack> {
    back.iter().find(|back| back.proposal_id == proposal_id)
}

/// Gives the open suggestions `candidates` their state after `back`, and gives the Blocks that it
/// takes out of a Proposal.
pub(crate) fn apply(back: &[PutBack], candidates: &mut Vec<OpenCandidate>) -> BTreeSet<String> {
    for candidate in candidates.iter_mut() {
        if let Some(back) = of_proposal(back, &candidate.proposal_id) {
            candidate.revision_id.clone_from(&back.revision_id);
            if let Some(text) = back.text_of(&candidate.operation_id) {
                candidate.candidate_text = text.to_owned();
            }
        }
    }
    (back.iter().flat_map(|back| &back.operations))
        .filter(|operation| operation.before.is_none())
        .map(|operation| operation.manuscript_block_id.clone())
        .collect()
}

/// The facts that decide what a version at `place` puts back: for each open Operation that an
/// answer of the turn changed, each step of the turn, of another Run, and of the author, the newest
/// first. A decision on a Revision comes after the change that made the Revision.
pub(crate) async fn read(
    client: &Client,
    scope: &ProjectScope,
    place: &RunPlace,
) -> Result<Vec<PutBack>, ProjectCommandError> {
    let RunPlace::VersionOf { run_id } = place else {
        return Ok(Vec::new());
    };
    let rows = client
        .query(
            concat!(
                "WITH RECURSIVE version AS MATERIALIZED (
                   SELECT turn.run_id FROM ",
                crate::agent_run_path::turn_versions!(
                    "$1::text::uuid",
                    "$2::text::uuid",
                    "$3::text::uuid"
                ),
                " AS turn
                 ), answer AS MATERIALIZED (
                   SELECT attempt.model_attempt_id, replaced,
                          (replaced ->> 'proposal_id')::uuid AS proposal_id,
                          (replaced ->> 'operation_id')::uuid AS operation_id,
                          (replaced ->> 'revision_id')::uuid AS revision_id
                     FROM storyos.model_attempts AS attempt,
                          jsonb_array_elements(attempt.payload #> '{proposed_edit,replaced}') AS replaced
                    WHERE attempt.owner_user_id = $1::text::uuid AND attempt.project_id = $2::text::uuid
                      AND attempt.run_id IN (SELECT run_id FROM version)
                      AND NOT COALESCE(attempt.payload #> '{proposed_edit,put_back}', '{}'::jsonb)
                            ? (replaced ->> 'operation_id')
                 ), changed AS (
                   SELECT proposal.proposal_id, head.current_revision_id
                     FROM storyos.proposals AS proposal
                     JOIN storyos.proposal_heads AS head USING (owner_user_id, project_id, proposal_id)
                     JOIN storyos.proposal_revisions AS revision
                       ON (revision.owner_user_id, revision.project_id, revision.proposal_id,
                           revision.revision_id) =
                          (head.owner_user_id, head.project_id, head.proposal_id, head.current_revision_id)
                    WHERE proposal.owner_user_id = $1::text::uuid AND proposal.project_id = $2::text::uuid
                      AND proposal.proposal_id IN (SELECT proposal_id FROM answer)
                      AND proposal.source_run_id NOT IN (SELECT run_id FROM version)
                      AND revision.closure = 'open'
                 ), chain AS (
                   SELECT proposal_id, current_revision_id AS revision_id, 0 AS depth FROM changed
                   UNION ALL
                   SELECT chain.proposal_id, revision.parent_revision_id, chain.depth + 1
                     FROM chain
                     JOIN storyos.proposal_revisions AS revision
                       ON revision.owner_user_id = $1::text::uuid AND revision.project_id = $2::text::uuid
                      AND (revision.proposal_id, revision.revision_id) = (chain.proposal_id, chain.revision_id)
                    WHERE revision.parent_revision_id IS NOT NULL
                 ), step AS (
                   SELECT chain.proposal_id, answer.operation_id, chain.depth, 1 AS made,
                          answer.model_attempt_id, answer.replaced
                     FROM chain JOIN answer USING (proposal_id, revision_id)
                   UNION ALL
                   SELECT chain.proposal_id, revision.edited_operation_id, chain.depth, 1, NULL, NULL
                     FROM chain JOIN storyos.proposal_revisions AS revision
                       ON revision.owner_user_id = $1::text::uuid AND revision.project_id = $2::text::uuid
                      AND (revision.proposal_id, revision.revision_id) = (chain.proposal_id, chain.revision_id)
                    WHERE revision.edited_operation_id IS NOT NULL
                   UNION ALL
                   SELECT chain.proposal_id, (location #>> '{outcome,operation_id}')::uuid, chain.depth, 1,
                          NULL, NULL
                     FROM changed
                     JOIN storyos.proposal_generations AS generation
                       ON generation.owner_user_id = $1::text::uuid AND generation.project_id = $2::text::uuid
                      AND generation.proposal_id = changed.proposal_id
                      AND generation.run_id NOT IN (SELECT run_id FROM version)
                     JOIN storyos.model_attempts AS attempt
                       ON (attempt.owner_user_id, attempt.project_id, attempt.run_id) =
                          (generation.owner_user_id, generation.project_id, generation.run_id)
                    CROSS JOIN LATERAL jsonb_array_elements(
                       attempt.payload #> '{proposed_edit,locations}') AS location
                     JOIN chain ON chain.proposal_id = changed.proposal_id
                      AND chain.revision_id::text = location #>> '{outcome,revision_id}'
                   UNION ALL
                   SELECT chain.proposal_id, selected.operation_id, chain.depth, 0, NULL, NULL
                     FROM chain JOIN storyos.acceptance_receipts AS acceptance
                       ON acceptance.owner_user_id = $1::text::uuid AND acceptance.project_id = $2::text::uuid
                      AND (acceptance.proposal_id, acceptance.proposal_revision_id) =
                          (chain.proposal_id, chain.revision_id)
                      AND acceptance.target_resolution IS NOT NULL
                    CROSS JOIN LATERAL unnest(acceptance.selected_operation_ids) AS selected(operation_id)
                   UNION ALL
                   SELECT chain.proposal_id, resolution.operation_id, chain.depth, 0, NULL, NULL
                     FROM chain JOIN storyos.proposal_operation_resolutions AS resolution
                       ON resolution.owner_user_id = $1::text::uuid AND resolution.project_id = $2::text::uuid
                      AND (resolution.proposal_id, resolution.proposal_revision_id) =
                          (chain.proposal_id, chain.revision_id)
                   UNION ALL
                   SELECT chain.proposal_id, answer.operation_id, chain.depth, 0, NULL, NULL
                     FROM chain JOIN storyos.proposal_withdrawals AS withdrawal
                       ON withdrawal.owner_user_id = $1::text::uuid AND withdrawal.project_id = $2::text::uuid
                      AND (withdrawal.proposal_id, withdrawal.proposal_revision_id) =
                          (chain.proposal_id, chain.revision_id)
                     JOIN answer ON answer.proposal_id = chain.proposal_id
                 )
                 SELECT changed.proposal_id::text, changed.current_revision_id::text,
                        operation.operation_id::text, operation.manuscript_block_id::text,
                        step.model_attempt_id::text, step.replaced::text
                   FROM changed
                   JOIN storyos.proposal_operations AS operation
                     ON operation.owner_user_id = $1::text::uuid AND operation.project_id = $2::text::uuid
                    AND operation.proposal_id = changed.proposal_id
                    AND operation.resolution = 'pending' AND operation.reservation_state = 'unresolved'
                   JOIN step ON (step.proposal_id, step.operation_id) =
                                (operation.proposal_id, operation.operation_id)
                  ORDER BY changed.proposal_id, operation.operation_id, step.depth, step.made"
            ),
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
            ],
        )
        .await
        .map_err(unavailable)?;
    let mut proposals: BTreeMap<(String, String), Vec<&tokio_postgres::Row>> = BTreeMap::new();
    for row in &rows {
        let proposal = (row.get(/*idx*/ 0), row.get(/*idx*/ 1));
        proposals.entry(proposal).or_default().push(row);
    }
    let mut back = Vec::new();
    for ((proposal_id, prior_revision_id), rows) in proposals {
        let mut operations = Vec::new();
        let mut policy = None;
        let mut keeps_joined = false;
        for own in rows.chunk_by(|left, right| left.get::<_, &str>(2) == right.get::<_, &str>(2)) {
            let steps = (own.iter())
                .map(|row| match row.get::<_, Option<&str>>(/*idx*/ 5) {
                    Some(replaced) => serde_json::from_str::<ReplacedState>(replaced)
                        .map(|replaced| SuggestionStep::Answer((row.get::<_, String>(4), replaced)))
                        .map_err(unavailable),
                    None => Ok(SuggestionStep::Other),
                })
                .collect::<Result<Vec<_>, _>>()?;
            let undone = storyos_core::changes_to_take_back(&steps);
            let joined = |change: &(String, ReplacedState)| change.1.before.is_none();
            let Some((_, first)) = undone.last() else {
                keeps_joined |= steps.iter().any(|step| match step {
                    SuggestionStep::Answer(change) => joined(change),
                    SuggestionStep::Other => false,
                });
                continue;
            };
            if first.before.is_none() {
                policy = Some(first.bundle_policy.clone());
            }
            operations.push(PutBackOperation {
                operation_id: first.operation_id.clone(),
                manuscript_block_id: own[0].get(/*idx*/ 3),
                before: first.before.clone(),
                undone: (undone.iter())
                    .map(|(attempt_id, change)| (attempt_id.clone(), change.revision_id.clone()))
                    .collect(),
            });
        }
        if !operations.is_empty() {
            back.push(PutBack {
                proposal_id,
                prior_revision_id,
                revision_id: uuid::Uuid::now_v7().to_string(),
                validation_receipt_id: uuid::Uuid::now_v7().to_string(),
                bundle_policy: policy.filter(|_| !keeps_joined),
                operations,
            });
        }
    }
    Ok(back)
}

/// Writes `back` in one statement: for each Proposal the new Revision with its Validation Receipt,
/// the earlier state of each Operation, and the mark on the Model Attempt of each change.
pub(crate) async fn write(
    client: &Client,
    scope: &ProjectScope,
    back: &[PutBack],
) -> Result<(), ProjectCommandError> {
    if back.is_empty() {
        return Ok(());
    }
    let proposals: Vec<_> = (back.iter())
        .map(|back| {
            serde_json::json!({
                "proposal_id": back.proposal_id,
                "prior_revision_id": back.prior_revision_id,
                "revision_id": back.revision_id,
                "validation_receipt_id": back.validation_receipt_id,
                "bundle_policy": back.bundle_policy,
            })
        })
        .collect();
    let mut operations = Vec::new();
    let mut marks: BTreeMap<&str, serde_json::Map<String, serde_json::Value>> = BTreeMap::new();
    for back in back {
        for operation in &back.operations {
            operations.push(serde_json::json!({
                "proposal_id": back.proposal_id,
                "operation_id": operation.operation_id,
                "candidate_text": operation.before.as_ref().map(|state| &state.candidate_text),
                "operation_kind": operation.before.as_ref().map(|state| &state.operation_kind),
            }));
            for (attempt_id, _) in &operation.undone {
                let marks = marks.entry(attempt_id).or_default();
                marks.insert(
                    operation.operation_id.clone(),
                    back.revision_id.clone().into(),
                );
            }
        }
    }
    let marks: Vec<_> = (marks.into_iter())
        .map(|(attempt_id, put_back)| {
            serde_json::json!({ "model_attempt_id": attempt_id, "put_back": put_back })
        })
        .collect();
    let json = |values: Vec<serde_json::Value>| serde_json::Value::from(values).to_string();
    let written = client
        .execute(
            "WITH back AS (
               SELECT * FROM jsonb_to_recordset($3::text::jsonb) AS back(
                 proposal_id uuid, prior_revision_id uuid, revision_id uuid,
                 validation_receipt_id uuid, bundle_policy text)
             ), state AS (
               SELECT * FROM jsonb_to_recordset($4::text::jsonb) AS state(
                 proposal_id uuid, operation_id uuid, candidate_text text, operation_kind text)
             ), revised AS (
               INSERT INTO storyos.proposal_revisions
                 (owner_user_id, project_id, proposal_id, revision_id, generation, validation,
                  closure, candidate_text, base_authoritative_revision_id, parent_revision_id)
               SELECT prior.owner_user_id, prior.project_id, prior.proposal_id, back.revision_id,
                      'ready', 'valid', 'open', COALESCE(own.candidate_text, prior.candidate_text),
                      prior.base_authoritative_revision_id, prior.revision_id
                 FROM back
                 JOIN storyos.proposal_heads AS head
                   ON (head.owner_user_id, head.project_id, head.proposal_id, head.current_revision_id) =
                      ($1::text::uuid, $2::text::uuid, back.proposal_id, back.prior_revision_id)
                 JOIN storyos.proposal_revisions AS prior
                   ON (prior.owner_user_id, prior.project_id, prior.proposal_id, prior.revision_id) =
                      (head.owner_user_id, head.project_id, head.proposal_id, head.current_revision_id)
                 JOIN storyos.proposals AS proposal
                   ON (proposal.owner_user_id, proposal.project_id, proposal.proposal_id) =
                      (head.owner_user_id, head.project_id, head.proposal_id)
                 LEFT JOIN LATERAL (
                   SELECT state.candidate_text FROM state
                     JOIN storyos.proposal_operations AS operation
                       ON (operation.owner_user_id, operation.project_id, operation.proposal_id,
                           operation.operation_id) =
                          (proposal.owner_user_id, proposal.project_id, state.proposal_id,
                           state.operation_id)
                    WHERE state.proposal_id = proposal.proposal_id
                      AND operation.manuscript_block_id = proposal.manuscript_block_id
                 ) AS own ON true
               RETURNING proposal_id, candidate_text, base_authoritative_revision_id
             ), moved AS (
               UPDATE storyos.proposal_heads AS head SET current_revision_id = back.revision_id
                 FROM back
                WHERE (head.owner_user_id, head.project_id, head.proposal_id, head.current_revision_id) =
                      ($1::text::uuid, $2::text::uuid, back.proposal_id, back.prior_revision_id)
             ), policy AS (
               UPDATE storyos.proposals AS proposal SET bundle_policy = back.bundle_policy
                 FROM back
                WHERE (proposal.owner_user_id, proposal.project_id, proposal.proposal_id) =
                      ($1::text::uuid, $2::text::uuid, back.proposal_id)
                  AND back.bundle_policy IS NOT NULL
             ), restored AS (
               UPDATE storyos.proposal_operations AS operation
                  SET candidate_text = COALESCE(state.candidate_text, operation.candidate_text),
                      operation_kind = COALESCE(state.operation_kind, operation.operation_kind),
                      reservation_state = CASE WHEN state.candidate_text IS NULL THEN 'resolved'
                                               ELSE operation.reservation_state END
                 FROM state
                WHERE (operation.owner_user_id, operation.project_id, operation.proposal_id,
                       operation.operation_id) =
                      ($1::text::uuid, $2::text::uuid, state.proposal_id, state.operation_id)
             ), marked AS (
               UPDATE storyos.model_attempts AS attempt
                  SET payload = jsonb_set(attempt.payload, '{proposed_edit,put_back}',
                        COALESCE(attempt.payload #> '{proposed_edit,put_back}', '{}'::jsonb) || mark.put_back)
                 FROM jsonb_to_recordset($5::text::jsonb) AS mark(model_attempt_id uuid, put_back jsonb)
                WHERE (attempt.owner_user_id, attempt.project_id, attempt.model_attempt_id) =
                      ($1::text::uuid, $2::text::uuid, mark.model_attempt_id)
             )
             INSERT INTO storyos.validation_receipts
               (owner_user_id, project_id, validation_receipt_id, proposal_id, proposal_revision_id,
                result, base_authoritative_revision_id, manuscript_block_id, candidate_text,
                reservation_state)
             SELECT proposal.owner_user_id, proposal.project_id, back.validation_receipt_id,
                    revised.proposal_id, back.revision_id, 'valid',
                    revised.base_authoritative_revision_id, proposal.manuscript_block_id,
                    revised.candidate_text, 'unresolved'
               FROM revised
               JOIN back USING (proposal_id)
               JOIN storyos.proposals AS proposal
                 ON (proposal.owner_user_id, proposal.project_id, proposal.proposal_id) =
                    ($1::text::uuid, $2::text::uuid, revised.proposal_id)",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &json(proposals),
                &json(operations),
                &json(marks),
            ],
        )
        .await;
    if written.map_err(unavailable)? != back.len() as u64 {
        return Err(unavailable("an earlier suggestion did not go back"));
    }
    Ok(())
}
