use storyos_contracts::CommandKind;

use crate::statement_cache::Client;
use storyos_application::{
    ChapterCreated, CreateChapterInput, CreateChapterPublicOrder, CreateChapterSettlement,
    ProjectCommandEnvelope, ProjectCommandError, ProjectScope,
};
use storyos_core::{
    CreateChapter as CoreCreateChapter, CreateChapterApplied, CreateChapterCurrent,
    CreateChapterOpen, CreateChapterPlacement, VolumeJoin,
    create_chapter as classify_create_chapter,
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
    /// Settles one Create Chapter as a Manuscript Structure Transition.
    pub async fn create_chapter(
        &self,
        envelope: &ProjectCommandEnvelope,
        input: &CreateChapterInput,
    ) -> Result<CreateChapterSettlement, ProjectCommandError> {
        settle_project_command(self, envelope, input).await
    }
}

/// The live Chapter order of the target Volume, locked by `classify`.
pub(crate) struct LiveChapters(Vec<String>);

impl ProjectCommand for CreateChapterInput {
    const SPEC: CommandSpec = CommandSpec {
        kind: CommandKind::CreateChapter,
        applied: &[AppliedVariant::Forward(ForwardCommand::Structure(
            StructureCommand::CreateChapter,
        ))],
        activity_kind: "chapter_created",
        replay_effect: ReplayEffect::NoQuery,
        response: CommandResponse::Project,
        contention_refusal: None,
        // `applied_receipt` gives the order payload.
        receipt_payload: "{}",
    };
    type Error = ProjectCommandError;
    type Profile = Structural;
    type Applied = CreateChapterApplied;
    type Plan = LiveChapters;
    type Settlement = CreateChapterSettlement;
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
        let scope = &envelope.project_scope;
        let volume_join = match client
            .query_opt(
                "SELECT manuscript_object_id
                   FROM storyos.manuscript_objects AS volume
                  WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                    AND manuscript_object_id = $3::text::uuid AND object_kind = 'volume'
                    AND NOT EXISTS (
                      SELECT 1 FROM storyos.volume_removal_decisions AS removal
                       WHERE removal.owner_user_id = volume.owner_user_id
                         AND removal.project_id = volume.project_id
                         AND removal.volume_id = volume.manuscript_object_id
                    )",
                &[
                    &scope.owner_user_id.as_ref(),
                    &scope.project_id.as_ref(),
                    &self.volume_id,
                ],
            )
            .await
            .map_err(unavailable)?
        {
            Some(_) => VolumeJoin::ExactScope,
            None => VolumeJoin::Invalid,
        };
        let ordered_chapter_ids = client
            .query(
                "SELECT manuscript_object_id::text FROM storyos.manuscript_objects AS chapter
                  WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                    AND object_kind = 'chapter' AND parent_volume_id = $3::text::uuid
                    AND NOT EXISTS (
                      SELECT 1 FROM storyos.chapter_removal_decisions AS removal
                       WHERE removal.owner_user_id = chapter.owner_user_id
                         AND removal.project_id = chapter.project_id
                         AND removal.chapter_id = chapter.manuscript_object_id
                    )
                  ORDER BY tree_order FOR UPDATE",
                &[
                    &scope.owner_user_id.as_ref(),
                    &scope.project_id.as_ref(),
                    &self.volume_id,
                ],
            )
            .await
            .map_err(unavailable)?
            .iter()
            .map(|row| row.get::<_, String>(0))
            .collect::<Vec<_>>();
        let classified = classify_create_chapter(&CoreCreateChapter {
            volume_join,
            expected_tree_revision: self.expected_tree_revision,
            current_tree_revision: project.tree_revision,
            current_open: match project.current_chapter_id {
                None => CreateChapterOpen::Empty,
                Some(_) => CreateChapterOpen::CurrentChapter,
            },
            title: self.title.clone(),
            placement: self.placement.clone(),
            ordered_chapter_ids: ordered_chapter_ids.clone(),
        });
        Ok(Classification::project_command(classified.map_applied(
            |applied| (applied, LiveChapters(ordered_chapter_ids)),
        )))
    }

    fn applied_receipt(
        &self,
        applied: &CreateChapterApplied,
        _plan: &LiveChapters,
    ) -> AppliedReceipt {
        AppliedReceipt {
            variant: Self::SPEC.applied[0],
            payload: serde_json::json!({ "order": applied.order.to_string() }).to_string(),
            refs: ReceiptRefs::default(),
        }
    }

    async fn apply(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
        project: &LockedProject,
        _sequences: &StructureTransitionSequences,
        LiveChapters(mut ordered_chapter_ids): LiveChapters,
        applied: CreateChapterApplied,
    ) -> Result<CommandWrite<'_, Self>, ProjectCommandError> {
        let scope = &envelope.project_scope;
        let chapter_id = Uuid::now_v7().to_string();
        let revision_id =
            insert_last_chapter(client, scope, &self.volume_id, &chapter_id, &self.title)
                .await
                .map_err(unavailable)?;
        if self.placement != CreateChapterPlacement::Append {
            ordered_chapter_ids.insert((applied.order - 1) as usize, chapter_id.clone());
            crate::update_chapter::sibling_order::write_chapter_order(
                client,
                scope,
                &self.volume_id,
                &ordered_chapter_ids,
            )
            .await
            .map_err(unavailable)?;
        }
        let (current_chapter, resulting_current) = match applied.current {
            CreateChapterCurrent::SelectCreated => (
                CurrentChapterChange::Select(chapter_id.clone()),
                Some(chapter_id.clone()),
            ),
            CreateChapterCurrent::PreserveExisting => (
                CurrentChapterChange::Preserve,
                project.current_chapter_id.clone(),
            ),
        };
        Ok(CommandWrite {
            rows: None,
            profile: StructureWrite {
                resulting_tree_revision: applied.tree_revision,
                identity: StructureIdentity::ChapterInitialRevision {
                    chapter_id: chapter_id.clone(),
                    revision_id,
                },
                current_chapter,
                session_base: SessionBase::Keep,
                activity: serde_json::json!({
                    "volume_id": self.volume_id,
                    "chapter_id": chapter_id,
                    "title": self.title,
                    "order": applied.order.to_string(),
                    "current_chapter_id": resulting_current,
                }),
                effect: ChapterCreated {
                    chapter_id,
                    tree_revision: applied.tree_revision,
                    current: applied.current,
                    order: CreateChapterPublicOrder::CanonicalSiblingOrder(applied.order),
                },
            },
            after_authority: None,
        })
    }

    fn decode(&self, replay: &CommandReplay) -> Result<ChapterCreated, ReplayFault> {
        let tree_revision = replay.activity_u64("tree_revision")?;
        let chapter_id = replay.activity_uuid("chapter_id")?;
        let resulting_current = replay.activity_uuid("current_chapter_id")?;
        let activity_order = replay.activity_u64("order")?;
        let order = match replay.receipt_historical_decimal("order")? {
            Some(0) => {
                return Err(ReplayFault::Unavailable(
                    "the stored sibling order is zero".into(),
                ));
            }
            Some(rank) => CreateChapterPublicOrder::CanonicalSiblingOrder(rank),
            None => CreateChapterPublicOrder::HistoricalCreateChapterAck(activity_order),
        };
        Ok(ChapterCreated {
            tree_revision,
            current: if resulting_current == chapter_id {
                CreateChapterCurrent::SelectCreated
            } else {
                CreateChapterCurrent::PreserveExisting
            },
            chapter_id,
            order,
        })
    }
}

/// Inserts a Chapter after the last one of its Volume, with its empty first Revision. Gives the id of
/// that Revision.
pub(crate) async fn insert_last_chapter(
    client: &Client,
    scope: &ProjectScope,
    volume_id: &str,
    chapter_id: &str,
    title: &str,
) -> Result<String, tokio_postgres::Error> {
    let owner = scope.owner_user_id.as_ref();
    let project_id = scope.project_id.as_ref();
    client
        .execute(
            "INSERT INTO storyos.manuscript_objects
               (owner_user_id, project_id, manuscript_object_id, object_kind, title, tree_order,
                parent_volume_id)
             SELECT $1::text::uuid, $2::text::uuid, $3::text::uuid, 'chapter', $4,
                    COALESCE(MAX(tree_order), 0) + 1, $5::text::uuid
               FROM storyos.manuscript_objects
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND object_kind = 'chapter' AND parent_volume_id = $5::text::uuid",
            &[&owner, &project_id, &chapter_id, &title, &volume_id],
        )
        .await?;
    let payload_id = Uuid::now_v7().to_string();
    let revision_id = Uuid::now_v7().to_string();
    let empty: &[u8] = &[];
    client
        .execute(
            "INSERT INTO storyos.authoritative_payloads
               (owner_user_id, project_id, payload_id, canonical_bytes)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4)",
            &[&owner, &project_id, &payload_id, &empty],
        )
        .await?;
    client
        .execute(
            "INSERT INTO storyos.authoritative_revisions
               (owner_user_id, project_id, manuscript_object_id, revision_id, payload_id)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid,
                     $5::text::uuid)",
            &[&owner, &project_id, &chapter_id, &revision_id, &payload_id],
        )
        .await?;
    client
        .execute(
            "INSERT INTO storyos.authoritative_heads
               (owner_user_id, project_id, manuscript_object_id, current_revision_id)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid)",
            &[&owner, &project_id, &chapter_id, &revision_id],
        )
        .await?;
    crate::manuscript_block::insert_paragraph_block(
        client,
        owner,
        project_id,
        chapter_id,
        &revision_id,
        &Uuid::now_v7().to_string(),
    )
    .await?;
    Ok(revision_id)
}
