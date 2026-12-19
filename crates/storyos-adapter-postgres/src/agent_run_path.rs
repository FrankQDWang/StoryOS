//! The path of a Run of the author (ADR 0137). Each reader of the turns before a Run reads them
//! from `run_path_rows`, so the rule of the Run before a Run and the rule of a row of before
//! migration 0016 stay in one place.

/// The Run before the Run with the alias `$run`: its `predecessor_run_id`; if none, no Run when
/// it is a version (of a first turn); if not, the Run of its Conversation with the greatest
/// `run_id` below it that also has the two columns null. Only a row of before migration 0016 and
/// the first Run of a new Conversation have the two columns null, so the Run before a row of
/// before 0016 is the Run of its Conversation that was admitted last before it. A Run with a
/// stored Run before it names a Run that existed at its insert, and a Run with the two columns
/// null names only a Run with the two columns null and a smaller `run_id`, so no path has a cycle,
/// also when the order of two `run_id` values is not the order of their admission.
macro_rules! run_before {
    ($run:literal) => {
        concat!(
            "CASE WHEN ",
            $run,
            ".predecessor_run_id IS NOT NULL THEN ",
            $run,
            ".predecessor_run_id
                  WHEN ",
            $run,
            ".version_of_run_id IS NOT NULL THEN NULL
                  ELSE (SELECT before.run_id FROM storyos.agent_runs AS before
                         WHERE (before.owner_user_id, before.project_id, before.conversation_id) =
                               (",
            $run,
            ".owner_user_id, ",
            $run,
            ".project_id, ",
            $run,
            ".conversation_id)
                           AND before.predecessor_run_id IS NULL
                           AND before.version_of_run_id IS NULL
                           AND before.run_id < ",
            $run,
            ".run_id
                         ORDER BY before.run_id DESC LIMIT 1) END"
        )
    };
}
pub(crate) use run_before;

/// The rows `(run_id, conversation_id, depth)` of the path that ends at the author Run `$run` of
/// the Project `($owner, $project)`: depth 0 is that Run, and each larger depth is the Run before.
/// The path can go through more than one Conversation. Each argument is a SQL expression of a
/// `uuid` value that does not name a column of the query around the fragment.
macro_rules! run_path_rows {
    ($owner:literal, $project:literal, $run:expr) => {
        concat!(
            "(WITH RECURSIVE path (run_id, conversation_id, depth) AS (
                SELECT ended.run_id, ended.conversation_id, 0
                  FROM storyos.agent_runs AS ended
                 WHERE (ended.owner_user_id, ended.project_id, ended.run_id) = (",
            $owner,
            ", ",
            $project,
            ", ",
            $run,
            ")
                   AND ended.run_kind = 'author'
                UNION ALL
                SELECT step.run_id, step.conversation_id, path.depth + 1
                  FROM path
                  JOIN storyos.agent_runs AS later
                    ON (later.owner_user_id, later.project_id, later.run_id) = (",
            $owner,
            ", ",
            $project,
            ", path.run_id)
                  JOIN storyos.agent_runs AS step
                    ON (step.owner_user_id, step.project_id) = (later.owner_user_id, later.project_id)
                   AND step.run_id = ",
            crate::agent_run_path::run_before!("later"),
            ")
              SELECT path.run_id, path.conversation_id, path.depth FROM path)"
        )
    };
}
pub(crate) use run_path_rows;

/// The last Run of the path through the Run `$run` of the Conversation `$conversation`: from
/// `$run`, again and again the newest Run of the Conversation that has the last Run before it.
/// It gives no row when `$run` is null. The arguments are as for `run_path_rows`.
macro_rules! path_end_through {
    ($owner:literal, $project:literal, $conversation:literal, $run:literal) => {
        concat!(
            "(WITH RECURSIVE forward (run_id, depth) AS (
                SELECT ",
            $run,
            ", 0 WHERE ",
            $run,
            " IS NOT NULL
                UNION ALL
                SELECT next.run_id, forward.depth + 1
                  FROM forward
                 CROSS JOIN LATERAL (
                   SELECT candidate.run_id FROM storyos.agent_runs AS candidate
                    WHERE (candidate.owner_user_id, candidate.project_id, candidate.conversation_id) =
                          (",
            $owner,
            ", ",
            $project,
            ", ",
            $conversation,
            ")
                      AND candidate.run_id > forward.run_id
                      AND ",
            crate::agent_run_path::run_before!("candidate"),
            " = forward.run_id
                    ORDER BY candidate.run_id DESC LIMIT 1) AS next)
              SELECT forward.run_id FROM forward ORDER BY forward.depth DESC LIMIT 1)"
        )
    };
}
pub(crate) use path_end_through;

/// The newest author Run of the Conversation `$conversation`, or null when it has none. The
/// arguments are as for `run_path_rows`.
macro_rules! newest_conversation_run {
    ($owner:literal, $project:literal, $conversation:literal) => {
        concat!(
            "(SELECT newest.run_id FROM storyos.agent_runs AS newest
               WHERE (newest.owner_user_id, newest.project_id, newest.conversation_id) = (",
            $owner,
            ", ",
            $project,
            ", ",
            $conversation,
            ")
               ORDER BY newest.run_id DESC LIMIT 1)"
        )
    };
}
pub(crate) use newest_conversation_run;

#[cfg(test)]
#[path = "agent_run_path_tests.rs"]
mod tests;
