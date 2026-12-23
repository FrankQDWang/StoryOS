//! The open Author Actions of a Project: the Forward actions that no Compensation takes back
//! (ADR 0150). The latest one is the Author Undo Frontier.

use storyos_application::ProjectScope;

use crate::statement_cache::Client;

/// The one query of the open Author Actions, from the latest to the earliest. The walk reads no
/// action after `last`. With `floor` NULL, it ends at the first open action. With a sequence, it
/// goes on to that sequence.
///
/// A Compensation of Author Undo takes back the one action that it names. A Compensation of a
/// save takes back each action from the one that it names to itself, so the walk goes on before
/// the named action.
macro_rules! open_author_actions {
    (owner: $owner:literal, project: $project:literal, last: $last:literal, floor: $floor:literal) => {
        concat!(
            "WITH RECURSIVE walk(author_action_sequence, receipt_id, is_open, below, last) AS (
                 SELECT NULL::numeric, NULL::uuid, false, start.last + 1, start.last
                   FROM (SELECT ",
            $last,
            "::numeric AS last) AS start
               UNION ALL
                 SELECT action.author_action_sequence, action.receipt_id,
                        action.disposition = 'forward' AND NOT EXISTS (
                          SELECT 1 FROM storyos.author_action_entries AS compensation
                           WHERE compensation.owner_user_id = ",
            $owner,
            "
                             AND compensation.project_id = ",
            $project,
            "
                             AND compensation.disposition = 'compensation'
                             AND compensation.compensated_source_sequence =
                                 action.author_action_sequence
                             AND compensation.author_action_sequence <= walk.last),
                        CASE WHEN action.disposition = 'compensation'
                              AND action.command_kind = 'applyAuthorEdit'
                             THEN action.compensated_source_sequence
                             ELSE action.author_action_sequence END,
                        walk.last
                   FROM walk
             CROSS JOIN LATERAL (
                   SELECT entry.author_action_sequence, entry.receipt_id, entry.disposition,
                          entry.compensated_source_sequence, receipt.command_kind
                     FROM storyos.author_action_entries AS entry
                     JOIN storyos.domain_receipts AS receipt
                       ON (receipt.owner_user_id, receipt.project_id, receipt.receipt_id) =
                          (entry.owner_user_id, entry.project_id, entry.receipt_id)
                    WHERE entry.owner_user_id = ",
            $owner,
            "
                      AND entry.project_id = ",
            $project,
            "
                      AND entry.author_action_sequence < walk.below
                 ORDER BY entry.author_action_sequence DESC
                    LIMIT 1
                 ) AS action
                  WHERE CASE WHEN ",
            $floor,
            "::numeric IS NULL THEN NOT walk.is_open
                             ELSE walk.below > ",
            $floor,
            "::numeric END
             )
             SELECT author_action_sequence, receipt_id FROM walk WHERE is_open"
        )
    };
    // The latest open action now.
    (latest, owner: $owner:literal, project: $project:literal) => {
        $crate::open_author_action::open_author_actions!(owner: $owner, project: $project,
            last: "18446744073709551615", floor: "NULL")
    };
}
pub(crate) use open_author_actions;

/// The Author Undo Frontier of a Project: its latest open Author Action.
pub(crate) async fn latest_open_author_action(
    client: &Client,
    scope: &ProjectScope,
) -> Result<Option<u64>, Box<dyn std::error::Error + Send + Sync>> {
    let row = client
        .query_opt(
            concat!(
                "SELECT author_action_sequence::text FROM (",
                open_author_actions!(latest, owner: "$1::text::uuid", project: "$2::text::uuid"),
                ") AS open_action"
            ),
            &[&scope.owner_user_id.as_ref(), &scope.project_id.as_ref()],
        )
        .await?;
    Ok(row
        .map(|row| row.get::<_, String>(/*idx*/ 0).parse())
        .transpose()?)
}
