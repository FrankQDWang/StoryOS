//! The due writes of the schedule rows of a Conversation (ADR 0094), and the due writes of the Run
//! of the author that binds a new route (issue 2522). Each write is in the transaction of its
//! settlement or of its command.

use std::time::SystemTime;

use crate::statement_cache::Client;
use storyos_application::{ClaimedAgentRun, CompleteAgentRunError, ProjectScope};
use storyos_core::CaptureOutcome;

use crate::agent_run_work::complete_unavailable;
use crate::memory_work_schedule::CONVERSATION_CAPTURE;

/// Sets the due time of the row of the Conversation of the completed Run of the author `run_id` to
/// the end of the quiet time after now (`conversation_capture_due`). A background Run has no
/// Conversation, so it writes no row.
pub(crate) async fn mark_conversation_due(
    client: &Client,
    scope: &ProjectScope,
    run_id: &str,
) -> Result<(), tokio_postgres::Error> {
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
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
                &CONVERSATION_CAPTURE,
                &due_at,
            ],
        )
        .await?;
    Ok(())
}

/// Sets the due time of the row of the Conversation of the Run of the author `run_id` that failed or
/// was refused or cancelled, as [`mark_conversation_due`], but only when `empty_conversations` gives
/// it: a claim while the Run worked emptied it (`author_run_unsettled`), and the unread Runs before
/// it need a capture.
pub(crate) async fn mark_empty_conversation_due(
    client: &Client,
    scope: &ProjectScope,
    run_id: &str,
) -> Result<(), tokio_postgres::Error> {
    match empty_conversations(client, scope, Some(run_id)).await? {
        Some((conversations, now)) => {
            let due_at = storyos_core::conversation_capture_due(now);
            set_empty_due(client, scope, &conversations, due_at).await
        }
        None => Ok(()),
    }
}

/// The Conversations whose empty due time can become due by an event that is not the completion of a
/// Run of the author (Core `empty_conversation_row_may_be_due`), and the time of the read: each one
/// of the Project, or only that of the Run of the author `run_id`. `None` when there is none.
pub(crate) async fn empty_conversations(
    client: &Client,
    scope: &ProjectScope,
    run_id: Option<&str>,
) -> Result<Option<(Vec<String>, SystemTime)>, tokio_postgres::Error> {
    let rows = client
        .query(
            "SELECT work.source_id::text, newest.outcome, newest.capture_id::text,
                    clock_timestamp()
               FROM storyos.memory_work_schedules AS work
               LEFT JOIN LATERAL (
                 SELECT capture_id, outcome FROM storyos.memory_captures AS capture
                  WHERE (capture.owner_user_id, capture.project_id, capture.conversation_id) =
                        (work.owner_user_id, work.project_id, work.source_id)
                  ORDER BY started_at DESC, capture_id DESC
                  LIMIT 1) AS newest ON true
              WHERE (work.owner_user_id, work.project_id) = ($1::text::uuid, $2::text::uuid)
                AND work.work_kind = $3 AND work.due_at IS NULL
                AND ($4::text IS NULL OR work.source_id = (
                  SELECT run.conversation_id FROM storyos.agent_runs AS run
                   WHERE (run.owner_user_id, run.project_id, run.run_id) =
                         ($1::text::uuid, $2::text::uuid, $4::text::uuid)
                     AND run.run_kind = 'author'))",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &CONVERSATION_CAPTURE,
                &run_id,
            ],
        )
        .await?;
    let mut empty: Option<(Vec<String>, SystemTime)> = None;
    for row in rows {
        let outcome = (row.get::<_, Option<&str>>(/*idx*/ 1)).and_then(capture_outcome);
        let later_run = match outcome {
            Some(CaptureOutcome::Failed | CaptureOutcome::StepLimit) => {
                let read = capture_read(client, scope, row.get(/*idx*/ 2)).await?;
                read.is_some_and(|(_, later_run, _)| later_run)
            }
            _ => false,
        };
        if storyos_core::empty_conversation_row_may_be_due(outcome, later_run) {
            let (conversations, _) = empty.get_or_insert_with(|| (Vec::new(), row.get(/*idx*/ 3)));
            conversations.push(row.get(/*idx*/ 0));
        }
    }
    Ok(empty)
}

/// Sets the empty due time of the rows of `conversations`.
pub(crate) async fn set_empty_due(
    client: &Client,
    scope: &ProjectScope,
    conversations: &[String],
    due_at: SystemTime,
) -> Result<(), tokio_postgres::Error> {
    client
        .execute(
            "UPDATE storyos.memory_work_schedules SET due_at = $5
              WHERE (owner_user_id, project_id) = ($1::text::uuid, $2::text::uuid)
                AND work_kind = $3 AND source_id = ANY($4::text[]::uuid[]) AND due_at IS NULL",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &CONVERSATION_CAPTURE,
                &conversations,
                &due_at,
            ],
        )
        .await?;
    Ok(())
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
/// Conversation row that `empty_conversations` gives, the consolidation row,
/// the intent pass row, and each `held` Chapter row, by the rules of each kind. A claim empties a
/// due time only at or after it, so the quiet time of an empty Conversation row has passed, and
/// the row is due at once. The two rows of the Project are in the order of the settlement of a
/// pass: the intent pass waits for the pass (ADR 0101).
pub(crate) async fn mark_due_after_rebind(
    client: &Client,
    scope: &ProjectScope,
) -> Result<(), tokio_postgres::Error> {
    if let Some((conversations, now)) = empty_conversations(client, scope, /*run_id*/ None).await? {
        set_empty_due(client, scope, &conversations, now).await?;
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
