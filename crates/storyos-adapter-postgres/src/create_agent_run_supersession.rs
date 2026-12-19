//! The closure of the open changes of a replaced answer (ADR 0139). The admission of a version of
//! the turn of R gives each open `block_edit` Proposal of R with a pending Operation the closure
//! `superseded` on its head Revision, and each pending Operation of it stops reserving its Block.

use storyos_application::{CreateAgentRunError, ProjectScope};

use crate::statement_cache::Client;

/// Closes the open changes of `replaced_run_id` for the admitted version `run_id`, and gives the
/// identities of the closed Proposals in order. The admission writes no Rejection, no Withdrawal,
/// and no Author Action: an applied or a rejected Operation does not change.
pub(crate) async fn close_replaced_changes(
    client: &Client,
    scope: &ProjectScope,
    replaced_run_id: &str,
    run_id: &str,
) -> Result<Vec<String>, CreateAgentRunError> {
    let rows = client
        .query(
            "WITH closed AS (
               SELECT revision.proposal_id, revision.revision_id
                 FROM storyos.proposals AS proposal
                 JOIN storyos.proposal_heads AS head
                   ON (head.owner_user_id, head.project_id, head.proposal_id) =
                      (proposal.owner_user_id, proposal.project_id, proposal.proposal_id)
                 JOIN storyos.proposal_revisions AS revision
                   ON (revision.owner_user_id, revision.project_id, revision.proposal_id,
                       revision.revision_id) =
                      (head.owner_user_id, head.project_id, head.proposal_id,
                       head.current_revision_id)
                WHERE proposal.owner_user_id = $1::text::uuid
                  AND proposal.project_id = $2::text::uuid
                  AND proposal.source_run_id = $3::text::uuid
                  AND proposal.kind = 'block_edit'
                  AND revision.closure = 'open'
                  AND EXISTS (
                        SELECT 1 FROM storyos.proposal_operations AS operation
                         WHERE (operation.owner_user_id, operation.project_id,
                                operation.proposal_id) =
                               (proposal.owner_user_id, proposal.project_id, proposal.proposal_id)
                           AND operation.resolution = 'pending')
             ), freed AS (
               UPDATE storyos.proposal_operations AS operation
                  SET reservation_state = 'resolved'
                 FROM closed
                WHERE operation.owner_user_id = $1::text::uuid
                  AND operation.project_id = $2::text::uuid
                  AND operation.proposal_id = closed.proposal_id
                  AND operation.resolution = 'pending'
                  AND operation.reservation_state = 'unresolved'
             )
             UPDATE storyos.proposal_revisions AS revision
                SET closure = 'superseded', superseding_run_id = $4::text::uuid
               FROM closed
              WHERE revision.owner_user_id = $1::text::uuid
                AND revision.project_id = $2::text::uuid
                AND (revision.proposal_id, revision.revision_id) =
                    (closed.proposal_id, closed.revision_id)
          RETURNING revision.proposal_id::text",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &replaced_run_id,
                &run_id,
            ],
        )
        .await
        .map_err(|error| CreateAgentRunError::Unavailable(Box::new(error)))?;
    let mut closed: Vec<String> = rows.iter().map(|row| row.get(/*idx*/ 0)).collect();
    closed.sort();
    Ok(closed)
}
