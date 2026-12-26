use storyos_contracts::CommandKind;

use crate::statement_cache::Client;
use storyos_application::{
    CreateVolumeInput, CreateVolumePublicOrder, CreateVolumeSettlement, ProjectCommandEnvelope,
    ProjectCommandError, ProjectScope, VolumeCreated,
};
use storyos_core::{
    CreateVolume as CoreCreateVolume, CreateVolumeApplied, TransitionOutcome,
    create_volume as classify_create_volume,
};
use uuid::Uuid;

use crate::PostgresProjectReader;
use crate::command_replay::{CommandReplay, ReplayFault};
use crate::command_sequence::{
    AppliedReceipt, AppliedVariant, Classification, CommandResponse, CommandSpec, CommandWrite,
    CurrentChapterChange, LockedProject, ProjectCommand, ReceiptRefs, ReplayEffect, SessionBase,
    Structural, StructureIdentity, StructureWrite, settle_project_command, unavailable,
};
use crate::structural_authority_settlement::StructureTransitionSequences;
use crate::undo_compensation::{ForwardCommand, StructureCommand};

impl PostgresProjectReader {
    /// Settles one Create Volume as a Manuscript Structure Transition.
    pub async fn create_volume(
        &self,
        envelope: &ProjectCommandEnvelope,
        input: &CreateVolumeInput,
    ) -> Result<CreateVolumeSettlement, ProjectCommandError> {
        settle_project_command(self, envelope, input).await
    }
}

/// The Canonical Sibling Order of the new Volume among the live Volumes.
pub(crate) struct NewVolumeOrder(u64);

impl ProjectCommand for CreateVolumeInput {
    const SPEC: CommandSpec = CommandSpec {
        kind: CommandKind::CreateVolume,
        applied: &[AppliedVariant::Forward(ForwardCommand::Structure(
            StructureCommand::CreateVolume,
        ))],
        activity_kind: "volume_created",
        replay_effect: ReplayEffect::NoQuery,
        response: CommandResponse::Project,
        contention_refusal: None,
        // `applied_receipt` gives the order payload.
        receipt_payload: "{}",
    };
    type Error = ProjectCommandError;
    type Profile = Structural;
    type Applied = CreateVolumeApplied;
    type Plan = NewVolumeOrder;
    type Settlement = CreateVolumeSettlement;
    type Reads = ();

    async fn read(&self, _: &Client, _: &ProjectCommandEnvelope) -> Result<(), Self::Error> {
        Ok(())
    }

    async fn classify(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
        project: &LockedProject,
        (): (),
    ) -> Result<Classification<Self>, ProjectCommandError> {
        let classified = classify_create_volume(&CoreCreateVolume {
            expected_tree_revision: self.expected_tree_revision,
            current_tree_revision: project.tree_revision,
            title: self.title.clone(),
        });
        Ok(Classification::project_command(match classified {
            TransitionOutcome::Applied(applied) => {
                let live_volumes = client
                    .query_one(
                        "SELECT count(*)::text
                           FROM storyos.manuscript_objects AS volume
                          WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                            AND object_kind = 'volume'
                            AND NOT EXISTS (
                              SELECT 1 FROM storyos.volume_removal_decisions AS removal
                               WHERE removal.owner_user_id = volume.owner_user_id
                                 AND removal.project_id = volume.project_id
                                 AND removal.volume_id = volume.manuscript_object_id
                            )",
                        &[
                            &envelope.project_scope.owner_user_id.as_ref(),
                            &envelope.project_scope.project_id.as_ref(),
                        ],
                    )
                    .await
                    .map_err(unavailable)?
                    .get::<_, String>(0)
                    .parse::<u64>()
                    .map_err(unavailable)?;
                TransitionOutcome::Applied((applied, NewVolumeOrder(live_volumes + 1)))
            }
            TransitionOutcome::NoEffect(reason) => match reason {},
            TransitionOutcome::Conflicted(reason) => TransitionOutcome::Conflicted(reason),
            TransitionOutcome::Refused(reason) => TransitionOutcome::Refused(reason),
        }))
    }

    fn applied_receipt(
        &self,
        _applied: &CreateVolumeApplied,
        order: &NewVolumeOrder,
    ) -> AppliedReceipt {
        AppliedReceipt {
            variant: Self::SPEC.applied[0],
            payload: serde_json::json!({ "order": order.0.to_string() }).to_string(),
            refs: ReceiptRefs::default(),
        }
    }

    async fn apply(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        _sequences: &StructureTransitionSequences,
        order: NewVolumeOrder,
        applied: CreateVolumeApplied,
    ) -> Result<CommandWrite<'_, Self>, ProjectCommandError> {
        let scope = &envelope.project_scope;
        let volume_id = Uuid::now_v7().to_string();
        insert_volume(client, scope, &volume_id, &self.title)
            .await
            .map_err(unavailable)?;
        Ok(CommandWrite {
            rows: None,
            profile: StructureWrite {
                resulting_tree_revision: applied.tree_revision,
                identity: StructureIdentity::Volume(volume_id.clone()),
                current_chapter: CurrentChapterChange::Preserve,
                session_base: SessionBase::Keep,
                activity: serde_json::json!({
                    "volume_id": volume_id,
                    "title": self.title,
                    "order": order.0.to_string(),
                }),
                effect: VolumeCreated {
                    volume_id,
                    tree_revision: applied.tree_revision,
                    order: CreateVolumePublicOrder::CanonicalSiblingOrder(order.0),
                },
            },
            after_authority: None,
        })
    }

    fn decode(&self, replay: &CommandReplay) -> Result<VolumeCreated, ReplayFault> {
        let tree_revision = replay.activity_u64("tree_revision")?;
        let volume_id = replay.activity_uuid("volume_id")?;
        let order = match replay.receipt_historical_decimal("order")? {
            Some(0) => {
                return Err(ReplayFault::Unavailable(
                    "the stored sibling order is zero".into(),
                ));
            }
            Some(rank) => CreateVolumePublicOrder::CanonicalSiblingOrder(rank),
            None => CreateVolumePublicOrder::HistoricalCreateVolumeAck,
        };
        Ok(VolumeCreated {
            volume_id,
            tree_revision,
            order,
        })
    }
}

/// Inserts a Volume after the last one.
pub(crate) async fn insert_volume(
    client: &Client,
    scope: &ProjectScope,
    volume_id: &str,
    title: &str,
) -> Result<(), tokio_postgres::Error> {
    client
        .execute(
            "INSERT INTO storyos.manuscript_objects
               (owner_user_id, project_id, manuscript_object_id, object_kind, title, tree_order)
             SELECT $1::text::uuid, $2::text::uuid, $3::text::uuid, 'volume', $4,
                    COALESCE(MAX(tree_order), 0) + 1
               FROM storyos.manuscript_objects
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND object_kind = 'volume'",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &volume_id,
                &title,
            ],
        )
        .await?;
    Ok(())
}
