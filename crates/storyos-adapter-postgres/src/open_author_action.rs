//! The open Author Actions of a Project: the Forward actions that no Compensation takes back
//! (ADR 0150). A switch of the Chapter is never open, because it changes no text and no tree
//! (ADR 0152). The latest open action is the Author Undo Frontier.

use storyos_application::{AuthorUndoFrontierPlace, ProjectScope};

use crate::statement_cache::Client;
use crate::undo_compensation::{ForwardCommand, UndoDisposition};

/// The one query of the open Author Actions, from the latest to the earliest. The walk reads no
/// action after `last`. With `floor` NULL, it ends at the first open action. With a sequence, it
/// goes on to that sequence.
///
/// No action from the source of a Compensation to the Compensation is open. An Author Undo takes
/// back the latest open action, and a save takes back each open action from its source on. So the
/// walk goes from a Compensation to the action before its source, and each Forward action that it
/// meets is open, but not a switch of the Chapter. Each command that writes an action is
/// Serializable and updates the counters of the Project, so it saw each action with a lower
/// sequence.
///
/// A stored source that is not lower than its Compensation would make the walk run with no end. The
/// cast of its text to a number then fails the read.
macro_rules! open_author_actions {
    (owner: $owner:literal, project: $project:literal, last: $last:literal, floor: $floor:literal) => {
        concat!(
            "WITH RECURSIVE walk(author_action_sequence, receipt_id, is_open, below) AS (
                 SELECT NULL::numeric, NULL::uuid, false, ",
            $last,
            "::numeric + 1
               UNION ALL
                 SELECT action.author_action_sequence, action.receipt_id,
                        action.disposition = 'forward' AND NOT EXISTS (
                          SELECT 1 FROM storyos.domain_receipts AS switch
                           WHERE switch.owner_user_id = ",
            $owner,
            "
                             AND switch.project_id = ",
            $project,
            "
                             AND switch.receipt_id = action.receipt_id
                             AND switch.command_kind = 'setCurrentChapter'),
                        CASE WHEN action.disposition = 'forward'
                             THEN action.author_action_sequence
                             WHEN action.compensated_source_sequence
                                  < action.author_action_sequence
                             THEN action.compensated_source_sequence
                             ELSE ('Compensation ' || action.author_action_sequence
                                   || ' has a source that is not earlier')::numeric END
                   FROM walk
             CROSS JOIN LATERAL (
                   SELECT entry.author_action_sequence, entry.receipt_id, entry.disposition,
                          entry.compensated_source_sequence
                     FROM storyos.author_action_entries AS entry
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

/// The latest open Author Action of a Project.
pub(crate) struct OpenAuthorAction {
    pub(crate) sequence: u64,
    /// The Chapter of its Admission.
    chapter_id: Option<String>,
    forward: Option<ForwardCommand>,
}

impl OpenAuthorAction {
    pub(crate) fn disposition(&self) -> UndoDisposition {
        self.forward
            .map_or(UndoDisposition::Barrier, ForwardCommand::disposition)
    }
}

pub(crate) async fn read_open_author_action(
    client: &Client,
    scope: &ProjectScope,
) -> Result<Option<OpenAuthorAction>, Box<dyn std::error::Error + Send + Sync>> {
    let row = client
        .query_opt(
            concat!(
                "SELECT open_action.author_action_sequence::text, admission.chapter_object_id::text,
                        receipt.command_kind, receipt.result_kind
                   FROM (",
                open_author_actions!(latest, owner: "$1::text::uuid", project: "$2::text::uuid"),
                ") AS open_action
              LEFT JOIN storyos.domain_receipts AS receipt
                     ON (receipt.owner_user_id, receipt.project_id, receipt.receipt_id) =
                        ($1::text::uuid, $2::text::uuid, open_action.receipt_id)
              LEFT JOIN storyos.author_command_admissions AS admission
                     ON (admission.owner_user_id, admission.project_id,
                         admission.author_command_admission_id) =
                        (receipt.owner_user_id, receipt.project_id,
                         receipt.author_command_admission_id)"
            ),
            &[&scope.owner_user_id.as_ref(), &scope.project_id.as_ref()],
        )
        .await?;
    row.map(|row| {
        Ok(OpenAuthorAction {
            sequence: row.get::<_, String>(/*idx*/ 0).parse()?,
            chapter_id: row.get(/*idx*/ 1),
            forward: row
                .get::<_, Option<String>>(/*idx*/ 2)
                .zip(row.get::<_, Option<String>>(/*idx*/ 3))
                .and_then(|(kind, result)| ForwardCommand::from_receipt(&kind, &result)),
        })
    })
    .transpose()
}

/// The Author Undo Frontier of a Project: its latest open Author Action. A Barrier stops the undo in
/// each Chapter, so it names none (ADR 0152).
pub(crate) async fn latest_open_author_action(
    client: &Client,
    scope: &ProjectScope,
) -> Result<Option<AuthorUndoFrontierPlace>, Box<dyn std::error::Error + Send + Sync>> {
    let action = read_open_author_action(client, scope).await?;
    Ok(action.map(|action| {
        let stops = matches!(action.disposition(), UndoDisposition::Barrier);
        AuthorUndoFrontierPlace {
            sequence: action.sequence,
            chapter_id: action.chapter_id.filter(|_| !stops),
        }
    }))
}
