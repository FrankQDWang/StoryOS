//! The read of one Project Conversation with the shown data of each Run (ADR 0115). It uses the
//! reads of the shown data of the Run read. The reads of all Runs go together in two groups, so
//! the count of waits does not grow with the Runs. The Run read of the newest Run goes beside them
//! (ADR 0175).

use storyos_application::{
    AgentRunReadSelection, AgentRunShown, ConversationBranchPoint, CreateAgentRunError,
    ProjectConversationRunItem, ProjectScope, StoredConversationRuns,
};
use storyos_core::AgentRunStatus;

use super::read::inspect_decision;
use super::read_groups::{Shown, shown, shown_answer_reads, shown_reads};
use super::{agent_run_database_error, agent_run_parse_error, in_statement_order, own_failure};
use crate::statement_cache::{Client, together};

/// The Run row of a Conversation read and the facts of its active decision Model Attempt.
struct Head {
    run_id: String,
    conversation_id: String,
    versions: Vec<String>,
    author_message: String,
    chapter_id: String,
    status: AgentRunStatus,
    created_at: String,
    ended_at: Option<String>,
    stop_reason: Option<storyos_core::StopReason>,
    settlement: Option<serde_json::Value>,
    decision_position: String,
    /// The `decision` of the payload of the active decision Model Attempt, when the Run has one.
    attempt: Option<(Option<serde_json::Value>, Option<String>)>,
}

/// Gives the newest `limit` Runs of the path through the Run `through_run_id` of the Conversation,
/// or through its newest Run, the newest first, with their shown data (ADR 0137).
pub(super) async fn read(
    client: &Client,
    scope: &ProjectScope,
    conversation_id: &str,
    through_run_id: Option<&str>,
    limit: usize,
) -> Result<Option<StoredConversationRuns>, CreateAgentRunError> {
    // The path gives one more identity than the limit, which tells whether the path has an older
    // Run (ADR 0115). The read loads the shown data only of the newest `limit` Runs.
    let rows_limit = i64::try_from(limit)
        .ok()
        .and_then(|limit| limit.checked_add(1))
        .ok_or_else(|| {
            agent_run_parse_error(std::io::Error::other(
                "the Conversation read limit is too large",
            ))
        })?;
    let (owner, project) = (scope.owner_user_id.as_ref(), scope.project_id.as_ref());
    let conversation_parameters: [&(dyn tokio_postgres::types::ToSql + Sync); 4] =
        [&owner, &project, &conversation_id, &through_run_id];
    let rows_parameters: [&(dyn tokio_postgres::types::ToSql + Sync); 5] = [
        &owner,
        &project,
        &conversation_id,
        &rows_limit,
        &through_run_id,
    ];
    // The Conversation, whether the named Run is a Run of it, and the Run that its first Run
    // comes after; and the newest Runs of the path.
    let (conversation, rows) = tokio::join!(biased;
        client.query_opt(
            concat!(
                "SELECT $4::text IS NULL OR EXISTS (
                      SELECT 1 FROM storyos.agent_runs AS named
                       WHERE (named.owner_user_id, named.project_id, named.conversation_id,
                              named.run_id) =
                             (conversation.owner_user_id, conversation.project_id,
                              conversation.conversation_id, $4::text::uuid)),
                    start.branch_conversation_id::text, start.branch_run_id::text
               FROM storyos.project_conversations AS conversation
               LEFT JOIN LATERAL ",
                crate::agent_run_path::conversation_start!(
                    "conversation.owner_user_id",
                    "conversation.project_id",
                    "conversation.conversation_id"
                ),
                " AS start ON true
              WHERE conversation.owner_user_id = $1::text::uuid
                AND conversation.project_id = $2::text::uuid
                AND conversation.conversation_id = $3::text::uuid"
            ),
            &conversation_parameters,
        ),
        client.query(
            concat!(
                "WITH path_rows AS (SELECT path.run_id, path.depth FROM ",
                crate::agent_run_path::run_path_rows!(
                    "$1::text::uuid",
                    "$2::text::uuid",
                    concat!(
                        "COALESCE(",
                        crate::agent_run_path::path_end_through!(
                            "$1::text::uuid",
                            "$2::text::uuid",
                            "$3::text::uuid",
                            "$5::text::uuid"
                        ),
                        ", ",
                        crate::agent_run_path::newest_conversation_run!(
                            "$1::text::uuid",
                            "$2::text::uuid",
                            "$3::text::uuid"
                        ),
                        ")"
                    )
                ),
                " AS path ORDER BY path.depth LIMIT $4)
             SELECT run.run_id::text, run.author_message, run.chapter_id::text, run.status::text,
                    to_char(receipt.created_at AT TIME ZONE 'UTC',
                            'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'),
                    run.settlement::text, run.active_decision_position::text,
                    attempt.model_attempt_id IS NOT NULL, (attempt.payload -> 'decision')::text,
                    attempt.continuation_binding_id::text, run.conversation_id::text,
                    CASE WHEN run.conversation_id = $3::text::uuid THEN ARRAY(
                      SELECT version.run_id::text FROM storyos.agent_runs AS version
                       WHERE (version.owner_user_id, version.project_id, version.conversation_id) =
                             (run.owner_user_id, run.project_id, run.conversation_id)
                         AND (version.run_id = COALESCE(run.version_of_run_id, run.run_id)
                              OR version.version_of_run_id =
                                 COALESCE(run.version_of_run_id, run.run_id))
                       ORDER BY version.run_id) ELSE ARRAY[]::text[] END,
                    (SELECT count(*) FROM path_rows),
                    to_char(run.ended_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'), ",
                crate::stop_reason::stop_facts!("run"),
                "
               FROM path_rows AS path
               JOIN storyos.agent_runs AS run
                 ON (run.owner_user_id, run.project_id, run.run_id) =
                    ($1::text::uuid, $2::text::uuid, path.run_id)
               JOIN storyos.domain_receipts AS receipt
                 ON (receipt.owner_user_id, receipt.project_id, receipt.receipt_id) =
                    (run.owner_user_id, run.project_id, run.receipt_id)
               LEFT JOIN storyos.model_attempts AS attempt
                 ON (attempt.owner_user_id, attempt.project_id, attempt.run_id) =
                    (run.owner_user_id, run.project_id, run.run_id)
                AND attempt.attempt_role = 'decision'
                AND attempt.decision_position = run.active_decision_position
              WHERE path.depth < $4 - 1
              ORDER BY path.depth"
            ),
            &rows_parameters,
        ),
    );
    let conversation = own_failure(conversation.map_err(agent_run_database_error))?;
    let rows = own_failure(rows.map_err(agent_run_database_error))?;
    let Some(conversation) = conversation? else {
        return Ok(None);
    };
    if !conversation.get::<_, bool>(/*idx*/ 0) {
        return Ok(None);
    }
    let branched_from = conversation
        .get::<_, Option<String>>(/*idx*/ 1)
        .zip(conversation.get::<_, Option<String>>(/*idx*/ 2))
        .map(|(conversation_id, run_id)| ConversationBranchPoint {
            conversation_id,
            run_id,
        });
    let rows = rows?;
    let older = rows
        .first()
        .is_some_and(|row| row.get::<_, i64>(/*idx*/ 12) > rows_limit - 1);
    let heads = rows.iter().map(head).collect::<Result<Vec<_>, _>>()?;
    let no_run = || {
        CreateAgentRunError::Unavailable(Box::new(std::io::Error::other(
            "the Project Conversation has no Run",
        )))
    };
    let newest_run_id = heads.first().ok_or_else(no_run)?.run_id.clone();
    let (newest_first, newest_run) = tokio::join!(biased;
        Box::pin(shown_runs(client, scope, heads)),
        Box::pin(super::read::load_agent_run(
            client,
            scope,
            &newest_run_id,
            &AgentRunReadSelection::Current,
        )),
    );
    let newest_first = own_failure(newest_first)?;
    let newest_run = own_failure(newest_run)?;
    Ok(Some(StoredConversationRuns {
        newest_first: newest_first?,
        newest_run: newest_run?.ok_or_else(no_run)?,
        older,
        branched_from,
    }))
}

/// The Runs of `heads` with their shown data, in the order of `heads`.
async fn shown_runs(
    client: &Client,
    scope: &ProjectScope,
    heads: Vec<Head>,
) -> Result<Vec<ProjectConversationRunItem>, CreateAgentRunError> {
    let first = in_statement_order(
        together(heads.iter().map(|head| first_group(client, scope, head))).await,
    )?;
    let mut runs = heads
        .into_iter()
        .zip(first)
        .map(|(head, reads)| {
            let (decision, binding) = match (&head.attempt, reads.successor) {
                (Some(_), Some(selection)) => (
                    inspect_decision(
                        None,
                        selection.payload.get("decision"),
                        selection.continuation_binding_id.clone(),
                    ),
                    selection.continuation_binding_id,
                ),
                (attempt, _) => {
                    let (decision, binding) = attempt.clone().unwrap_or((None, None));
                    (
                        inspect_decision(
                            head.settlement.as_ref(),
                            decision.as_ref(),
                            binding.clone(),
                        ),
                        binding,
                    )
                }
            };
            let shown = shown(
                reads.shown,
                head.status,
                &head.decision_position,
                decision,
                binding,
            )?;
            Ok((
                head,
                reads.steering_inputs,
                reads.unknown_create_successor,
                shown,
            ))
        })
        .collect::<Result<Vec<_>, CreateAgentRunError>>()?;
    in_statement_order(
        together(runs.iter_mut().map(|(_, _, _, shown)| {
            let Shown {
                call_results,
                decision,
                ..
            } = shown;
            shown_answer_reads(client, scope, call_results, decision)
        }))
        .await,
    )?;
    runs.into_iter()
        .map(|(head, steering_inputs, unknown_create_successor, shown)| {
            let timeline = super::read_groups::timeline(
                &shown.texts,
                &shown.tool_uses,
                &shown.subruns,
                &steering_inputs,
            )?;
            Ok(ProjectConversationRunItem {
                run_id: head.run_id,
                conversation_id: head.conversation_id,
                versions: head.versions,
                author_message: head.author_message,
                chapter_id: head.chapter_id,
                status: head.status,
                created_at: head.created_at,
                shown: AgentRunShown {
                    results: storyos_core::run_results(shown.call_results, shown.answer),
                    decision: shown.decision,
                    skill_uses: shown.skill_uses,
                    plan: shown.plan,
                    unknown_create_successor,
                    ended_at: head.ended_at,
                    stop_reason: head.stop_reason,
                    timeline,
                    unknown_calls: shown.unknown_calls,
                },
            })
        })
        .collect()
}

fn head(row: &tokio_postgres::Row) -> Result<Head, CreateAgentRunError> {
    let json = |index: usize| {
        row.get::<_, Option<String>>(index)
            .map(|text| serde_json::from_str(&text))
            .transpose()
            .map_err(agent_run_parse_error)
    };
    let status = AgentRunStatus::parse(row.get(/*idx*/ 3)).ok_or_else(|| {
        CreateAgentRunError::Unavailable(Box::new(std::io::Error::other(
            "The AgentRun status is unknown",
        )))
    })?;
    Ok(Head {
        run_id: row.get(/*idx*/ 0),
        conversation_id: row.get(/*idx*/ 10),
        versions: row.get(/*idx*/ 11),
        author_message: row.get(/*idx*/ 1),
        chapter_id: row.get(/*idx*/ 2),
        status,
        created_at: row.get(/*idx*/ 4),
        ended_at: row.get(/*idx*/ 13),
        stop_reason: crate::stop_reason::stop_reason(
            storyos_core::AgentRunKind::Author,
            status,
            row.get(/*idx*/ 14),
        )?,
        settlement: json(5).ok().flatten(),
        decision_position: row.get(/*idx*/ 6),
        attempt: match row.get::<_, bool>(/*idx*/ 7) {
            true => Some((json(8)?, row.get(/*idx*/ 9))),
            false => None,
        },
    })
}

/// The answers of the first group for one Run.
struct FirstGroup {
    steering_inputs: Vec<storyos_application::AgentRunSteeringInspect>,
    unknown_create_successor: Option<storyos_application::UnknownCreateSuccessorInspect>,
    successor: Option<crate::agent_run_successor::SuccessorSelection>,
    shown: super::read_groups::ShownReads,
}

async fn first_group(
    client: &Client,
    scope: &ProjectScope,
    head: &Head,
) -> Result<FirstGroup, CreateAgentRunError> {
    let run_id = head.run_id.as_str();
    let (steering_inputs, unknown_create_successor, successor, shown) = tokio::join!(biased;
        crate::agent_run_steering::inspect(client, scope, run_id),
        crate::agent_run_successor::load_unknown_create_successor(client, scope, run_id),
        crate::agent_run_successor::load_successor_selection(
            client,
            scope,
            run_id,
            &head.decision_position,
        ),
        shown_reads(client, scope, run_id, head.status, &head.decision_position),
    );
    let steering_inputs = own_failure(steering_inputs)?;
    let unknown_create_successor = own_failure(unknown_create_successor)?;
    let successor = own_failure(successor)?;
    let shown = own_failure(shown)?;
    Ok(FirstGroup {
        steering_inputs: steering_inputs?,
        unknown_create_successor: unknown_create_successor?,
        successor: successor?,
        shown: shown?,
    })
}

#[cfg(test)]
#[path = "create_agent_run_conversation_read_tests.rs"]
mod tests;
