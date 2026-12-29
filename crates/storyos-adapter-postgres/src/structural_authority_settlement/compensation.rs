//! The structure Compensation of Author Undo (ADR 0030, ADR 0076).

use crate::statement_cache::Client;
use storyos_application::{ProjectCommandError, UndoRecords};
use storyos_core::AuthorUndoFrontierKind;
use uuid::Uuid;

mod frontier;
use frontier::{MovedBack, load_structure_frontier};
pub(crate) use frontier::{ObservedStructureFrontier, ObservedStructureIdentity};

use super::{
    StructureAffectedIdentity, StructureCommitBinding, StructureTransitionSequences, TreeObject,
    persist_structure_commit, rebind_sessions, rename_object,
};
use crate::command_replay::ReplayFault;
use crate::command_sequence::{
    ActionDisposition, CommitCounters, insert_author_action, one_row, unavailable,
};
use crate::sibling_storage_order::{move_to_volume, write_sibling_order};
use crate::undo_compensation::{
    CompensationAdapter, CompensationReplay, StructureCommand, UndoRequest,
};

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
        let scope = &command.project_scope;
        let disposition = ActionDisposition::Compensation { source_sequence };
        // The rows of the tree go before the commit, because its mark of the passage index reads them.
        let (tree, sibling, removal, commit, action, snapshot, sessions) = tokio::join!(
            biased;
            restore_prior_tree(client, command, frontier),
            restore_updated_sibling(client, command, frontier),
            persist_structure_removal(client, command, frontier),
            persist_structure_commit(
                client,
                scope,
                &sequences,
                &command.ids.author_command_admission_id,
                &command.ids.receipt_id,
                compensation_commit_binding(frontier),
            ),
            insert_author_action(
                client,
                scope,
                sequences.author_action_sequence,
                &disposition,
                Some(&sequences.authoritative_commit_id),
                &command.ids.receipt_id,
            ),
            crate::snapshot::persist_canonical_snapshot(
                client,
                scope,
                &sequences.snapshot_id,
                sequences.project_activity_position,
            ),
            async {
                match &frontier.identity {
                    ObservedStructureIdentity::Chapter {
                        prior_current_chapter_id: Some(opens),
                        editor_session_ids,
                        ..
                    } => {
                        let position = sequences.project_activity_position;
                        rebind_sessions(client, scope, editor_session_ids, opens, position).await
                    }
                    _ => Ok(()),
                }
            },
        );
        tree?;
        sibling?;
        removal?;
        commit?;
        action?;
        snapshot.map_err(unavailable)?;
        sessions?;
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
            ..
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
        .await;
    one_row(updated, "tree revision changed under FOR UPDATE")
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
        ObservedStructureIdentity::Chapter {
            chapter_id,
            volume_id,
            ..
        } => {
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
    client: &Client,
    command: &UndoRequest,
    frontier: &ObservedStructureFrontier,
) -> Result<(), ProjectCommandError> {
    let (kind, object_id, prior) = match &frontier.identity {
        ObservedStructureIdentity::VolumeUpdate { volume_id, prior } => {
            (TreeObject::Volume, volume_id, prior)
        }
        ObservedStructureIdentity::ChapterUpdate { chapter_id, prior } => {
            (TreeObject::Chapter, chapter_id, prior)
        }
        ObservedStructureIdentity::Volume { .. }
        | ObservedStructureIdentity::VolumeDelete { .. }
        | ObservedStructureIdentity::Chapter { .. }
        | ObservedStructureIdentity::ChapterDelete { .. } => return Ok(()),
    };
    let scope = &command.project_scope;
    let (renamed, ordered) = tokio::join!(
        biased;
        rename_object(client, scope, kind, object_id, &prior.title),
        async {
            match prior.moved_back(object_id)? {
                MovedBack::Keep => Ok(()),
                MovedBack::Reorder(order) => write_sibling_order(client, scope, &order).await,
                MovedBack::ToVolume(volume_id, incoming) => {
                    move_to_volume(client, scope, object_id, &volume_id, &incoming).await
                }
            }
        },
    );
    renamed.and(ordered)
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
