//! The earlier turns of the Project Conversation of a Run of the author, from the Host records
//! (ADR 0102).

use storyos_application::{CreateAgentRunError, ProjectScope, RunPlace};
use storyos_core::{
    AgentRunStatus, EarlierMessageKind, EarlierTurn, EarlierTurnMessage, EarlierTurnSource,
    NoAnswer,
};

use super::agent_run_database_error;

/// Whether a later request sends the ended Run with the alias `$run` as an earlier turn: each one,
/// but not a Run that the destination refused with HTTP 400. That is its refusal of a text, and it
/// would refuse each later request with the same text.
macro_rules! sent_turn {
    ($run:literal) => {
        concat!(
            "NOT (",
            $run,
            ".status = 'refused' AND ",
            $run,
            ".settlement->>'capability' = 'destination_refused' AND EXISTS (
                  SELECT 1 FROM storyos.model_attempts AS rejected
                   WHERE (rejected.owner_user_id, rejected.project_id, rejected.run_id) = (",
            $run,
            ".owner_user_id, ",
            $run,
            ".project_id, ",
            $run,
            ".run_id)
                     AND rejected.payload->>'rejection' LIKE 'http\\_400%'))"
        )
    };
}
pub(crate) use sent_turn;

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

/// The turn of each earlier Run on the path that ends at `before` (ADR 0137, `sent_turn`), oldest
/// first: the messages of the author, and the final answer text or the reason for none. After a
/// compaction of the Run is installed, the summary is in the place of the earlier turns, so there
/// is none.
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
                "SELECT earlier.run_id::text, message.message_id, message.author, message.text,
                    earlier.status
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
                AND ",
                sent_turn!("earlier"),
                "
              CROSS JOIN LATERAL (
                SELECT written.message_id, true AS author, written.text, written.position
                  FROM (",
                turn_author_messages!("earlier"),
                ") AS written
                UNION ALL
                (SELECT answer.model_attempt_id::text, false, answer.text, 1e30
                   FROM (",
                crate::agent_run_final_answer::final_answer_rows!("earlier"),
                ") AS answer
                  WHERE earlier.status = 'completed' AND COALESCE(answer.text, '') <> ''
                  LIMIT 1)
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
            ],
        )
        .await
        .map_err(agent_run_database_error)?;
    let mut turns: Vec<EarlierTurn> = Vec::new();
    for row in rows {
        let message = EarlierTurnMessage {
            source: EarlierTurnSource {
                run_id: row.get(/*idx*/ 0),
                message_id: row.get(/*idx*/ 1),
                message_kind: match row.get(/*idx*/ 2) {
                    true => EarlierMessageKind::Author,
                    false => EarlierMessageKind::Answer,
                },
            },
            text: row.get(/*idx*/ 3),
        };
        let no_answer = match (
            message.source.message_kind,
            AgentRunStatus::parse(row.get(4)),
        ) {
            (EarlierMessageKind::Answer, _) => None,
            (EarlierMessageKind::Author, Some(AgentRunStatus::Cancelled)) => {
                Some(NoAnswer::Stopped)
            }
            (EarlierMessageKind::Author, _) => Some(NoAnswer::NotReceived),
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
mod tests;

#[cfg(test)]
#[path = "agent_run_unanswered_turns_tests.rs"]
mod unanswered_tests;
