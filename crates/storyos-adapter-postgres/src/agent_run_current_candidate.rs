//! The current revision of each pending candidate that a Run references. When the author
//! changes such a candidate during the Run, the next RunStep reads its current revision (ADR 0085).

use std::collections::BTreeMap;

use storyos_application::{ClaimedAgentRun, CompleteAgentRunError, ProjectScope};
use storyos_core::{
    AdmittedSelection, CurrentCandidate, CurrentPassageAssemblyRecord, ProposalCandidateTarget,
    SelectionReference,
};

use crate::agent_run_work::complete_unavailable;

/// Moves the candidate references of the requirement of `retained` to the current revision of
/// each candidate that is still pending. A candidate that is no longer pending stays at its
/// revision, so the Context Assembly finds it unavailable as before.
pub(crate) async fn follow(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
    retained: &mut CurrentPassageAssemblyRecord,
) -> Result<(), CompleteAgentRunError> {
    let requirement = &mut retained.operation_requirement;
    let Some(references) = requirement.selection_references.as_mut() else {
        return Ok(());
    };
    let named = references.iter().map(|admitted| &admitted.reference);
    let rows = current_rows(client, &claim.project_scope, named).await?;
    let (current, limited) = (current_candidates(&rows), &requirement.limited_blocks);
    storyos_core::follow_current_candidates(references, &current, limited);
    Ok(())
}

/// Moves each candidate reference of a steering input, or of a version of a turn, to the current
/// revision of its candidate when that candidate is still pending. A moved reference covers all of
/// the current text when the candidate text changed after the revision of the reference.
pub(crate) async fn follow_added(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    added: &mut [SelectionReference],
) -> Result<(), CompleteAgentRunError> {
    let rows = current_rows(client, scope, added.iter()).await?;
    // The text of the reference revision is known only as "the current text" when no later
    // revision changed it.
    let unchanged: BTreeMap<i64, &str> = (rows.iter())
        .filter(|row| row.get(/*idx*/ 5))
        .map(|row| (row.get(/*idx*/ 4), row.get(/*idx*/ 3)))
        .collect();
    let mut admitted: Vec<AdmittedSelection> = (1..)
        .zip(added.iter())
        .map(|(place, reference)| AdmittedSelection {
            reference: reference.clone(),
            selected_text: None,
            manuscript_block_ids: Vec::new(),
            candidate_text: unchanged.get(&place).map(|text| (*text).to_owned()),
        })
        .collect();
    storyos_core::follow_current_candidates(&mut admitted, &current_candidates(&rows), &[]);
    for (reference, followed) in added.iter_mut().zip(admitted) {
        *reference = followed.reference;
    }
    Ok(())
}

fn current_candidates(rows: &[tokio_postgres::Row]) -> Vec<CurrentCandidate<'_>> {
    rows.iter()
        .map(|row| CurrentCandidate {
            target: ProposalCandidateTarget {
                proposal_id: row.get(/*idx*/ 0),
                operation_id: row.get(/*idx*/ 1),
                revision_id: row.get(/*idx*/ 2),
            },
            candidate_text: row.get(/*idx*/ 3),
        })
        .collect()
}

/// For each of `references` whose candidate is still pending: the head revision and the text of the
/// candidate, the place of the reference from 1, and whether no revision after the revision of the
/// reference changed that text. The Proposal Block has its text in each revision row. For another
/// Operation, an Author Edit records the Operation that it changed, and a Run records it in the
/// location of its `propose_edit` call. The Undo of a decision copies the head, and records none.
async fn current_rows<'a>(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    references: impl Iterator<Item = &'a SelectionReference>,
) -> Result<Vec<tokio_postgres::Row>, CompleteAgentRunError> {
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
    client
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
                    EXISTS (SELECT 1 FROM chain
                             WHERE chain.place = current.place
                               AND chain.revision_id = current.named_revision_id)
                    AND CASE WHEN current.proposal_block
                    THEN (SELECT named.candidate_text FROM storyos.proposal_revisions AS named
                           WHERE named.owner_user_id = $1::text::uuid AND named.project_id = $2::text::uuid
                             AND named.proposal_id = current.proposal_id
                             AND named.revision_id = current.named_revision_id)
                         IS NOT DISTINCT FROM current.candidate_text
                    ELSE NOT EXISTS (
                      SELECT 1 FROM chain
                        JOIN storyos.proposal_revisions AS later
                          ON later.owner_user_id = $1::text::uuid AND later.project_id = $2::text::uuid
                         AND later.proposal_id = chain.proposal_id AND later.revision_id = chain.revision_id
                       WHERE chain.place = current.place AND chain.revision_id <> current.named_revision_id
                         AND (later.edited_operation_id = current.operation_id
                              OR EXISTS (
                                SELECT 1 FROM storyos.proposal_generations AS generation
                                  JOIN storyos.model_attempts AS attempt
                                    ON (attempt.owner_user_id, attempt.project_id, attempt.run_id)
                                     = (generation.owner_user_id, generation.project_id, generation.run_id),
                                       jsonb_array_elements(
                                         COALESCE(attempt.payload #> '{decision,locations}', '[]'::jsonb)
                                         || COALESCE(attempt.payload #> '{proposed_edit,locations}', '[]'::jsonb))
                                         AS location
                                 WHERE generation.owner_user_id = $1::text::uuid
                                   AND generation.project_id = $2::text::uuid
                                   AND generation.proposal_id = current.proposal_id
                                   AND location #>> '{outcome,revision_id}' = later.revision_id::text
                                   AND location #>> '{outcome,operation_id}' = current.operation_id::text)))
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
        .map_err(complete_unavailable)
}

#[cfg(test)]
#[path = "agent_run_current_candidate_tests.rs"]
pub(crate) mod tests;
