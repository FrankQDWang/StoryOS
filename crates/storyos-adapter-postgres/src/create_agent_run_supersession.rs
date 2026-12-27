//! The closure of the open changes of the replaced versions of a turn (ADR 0139).

use std::collections::BTreeSet;

use storyos_application::{CreateAgentRunApplied, ProjectCommandError, ProjectScope, RunPlace};

use crate::command_replay::{CommandReplay, ReplayFault};
use crate::command_sequence::unavailable;
use crate::statement_cache::Client;

/// The effect of a replayed admission: its Run and the Proposals that it closed, each one time.
pub(crate) const REPLAY_EFFECT: &str = "SELECT jsonb_build_object(
      'run_id', run.run_id::text,
      'closed_proposal_ids', COALESCE((
        SELECT jsonb_agg(closed.proposal_id::text ORDER BY closed.proposal_id)
          FROM (SELECT DISTINCT revision.proposal_id
                  FROM storyos.proposal_revisions AS revision
                 WHERE revision.owner_user_id = run.owner_user_id
                   AND revision.project_id = run.project_id
                   AND revision.superseding_run_id = run.run_id) AS closed),
        '[]'::jsonb))::text
   FROM storyos.agent_runs AS run
  WHERE run.owner_user_id = $1::text::uuid AND run.project_id = $2::text::uuid
    AND run.receipt_id = $3::text::uuid";

/// The identities of the Proposals that the replayed admission closed.
pub(crate) fn replayed_closed_proposal_ids(
    replay: &CommandReplay,
) -> Result<Vec<String>, ReplayFault> {
    replay
        .effect()
        .fields()
        .get("closed_proposal_ids")
        .and_then(serde_json::Value::as_array)
        .and_then(|ids| {
            ids.iter()
                .map(|id| id.as_str().map(str::to_owned))
                .collect::<Option<Vec<_>>>()
        })
        .ok_or_else(|| {
            ReplayFault::Unavailable("the closed Proposals of the admission are unreadable".into())
        })
}

/// The Proposals that a version at `place` closes, in identity order: each one with an open change
/// of a version of the same turn. And the Blocks that their closure frees. Another place closes none.
pub(super) async fn read_replaced_changes(
    client: &Client,
    scope: &ProjectScope,
    place: &RunPlace,
) -> Result<(Vec<String>, BTreeSet<String>), ProjectCommandError> {
    let RunPlace::VersionOf { run_id } = place else {
        return Ok(Default::default());
    };
    let rows = client
        .query(
            concat!(
                "SELECT proposal.proposal_id::text,
                    CASE WHEN operation.reservation_state = 'unresolved'
                         THEN operation.manuscript_block_id::text END
               FROM storyos.proposals AS proposal
               JOIN storyos.proposal_heads AS head
                 ON (head.owner_user_id, head.project_id, head.proposal_id) =
                    (proposal.owner_user_id, proposal.project_id, proposal.proposal_id)
               JOIN storyos.proposal_revisions AS revision
                 ON (revision.owner_user_id, revision.project_id, revision.proposal_id,
                     revision.revision_id) =
                    (head.owner_user_id, head.project_id, head.proposal_id,
                     head.current_revision_id)
               JOIN storyos.proposal_operations AS operation
                 ON (operation.owner_user_id, operation.project_id, operation.proposal_id) =
                    (proposal.owner_user_id, proposal.project_id, proposal.proposal_id)
              WHERE proposal.owner_user_id = $1::text::uuid
                AND proposal.project_id = $2::text::uuid
                AND proposal.source_run_id IN ",
                crate::agent_run_path::turn_versions!(
                    "$1::text::uuid",
                    "$2::text::uuid",
                    "$3::text::uuid"
                ),
                "
                AND proposal.kind = 'block_edit'
                AND revision.closure = 'open'
                AND operation.resolution = 'pending'"
            ),
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
            ],
        )
        .await
        .map_err(unavailable)?;
    let closed: BTreeSet<String> = rows.iter().map(|row| row.get(/*idx*/ 0)).collect();
    let freed = rows.iter().filter_map(|row| row.get(/*idx*/ 1)).collect();
    Ok((closed.into_iter().collect(), freed))
}

/// Closes the Proposals that `read_replaced_changes` gave for the admission `applied`.
pub(super) async fn close_replaced_changes(
    client: &Client,
    scope: &ProjectScope,
    applied: &CreateAgentRunApplied,
) -> Result<(), ProjectCommandError> {
    if applied.closed_proposal_ids.is_empty() {
        return Ok(());
    }
    let closed = client
        .execute(
            "WITH freed AS (
               UPDATE storyos.proposal_operations
                  SET reservation_state = 'resolved'
                WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                  AND proposal_id = ANY($3::text[]::uuid[])
                  AND resolution = 'pending' AND reservation_state = 'unresolved')
             UPDATE storyos.proposal_revisions AS revision
                SET closure = 'superseded', superseding_run_id = $4::text::uuid
               FROM storyos.proposal_heads AS head
              WHERE revision.owner_user_id = $1::text::uuid
                AND revision.project_id = $2::text::uuid
                AND revision.proposal_id = ANY($3::text[]::uuid[])
                AND revision.closure = 'open'
                AND (head.owner_user_id, head.project_id, head.proposal_id,
                     head.current_revision_id) =
                    (revision.owner_user_id, revision.project_id, revision.proposal_id,
                     revision.revision_id)",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &applied.closed_proposal_ids,
                &applied.run_id,
            ],
        )
        .await;
    if closed.map_err(unavailable)? != applied.closed_proposal_ids.len() as u64 {
        return Err(unavailable("a replaced change did not close"));
    }
    Ok(())
}
