//! The read of one Project Conversation with the shown data of each Run (ADR 0115). It uses the
//! reads of the shown data of the Run read. The reads of all Runs go together in two groups, so
//! the count of waits does not grow with the Runs.

use storyos_application::{
    AgentRunShown, CreateAgentRunError, ProjectConversationRunItem, ProjectScope,
    StoredConversationRuns,
};
use storyos_core::AgentRunStatus;

use super::read::inspect_decision;
use super::read_groups::{Shown, shown, shown_answer_reads, shown_reads};
use super::{agent_run_database_error, agent_run_parse_error, in_statement_order, own_failure};
use crate::statement_cache::{Client, together};

/// The Run row of a Conversation read and the facts of its active decision Model Attempt.
struct Head {
    run_id: String,
    author_message: String,
    chapter_id: String,
    status: AgentRunStatus,
    created_at: String,
    settlement: Option<serde_json::Value>,
    decision_position: String,
    /// The `decision` of the payload of the active decision Model Attempt, when the Run has one.
    attempt: Option<(Option<serde_json::Value>, Option<String>)>,
}

/// Gives the newest `limit` Runs of the Conversation, the newest first, with their shown data.
pub(super) async fn read(
    client: &Client,
    scope: &ProjectScope,
    conversation_id: &str,
    limit: usize,
) -> Result<Option<StoredConversationRuns>, CreateAgentRunError> {
    let rows_limit = i64::try_from(limit).map_err(agent_run_parse_error)?;
    let (owner, project) = (scope.owner_user_id.as_ref(), scope.project_id.as_ref());
    let rows_parameters: [&(dyn tokio_postgres::types::ToSql + Sync); 4] =
        [&owner, &project, &conversation_id, &rows_limit];
    // The Conversation, the newest `limit` Runs, and whether the Conversation has an older Run. The
    // read of an older Run gives only its existence (ADR 0115 section 2).
    let (conversation, rows) = tokio::join!(biased;
        client.query_opt(
            "SELECT EXISTS (
                      SELECT 1 FROM storyos.agent_runs
                       WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                         AND conversation_id = $3::text::uuid
                       ORDER BY run_id DESC
                      OFFSET $4)
               FROM storyos.project_conversations
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND conversation_id = $3::text::uuid",
            &rows_parameters,
        ),
        client.query(
            "SELECT run.run_id::text, run.author_message, run.chapter_id::text, run.status::text,
                    to_char(receipt.created_at AT TIME ZONE 'UTC',
                            'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'),
                    run.settlement::text, run.active_decision_position::text,
                    attempt.model_attempt_id IS NOT NULL, (attempt.payload -> 'decision')::text,
                    attempt.continuation_binding_id::text
               FROM storyos.agent_runs AS run
               JOIN storyos.domain_receipts AS receipt
                 ON (receipt.owner_user_id, receipt.project_id, receipt.receipt_id) =
                    (run.owner_user_id, run.project_id, run.receipt_id)
               LEFT JOIN storyos.model_attempts AS attempt
                 ON (attempt.owner_user_id, attempt.project_id, attempt.run_id) =
                    (run.owner_user_id, run.project_id, run.run_id)
                AND attempt.attempt_role = 'decision'
                AND attempt.decision_position = run.active_decision_position
              WHERE run.owner_user_id = $1::text::uuid AND run.project_id = $2::text::uuid
                AND run.conversation_id = $3::text::uuid
              ORDER BY run.run_id DESC
              LIMIT $4",
            &rows_parameters,
        ),
    );
    let conversation = own_failure(conversation.map_err(agent_run_database_error))?;
    let rows = own_failure(rows.map_err(agent_run_database_error))?;
    let Some(conversation) = conversation? else {
        return Ok(None);
    };
    let older = conversation.get::<_, bool>(0);
    let rows = rows?;
    if rows.is_empty() {
        return Err(CreateAgentRunError::Unavailable(Box::new(
            std::io::Error::other("the Project Conversation has no Run"),
        )));
    }
    let heads = rows.iter().map(head).collect::<Result<Vec<_>, _>>()?;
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
            let shown = shown(reads.shown, head.status, decision, binding)?;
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
    let newest_first = runs
        .into_iter()
        .map(|(head, steering_inputs, unknown_create_successor, shown)| {
            ProjectConversationRunItem {
                run_id: head.run_id,
                author_message: head.author_message,
                chapter_id: head.chapter_id,
                status: head.status,
                created_at: head.created_at,
                shown: AgentRunShown {
                    steering_inputs,
                    results: storyos_core::run_results(shown.call_results, shown.answer),
                    decision: shown.decision,
                    skill_uses: shown.skill_uses,
                    manuscript_uses: shown.manuscript_uses,
                    plan: shown.plan,
                    subruns: shown.subruns,
                    unknown_create_successor,
                },
            }
        })
        .collect();
    Ok(Some(StoredConversationRuns {
        newest_first,
        older,
    }))
}

fn head(row: &tokio_postgres::Row) -> Result<Head, CreateAgentRunError> {
    let json = |index: usize| {
        row.get::<_, Option<String>>(index)
            .map(|text| serde_json::from_str(&text))
            .transpose()
            .map_err(agent_run_parse_error)
    };
    let status = row.get::<_, String>(/*idx*/ 3);
    Ok(Head {
        run_id: row.get(/*idx*/ 0),
        author_message: row.get(/*idx*/ 1),
        chapter_id: row.get(/*idx*/ 2),
        status: AgentRunStatus::parse(&status).ok_or_else(|| {
            CreateAgentRunError::Unavailable(Box::new(std::io::Error::other(
                "The AgentRun status is unknown",
            )))
        })?,
        created_at: row.get(/*idx*/ 4),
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
        shown_reads(client, scope, run_id),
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
