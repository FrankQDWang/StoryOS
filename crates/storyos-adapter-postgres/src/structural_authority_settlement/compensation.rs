//! The structure Compensation of Author Undo (ADR 0029, ADR 0030, ADR 0076).

use crate::statement_cache::Client;
use storyos_application::{ProjectCommandError, UndoRecords};
use storyos_core::AuthorUndoFrontierKind;
use uuid::Uuid;

mod frontier;
use frontier::load_structure_frontier;
pub(crate) use frontier::{ObservedStructureFrontier, ObservedStructureIdentity};

use super::{
    StructureAffectedIdentity, StructureCommitBinding, StructureTransitionSequences, TreeObject,
    persist_structure_commit, rebind_sessions, rename_object, sessions_on_chapter,
};
use crate::command_replay::ReplayFault;
use crate::command_sequence::{
    ActionDisposition, CommitCounters, insert_author_action, one_row, unavailable,
};
use crate::sibling_storage_order::{SiblingOrder, write_sibling_order};
use crate::undo_compensation::{
    CompensationAdapter, CompensationReplay, StructureCommand, UndoRequest,
};
use crate::undo_latest_author_action::undo_database_error;

/// Restores the prior manuscript tree and identities of one Volume or Chapter change.
pub(crate) struct StructureCompensation;

impl CompensationAdapter for StructureCompensation {
    type Forward = StructureCommand;
    type Evidence = ObservedStructureFrontier;
    type Sequences = StructureTransitionSequences;

    async fn load(
        client: &Client,
        command: &UndoRequest,
        forward: StructureCommand,
        sequence: u64,
    ) -> Result<Option<ObservedStructureFrontier>, ProjectCommandError> {
        load_structure_frontier(client, command, forward, sequence).await
    }

    fn frontier_kind(_evidence: &ObservedStructureFrontier) -> AuthorUndoFrontierKind {
        AuthorUndoFrontierKind::ReversibleStructureTransition
    }

    fn allocate(counters: &mut CommitCounters) -> StructureTransitionSequences {
        StructureTransitionSequences::new(counters)
    }

    fn commit_ids(sequences: &StructureTransitionSequences) -> Vec<String> {
        vec![sequences.authoritative_commit_id.clone()]
    }

    async fn compensate(
        client: &Client,
        command: &UndoRequest,
        frontier: &ObservedStructureFrontier,
        sequences: StructureTransitionSequences,
        source_sequence: u64,
    ) -> Result<UndoRecords, ProjectCommandError> {
        restore_prior_tree(client, command, frontier).await?;
        restore_updated_sibling(client, command, frontier).await?;
        persist_structure_removal(client, command, frontier).await?;
        persist_structure_commit(
            client,
            &command.project_scope,
            &sequences,
            &command.ids.author_command_admission_id,
            &command.ids.receipt_id,
            compensation_commit_binding(frontier),
        )
        .await?;
        insert_author_action(
            client,
            &command.project_scope,
            sequences.author_action_sequence,
            &ActionDisposition::Compensation { source_sequence },
            Some(&sequences.authoritative_commit_id),
            &command.ids.receipt_id,
        )
        .await?;
        crate::snapshot::persist_canonical_snapshot(
            client,
            &command.project_scope,
            &sequences.snapshot_id,
            sequences.project_activity_position,
        )
        .await
        .map_err(unavailable)?;
        if let ObservedStructureIdentity::Chapter {
            chapter_id,
            prior_current_chapter_id: Some(opens),
        } = &frontier.identity
        {
            let scope = &command.project_scope;
            let sessions = sessions_on_chapter(client, scope, chapter_id).await?;
            rebind_sessions(
                client,
                scope,
                &sessions,
                opens,
                sequences.project_activity_position,
            )
            .await?;
        }
        Ok(UndoRecords::Structure {
            authoritative_commit_id: sequences.authoritative_commit_id,
            snapshot_id: sequences.snapshot_id,
            project_activity_position: sequences.project_activity_position,
        })
    }

    fn decode(replay: &CompensationReplay) -> Result<UndoRecords, ReplayFault> {
        let (Some(authoritative_commit_id), Some((snapshot_id, project_activity_position))) = (
            replay.authoritative_commit_id.clone(),
            replay.snapshot.clone(),
        ) else {
            return Err(ReplayFault::Unavailable(
                "a structure Compensation has no Commit or Snapshot".into(),
            ));
        };
        Ok(UndoRecords::Structure {
            authoritative_commit_id,
            snapshot_id,
            project_activity_position,
        })
    }
}

async fn restore_prior_tree(
    client: &crate::statement_cache::Client,
    command: &UndoRequest,
    frontier: &ObservedStructureFrontier,
) -> Result<(), ProjectCommandError> {
    // The Current Chapter that the Undo leaves, and the one that it opens. The author can be in
    // another Chapter since the command, and the Undo keeps that one.
    let current = match &frontier.identity {
        ObservedStructureIdentity::Volume { .. }
        | ObservedStructureIdentity::VolumeDelete { .. }
        | ObservedStructureIdentity::VolumeUpdate { .. }
        | ObservedStructureIdentity::ChapterUpdate { .. } => None,
        // A deletion that an earlier package settled can have no prior Current Chapter. A Project
        // with no Current Chapter then opens the restored one.
        ObservedStructureIdentity::ChapterDelete {
            chapter_id,
            prior_current_chapter_id,
            resulting_current_chapter_id,
        } => Some(
            prior_current_chapter_id
                .as_deref()
                .map_or((None, Some(chapter_id.as_str())), |prior| {
                    (resulting_current_chapter_id.as_deref(), Some(prior))
                }),
        ),
        ObservedStructureIdentity::Chapter {
            chapter_id,
            prior_current_chapter_id,
        } => Some((
            Some(chapter_id.as_str()),
            prior_current_chapter_id.as_deref(),
        )),
    };
    let (leaves, opens) = current.unwrap_or_default();
    let updated = client
        .execute(
            "UPDATE storyos.projects
                SET tree_revision = $3::text::bigint,
                    current_chapter_id = CASE
                      WHEN $5::text::boolean
                           AND current_chapter_id IS NOT DISTINCT FROM $6::text::uuid
                      THEN $7::text::uuid
                      ELSE current_chapter_id
                    END
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND tree_revision = $4::text::bigint",
            &[
                &command.project_scope.owner_user_id.as_ref(),
                &command.project_scope.project_id.as_ref(),
                &frontier.prior_manuscript_tree_revision.to_string(),
                &frontier.resulting_manuscript_tree_revision.to_string(),
                &current.is_some().to_string(),
                &leaves,
                &opens,
            ],
        )
        .await
        .map_err(undo_database_error)?;
    if updated != 1 {
        return Err(ProjectCommandError::Unavailable(Box::new(
            std::io::Error::other("tree revision changed under FOR UPDATE"),
        )));
    }
    Ok(())
}

async fn persist_structure_removal(
    client: &crate::statement_cache::Client,
    command: &UndoRequest,
    frontier: &ObservedStructureFrontier,
) -> Result<(), ProjectCommandError> {
    let decision_id = Uuid::now_v7().to_string();
    let changed = match &frontier.identity {
        // Update Volume or Update Chapter Compensation restores title and Canonical Sibling Order.
        // It must not write a removal decision.
        ObservedStructureIdentity::VolumeUpdate { .. }
        | ObservedStructureIdentity::ChapterUpdate { .. } => return Ok(()),
        ObservedStructureIdentity::ChapterDelete { chapter_id, .. } => {
            client
                .execute(
                    "DELETE FROM storyos.chapter_removal_decisions
                      WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                        AND chapter_id = $3::text::uuid",
                    &[
                        &command.project_scope.owner_user_id.as_ref(),
                        &command.project_scope.project_id.as_ref(),
                        &chapter_id,
                    ],
                )
                .await
        }
        ObservedStructureIdentity::VolumeDelete { volume_id } => {
            client
                .execute(
                    "DELETE FROM storyos.volume_removal_decisions
                      WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                        AND volume_id = $3::text::uuid",
                    &[
                        &command.project_scope.owner_user_id.as_ref(),
                        &command.project_scope.project_id.as_ref(),
                        &volume_id,
                    ],
                )
                .await
        }
        ObservedStructureIdentity::Volume { volume_id } => {
            client
                .execute(
                    "INSERT INTO storyos.volume_removal_decisions
                       (owner_user_id, project_id, volume_removal_decision_id, receipt_id,
                        volume_id, tree_revision)
                     VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid,
                             $5::text::uuid, $6::text::bigint)",
                    &[
                        &command.project_scope.owner_user_id.as_ref(),
                        &command.project_scope.project_id.as_ref(),
                        &decision_id,
                        &command.ids.receipt_id,
                        &volume_id,
                        &frontier.prior_manuscript_tree_revision.to_string(),
                    ],
                )
                .await
        }
        ObservedStructureIdentity::Chapter { chapter_id, .. } => {
            let volume_id = client
                .query_one(
                    "SELECT parent_volume_id::text
                       FROM storyos.manuscript_objects
                      WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                        AND manuscript_object_id = $3::text::uuid AND object_kind = 'chapter'",
                    &[
                        &command.project_scope.owner_user_id.as_ref(),
                        &command.project_scope.project_id.as_ref(),
                        &chapter_id,
                    ],
                )
                .await
                .map_err(undo_database_error)?
                .get::<_, String>(0);
            client
                .execute(
                    "INSERT INTO storyos.chapter_removal_decisions
                       (owner_user_id, project_id, chapter_removal_decision_id, receipt_id,
                        chapter_id, volume_id, tree_revision)
                     VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid,
                             $5::text::uuid, $6::text::uuid, $7::text::bigint)",
                    &[
                        &command.project_scope.owner_user_id.as_ref(),
                        &command.project_scope.project_id.as_ref(),
                        &decision_id,
                        &command.ids.receipt_id,
                        &chapter_id,
                        &volume_id,
                        &frontier.prior_manuscript_tree_revision.to_string(),
                    ],
                )
                .await
        }
    };
    one_row(
        changed,
        "the removal decision of the tree row did not change",
    )
}

/// Restores the prior title and the prior place of an updated Volume or Chapter.
async fn restore_updated_sibling(
    client: &crate::statement_cache::Client,
    command: &UndoRequest,
    frontier: &ObservedStructureFrontier,
) -> Result<(), ProjectCommandError> {
    let (kind, object_id, prior_title, prior_order) = match &frontier.identity {
        ObservedStructureIdentity::VolumeUpdate {
            volume_id,
            prior_title,
            prior_order,
        } => (TreeObject::Volume, volume_id, prior_title, *prior_order),
        ObservedStructureIdentity::ChapterUpdate {
            chapter_id,
            prior_title,
            prior_order,
        } => (TreeObject::Chapter, chapter_id, prior_title, *prior_order),
        ObservedStructureIdentity::Volume { .. }
        | ObservedStructureIdentity::VolumeDelete { .. }
        | ObservedStructureIdentity::Chapter { .. }
        | ObservedStructureIdentity::ChapterDelete { .. } => return Ok(()),
    };
    let scope = &command.project_scope;
    // A Volume has no parent, so its siblings are the Volumes of the Project.
    let siblings = client
        .query(
            "SELECT sibling.manuscript_object_id::text, sibling.tree_order
               FROM storyos.manuscript_objects AS updated
               JOIN storyos.manuscript_objects AS sibling
                 ON (sibling.owner_user_id, sibling.project_id, sibling.object_kind) =
                    (updated.owner_user_id, updated.project_id, updated.object_kind)
                AND sibling.parent_volume_id IS NOT DISTINCT FROM updated.parent_volume_id
              WHERE updated.owner_user_id = $1::text::uuid AND updated.project_id = $2::text::uuid
                AND updated.manuscript_object_id = $3::text::uuid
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
                object_id,
            ],
        )
        .await
        .map_err(undo_database_error)?;
    let (ids, keys): (Vec<String>, Vec<i64>) = siblings
        .iter()
        .map(|row| (row.get::<_, String>(0), row.get::<_, i64>(1)))
        .unzip();
    let Some(index) = ids.iter().position(|id| id == object_id) else {
        return Err(unavailable("the updated Volume or Chapter is not live"));
    };
    rename_object(client, scope, kind, object_id, prior_title).await?;
    let current_order = index as u64 + 1;
    if current_order == prior_order {
        return Ok(());
    }
    if !(1..=ids.len() as u64).contains(&prior_order) {
        return Err(unavailable("the prior place is outside the live siblings"));
    }
    let order = SiblingOrder { ids, keys }.moved(current_order, prior_order);
    write_sibling_order(client, scope, &order).await
}

fn compensation_commit_binding(frontier: &ObservedStructureFrontier) -> StructureCommitBinding<'_> {
    StructureCommitBinding {
        prior_manuscript_tree_revision: frontier.resulting_manuscript_tree_revision,
        resulting_manuscript_tree_revision: frontier.prior_manuscript_tree_revision,
        identity: match &frontier.identity {
            ObservedStructureIdentity::Volume { volume_id }
            | ObservedStructureIdentity::VolumeDelete { volume_id }
            | ObservedStructureIdentity::VolumeUpdate { volume_id, .. } => {
                StructureAffectedIdentity::Volume { volume_id }
            }
            ObservedStructureIdentity::Chapter { chapter_id, .. }
            | ObservedStructureIdentity::ChapterDelete { chapter_id, .. }
            | ObservedStructureIdentity::ChapterUpdate { chapter_id, .. } => {
                StructureAffectedIdentity::Chapter { chapter_id }
            }
        },
    }
}
