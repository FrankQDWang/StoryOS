//! The structure Forward evidence that Author Undo loads under the Project lock.

use crate::statement_cache::Client;
use storyos_application::ProjectCommandError;

use crate::command_sequence::unavailable;
use crate::sibling_storage_order::SiblingOrder;
use crate::undo_compensation::{StructureCommand, UndoRequest};

pub(crate) struct ObservedStructureFrontier {
    pub sequence: u64,
    pub prior_manuscript_tree_revision: u64,
    pub resulting_manuscript_tree_revision: u64,
    pub identity: ObservedStructureIdentity,
}

pub(crate) enum ObservedStructureIdentity {
    Volume {
        volume_id: String,
    },
    VolumeDelete {
        volume_id: String,
    },
    VolumeUpdate {
        volume_id: String,
        prior: PriorSibling,
    },
    Chapter {
        chapter_id: String,
        volume_id: Option<String>,
        /// The Editor Sessions with their base Snapshot on the Chapter. Only the commit of a creation
        /// names a Manuscript Object, so the read gives none for another command.
        editor_session_ids: Vec<String>,
        /// The Current Chapter at the creation. The first Chapter of a Project has none.
        prior_current_chapter_id: Option<String>,
    },
    ChapterDelete {
        chapter_id: String,
        prior_current_chapter_id: Option<String>,
        /// The Current Chapter after the removal.
        resulting_current_chapter_id: Option<String>,
    },
    ChapterUpdate {
        chapter_id: String,
        prior: PriorSibling,
    },
}

/// The title and the place of a Volume or a Chapter before its update, and its live siblings now.
pub(crate) struct PriorSibling {
    pub(super) title: String,
    /// The stored text. The write parses it, because a stale Undo reads it and does not use it.
    order: String,
    siblings: SiblingOrder,
}

impl PriorSibling {
    /// The order that moves `object_id` to its prior place. `None` when it is there.
    pub(super) fn moved_back(
        &self,
        object_id: &str,
    ) -> Result<Option<SiblingOrder>, ProjectCommandError> {
        let prior_order: u64 = self.order.parse().map_err(unavailable)?;
        let ids = &self.siblings.ids;
        let Some(index) = ids.iter().position(|id| id == object_id) else {
            return Err(unavailable("the updated Volume or Chapter is not live"));
        };
        let current_order = index as u64 + 1;
        if current_order == prior_order {
            return Ok(None);
        }
        if !(1..=ids.len() as u64).contains(&prior_order) {
            return Err(unavailable("the prior place is outside the live siblings"));
        }
        Ok(Some(
            self.siblings.clone().moved(current_order, prior_order),
        ))
    }
}

pub(super) async fn load_structure_frontier(
    client: &Client,
    command: &UndoRequest,
    forward: StructureCommand,
    sequence: u64,
) -> Result<Option<ObservedStructureFrontier>, ProjectCommandError> {
    let commit = async {
        client
            .query_opt(
                "SELECT commit.manuscript_object_id::text, commit.resulting_revision_id::text,
                    commit.prior_revision_id::text, head.current_revision_id::text,
                    commit.prior_manuscript_tree_revision::text,
                    commit.resulting_manuscript_tree_revision::text,
                    commit.affected_volume_id::text, commit.affected_chapter_id::text,
                    payload.payload->>'prior_title', payload.payload->>'prior_order',
                    payload.payload->>'prior_current_chapter_id',
                    payload.payload->>'current_chapter_id',
                    chapter.parent_volume_id::text,
                    ARRAY(SELECT base.editor_session_id::text
                            FROM storyos.editor_session_base_snapshots AS base
                           WHERE (base.owner_user_id, base.project_id, base.chapter_object_id) =
                                 (commit.owner_user_id, commit.project_id,
                                  commit.manuscript_object_id)
                           ORDER BY base.editor_session_id)
               FROM storyos.author_action_entries AS action
               JOIN storyos.authoritative_commits AS commit
                 ON (commit.owner_user_id, commit.project_id, commit.receipt_id,
                     commit.receipt_result_kind, commit.authoritative_commit_id) =
                    (action.owner_user_id, action.project_id, action.receipt_id,
                     action.receipt_result_kind, action.authoritative_commit_id)
          LEFT JOIN storyos.authoritative_heads AS head
                 ON (head.owner_user_id, head.project_id, head.manuscript_object_id) =
                    (commit.owner_user_id, commit.project_id, commit.manuscript_object_id)
          LEFT JOIN storyos.project_activity_event_payloads AS payload
                 ON (payload.owner_user_id, payload.project_id, payload.receipt_id) =
                    (action.owner_user_id, action.project_id, action.receipt_id)
          LEFT JOIN storyos.manuscript_objects AS chapter
                 ON (chapter.owner_user_id, chapter.project_id, chapter.manuscript_object_id) =
                    (commit.owner_user_id, commit.project_id, commit.affected_chapter_id)
              WHERE action.owner_user_id = $1::text::uuid
                AND action.project_id = $2::text::uuid
                AND action.author_action_sequence = $3::text::numeric",
                &[
                    &command.project_scope.owner_user_id.as_ref(),
                    &command.project_scope.project_id.as_ref(),
                    &sequence.to_string(),
                ],
            )
            .await
    };
    let (row, siblings) = tokio::join!(
        biased;
        commit,
        async {
            match forward {
                StructureCommand::UpdateVolume | StructureCommand::UpdateChapter => {
                    live_siblings(client, command, sequence).await.map(Some)
                }
                StructureCommand::CreateVolume
                | StructureCommand::DeleteVolume
                | StructureCommand::CreateChapter
                | StructureCommand::DeleteChapter => Ok(None),
            }
        },
    );
    let (row, siblings) = (row.map_err(unavailable)?, siblings?);
    let Some(row) = row else {
        return Ok(None);
    };
    let (object_id, resulting_revision_id, prior_revision_id, head_revision_id) = (
        row.get::<_, Option<String>>(/*idx*/ 0),
        row.get::<_, Option<String>>(/*idx*/ 1),
        row.get::<_, Option<String>>(/*idx*/ 2),
        row.get::<_, Option<String>>(/*idx*/ 3),
    );
    let (Some(prior_tree), Some(resulting_tree)) = (
        row.get::<_, Option<String>>(/*idx*/ 4),
        row.get::<_, Option<String>>(/*idx*/ 5),
    ) else {
        return Ok(None);
    };
    let tree_only =
        object_id.is_none() && resulting_revision_id.is_none() && prior_revision_id.is_none();
    let prior = row
        .get::<_, Option<String>>(/*idx*/ 8)
        .zip(row.get(/*idx*/ 9))
        .zip(siblings)
        .map(|((title, order), siblings)| PriorSibling {
            title,
            order,
            siblings,
        });
    let identity = match (
        forward,
        row.get::<_, Option<String>>(/*idx*/ 6),
        row.get::<_, Option<String>>(/*idx*/ 7),
    ) {
        (StructureCommand::CreateVolume, Some(volume_id), None) if tree_only => {
            ObservedStructureIdentity::Volume { volume_id }
        }
        (StructureCommand::DeleteVolume, Some(volume_id), None) if tree_only => {
            ObservedStructureIdentity::VolumeDelete { volume_id }
        }
        (StructureCommand::UpdateVolume, Some(volume_id), None) if tree_only => {
            let Some(prior) = prior else {
                return Ok(None);
            };
            ObservedStructureIdentity::VolumeUpdate { volume_id, prior }
        }
        (StructureCommand::UpdateChapter, None, Some(chapter_id)) if tree_only => {
            let Some(prior) = prior else {
                return Ok(None);
            };
            ObservedStructureIdentity::ChapterUpdate { chapter_id, prior }
        }
        (StructureCommand::DeleteChapter, None, Some(chapter_id)) if tree_only => {
            ObservedStructureIdentity::ChapterDelete {
                chapter_id,
                prior_current_chapter_id: row.get(/*idx*/ 10),
                resulting_current_chapter_id: row.get(/*idx*/ 11),
            }
        }
        (StructureCommand::CreateChapter, None, Some(chapter_id))
            if object_id.as_deref() == Some(chapter_id.as_str())
                && resulting_revision_id.is_some()
                && prior_revision_id.is_none()
                && head_revision_id.is_some() =>
        {
            // A creation keeps the Current Chapter, or makes the first Chapter current.
            let prior_current_chapter_id = row
                .get::<_, Option<String>>(/*idx*/ 11)
                .filter(|current| *current != chapter_id);
            ObservedStructureIdentity::Chapter {
                chapter_id,
                volume_id: row.get(/*idx*/ 12),
                editor_session_ids: row.get(/*idx*/ 13),
                prior_current_chapter_id,
            }
        }
        _ => return Ok(None),
    };
    Ok(Some(ObservedStructureFrontier {
        sequence,
        prior_manuscript_tree_revision: prior_tree.parse().map_err(unavailable)?,
        resulting_manuscript_tree_revision: resulting_tree.parse().map_err(unavailable)?,
        identity,
    }))
}

/// The live siblings of the updated Volume or Chapter in their order, under their lock. A Volume has
/// no parent, so its siblings are the Volumes of the Project.
async fn live_siblings(
    client: &Client,
    command: &UndoRequest,
    sequence: u64,
) -> Result<SiblingOrder, ProjectCommandError> {
    let scope = &command.project_scope;
    let siblings = client
        .query(
            "SELECT sibling.manuscript_object_id::text, sibling.tree_order
               FROM storyos.author_action_entries AS action
               JOIN storyos.authoritative_commits AS commit
                 ON (commit.owner_user_id, commit.project_id, commit.authoritative_commit_id) =
                    (action.owner_user_id, action.project_id, action.authoritative_commit_id)
               JOIN storyos.manuscript_objects AS updated
                 ON (updated.owner_user_id, updated.project_id, updated.manuscript_object_id) =
                    (commit.owner_user_id, commit.project_id,
                     COALESCE(commit.affected_volume_id, commit.affected_chapter_id))
               JOIN storyos.manuscript_objects AS sibling
                 ON (sibling.owner_user_id, sibling.project_id, sibling.object_kind) =
                    (updated.owner_user_id, updated.project_id, updated.object_kind)
                AND sibling.parent_volume_id IS NOT DISTINCT FROM updated.parent_volume_id
              WHERE action.owner_user_id = $1::text::uuid AND action.project_id = $2::text::uuid
                AND action.author_action_sequence = $3::text::numeric
                AND NOT EXISTS (
                  SELECT 1 FROM storyos.volume_removal_decisions AS removal
                   WHERE (removal.owner_user_id, removal.project_id, removal.volume_id) =
                         (sibling.owner_user_id, sibling.project_id, sibling.manuscript_object_id)
                )
                AND NOT EXISTS (
                  SELECT 1 FROM storyos.chapter_removal_decisions AS removal
                   WHERE (removal.owner_user_id, removal.project_id, removal.chapter_id) =
                         (sibling.owner_user_id, sibling.project_id, sibling.manuscript_object_id)
                )
              ORDER BY sibling.tree_order
              FOR UPDATE OF sibling",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &sequence.to_string(),
            ],
        )
        .await
        .map_err(unavailable)?;
    let (ids, keys) = siblings
        .iter()
        .map(|row| (row.get::<_, String>(0), row.get::<_, i64>(1)))
        .unzip();
    Ok(SiblingOrder { ids, keys })
}
