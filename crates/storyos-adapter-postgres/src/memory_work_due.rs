//! The due writes of the schedule rows of a Conversation (ADR 0094), and the due writes of the Run
//! of the author that binds a new route (issue 2522). Each write is in the transaction of its
//! settlement or of its command.

use std::time::SystemTime;

use crate::statement_cache::Client;
use storyos_application::{ClaimedAgentRun, CompleteAgentRunError, ProjectScope};
use storyos_core::CaptureOutcome;

use crate::agent_run_work::complete_unavailable;
use crate::memory_work_schedule::CONVERSATION_CAPTURE;

/// How a Run of the author ended.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum AuthorRunEnd {
    Completed,
    /// Failed, refused, or cancelled.
    NotCompleted,
}

/// Sets the due time of the row of the Conversation of the Run of the author `run_id` that ended
/// with `end`, to the end of the quiet time after now (`conversation_capture_due`). A completed
/// Run writes the row. A Run that did not complete writes only a row with an empty due time that
/// `may_become_due` permits: a claim while the Run worked emptied it (`author_run_unsettled`),
/// and the unread Runs before it need a capture. A background Run has no Conversation, so it
/// writes no row.
pub(crate) async fn mark_conversation_due(
    client: &Client,
    scope: &ProjectScope,
    run_id: &str,
    end: AuthorRunEnd,
) -> Result<(), tokio_postgres::Error> {
    let keys: [&(dyn tokio_postgres::types::ToSql + Sync); 4] = [
        &scope.owner_user_id.as_ref(),
        &scope.project_id.as_ref(),
        &run_id,
        &CONVERSATION_CAPTURE,
    ];
    if end == AuthorRunEnd::NotCompleted {
        let empty = client
            .query_opt(
                "SELECT run.conversation_id::text
                   FROM storyos.agent_runs AS run
                   JOIN storyos.memory_work_schedules AS work
                     ON (work.owner_user_id, work.project_id, work.work_kind, work.source_id) =
                        (run.owner_user_id, run.project_id, $4, run.conversation_id)
                  WHERE (run.owner_user_id, run.project_id, run.run_id) =
                        ($1::text::uuid, $2::text::uuid, $3::text::uuid)
                    AND run.run_kind = 'author' AND work.due_at IS NULL",
                &keys,
            )
            .await?;
        let Some(empty) = empty else {
            return Ok(());
        };
        if !may_become_due(client, scope, empty.get(/*idx*/ 0)).await? {
            return Ok(());
        }
    }
    let settled_at: SystemTime = client
        .query_one("SELECT clock_timestamp()", &[])
        .await?
        .get(/*idx*/ 0);
    let due_at = storyos_core::conversation_capture_due(settled_at);
    client
        .execute(
            "INSERT INTO storyos.memory_work_schedules
               (owner_user_id, project_id, work_kind, source_id, conversation_id, due_at)
             SELECT run.owner_user_id, run.project_id, $4, run.conversation_id,
                    run.conversation_id, $5
               FROM storyos.agent_runs AS run
              WHERE (run.owner_user_id, run.project_id, run.run_id) =
                    ($1::text::uuid, $2::text::uuid, $3::text::uuid)
                AND run.run_kind = 'author'
             ON CONFLICT (owner_user_id, project_id, work_kind, source_id)
             DO UPDATE SET due_at = EXCLUDED.due_at",
            &[keys[0], keys[1], keys[2], keys[3], &due_at],
        )
        .await?;
    Ok(())
}

/// Whether the row of Conversation `conversation_id` with an empty due time can become due by an
/// event that is not the completion of a Run of the author (Core
/// `empty_conversation_row_may_be_due`).
async fn may_become_due(
    client: &Client,
    scope: &ProjectScope,
    conversation_id: &str,
) -> Result<bool, tokio_postgres::Error> {
    let newest = client
        .query_opt(
            "SELECT capture_id::text, outcome FROM storyos.memory_captures
              WHERE (owner_user_id, project_id, conversation_id) =
                    ($1::text::uuid, $2::text::uuid, $3::text::uuid)
              ORDER BY started_at DESC, capture_id DESC
              LIMIT 1",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &conversation_id,
            ],
        )
        .await?;
    let outcome = newest
        .as_ref()
        .and_then(|row| row.get::<_, Option<&str>>(/*idx*/ 1))
        .and_then(capture_outcome);
    let later_run = match (outcome, &newest) {
        (Some(CaptureOutcome::Failed | CaptureOutcome::StepLimit), Some(row)) => {
            let read = capture_read(client, scope, row.get(/*idx*/ 0)).await?;
            read.is_some_and(|(_, later_run, _)| later_run)
        }
        _ => false,
    };
    Ok(storyos_core::empty_conversation_row_may_be_due(
        outcome, later_run,
    ))
}

/// The Conversation of the capture `capture_id`, whether a completed Run of the Conversation is
/// after the last Run that the capture read (ADR 0137), and the time of the read. `None` for a
/// Chapter capture.
async fn capture_read(
    client: &Client,
    scope: &ProjectScope,
    capture_id: &str,
) -> Result<Option<(String, bool, SystemTime)>, tokio_postgres::Error> {
    let row = client
        .query_opt(
            concat!(
                "SELECT capture.conversation_id::text,
                    EXISTS (SELECT 1 FROM ",
                crate::agent_run_path::run_path_rows!(
                    "$1::text::uuid",
                    "$2::text::uuid",
                    crate::agent_run_path::newest_conversation_run!(
                        "$1::text::uuid",
                        "$2::text::uuid",
                        "(SELECT source.conversation_id FROM storyos.memory_captures AS source
                           WHERE (source.owner_user_id, source.project_id, source.capture_id) =
                                 ($1::text::uuid, $2::text::uuid, $3::text::uuid))"
                    )
                ),
                " AS path
                              JOIN storyos.agent_runs AS run
                                ON (run.owner_user_id, run.project_id, run.run_id) =
                                   (capture.owner_user_id, capture.project_id, path.run_id)
                             WHERE run.conversation_id = capture.conversation_id
                               AND run.status = 'completed'
                               AND run.run_id > capture.last_run_id),
                    clock_timestamp()
               FROM storyos.memory_captures AS capture
              WHERE (capture.owner_user_id, capture.project_id, capture.capture_id) =
                    ($1::text::uuid, $2::text::uuid, $3::text::uuid)
                AND capture.source_kind = 'conversation'"
            ),
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &capture_id,
            ],
        )
        .await?;
    Ok(row.map(|row| (row.get(/*idx*/ 0), row.get(/*idx*/ 1), row.get(/*idx*/ 2))))
}

/// Sets the due time of the schedule row of the Conversation of the capture `capture_id` that
/// settles with `outcome`, in the transaction of its settlement. A Chapter capture has no row of a
/// Conversation.
pub(crate) async fn mark_due_after_capture(
    client: &Client,
    claim: &ClaimedAgentRun,
    capture_id: &str,
    outcome: CaptureOutcome,
) -> Result<(), CompleteAgentRunError> {
    let scope = &claim.project_scope;
    let read = capture_read(client, scope, capture_id)
        .await
        .map_err(complete_unavailable)?;
    let Some((conversation_id, later_run, now)) = read else {
        return Ok(());
    };
    let Some(due_at) = storyos_core::capture_settlement_due(outcome, later_run, now) else {
        return Ok(());
    };
    client
        .execute(
            "INSERT INTO storyos.memory_work_schedules
               (owner_user_id, project_id, work_kind, source_id, conversation_id, due_at)
             VALUES ($1::text::uuid, $2::text::uuid, $3, $4::text::uuid, $4::text::uuid, $5)
             ON CONFLICT (owner_user_id, project_id, work_kind, source_id)
             DO UPDATE SET due_at = EXCLUDED.due_at",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &CONVERSATION_CAPTURE,
                &conversation_id,
                &due_at,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    Ok(())
}

/// Makes due the background rows of the Project that a start refusal for the route left with no
/// due time, in the transaction of a Run of the author that binds a new route (ADR 0097): each
/// Conversation row with an empty due time that `may_become_due` permits, the consolidation row,
/// the intent pass row, and each `held` Chapter row, by the rules of each kind. A claim empties a
/// due time only at or after it, so the quiet time of an empty Conversation row has passed, and
/// the row is due at once. The two rows of the Project are in the order of the settlement of a
/// pass: the intent pass waits for the pass (ADR 0101).
pub(crate) async fn mark_due_after_rebind(
    client: &Client,
    scope: &ProjectScope,
) -> Result<(), tokio_postgres::Error> {
    let empty = client
        .query(
            "SELECT source_id::text FROM storyos.memory_work_schedules
              WHERE (owner_user_id, project_id) = ($1::text::uuid, $2::text::uuid)
                AND work_kind = $3 AND due_at IS NULL",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &CONVERSATION_CAPTURE,
            ],
        )
        .await?;
    let mut due: Vec<String> = Vec::new();
    for row in empty {
        let conversation_id: String = row.get(/*idx*/ 0);
        if may_become_due(client, scope, &conversation_id).await? {
            due.push(conversation_id);
        }
    }
    if !due.is_empty() {
        client
            .execute(
                "UPDATE storyos.memory_work_schedules SET due_at = clock_timestamp()
                  WHERE (owner_user_id, project_id) = ($1::text::uuid, $2::text::uuid)
                    AND work_kind = $3 AND source_id = ANY($4::text[]::uuid[])
                    AND due_at IS NULL",
                &[
                    &scope.owner_user_id.as_ref(),
                    &scope.project_id.as_ref(),
                    &CONVERSATION_CAPTURE,
                    &due,
                ],
            )
            .await?;
    }
    crate::memory_work_schedule::mark_consolidation_due(client, scope).await?;
    crate::intent_pass::mark_due_when_needed(client, scope).await?;
    crate::chapter_capture_schedule::release_held_rows(
        client,
        scope,
        crate::chapter_capture_schedule::HeldRelease::Rebind,
    )
    .await
}

fn capture_outcome(label: &str) -> Option<CaptureOutcome> {
    [
        CaptureOutcome::ObservationsRecorded,
        CaptureOutcome::NoObservation,
        CaptureOutcome::StepLimit,
        CaptureOutcome::Failed,
    ]
    .into_iter()
    .find(|outcome| outcome.label() == label)
}

#[cfg(test)]
#[path = "memory_work_rebind_tests.rs"]
mod rebind_tests;
