//! The structure Forward evidence that Author Undo loads under the Project lock.

use crate::statement_cache::Client;
use storyos_application::ProjectCommandError;

use crate::command_sequence::unavailable;
use crate::sibling_storage_order::{PlaceWrite, SiblingOrder, StoredChapter, VolumeChapters};
use crate::undo_compensation::{StructureCommand, UndoRequest};

pub(crate) struct ObservedStructureFrontier {
    pub sequence: u64,
    pub prior_manuscript_tree_revision: u64,
    pub resulting_manuscript_tree_revision: u64,
    pub identity: ObservedStructureIdentity,
}

pub(crate) enum ObservedStructureIdentity {
    /// A creation or a restore. The Undo of each one removes the Volume.
    Volume {
        volume_id: String,
        removal_receipt_id: Option<String>,
    },
    VolumeDelete {
        volume_id: String,
    },
    VolumeUpdate {
        volume_id: String,
        prior: PriorSibling,
    },
    /// A creation or a restore. The Undo of each one removes the Chapter.
    Chapter {
        chapter_id: String,
        volume_id: Option<String>,
        /// The Editor Sessions with their base Snapshot on the Chapter.
        editor_session_ids: Vec<String>,
        /// The Current Chapter at the command. A Project with no Chapter has none.
        prior_current_chapter_id: Option<String>,
        removal_receipt_id: Option<String>,
        /// The Receipt of the removal of the Volume that the restore took away with that of the Chapter.
        volume_removal_receipt_id: Option<String>,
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

/// The title and the place of a Volume or a Chapter before its update.
pub(crate) struct PriorSibling {
    pub(super) title: String,
    place: PriorPlace,
}

enum PriorPlace {
    /// Between the live siblings that it has now.
    Present {
        /// The stored text. The write parses it, because a stale Undo reads it and does not use it.
        order: String,
        siblings: SiblingOrder,
    },
    /// In the Volume that a move took the Chapter from, directly before `next_chapter_id` or at the end.
    Other {
        volume_id: String,
        next_chapter_id: Option<String>,
        chapters: VolumeChapters,
    },
}

impl PriorSibling {
    pub(super) fn moved_back(&self, object_id: &str) -> Result<PlaceWrite, ProjectCommandError> {
        let (order, siblings) = match &self.place {
            PriorPlace::Present { order, siblings } => (order, siblings),
            PriorPlace::Other {
                volume_id,
                next_chapter_id,
                chapters,
            } => {
                let incoming = chapters.incoming(object_id, next_chapter_id.as_deref())?;
                return Ok(PlaceWrite::ToVolume(volume_id.clone(), incoming));
            }
        };
        let prior_order: u64 = order.parse().map_err(unavailable)?;
        let ids = &siblings.ids;
        let Some(index) = ids.iter().position(|id| id == object_id) else {
            return Err(unavailable("the updated Volume or Chapter is not live"));
        };
        let current_order = index as u64 + 1;
        if current_order == prior_order {
            return Ok(PlaceWrite::Keep);
        }
        if !(1..=ids.len() as u64).contains(&prior_order) {
            return Err(unavailable("the prior place is outside the live siblings"));
        }
        Ok(PlaceWrite::Reorder(
            siblings.clone().moved(current_order, prior_order),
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
                                  commit.affected_chapter_id)
                           ORDER BY base.editor_session_id),
                    payload.payload->>'prior_volume_id',
                    payload.payload->>'prior_next_chapter_id',
                    payload.payload->>'chapter_removal_receipt_id',
                    payload.payload->>'volume_removal_receipt_id'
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
    let (row, siblings, prior_volume) = tokio::join!(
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
                | StructureCommand::DeleteChapter
                | StructureCommand::RestoreManuscriptObject => Ok(None),
            }
        },
        async {
            match forward {
                StructureCommand::UpdateChapter => {
                    prior_volume_chapters(client, command, sequence).await
                }
                StructureCommand::UpdateVolume
                | StructureCommand::CreateVolume
                | StructureCommand::DeleteVolume
                | StructureCommand::CreateChapter
                | StructureCommand::DeleteChapter
                | StructureCommand::RestoreManuscriptObject => Ok(VolumeChapters::default()),
            }
        },
    );
    let (row, siblings, prior_volume) = (row.map_err(unavailable)?, siblings?, prior_volume?);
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
            place: match row.get(/*idx*/ 14) {
                // Also each payload from before a Chapter could move to another Volume.
                None => PriorPlace::Present { order, siblings },
                Some(volume_id) => PriorPlace::Other {
                    volume_id,
                    next_chapter_id: row.get(/*idx*/ 15),
                    chapters: prior_volume,
                },
            },
        });
    let identity = match (
        forward,
        row.get::<_, Option<String>>(/*idx*/ 6),
        row.get::<_, Option<String>>(/*idx*/ 7),
    ) {
        (
            StructureCommand::CreateVolume | StructureCommand::RestoreManuscriptObject,
            Some(volume_id),
            None,
        ) if tree_only => ObservedStructureIdentity::Volume {
            volume_id,
            removal_receipt_id: row.get(/*idx*/ 17),
        },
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
        (forward, None, Some(chapter_id))
            if match forward {
                StructureCommand::CreateChapter => {
                    object_id.as_deref() == Some(chapter_id.as_str())
                        && resulting_revision_id.is_some()
                        && prior_revision_id.is_none()
                        && head_revision_id.is_some()
                }
                StructureCommand::RestoreManuscriptObject => tree_only,
                _ => false,
            } =>
        {
            // The command keeps the Current Chapter, or makes the Chapter of a Project with none current.
            let prior_current_chapter_id = row
                .get::<_, Option<String>>(/*idx*/ 11)
                .filter(|current| *current != chapter_id);
            ObservedStructureIdentity::Chapter {
                chapter_id,
                volume_id: row.get(/*idx*/ 12),
                editor_session_ids: row.get(/*idx*/ 13),
                prior_current_chapter_id,
                removal_receipt_id: row.get(/*idx*/ 16),
                volume_removal_receipt_id: row.get(/*idx*/ 17),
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

/// Each Chapter of the Volume that the move of a Chapter took it from, under their lock. It is empty for
/// an update that kept the Volume.
async fn prior_volume_chapters(
    client: &Client,
    command: &UndoRequest,
    sequence: u64,
) -> Result<VolumeChapters, ProjectCommandError> {
    let scope = &command.project_scope;
    let chapters = client
        .query(
            "SELECT chapter.manuscript_object_id::text, chapter.tree_order,
                    EXISTS (
                      SELECT 1 FROM storyos.chapter_removal_decisions AS removal
                       WHERE (removal.owner_user_id, removal.project_id, removal.chapter_id) =
                             (chapter.owner_user_id, chapter.project_id,
                              chapter.manuscript_object_id)
                    )
               FROM storyos.author_action_entries AS action
               JOIN storyos.project_activity_event_payloads AS payload
                 ON (payload.owner_user_id, payload.project_id, payload.receipt_id) =
                    (action.owner_user_id, action.project_id, action.receipt_id)
               JOIN storyos.manuscript_objects AS chapter
                 ON (chapter.owner_user_id, chapter.project_id, chapter.object_kind) =
                    (action.owner_user_id, action.project_id, 'chapter')
                AND chapter.parent_volume_id::text = payload.payload->>'prior_volume_id'
              WHERE action.owner_user_id = $1::text::uuid AND action.project_id = $2::text::uuid
                AND action.author_action_sequence = $3::text::numeric
              ORDER BY chapter.tree_order
              FOR UPDATE OF chapter",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &sequence.to_string(),
            ],
        )
        .await
        .map_err(unavailable)?;
    Ok(VolumeChapters::new(chapters.iter().map(|row| {
        StoredChapter {
            id: row.get(0),
            key: row.get(1),
            removed: row.get(2),
        }
    })))
}
