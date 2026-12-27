//! The earlier turns of the Project Conversation of a Run of the author, from the Host records
//! (ADR 0102).

use storyos_application::{CreateAgentRunError, ProjectScope, RunPlace};
use storyos_core::{EarlierMessageKind, EarlierTurn, EarlierTurnMessage, EarlierTurnSource};

use super::agent_run_database_error;

/// The place before which the earlier turns are.
pub(crate) enum TurnsBefore<'a> {
    Run(&'a str),
    /// A new Run of the author in the Conversation, or in a new one with `None`.
    Place(Option<&'a str>, &'a RunPlace),
}

/// The messages of each earlier completed Run on the path that ends at `before` (ADR 0137),
/// oldest first: the author message, each steering input that a RunStep read, and the final
/// answer text. A Run that is refused, cancelled, or in progress gives no turn. After a compaction
/// of the Run is installed, the summary is in the place of the earlier turns, so there is none.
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
                "SELECT earlier.run_id::text, message.message_id, message.author, message.text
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
                AND earlier.status = 'completed'
              CROSS JOIN LATERAL (
                SELECT earlier.run_id::text AS message_id, true AS author,
                       earlier.author_message AS text, -1::numeric AS position
                UNION ALL
                SELECT input.payload->>'steering_input_id', true, input.payload->>'author_message',
                       (input.payload->>'input_position')::numeric
                  FROM storyos.project_activity_event_payloads AS input
                 WHERE (input.owner_user_id, input.project_id) =
                       (earlier.owner_user_id, earlier.project_id)
                   AND input.event_kind = 'agent_run_steering_retained'
                   AND input.payload->>'run_id' = earlier.run_id::text
                   AND (input.payload->>'input_position')::numeric <=
                       earlier.active_decision_position
                UNION ALL
                (SELECT answer.model_attempt_id::text, false, answer.text, 1e30
                   FROM (",
                crate::agent_run_final_answer::final_answer_rows!("earlier"),
                ") AS answer
                  WHERE COALESCE(answer.text, '') <> ''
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
        match turns.last_mut() {
            Some(turn) if turn.messages[0].source.run_id == message.source.run_id => {
                turn.messages.push(message);
            }
            _ => turns.push(EarlierTurn {
                messages: vec![message],
            }),
        }
    }
    Ok(turns)
}

#[cfg(test)]
#[path = "agent_run_earlier_turns_tests.rs"]
mod tests;
