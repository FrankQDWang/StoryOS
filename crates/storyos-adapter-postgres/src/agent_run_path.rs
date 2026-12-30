//! The path of a Run of the author (ADR 0137). Each reader of the turns before a Run reads them
//! from `run_path_rows`, so the rule of the Run before a Run and the rule of a row of before
//! migration 0016 stay in one place.

/// The Run before the Run with the alias `$run`: its `predecessor_run_id`; if none, no Run when
/// it is a version (of a first turn); if not, the Run of its Conversation with the greatest
/// `run_id` below it that also has the two columns null. Only a row of before migration 0016 and
/// the first Run of a new Conversation have the two columns null, so the Run before a row of
/// before 0016 is the Run of its Conversation that was admitted last before it. In a Conversation
/// the order of `run_id` is the order of admission, and each Run before a Run has a smaller
/// `run_id` (the writer and the checks of 0016), so each walk ends. The fallback reads the index
/// `agent_runs_old_form_order_idx`.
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

/// Whether the author Run with the alias `$run` is in work, so that its Conversation admits no other
/// Run. A waiting Run stopped with an unknown outcome, and a Run that its recovery paused stopped
/// too: nothing starts them again (ADR 0088). A Run that a command paused is in work. The page
/// (`settledRun`), the Run watch (`works_no_more`), and the index
/// `agent_runs_one_live_conversation` have the same rule.
macro_rules! live_run {
    ($run:literal) => {
        concat!(
            "(",
            $run,
            ".status IN ('queued', 'claimed')
              OR (",
            $run,
            ".status = 'paused'
                  AND COALESCE(",
            $run,
            ".settlement->>'kind', '') <> 'unknown_create_successor'))"
        )
    };
}
pub(crate) use live_run;

/// The rows `(run_id, conversation_id, depth)` of the path that ends at the author Run `$run` of
/// the Project `($owner, $project)`: depth 0 is that Run, and each larger depth is the Run before.
/// Each step reads the primary key: the `LIMIT 1` keeps the lookup of the later Run a lookup for
/// each row, and not a join with each Run of the Project.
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
                 CROSS JOIN LATERAL (
                   SELECT ",
            crate::agent_run_path::run_before!("later"),
            " AS run_id
                     FROM storyos.agent_runs AS later
                    WHERE (later.owner_user_id, later.project_id, later.run_id) = (",
            $owner,
            ", ",
            $project,
            ", path.run_id)
                    LIMIT 1) AS before
                  JOIN storyos.agent_runs AS step
                    ON (step.owner_user_id, step.project_id, step.run_id) = (",
            $owner,
            ", ",
            $project,
            ", before.run_id)
            )
              SELECT path.run_id, path.conversation_id, path.depth FROM path)"
        )
    };
}
pub(crate) use run_path_rows;

/// The newest Run of the Conversation `$conversation` that comes right after the Run `$run`:
/// the newest Run of the Conversation that names `$run` as its `predecessor_run_id`, or, when
/// `$run` has the two columns null, the next Run of the Conversation with the two columns null.
/// It gives no row when no Run of the Conversation comes after `$run`. A Run of another
/// Conversation that names `$run` (a branch) does not come after it here. Each read uses an
/// index. The arguments are as for `run_path_rows`.
macro_rules! next_conversation_run {
    ($owner:literal, $project:literal, $conversation:literal, $run:literal) => {
        concat!(
            "(SELECT candidate.run_id FROM (
                     (SELECT named.run_id FROM storyos.agent_runs AS named
                       WHERE (named.owner_user_id, named.project_id, named.predecessor_run_id) =
                             (",
            $owner,
            ", ",
            $project,
            ", ",
            $run,
            ")
                         AND named.conversation_id = ",
            $conversation,
            "
                       ORDER BY named.run_id DESC LIMIT 1)
                     UNION ALL
                     (SELECT old.run_id FROM storyos.agent_runs AS old
                       WHERE (old.owner_user_id, old.project_id, old.conversation_id) = (",
            $owner,
            ", ",
            $project,
            ", ",
            $conversation,
            ")
                         AND old.predecessor_run_id IS NULL AND old.version_of_run_id IS NULL
                         AND old.run_id > ",
            $run,
            "
                         AND EXISTS (
                           SELECT 1 FROM storyos.agent_runs AS this
                            WHERE (this.owner_user_id, this.project_id, this.run_id) = (",
            $owner,
            ", ",
            $project,
            ", ",
            $run,
            ")
                              AND this.predecessor_run_id IS NULL
                              AND this.version_of_run_id IS NULL)
                       ORDER BY old.run_id LIMIT 1)
                   ) AS candidate
                   ORDER BY candidate.run_id DESC LIMIT 1)"
        )
    };
}
pub(crate) use next_conversation_run;

/// The last Run of the path through the Run `$run` of the Conversation `$conversation`: from
/// `$run`, again and again the next Run of the Conversation (`next_conversation_run`). Each step
/// goes to a greater `run_id`. It gives no row when `$run` is null. The arguments are as for
/// `run_path_rows`.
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
                 CROSS JOIN LATERAL ",
            crate::agent_run_path::next_conversation_run!(
                $owner,
                $project,
                $conversation,
                "forward.run_id"
            ),
            " AS next)
              SELECT forward.run_id FROM forward ORDER BY forward.depth DESC LIMIT 1)"
        )
    };
}
pub(crate) use path_end_through;

/// The first Run of the Conversation `$conversation` and the Run that it branched at: the rows
/// `(first_run_id, branch_conversation_id, branch_run_id)`, with the two branch columns null for a
/// Conversation that is not a branch, or no row for a Conversation with no Run. The arguments are
/// SQL expressions of `uuid` values, and the fragment can go in a `LATERAL` join.
macro_rules! conversation_start {
    ($owner:literal, $project:literal, $conversation:literal) => {
        concat!(
            "(SELECT first.run_id AS first_run_id, branch.conversation_id AS branch_conversation_id,
                     branch.run_id AS branch_run_id
                FROM (SELECT earliest.owner_user_id, earliest.project_id, earliest.run_id,
                             earliest.predecessor_run_id
                        FROM storyos.agent_runs AS earliest
                       WHERE (earliest.owner_user_id, earliest.project_id, earliest.conversation_id) = (",
            $owner,
            ", ",
            $project,
            ", ",
            $conversation,
            ")
                       ORDER BY earliest.run_id LIMIT 1) AS first
                LEFT JOIN storyos.agent_runs AS branch
                  ON (branch.owner_user_id, branch.project_id, branch.run_id) =
                     (first.owner_user_id, first.project_id, first.predecessor_run_id))"
        )
    };
}
pub(crate) use conversation_start;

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

/// The Run before a new Run of the author at the place `($kind, $named)` of `place_params`, in
/// the Conversation `$conversation`: the named Run (`after`), the Run before the named Run
/// (`version`), or the newest author Run of the Conversation.
macro_rules! placed_run_before {
    ($owner:literal, $project:literal, $conversation:literal, $kind:literal, $named:literal) => {
        concat!(
            "(CASE ",
            $kind,
            " WHEN 'after' THEN ",
            $named,
            " WHEN 'version' THEN (SELECT ",
            crate::agent_run_path::run_before!("versioned"),
            " FROM storyos.agent_runs AS versioned
               WHERE (versioned.owner_user_id, versioned.project_id, versioned.run_id) = (",
            $owner,
            ", ",
            $project,
            ", ",
            $named,
            ")) ELSE ",
            crate::agent_run_path::newest_conversation_run!($owner, $project, $conversation),
            " END)"
        )
    };
}
pub(crate) use placed_run_before;

/// The first version of the turn of a new Run of the author at the place `($kind, $named)`: the
/// first version of the turn of the named Run (`version`), or none.
macro_rules! placed_version_of {
    ($owner:literal, $project:literal, $kind:literal, $named:literal) => {
        concat!(
            "(CASE WHEN ",
            $kind,
            " = 'version' THEN (SELECT COALESCE(versioned.version_of_run_id, versioned.run_id)
                 FROM storyos.agent_runs AS versioned
                WHERE (versioned.owner_user_id, versioned.project_id, versioned.run_id) = (",
            $owner,
            ", ",
            $project,
            ", ",
            $named,
            ")) END)"
        )
    };
}
pub(crate) use placed_version_of;

/// The `run_id` of each version of the turn of the author Run `$run`, `$run` too (ADR 0139).
macro_rules! turn_versions {
    ($owner:literal, $project:literal, $run:literal) => {
        concat!(
            "(SELECT version.run_id FROM storyos.agent_runs AS turn_named
               JOIN storyos.agent_runs AS version
                 ON (version.owner_user_id, version.project_id) =
                    (turn_named.owner_user_id, turn_named.project_id)
                AND COALESCE(turn_named.version_of_run_id, turn_named.run_id)
                    IN (version.run_id, version.version_of_run_id)
              WHERE (turn_named.owner_user_id, turn_named.project_id, turn_named.run_id) = (",
            $owner,
            ", ",
            $project,
            ", ",
            $run,
            "))"
        )
    };
}
pub(crate) use turn_versions;

/// The kind and the named Run of `place` for `placed_run_before` and `placed_version_of`.
pub(crate) fn place_params(place: &storyos_application::RunPlace) -> (&'static str, Option<&str>) {
    match place {
        storyos_application::RunPlace::AfterNewest => ("newest", None),
        storyos_application::RunPlace::After { run_id } => ("after", Some(run_id)),
        storyos_application::RunPlace::VersionOf { run_id } => ("version", Some(run_id)),
    }
}

#[cfg(test)]
#[path = "agent_run_path_tests.rs"]
mod tests;
