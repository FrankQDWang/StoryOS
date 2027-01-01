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

/// The binding of the response that the first request of the Run `$run` continues, or null. It has no
/// row before that request. A request after a rejection takes the place of the rejected one.
macro_rules! first_prior_binding {
    ($run:literal) => {
        concat!(
            "(SELECT first.payload #>> '{continuation,prior_continuation_binding_id}' AS binding
                FROM storyos.model_attempts AS first
               WHERE (first.owner_user_id, first.project_id, first.run_id) =
                     ($1::text::uuid, $2::text::uuid, ",
            $run,
            ") AND first.attempt_role = 'decision'
               ORDER BY first.decision_position LIMIT 1)"
        )
    };
}

/// The rows `(run_id, through, depth)` of the one Run of `$start`, and then of each Run whose response
/// the first request of the Run before it continues. An earlier Run counts up to the request of that
/// response, `through`. Each Run has a greater identity than the Run that it continues (`run_before`), so
/// the index finds the response.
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
                 CROSS JOIN LATERAL ",
            crate::agent_run_continued_reads::first_prior_binding!("chain.run_id"),
            " AS continued
                 CROSS JOIN LATERAL (
                   SELECT attempt.run_id, attempt.decision_position
                     FROM storyos.model_attempts AS attempt
                    WHERE (attempt.owner_user_id, attempt.project_id) =
                          ($1::text::uuid, $2::text::uuid)
                      AND attempt.run_id < chain.run_id
                      AND attempt.continuation_binding_id = continued.binding::uuid
                    ORDER BY attempt.run_id DESC LIMIT 1) AS prior)
              SELECT chain.run_id, chain.through, chain.depth FROM chain)"
        )
    };
}
pub(crate) use {continued_run_rows, first_prior_binding};

/// The Chapters that the model read in the earlier Runs whose responses a request after `before`
/// continues, oldest first: the Working text of each request, and the result of each call. Of the
/// requests of one Run with the same Chapters, only the newest one counts. The request itself can
/// still start again, and it then has none of this text (`storyos_core::changed_chapters_of`).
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
                    ") AS newest
                      WHERE NOT EXISTS (SELECT 1 FROM ",
                    first_prior_binding!("$3::text::uuid"),
                    " AS own WHERE own.binding IS NULL)"
                )),
                " AS continued)
             SELECT read.record::text, read.shown::text FROM (
               (SELECT DISTINCT ON (earlier.depth, places.chapters)
                       earlier.depth, requirement.decision_position, 0 AS call_position,
                       requirement.payload || jsonb_build_object(
                         'considered', '[]'::jsonb, 'rejected', '[]'::jsonb,
                         'operation_requirement', (requirement.payload -> 'operation_requirement')
                           - '{earlier_turns,tool_results,skill_catalog,skill_requirements}'::text[],
                         'selected', COALESCE((
                           SELECT jsonb_agg(jsonb_set(item, '{content}', '\"\"'))
                             FROM jsonb_array_elements(requirement.payload -> 'selected') AS item
                            WHERE item ->> 'source_class' = 'working_target'), '[]'::jsonb))
                         AS record,
                       NULL::jsonb AS shown
                  FROM earlier
                  JOIN storyos.operation_requirements AS requirement
                    ON (requirement.owner_user_id, requirement.project_id, requirement.run_id) =
                       ($1::text::uuid, $2::text::uuid, earlier.run_id)
                   AND requirement.requirement_role = 'primary'
                   AND requirement.decision_position <= earlier.through
                 CROSS JOIN LATERAL (
                   SELECT jsonb_path_query_array(
                     requirement.payload,
                     '$.operation_requirement.passage_targets[*].chapter_id') AS chapters) AS places
                 ORDER BY earlier.depth, places.chapters, requirement.decision_position DESC)
               UNION ALL
               SELECT earlier.depth, call.decision_position, 1 + call.call_position, NULL,
                      attempt.payload -> 'shown_chapters' -> (call.tool_call_id::text)
                 FROM earlier
                 JOIN storyos.tool_calls AS call
                   ON (call.owner_user_id, call.project_id, call.run_id) =
                      ($1::text::uuid, $2::text::uuid, earlier.run_id)
                  AND call.state = 'settled' AND call.decision_position < earlier.through
                 JOIN storyos.model_attempts AS attempt
                   ON (attempt.owner_user_id, attempt.project_id, attempt.model_attempt_id) =
                      (call.owner_user_id, call.project_id, call.model_attempt_id)
                WHERE attempt.payload -> 'shown_chapters' ? (call.tool_call_id::text)
             ) AS read
              ORDER BY read.depth DESC, read.decision_position, read.call_position"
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
    let mut reads = Vec::new();
    for row in &rows {
        if let Some(shown) = row.get::<_, Option<&str>>(/*idx*/ 1) {
            let shown: Vec<ShownChapter> =
                serde_json::from_str(shown).map_err(agent_run_parse_error)?;
            reads.extend(shown);
        } else {
            let payload =
                serde_json::from_str(row.get(/*idx*/ 0)).map_err(agent_run_parse_error)?;
            let record = storyos_core::decode_assembly_record(&payload).ok_or_else(|| {
                agent_run_parse_error(std::io::Error::other(
                    "The Operation Requirement of an earlier request is damaged",
                ))
            })?;
            reads.extend(storyos_core::request_chapters(&record));
        }
    }
    Ok(reads)
}
