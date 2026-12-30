//! The current revision of each pending candidate that a Run references. When the author
//! changes such a candidate during the Run, the next RunStep reads its current revision (ADR 0085).

use storyos_application::{ClaimedAgentRun, CompleteAgentRunError, ProjectScope};
use storyos_core::{
    AdmittedSelection, CurrentCandidate, CurrentPassageAssemblyRecord, ProposalCandidateTarget,
    SelectionReference,
};

use crate::agent_run_work::complete_unavailable;
use crate::put_back::PutBack;

/// Moves the candidate references of the requirement of `retained` to the current revision of
/// each candidate that is still pending. A candidate that is no longer pending stays at its
/// revision, so the Context Assembly finds it unavailable as before.
pub(crate) async fn follow(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    retained: &mut CurrentPassageAssemblyRecord,
) -> Result<(), CompleteAgentRunError> {
    let references = &mut retained.operation_requirement.selection_references;
    let named = (references.iter().flatten()).map(|admitted| &admitted.reference);
    let rows = current_rows(client, &claim.project_scope, named).await?;
    storyos_core::follow_current_candidates(
        references.iter_mut().flatten(),
        &current_candidates(&rows),
    );
    Ok(())
}

/// Moves each candidate reference of a steering input, or of a version of a turn, to its row of
/// `rows`. A moved reference covers all of the text when the text changed after the revision of the
/// reference.
pub(crate) fn follow_added(rows: &[CurrentRow], added: &mut [SelectionReference]) {
    // The text of the reference revision is known only as "the current text" when no later
    // revision changed it.
    let mut admitted: Vec<AdmittedSelection> = (1..)
        .zip(added.iter())
        .map(|(place, reference)| AdmittedSelection {
            reference: reference.clone(),
            selected_text: None,
            manuscript_block_ids: Vec::new(),
            candidate_text: (rows.iter())
                .find(|row| row.place == place && row.unchanged())
                .map(|row| row.candidate_text.clone()),
        })
        .collect();
    storyos_core::follow_current_candidates(&mut admitted, &current_candidates(rows));
    for (reference, followed) in added.iter_mut().zip(admitted) {
        *reference = followed.reference;
    }
}

/// A referenced candidate that is still pending.
pub(crate) struct CurrentRow {
    /// The place of the reference from 1.
    place: i64,
    /// The candidate at the head revision of its Proposal, and its text there.
    target: ProposalCandidateTarget,
    candidate_text: String,
    since: Since,
}

/// What happened to the text after the revision of the reference.
enum Since {
    /// The Proposal Block has its text in each revision row: the text of that revision.
    Text(Option<String>),
    /// The later revisions that changed another Operation. `None` when that revision is not one of
    /// the head.
    Changes(Option<Vec<String>>),
}

impl CurrentRow {
    fn unchanged(&self) -> bool {
        match &self.since {
            Since::Text(text) => text.as_ref() == Some(&self.candidate_text),
            Since::Changes(changes) => changes.as_ref().is_some_and(Vec::is_empty),
        }
    }

    /// Gives the row the state of its Proposal after `back`.
    pub(crate) fn put_back(&mut self, back: &[PutBack]) {
        let Some(back) = crate::put_back::of_proposal(back, &self.target.proposal_id) else {
            return;
        };
        let operation_id = &self.target.operation_id;
        if let Some(text) = back.text_of(operation_id) {
            text.clone_into(&mut self.candidate_text);
        }
        if let Since::Changes(Some(changes)) = &mut self.since {
            changes.retain(|revision_id| !back.takes_back(operation_id, revision_id));
        }
        back.revision_id().clone_into(&mut self.target.revision_id);
    }
}

fn current_candidates(rows: &[CurrentRow]) -> Vec<CurrentCandidate<'_>> {
    rows.iter()
        .map(|row| CurrentCandidate {
            target: row.target.clone(),
            candidate_text: &row.candidate_text,
        })
        .collect()
}

/// The row of each of `references` whose candidate is still pending. An Author Edit records the
/// Operation that it changed, and a Run records it in the location of its `propose_edit` call, also
/// when a version of its turn takes the change back. The Undo of a decision copies the head, and
/// records none.
pub(crate) async fn current_rows<'a>(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    references: impl Iterator<Item = &'a SelectionReference>,
) -> Result<Vec<CurrentRow>, CompleteAgentRunError> {
    let (mut places, mut proposals, mut operations, mut revisions) =
        (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    for (place, reference) in (1_i64..).zip(references) {
        if let Some(target) = reference.candidate_target() {
            places.push(place);
            proposals.push(target.proposal_id);
            operations.push(target.operation_id);
            revisions.push(target.revision_id);
        }
    }
    if places.is_empty() {
        return Ok(Vec::new());
    }
    let rows = client
        .query(
            "WITH RECURSIVE current AS (
               SELECT named.place, named.revision_id::uuid AS named_revision_id,
                      operation.proposal_id, operation.operation_id, operation.candidate_text,
                      head.current_revision_id,
                      proposal.manuscript_block_id = operation.manuscript_block_id AS proposal_block
                 FROM unnest($3::bigint[], $4::text[], $5::text[], $6::text[])
                        AS named(place, proposal_id, operation_id, revision_id)
                 JOIN storyos.proposal_operations AS operation
                   ON operation.owner_user_id = $1::text::uuid AND operation.project_id = $2::text::uuid
                  AND operation.proposal_id = named.proposal_id::uuid
                  AND operation.operation_id = named.operation_id::uuid
                 JOIN storyos.proposals AS proposal
                   ON (proposal.owner_user_id, proposal.project_id, proposal.proposal_id)
                    = (operation.owner_user_id, operation.project_id, operation.proposal_id)
                 JOIN storyos.proposal_heads AS head
                   ON (head.owner_user_id, head.project_id, head.proposal_id)
                    = (operation.owner_user_id, operation.project_id, operation.proposal_id)
                 JOIN storyos.proposal_revisions AS revision
                   ON (revision.owner_user_id, revision.project_id, revision.proposal_id, revision.revision_id)
                    = (head.owner_user_id, head.project_id, head.proposal_id, head.current_revision_id)
                WHERE revision.closure = 'open' AND operation.resolution = 'pending'
                  AND operation.reservation_state = 'unresolved'
             ), chain AS (
               SELECT current.place, current.proposal_id, current.named_revision_id,
                      current.current_revision_id AS revision_id
                 FROM current
               UNION ALL
               SELECT chain.place, chain.proposal_id, chain.named_revision_id, later.parent_revision_id
                 FROM chain
                 JOIN storyos.proposal_revisions AS later
                   ON later.owner_user_id = $1::text::uuid AND later.project_id = $2::text::uuid
                  AND later.proposal_id = chain.proposal_id AND later.revision_id = chain.revision_id
                WHERE chain.revision_id <> chain.named_revision_id
                  AND later.parent_revision_id IS NOT NULL
             )
             SELECT current.proposal_id::text, current.operation_id::text,
                    current.current_revision_id::text, current.candidate_text, current.place,
                    current.proposal_block,
                    (SELECT named.candidate_text FROM storyos.proposal_revisions AS named
                      WHERE current.proposal_block
                        AND named.owner_user_id = $1::text::uuid AND named.project_id = $2::text::uuid
                        AND named.proposal_id = current.proposal_id
                        AND named.revision_id = current.named_revision_id),
                    CASE WHEN EXISTS (SELECT 1 FROM chain
                                       WHERE chain.place = current.place
                                         AND chain.revision_id = current.named_revision_id)
                    THEN ARRAY(
                      SELECT later.revision_id::text FROM chain
                        JOIN storyos.proposal_revisions AS later
                          ON later.owner_user_id = $1::text::uuid AND later.project_id = $2::text::uuid
                         AND later.proposal_id = chain.proposal_id AND later.revision_id = chain.revision_id
                       WHERE chain.place = current.place AND chain.revision_id <> current.named_revision_id
                         AND NOT current.proposal_block
                         AND (later.edited_operation_id = current.operation_id
                              OR EXISTS (
                                SELECT 1 FROM storyos.proposal_generations AS generation
                                  JOIN storyos.model_attempts AS attempt
                                    ON (attempt.owner_user_id, attempt.project_id, attempt.run_id)
                                     = (generation.owner_user_id, generation.project_id, generation.run_id)
                                 WHERE generation.owner_user_id = $1::text::uuid
                                   AND generation.project_id = $2::text::uuid
                                   AND generation.proposal_id = current.proposal_id
                                   AND (attempt.payload #> '{proposed_edit,put_back}' ->> current.operation_id::text
                                          = later.revision_id::text
                                        OR EXISTS (
                                          SELECT 1 FROM jsonb_array_elements(
                                            COALESCE(attempt.payload #> '{decision,locations}', '[]'::jsonb)
                                            || COALESCE(attempt.payload #> '{proposed_edit,locations}', '[]'::jsonb))
                                              AS location
                                           WHERE location #>> '{outcome,revision_id}' = later.revision_id::text
                                             AND location #>> '{outcome,operation_id}'
                                               = current.operation_id::text)))))
                    END
               FROM current
              ORDER BY current.place",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &places,
                &proposals,
                &operations,
                &revisions,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    Ok(rows
        .iter()
        .map(|row| CurrentRow {
            target: ProposalCandidateTarget {
                proposal_id: row.get(/*idx*/ 0),
                operation_id: row.get(/*idx*/ 1),
                revision_id: row.get(/*idx*/ 2),
            },
            candidate_text: row.get(/*idx*/ 3),
            place: row.get(/*idx*/ 4),
            since: match row.get(/*idx*/ 5) {
                true => Since::Text(row.get(/*idx*/ 6)),
                false => Since::Changes(row.get(/*idx*/ 7)),
            },
        })
        .collect())
}

#[cfg(test)]
#[path = "agent_run_current_candidate_tests.rs"]
pub(crate) mod tests;
