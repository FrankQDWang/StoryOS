use crate::statement_cache::Client;
use storyos_application::{
    DeleteVolumeInput, DeleteVolumeSettlement, ProjectCommandEnvelope, ProjectCommandError,
    VolumeDeleted,
};
use storyos_contracts::CommandKind;
use storyos_core::{
    DeleteVolume as CoreDeleteVolume, DeleteVolumeApplied, VolumeChildPolicy, VolumeJoin,
    VolumeRemovalLifecycle, delete_volume as classify_delete_volume,
};
use tokio_postgres::{Row, types::ToSql};
use uuid::Uuid;

use crate::PostgresProjectReader;
use crate::command_replay::{CommandReplay, ReplayFault};
use crate::command_sequence::{
    AppliedVariant, Classification, CommandResponse, CommandSpec, CommandWrite,
    CurrentChapterChange, LockedProject, ProjectCommand, ReplayEffect, SessionBase, Structural,
    StructureIdentity, StructureWrite, one_row, settle_project_command, unavailable,
};
use crate::structural_authority_settlement::StructureTransitionSequences;
use crate::undo_compensation::{ForwardCommand, StructureCommand};

impl PostgresProjectReader {
    /// Settles one author-initiated Volume removal as a Manuscript Structure Transition.
    pub async fn delete_volume(
        &self,
        envelope: &ProjectCommandEnvelope,
        input: &DeleteVolumeInput,
    ) -> Result<DeleteVolumeSettlement, ProjectCommandError> {
        settle_project_command(self, envelope, input).await
    }
}

impl ProjectCommand for DeleteVolumeInput {
    const SPEC: CommandSpec = CommandSpec {
        kind: CommandKind::DeleteVolume,
        applied: &[AppliedVariant::Forward(ForwardCommand::Structure(
            StructureCommand::DeleteVolume,
        ))],
        activity_kind: "volume_deleted",
        replay_effect: ReplayEffect::NoQuery,
        response: CommandResponse::Project,
        contention_refusal: None,
        receipt_payload: "{}",
    };
    type Error = ProjectCommandError;
    type Profile = Structural;
    type Applied = DeleteVolumeApplied;
    type Plan = ();
    type Settlement = DeleteVolumeSettlement;
    type Reads = (Option<Row>, VolumeChildPolicy);
    const IN_ONE_GROUP: bool = true;

    async fn read(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
    ) -> Result<(Option<Row>, VolumeChildPolicy), ProjectCommandError> {
        let scope = &envelope.project_scope;
        let volume: [&(dyn ToSql + Sync); 3] = [
            &scope.owner_user_id.as_ref(),
            &scope.project_id.as_ref(),
            &self.volume_id.as_ref(),
        ];
        let (target, has_chapters) = tokio::join!(
            biased;
            client.query_opt(
                "SELECT removal.volume_id IS NOT NULL
                   FROM storyos.manuscript_objects AS volume
                   LEFT JOIN storyos.volume_removal_decisions AS removal
                     ON (removal.owner_user_id, removal.project_id, removal.volume_id) =
                        (volume.owner_user_id, volume.project_id, volume.manuscript_object_id)
                  WHERE volume.owner_user_id = $1::text::uuid AND volume.project_id = $2::text::uuid
                    AND volume.manuscript_object_id = $3::text::uuid
                    AND volume.object_kind = 'volume'
                  FOR UPDATE OF volume",
                &volume,
            ),
            client.query_one(
                "SELECT EXISTS (
                   SELECT 1 FROM storyos.manuscript_objects AS chapter
                    WHERE chapter.owner_user_id = $1::text::uuid
                      AND chapter.project_id = $2::text::uuid
                      AND chapter.parent_volume_id = $3::text::uuid
                      AND chapter.object_kind = 'chapter'
                      AND NOT EXISTS (
                        SELECT 1 FROM storyos.chapter_removal_decisions AS removal
                         WHERE removal.owner_user_id = chapter.owner_user_id
                           AND removal.project_id = chapter.project_id
                           AND removal.chapter_id = chapter.manuscript_object_id
                      )
                 )",
                &volume,
            ),
        );
        let target = target.map_err(unavailable)?;
        let child_chapters = if has_chapters.map_err(unavailable)?.get(/*idx*/ 0) {
            VolumeChildPolicy::Nonempty
        } else {
            VolumeChildPolicy::Empty
        };
        Ok((target, child_chapters))
    }

    async fn classify(
        &self,
        _client: &Client,
        _envelope: &ProjectCommandEnvelope,
        project: &LockedProject,
        (target, child_chapters): (Option<Row>, VolumeChildPolicy),
    ) -> Result<Classification<Self>, ProjectCommandError> {
        let (volume_join, volume_lifecycle) = match target {
            Some(target) if target.get::<_, bool>(0) => {
                (VolumeJoin::ExactScope, VolumeRemovalLifecycle::Removed)
            }
            Some(_) => (VolumeJoin::ExactScope, VolumeRemovalLifecycle::Active),
            None => (VolumeJoin::Invalid, VolumeRemovalLifecycle::Active),
        };
        let classified = classify_delete_volume(&CoreDeleteVolume {
            volume_join,
            volume_lifecycle,
            child_chapters,
            expected_tree_revision: self.expected_tree_revision,
            current_tree_revision: project.tree_revision,
        });
        Ok(Classification::project_command(
            classified.map_applied(|applied| (applied, ())),
        ))
    }

    async fn apply(
        &self,
        _client: &Client,
        _envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        _sequences: &StructureTransitionSequences,
        _plan: (),
        applied: DeleteVolumeApplied,
    ) -> Result<CommandWrite<'_, Self>, ProjectCommandError> {
        let tree_revision = applied.tree_revision.to_string();
        Ok(CommandWrite::with_rows(
            StructureWrite {
                resulting_tree_revision: applied.tree_revision,
                identity: StructureIdentity::Volume(self.volume_id.as_ref().to_owned()),
                current_chapter: CurrentChapterChange::Preserve,
                session_base: SessionBase::Keep,
                activity: serde_json::json!({ "volume_id": self.volume_id.as_ref() }),
                effect: VolumeDeleted {
                    volume_id: self.volume_id.as_ref().to_owned(),
                    tree_revision: applied.tree_revision,
                },
            },
            move |input: &Self, client, envelope| {
                Box::pin(async move {
                    let scope = &envelope.project_scope;
                    let inserted = client
                        .execute(
                            "INSERT INTO storyos.volume_removal_decisions
                               (owner_user_id, project_id, volume_removal_decision_id, receipt_id,
                                volume_id, tree_revision)
                             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid,
                                     $5::text::uuid, $6::text::bigint)",
                            &[
                                &scope.owner_user_id.as_ref(),
                                &scope.project_id.as_ref(),
                                &Uuid::now_v7().to_string(),
                                &envelope.ids.receipt_id,
                                &input.volume_id.as_ref(),
                                &tree_revision,
                            ],
                        )
                        .await;
                    one_row(inserted, "the removal of the Volume has no row")
                })
            },
        ))
    }

    fn decode(&self, replay: &CommandReplay) -> Result<VolumeDeleted, ReplayFault> {
        let tree_revision = replay.activity_u64("tree_revision")?;
        Ok(VolumeDeleted {
            volume_id: replay.activity_uuid("volume_id")?,
            tree_revision,
        })
    }
}
