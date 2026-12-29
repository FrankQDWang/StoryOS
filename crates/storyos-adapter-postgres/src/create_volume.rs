use storyos_contracts::CommandKind;

use crate::statement_cache::Client;
use storyos_application::{
    CreateStructureError, CreateVolumeInput, CreateVolumePublicOrder, CreateVolumeSettlement,
    NewChapterIdentity, NewIdentityInUse, ProjectCommandEnvelope, ProjectCommandError,
    ProjectScope, RefusableCommandError, VolumeCreated,
};
use storyos_core::{
    CreateVolume as CoreCreateVolume, CreateVolumeApplied, create_volume as classify_create_volume,
};
use tokio_postgres::types::ToSql;
use uuid::Uuid;

use crate::PostgresProjectReader;
use crate::command_replay::{CommandReplay, ReplayFault};
use crate::command_sequence::{
    AppliedReceipt, AppliedVariant, Classification, CommandResponse, CommandSpec, CommandWrite,
    CommitCounters, CurrentChapterChange, LockedProject, ProjectCommand, ReceiptRefs, ReplayEffect,
    SessionBase, Structural, StructureIdentity, StructureWrite, one_row, settle_project_command,
    unavailable,
};
use crate::structural_authority_settlement::StructureTransitionSequences;
use crate::undo_compensation::{ForwardCommand, StructureCommand};

impl PostgresProjectReader {
    /// Settles one Create Volume as a Manuscript Structure Transition.
    pub async fn create_volume(
        &self,
        envelope: &ProjectCommandEnvelope,
        input: &CreateVolumeInput,
    ) -> Result<CreateVolumeSettlement, CreateStructureError> {
        settle_project_command(self, envelope, input).await
    }
}

/// The Canonical Sibling Order of the new Volume among the live Volumes.
pub(crate) struct NewVolumeOrder(u64);

impl ProjectCommand for CreateVolumeInput {
    const SPEC: CommandSpec<CreateStructureError> = CommandSpec {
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
    type Error = CreateStructureError;
    type Profile = Structural;
    type Applied = CreateVolumeApplied;
    type Plan = NewVolumeOrder;
    type Settlement = CreateVolumeSettlement;
    type Reads = NewVolumeOrder;

    async fn read(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
    ) -> Result<NewVolumeOrder, CreateStructureError> {
        let scope = &envelope.project_scope;
        let owned: [&(dyn ToSql + Sync); 2] =
            [&scope.owner_user_id.as_ref(), &scope.project_id.as_ref()];
        let (live_volumes, unused) = tokio::join!(
            biased;
            client.query_one(
                "SELECT count(*)
                   FROM storyos.manuscript_objects AS volume
                  WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                    AND object_kind = 'volume'
                    AND NOT EXISTS (
                      SELECT 1 FROM storyos.volume_removal_decisions AS removal
                       WHERE removal.owner_user_id = volume.owner_user_id
                         AND removal.project_id = volume.project_id
                         AND removal.volume_id = volume.manuscript_object_id
                    )",
                &owned,
            ),
            async {
                match &self.volume_id {
                    Some(id) => require_unused(client, scope, PageIdentity::Volume(id)).await,
                    None => Ok(()),
                }
            },
        );
        let live_volumes = live_volumes.map_err(unavailable)?.get::<_, i64>(0);
        unused?;
        Ok(NewVolumeOrder(live_volumes as u64 + 1))
    }

    async fn classify(
        &self,
        _client: &Client,
        _envelope: &ProjectCommandEnvelope,
        project: &LockedProject,
        order: NewVolumeOrder,
    ) -> Result<Classification<Self>, CreateStructureError> {
        let classified = classify_create_volume(&CoreCreateVolume {
            expected_tree_revision: self.expected_tree_revision,
            current_tree_revision: project.tree_revision,
            title: self.title.clone(),
        });
        Ok(Classification::project_command(
            classified.map_applied(|applied| (applied, order)),
        ))
    }

    fn applied_receipt(
        &self,
        _applied: &CreateVolumeApplied,
        order: &NewVolumeOrder,
        _counters: &CommitCounters,
    ) -> AppliedReceipt {
        AppliedReceipt {
            variant: Self::SPEC.applied[0],
            payload: serde_json::json!({ "order": order.0.to_string() }).to_string(),
            refs: ReceiptRefs::default(),
        }
    }

    fn apply(
        &self,
        _envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        _sequences: &StructureTransitionSequences,
        order: NewVolumeOrder,
        applied: CreateVolumeApplied,
    ) -> Result<CommandWrite<'_, Self>, ProjectCommandError> {
        let volume_id = (self.volume_id.clone()).unwrap_or_else(|| Uuid::now_v7().to_string());
        let inserted = volume_id.clone();
        Ok(CommandWrite::with_rows(
            StructureWrite {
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
            move |input: &Self, client, envelope| {
                Box::pin(async move {
                    let scope = &envelope.project_scope;
                    let inserted = insert_volume(client, scope, &inserted, &input.title).await;
                    one_row(inserted, "the new Volume has no row")
                })
            },
        ))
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

/// The identity that the page gives to a new item.
pub(crate) enum PageIdentity<'a> {
    Volume(&'a str),
    Chapter(&'a NewChapterIdentity),
}

/// Refuses an identity that the Project already has, also of a deleted item. The rows of another
/// Project or User can have the same ID, so the read does not look there. The refusal comes before
/// the Admission, because no new try with the same ID can succeed.
pub(crate) async fn require_unused(
    client: &Client,
    scope: &ProjectScope,
    identity: PageIdentity<'_>,
) -> Result<(), CreateStructureError> {
    let (object_id, block_id) = match identity {
        PageIdentity::Volume(volume_id) => (volume_id, None),
        PageIdentity::Chapter(new) => (new.chapter_id.as_str(), Some(&new.first_block_id)),
    };
    let row = client
        .query_one(
            "SELECT EXISTS (
                      SELECT 1 FROM storyos.manuscript_objects
                       WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                         AND manuscript_object_id = $3::text::uuid)
                 OR EXISTS (
                      SELECT 1 FROM storyos.manuscript_blocks
                       WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                         AND manuscript_block_id = $4::text::uuid)",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &object_id,
                &block_id,
            ],
        )
        .await
        .map_err(unavailable)?;
    if row.get(0) {
        return Err(RefusableCommandError::RefusedBeforeAdmission(
            NewIdentityInUse,
        ));
    }
    Ok(())
}

/// Inserts a Volume after the last one, and gives the count of the rows.
pub(crate) async fn insert_volume(
    client: &Client,
    scope: &ProjectScope,
    volume_id: &str,
    title: &str,
) -> Result<u64, tokio_postgres::Error> {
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
        .await
}
