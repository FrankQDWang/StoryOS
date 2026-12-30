use crate::statement_cache::Client;
use storyos_application::{
    ManuscriptObjectRestored, ProjectCommandEnvelope, ProjectCommandError,
    RestoreManuscriptObjectInput, RestoreManuscriptObjectSettlement,
};
use storyos_contracts::CommandKind;
use storyos_core::{
    RestoreCurrent, RestoreManuscriptObject as CoreRestore, RestoreManuscriptObjectApplied,
    RestoreTarget, restore_manuscript_object as classify_restore,
};

use crate::PostgresProjectReader;
use crate::command_replay::{CommandReplay, ReplayFault};
use crate::command_sequence::{
    AppliedVariant, Classification, CommandResponse, CommandSpec, CommandWrite,
    CurrentChapterChange, LockedProject, ProjectCommand, ReplayEffect, SessionBase, Structural,
    StructureIdentity, StructureWrite, settle_project_command, unavailable,
};
use crate::structural_authority_settlement::{
    StructureTransitionSequences, TreeObject, take_removal_away,
};
use crate::undo_compensation::{ForwardCommand, StructureCommand};

impl PostgresProjectReader {
    /// Settles one author-initiated restore of a removed Chapter or Volume as a Manuscript Structure
    /// Transition.
    pub async fn restore_manuscript_object(
        &self,
        envelope: &ProjectCommandEnvelope,
        input: &RestoreManuscriptObjectInput,
    ) -> Result<RestoreManuscriptObjectSettlement, ProjectCommandError> {
        settle_project_command(self, envelope, input).await
    }
}

/// The restored item with the Receipts of the removals that the restore takes away.
#[derive(Default)]
pub(crate) struct RemovedObject {
    is_chapter: bool,
    /// The Volume of the Chapter, or the Volume itself.
    volume_id: String,
    chapter_removal_receipt_id: Option<String>,
    volume_removal_receipt_id: Option<String>,
}

impl ProjectCommand for RestoreManuscriptObjectInput {
    const SPEC: CommandSpec = CommandSpec {
        kind: CommandKind::RestoreManuscriptObject,
        applied: &[AppliedVariant::Forward(ForwardCommand::Structure(
            StructureCommand::RestoreManuscriptObject,
        ))],
        activity_kind: "manuscript_object_restored",
        replay_effect: ReplayEffect::NoQuery,
        response: CommandResponse::Project,
        receipt_payload: "{}",
    };
    type Error = ProjectCommandError;
    type Profile = Structural;
    type Applied = RestoreManuscriptObjectApplied;
    type Plan = RemovedObject;
    type Settlement = RestoreManuscriptObjectSettlement;
    type Reads = Option<RemovedObject>;

    async fn read(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
    ) -> Result<Option<RemovedObject>, ProjectCommandError> {
        let scope = &envelope.project_scope;
        let target = client
            .query_opt(
                "SELECT target.object_kind = 'chapter', volume.manuscript_object_id::text,
                        chapter_removal.receipt_id::text, volume_removal.receipt_id::text
                   FROM storyos.manuscript_objects AS target
                   JOIN storyos.manuscript_objects AS volume
                     ON (volume.owner_user_id, volume.project_id, volume.manuscript_object_id) =
                        (target.owner_user_id, target.project_id,
                         COALESCE(target.parent_volume_id, target.manuscript_object_id))
                    AND volume.object_kind = 'volume'
                   LEFT JOIN storyos.chapter_removal_decisions AS chapter_removal
                     ON (chapter_removal.owner_user_id, chapter_removal.project_id,
                         chapter_removal.chapter_id) =
                        (target.owner_user_id, target.project_id, target.manuscript_object_id)
                   LEFT JOIN storyos.volume_removal_decisions AS volume_removal
                     ON (volume_removal.owner_user_id, volume_removal.project_id,
                         volume_removal.volume_id) =
                        (volume.owner_user_id, volume.project_id, volume.manuscript_object_id)
                  WHERE target.owner_user_id = $1::text::uuid
                    AND target.project_id = $2::text::uuid
                    AND target.manuscript_object_id = $3::text::uuid
                  FOR UPDATE OF target, volume",
                &[
                    &scope.owner_user_id.as_ref(),
                    &scope.project_id.as_ref(),
                    &self.manuscript_object_id,
                ],
            )
            .await
            .map_err(unavailable)?;
        Ok(target.map(|target| RemovedObject {
            is_chapter: target.get(/*idx*/ 0),
            volume_id: target.get(/*idx*/ 1),
            chapter_removal_receipt_id: target.get(/*idx*/ 2),
            volume_removal_receipt_id: target.get(/*idx*/ 3),
        }))
    }

    async fn classify(
        &self,
        _client: &Client,
        _envelope: &ProjectCommandEnvelope,
        project: &LockedProject,
        object: Option<RemovedObject>,
    ) -> Result<Classification<Self>, ProjectCommandError> {
        let target = match &object {
            None => RestoreTarget::Invalid,
            Some(object) if object.is_chapter => match object.chapter_removal_receipt_id {
                Some(_) => RestoreTarget::RemovedChapter,
                None => RestoreTarget::Live,
            },
            Some(object) => match object.volume_removal_receipt_id {
                Some(_) => RestoreTarget::RemovedVolume,
                None => RestoreTarget::Live,
            },
        };
        let classified = classify_restore(&CoreRestore {
            target,
            expected_tree_revision: self.expected_tree_revision,
            current_tree_revision: project.tree_revision,
            has_current_chapter: project.current_chapter_id.is_some(),
        });
        Ok(Classification::project_command(classified.map_applied(
            |applied| (applied, object.unwrap_or_default()),
        )))
    }

    fn apply(
        &self,
        _envelope: &ProjectCommandEnvelope,
        project: &LockedProject,
        _sequences: &StructureTransitionSequences,
        object: RemovedObject,
        applied: RestoreManuscriptObjectApplied,
    ) -> Result<CommandWrite<'_, Self>, ProjectCommandError> {
        let restored_id = self.manuscript_object_id.clone();
        let chapter_id = object.is_chapter.then_some(&self.manuscript_object_id);
        let (current_chapter, resulting_current) = match applied.current {
            RestoreCurrent::SelectRestored => (
                CurrentChapterChange::Select(restored_id.clone()),
                Some(restored_id.clone()),
            ),
            RestoreCurrent::PreserveExisting => (
                CurrentChapterChange::Preserve,
                project.current_chapter_id.clone(),
            ),
        };
        Ok(CommandWrite::with_rows(
            StructureWrite {
                resulting_tree_revision: applied.tree_revision,
                identity: if object.is_chapter {
                    StructureIdentity::Chapter(restored_id)
                } else {
                    StructureIdentity::Volume(restored_id)
                },
                current_chapter,
                session_base: SessionBase::Keep,
                activity: serde_json::json!({
                    "chapter_id": chapter_id,
                    "volume_id": object.volume_id,
                    "current_chapter_id": resulting_current,
                    "chapter_removal_receipt_id": object.chapter_removal_receipt_id,
                    "volume_removal_receipt_id": object.volume_removal_receipt_id,
                }),
                effect: ManuscriptObjectRestored {
                    volume_id: object.volume_id.clone(),
                    tree_revision: applied.tree_revision,
                    current: applied.current,
                },
            },
            move |input: &Self, client, envelope| {
                Box::pin(async move {
                    let scope = &envelope.project_scope;
                    let (chapter, volume) = tokio::join!(
                        biased;
                        async {
                            if object.chapter_removal_receipt_id.is_none() {
                                return Ok(());
                            }
                            let id = &input.manuscript_object_id;
                            take_removal_away(client, scope, TreeObject::Chapter, id).await
                        },
                        async {
                            if object.volume_removal_receipt_id.is_none() {
                                return Ok(());
                            }
                            let id = &object.volume_id;
                            take_removal_away(client, scope, TreeObject::Volume, id).await
                        },
                    );
                    chapter.and(volume)
                })
            },
        ))
    }

    fn decode(&self, replay: &CommandReplay) -> Result<ManuscriptObjectRestored, ReplayFault> {
        let current = replay.activity_nullable_uuid("current_chapter_id")?;
        Ok(ManuscriptObjectRestored {
            volume_id: replay.activity_uuid("volume_id")?,
            tree_revision: replay.activity_u64("tree_revision")?,
            // A removed Chapter is never current, so only its restore can select it.
            current: if current.as_deref() == Some(self.manuscript_object_id.as_str()) {
                RestoreCurrent::SelectRestored
            } else {
                RestoreCurrent::PreserveExisting
            },
        })
    }
}

#[cfg(test)]
#[path = "restore_manuscript_object_tests.rs"]
mod tests;
