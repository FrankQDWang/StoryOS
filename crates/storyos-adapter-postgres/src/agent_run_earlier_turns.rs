//! The earlier turns of the Project Conversation of a Run of the author, from the Host records
//! (ADR 0102).

use storyos_application::{CreateAgentRunError, ProjectScope, RunPlace};
use storyos_core::{
    AUTHOR_RESULT_FUNCTIONS, AgentRunStatus, EarlierMessageKind, EarlierTurn, EarlierTurnMessage,
    EarlierTurnSource, EndedRunFacts, NoAnswer,
};

use super::{agent_run_database_error, agent_run_parse_error};
use crate::agent_run_texts::ResponseText;

/// The columns `(status, capability, rejection)` of the ended Run with the alias `$run`, for
/// `turn_is_sent`.
macro_rules! ended_run_facts {
    ($run:literal) => {
        concat!(
            $run,
            ".status, ",
            $run,
            ".settlement->>'capability',
             CASE WHEN ",
            $run,
            ".status = 'refused' THEN (
               SELECT rejected.payload->>'rejection' FROM storyos.model_attempts AS rejected
                WHERE (rejected.owner_user_id, rejected.project_id, rejected.run_id) = (",
            $run,
            ".owner_user_id, ",
            $run,
            ".project_id, ",
            $run,
            ".run_id)
                  AND rejected.payload->>'rejection' IS NOT NULL
                ORDER BY rejected.model_attempt_id DESC LIMIT 1) END"
        )
    };
}
pub(crate) use ended_run_facts;

/// The status of the Run of `row` when a later request sends its turn. The first three columns of
/// `row` are the `ended_run_facts`.
pub(crate) fn sent_status(
    row: &tokio_postgres::Row,
) -> Result<Option<AgentRunStatus>, std::io::Error> {
    let status = AgentRunStatus::parse(row.get(/*idx*/ 0))
        .ok_or_else(|| std::io::Error::other("the AgentRun status is unknown"))?;
    let facts = EndedRunFacts {
        status,
        capability: row.get(/*idx*/ 1),
        rejection: row.get(/*idx*/ 2),
    };
    Ok(facts.turn_is_sent().then_some(status))
}

/// The rows `(message_id, text, position)` of the messages of the author in the ended Run with the
/// alias `$run`: its author message and its steering inputs. A completed Run gives only the
/// inputs that a RunStep read.
macro_rules! turn_author_messages {
    ($run:literal) => {
        concat!(
            "SELECT ",
            $run,
            ".run_id::text AS message_id, ",
            $run,
            ".author_message AS text, -1::numeric AS position
                UNION ALL
                SELECT input.payload->>'steering_input_id', input.payload->>'author_message',
                       (input.payload->>'input_position')::numeric
                  FROM storyos.project_activity_event_payloads AS input
                 WHERE (input.owner_user_id, input.project_id) = (",
            $run,
            ".owner_user_id, ",
            $run,
            ".project_id)
                   AND input.event_kind = 'agent_run_steering_retained'
                   AND input.payload->>'run_id' = ",
            $run,
            ".run_id::text
                   AND (",
            $run,
            ".status <> 'completed' OR (input.payload->>'input_position')::numeric <= ",
            $run,
            ".active_decision_position)"
        )
    };
}
pub(crate) use turn_author_messages;

/// The place before which the earlier turns are.
pub(crate) enum TurnsBefore<'a> {
    Run(&'a str),
    /// A new Run of the author in the Conversation, or in a new one with `None`.
    Place(Option<&'a str>, &'a RunPlace),
}

/// The turn of each earlier Run on the path that ends at `before` (ADR 0137) that a later request
/// sends, oldest first: the messages of the author, and the answer (`turn_answer_rows`), or the
/// Kept Text of the active RunStep, if any, with the reason why there is no complete answer (ADR
/// 0177). After a compaction of the Run is installed, the summary is in the place of the earlier
/// turns, so there is none.
pub(crate) async fn read(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    before: TurnsBefore<'_>,
) -> Result<Vec<EarlierTurn>, CreateAgentRunError> {
    let (run_id, conversation_id, (kind, named)) = match before {
        TurnsBefore::Run(run_id) => (Some(run_id), None, ("", None)),
        TurnsBefore::Place(None, RunPlace::AfterNewest) => return Ok(Vec::new()),
        TurnsBefore::Place(conversation_id, place) => (
            None,
            conversation_id,
            crate::agent_run_path::place_params(place),
        ),
    };
    let rows = client
        .query(
            concat!(
                "SELECT ",
                ended_run_facts!("earlier"),
                ", earlier.run_id::text, message.message_id, message.author, message.text,
                   message.items::text, message.calls::text
               FROM ",
                crate::agent_run_path::run_path_rows!(
                    "$1::text::uuid",
                    "$2::text::uuid",
                    concat!(
                        "COALESCE($3::text::uuid, ",
                        crate::agent_run_path::placed_run_before!(
                            "$1::text::uuid",
                            "$2::text::uuid",
                            "$4::text::uuid",
                            "$5::text",
                            "$6::text::uuid"
                        ),
                        ")"
                    )
                ),
                " AS path
               JOIN storyos.agent_runs AS earlier
                 ON (earlier.owner_user_id, earlier.project_id, earlier.run_id) =
                    ($1::text::uuid, $2::text::uuid, path.run_id)
              CROSS JOIN LATERAL (
                SELECT written.message_id, true AS author, written.text, written.position,
                       NULL::jsonb AS items, NULL::jsonb AS calls
                  FROM (",
                turn_author_messages!("earlier"),
                ") AS written
                UNION ALL
                SELECT answer.model_attempt_id::text, false, answer.text, 1e30, NULL, NULL
                  FROM (",
                crate::agent_run_final_answer::turn_answer_rows!("earlier", "$7::text[]"),
                ") AS answer
                UNION ALL
                SELECT cut.model_attempt_id::text, false, cut.work_note, 1e30, cut.items, cut.calls
                  FROM (",
                crate::agent_run_texts::response_text_rows!(
                    "earlier.owner_user_id",
                    "earlier.project_id",
                    "earlier.run_id"
                ),
                "
                    AND attempt.decision_position = earlier.active_decision_position
                  ) AS cut
                 WHERE NOT EXISTS (",
                crate::agent_run_final_answer::turn_answer_rows!("earlier", "$7::text[]"),
                ")
              ) AS message
              WHERE ($3::text IS NULL OR path.depth > 0)
                AND NOT EXISTS (
                  SELECT 1 FROM storyos.active_context_compactions AS compaction
                   WHERE (compaction.owner_user_id, compaction.project_id, compaction.run_id) =
                         ($1::text::uuid, $2::text::uuid, $3::text::uuid)
                     AND compaction.install_state = 'installed')
              ORDER BY path.depth DESC, message.position, message.message_id"
            ),
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
                &conversation_id,
                &kind,
                &named,
                &&AUTHOR_RESULT_FUNCTIONS[..],
            ],
        )
        .await
        .map_err(agent_run_database_error)?;
    let mut turns: Vec<EarlierTurn> = Vec::new();
    for row in rows {
        let Some(status) = sent_status(&row).map_err(agent_run_parse_error)? else {
            continue;
        };
        // Only the row of a cut answer has the calls of its response.
        let (text, complete) = match row.get::<_, Option<&str>>(/*idx*/ 8) {
            None => (row.get(/*idx*/ 6), true),
            Some(calls) => {
                let cut = ResponseText::of_columns(row.get(/*idx*/ 6), row.get(/*idx*/ 7), calls)?;
                match cut {
                    Some(ResponseText::ForAuthor(text)) => (text, false),
                    Some(ResponseText::WorkNote(_)) | None => continue,
                }
            }
        };
        let message = EarlierTurnMessage {
            source: EarlierTurnSource {
                run_id: row.get(/*idx*/ 3),
                message_id: row.get(/*idx*/ 4),
                message_kind: match row.get(/*idx*/ 5) {
                    true => EarlierMessageKind::Author,
                    false => EarlierMessageKind::Answer,
                },
            },
            text,
        };
        let no_answer = match message.source.message_kind {
            EarlierMessageKind::Answer if complete => None,
            EarlierMessageKind::Answer | EarlierMessageKind::Author => Some(NoAnswer::of(status)),
        };
        match turns.last_mut() {
            // The answer is the last message of its turn.
            Some(turn) if turn.messages[0].source.run_id == message.source.run_id => {
                turn.messages.push(message);
                turn.no_answer = no_answer;
            }
            _ => turns.push(EarlierTurn {
                messages: vec![message],
                no_answer,
            }),
        }
    }
    Ok(turns)
}

#[cfg(test)]
#[path = "agent_run_earlier_turns_tests.rs"]
pub(crate) mod tests;

#[cfg(test)]
#[path = "agent_run_unanswered_turns_tests.rs"]
mod unanswered_tests;
