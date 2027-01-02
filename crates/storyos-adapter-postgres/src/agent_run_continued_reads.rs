//! The earlier Runs whose responses a request continues, and the manuscript text that the model read in
//! them. The destination keeps that text in the response, so the request still carries it (ADR 0173).

use storyos_application::{CreateAgentRunError, ProjectScope};
use storyos_core::ShownChapter;

use crate::create_agent_run::earlier_turns::TurnsBefore;
use crate::create_agent_run::{agent_run_database_error, agent_run_parse_error};

/// The newest completed Run of the Conversation `$conversation` on the path that ends at `$path_end`,
/// without the Run `$own`, with its last decision position. A request with no response of its own Run
/// can continue only the response of that Run.
macro_rules! newest_completed_run {
    ($path_end:expr, $own:literal, $conversation:expr) => {
        concat!(
            "SELECT run.run_id, run.active_decision_position
               FROM ",
            crate::agent_run_path::run_path_rows!("$1::text::uuid", "$2::text::uuid", $path_end),
            " AS path
               JOIN storyos.agent_runs AS run
                 ON (run.owner_user_id, run.project_id, run.run_id) =
                    ($1::text::uuid, $2::text::uuid, path.run_id)
              WHERE path.run_id IS DISTINCT FROM ",
            $own,
            " AND path.conversation_id = ",
            $conversation,
            " AND run.status = 'completed'
              ORDER BY path.depth LIMIT 1"
        )
    };
}
pub(crate) use newest_completed_run;

/// Whether the Run `$run` sent a request with no earlier response: its first one, one after a compaction, or
/// one after the destination lost a response. `$limit` is a condition on `own.decision_position`. Each
/// later response of the Run has no text of an earlier Run.
macro_rules! started_again {
    ($run:literal, $limit:literal) => {
        concat!(
            "EXISTS (SELECT 1 FROM storyos.model_attempts AS own
                      WHERE (own.owner_user_id, own.project_id, own.run_id) =
                            ($1::text::uuid, $2::text::uuid, ",
            $run,
            ") AND own.attempt_role = 'decision' AND ",
            $limit,
            " AND own.payload #>> '{continuation,prior_continuation_binding_id}' IS NULL)"
        )
    };
}

/// The join of the Run `$run` with the Attempts `$attempt` of its Conversation: of the Run itself and of
/// each Run before it. A request continues only a response of its own Conversation
/// (`load_prior_binding`), and no index has the binding of a response, so each search for a binding
/// starts here.
macro_rules! conversation_attempts {
    ($run:literal, $attempt:literal) => {
        concat!(
            "JOIN storyos.agent_runs AS conversation_run
               ON (conversation_run.owner_user_id, conversation_run.project_id,
                   conversation_run.conversation_id) =
                  (",
            $run,
            ".owner_user_id, ",
            $run,
            ".project_id, ",
            $run,
            ".conversation_id)
              AND conversation_run.run_id <= ",
            $run,
            ".run_id
             JOIN storyos.model_attempts AS ",
            $attempt,
            " ON (",
            $attempt,
            ".owner_user_id, ",
            $attempt,
            ".project_id, ",
            $attempt,
            ".run_id) =
                (conversation_run.owner_user_id, conversation_run.project_id, conversation_run.run_id)"
        )
    };
}
pub(crate) use conversation_attempts;

/// The rows `(run_id, through, depth)` of the one Run of `$start`, and then of each Run whose response
/// the first request of the Run before it continues. An earlier Run counts up to the request of that
/// response, `through`, and no Run comes after one that started again before it. With a null `through`, only
/// the first request of the Run counts. A request that continues no response reads no Attempt of another Run.
macro_rules! continued_run_rows {
    ($start:expr) => {
        concat!(
            "(WITH RECURSIVE chain (run_id, through, depth) AS (
                (SELECT start.run_id, start.through, 0 FROM (",
            $start,
            ") AS start (run_id, through))
                UNION ALL
                SELECT prior.run_id, prior.decision_position, chain.depth + 1
                  FROM chain
                 CROSS JOIN LATERAL (
                   SELECT first.payload #>> '{continuation,prior_continuation_binding_id}' AS binding
                     FROM storyos.model_attempts AS first
                    WHERE (first.owner_user_id, first.project_id, first.run_id) =
                          ($1::text::uuid, $2::text::uuid, chain.run_id)
                      AND first.attempt_role = 'decision'
                    ORDER BY first.decision_position LIMIT 1) AS continued
                 CROSS JOIN LATERAL (
                   SELECT attempt.run_id, attempt.decision_position
                     FROM storyos.agent_runs AS later ",
            crate::agent_run_continued_reads::conversation_attempts!("later", "attempt"),
            "
                    WHERE continued.binding IS NOT NULL
                      AND attempt.run_id < later.run_id
                      AND (later.owner_user_id, later.project_id, later.run_id) =
                          ($1::text::uuid, $2::text::uuid, chain.run_id)
                      AND attempt.continuation_binding_id = continued.binding::uuid
                    ORDER BY attempt.run_id DESC LIMIT 1) AS prior
                 WHERE NOT ",
            crate::agent_run_continued_reads::started_again!(
                "chain.run_id",
                "own.decision_position <= chain.through"
            ),
            ")
              SELECT chain.run_id, chain.through, chain.depth FROM chain)"
        )
    };
}
pub(crate) use {continued_run_rows, started_again};

/// The Chapters that the model read in the earlier Runs whose responses a request after `before`
/// continues, oldest first: the Working text of each request, and the result of each call. Of equal reads,
/// only the newest one is here. The request itself can still start again, and it then has none of this
/// text (`storyos_core::changed_chapters_of`).
pub(crate) async fn continued_reads(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    before: TurnsBefore<'_>,
) -> Result<Vec<ShownChapter>, CreateAgentRunError> {
    let (run_id, conversation_id, (kind, named)) = match before {
        TurnsBefore::Run(run_id) => (Some(run_id), None, ("", None)),
        TurnsBefore::Place(None, _) => return Ok(Vec::new()),
        TurnsBefore::Place(conversation_id, place) => (
            None,
            conversation_id,
            crate::agent_run_path::place_params(place),
        ),
    };
    let rows = client
        .query(
            concat!(
                "WITH earlier AS MATERIALIZED (SELECT * FROM ",
                continued_run_rows!(concat!(
                    "SELECT newest.* FROM (",
                    newest_completed_run!(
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
                        ),
                        "$3::text::uuid",
                        "COALESCE($4::text::uuid, (
                            SELECT own.conversation_id FROM storyos.agent_runs AS own
                             WHERE (own.owner_user_id, own.project_id, own.run_id) =
                                   ($1::text::uuid, $2::text::uuid, $3::text::uuid)))"
                    ),
                    ") AS newest WHERE NOT ",
                    started_again!("$3::text::uuid", "true")
                )),
                " AS continued)
             SELECT newest.shown::text FROM (
               SELECT DISTINCT ON (read.shown) read.* FROM (
                 SELECT earlier.depth, requirement.decision_position, 0 AS call_position, item.place,
                        item.shown
                   FROM earlier
                   JOIN storyos.operation_requirements AS requirement
                     ON (requirement.owner_user_id, requirement.project_id, requirement.run_id) =
                        ($1::text::uuid, $2::text::uuid, earlier.run_id)
                    AND requirement.requirement_role = 'primary'
                    AND requirement.decision_position <= earlier.through
                  CROSS JOIN LATERAL jsonb_array_elements(
                    requirement.payload #> '{operation_requirement,shown_chapters}')
                    WITH ORDINALITY AS item (shown, place)
                 UNION ALL
                 SELECT earlier.depth, call.decision_position, 1 + call.call_position, item.place,
                        item.shown - 'open_candidates'
                   FROM earlier
                   JOIN storyos.tool_calls AS call
                     ON (call.owner_user_id, call.project_id, call.run_id) =
                        ($1::text::uuid, $2::text::uuid, earlier.run_id)
                    AND call.state = 'settled' AND call.decision_position < earlier.through
                   JOIN storyos.model_attempts AS attempt
                     ON (attempt.owner_user_id, attempt.project_id, attempt.model_attempt_id) =
                        (call.owner_user_id, call.project_id, call.model_attempt_id)
                  CROSS JOIN LATERAL jsonb_array_elements(
                    attempt.payload -> 'shown_chapters' -> (call.tool_call_id::text))
                    WITH ORDINALITY AS item (shown, place)
               ) AS read
                ORDER BY read.shown, read.depth, read.decision_position DESC,
                         read.call_position DESC, read.place DESC
             ) AS newest
              ORDER BY newest.depth DESC, newest.decision_position, newest.call_position, newest.place"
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
    (rows.iter())
        .map(|row| serde_json::from_str(row.get(/*idx*/ 0)).map_err(agent_run_parse_error))
        .collect()
}
