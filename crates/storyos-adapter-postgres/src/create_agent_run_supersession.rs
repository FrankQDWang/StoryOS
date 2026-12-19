//! The closure of the open changes of the replaced versions of a turn (ADR 0139).

use storyos_application::{CreateAgentRunApplied, CreateAgentRunError, ProjectScope, RunPlace};

use crate::command_replay::{CommandReplay, ReplayFault};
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

/// The admission at `place` with the Proposals that it closed: only a version closes.
pub(crate) async fn close_at_place(
    client: &Client,
    scope: &ProjectScope,
    place: &RunPlace,
    applied: CreateAgentRunApplied,
) -> Result<CreateAgentRunApplied, CreateAgentRunError> {
    Ok(match place {
        RunPlace::VersionOf { run_id } => CreateAgentRunApplied {
            closed_proposal_ids: close_replaced_changes(client, scope, run_id, &applied.run_id)
                .await?,
            ..applied
        },
        RunPlace::AfterNewest | RunPlace::After { .. } => applied,
    })
}

/// Closes the open changes of each version of the turn of `named_run_id` but the admitted
/// version `run_id`, and gives the closed Proposals in identity order.
pub(crate) async fn close_replaced_changes(
    client: &Client,
    scope: &ProjectScope,
    named_run_id: &str,
    run_id: &str,
) -> Result<Vec<String>, CreateAgentRunError> {
    let rows = client
        .query(
            concat!(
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
                  AND proposal.source_run_id IN ",
                crate::agent_run_path::turn_versions!(
                    "$1::text::uuid",
                    "$2::text::uuid",
                    "$3::text::uuid"
                ),
                "
                  AND proposal.source_run_id <> $4::text::uuid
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
          RETURNING revision.proposal_id::text"
            ),
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &named_run_id,
                &run_id,
            ],
        )
        .await
        .map_err(|error| CreateAgentRunError::Unavailable(Box::new(error)))?;
    let mut closed: Vec<String> = rows.iter().map(|row| row.get(/*idx*/ 0)).collect();
    closed.sort();
    Ok(closed)
}
