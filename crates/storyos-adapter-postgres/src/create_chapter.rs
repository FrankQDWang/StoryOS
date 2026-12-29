use storyos_contracts::CommandKind;

use crate::statement_cache::Client;
use storyos_application::{
    ChapterCreated, CreateChapterInput, CreateChapterPublicOrder, CreateChapterSettlement,
    CreateStructureError, NewChapterIdentity, ProjectCommandEnvelope, ProjectCommandError,
    ProjectScope,
};
use storyos_core::{
    CreateChapter as CoreCreateChapter, CreateChapterApplied, CreateChapterCurrent,
    CreateChapterOpen, VolumeJoin, create_chapter as classify_create_chapter,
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
use crate::create_volume::{PageIdentity, require_unused};
use crate::manuscript_block::{insert_only_member, insert_paragraph};
use crate::sibling_storage_order::{StoredChapter, VolumeChapters, write_incoming_order};
use crate::structural_authority_settlement::StructureTransitionSequences;
use crate::undo_compensation::{ForwardCommand, StructureCommand};

impl PostgresProjectReader {
    /// Settles one Create Chapter as a Manuscript Structure Transition.
    pub async fn create_chapter(
        &self,
        envelope: &ProjectCommandEnvelope,
        input: &CreateChapterInput,
    ) -> Result<CreateChapterSettlement, CreateStructureError> {
        settle_project_command(self, envelope, input).await
    }
}

impl ProjectCommand for CreateChapterInput {
    const SPEC: CommandSpec<CreateStructureError> = CommandSpec {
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
    type Error = CreateStructureError;
    type Profile = Structural;
    type Applied = CreateChapterApplied;
    type Plan = VolumeChapters;
    type Settlement = CreateChapterSettlement;
    type Reads = (VolumeJoin, VolumeChapters);

    async fn read(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
    ) -> Result<(VolumeJoin, VolumeChapters), CreateStructureError> {
        let scope = &envelope.project_scope;
        let volume: [&(dyn ToSql + Sync); 3] = [
            &scope.owner_user_id.as_ref(),
            &scope.project_id.as_ref(),
            &self.volume_id,
        ];
        let (volume_join, chapters, unused) = tokio::join!(
            biased;
            read_volume_join(client, scope, &self.volume_id),
            client.query(
                "SELECT manuscript_object_id::text, tree_order,
                        EXISTS (
                          SELECT 1 FROM storyos.chapter_removal_decisions AS removal
                           WHERE removal.owner_user_id = chapter.owner_user_id
                             AND removal.project_id = chapter.project_id
                             AND removal.chapter_id = chapter.manuscript_object_id
                        )
                   FROM storyos.manuscript_objects AS chapter
                  WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                    AND object_kind = 'chapter' AND parent_volume_id = $3::text::uuid
                  ORDER BY tree_order FOR UPDATE",
                &volume,
            ),
            async {
                match &self.identity {
                    Some(new) => require_unused(client, scope, PageIdentity::Chapter(new)).await,
                    None => Ok(()),
                }
            },
        );
        let volume_join = volume_join?;
        let chapters = chapters.map_err(unavailable)?;
        unused?;
        let chapters = chapters.iter().map(|chapter| StoredChapter {
            id: chapter.get(0),
            key: chapter.get(1),
            removed: chapter.get(2),
        });
        Ok((volume_join, VolumeChapters::new(chapters)))
    }

    async fn classify(
        &self,
        _client: &Client,
        _envelope: &ProjectCommandEnvelope,
        project: &LockedProject,
        (volume_join, chapters): (VolumeJoin, VolumeChapters),
    ) -> Result<Classification<Self>, CreateStructureError> {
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
            ordered_chapter_ids: chapters.live().ids,
        });
        Ok(Classification::project_command(
            classified.map_applied(|applied| (applied, chapters)),
        ))
    }

    fn applied_receipt(
        &self,
        applied: &CreateChapterApplied,
        _plan: &VolumeChapters,
        _counters: &CommitCounters,
    ) -> AppliedReceipt {
        AppliedReceipt {
            variant: Self::SPEC.applied[0],
            payload: serde_json::json!({ "order": applied.order.to_string() }).to_string(),
            refs: ReceiptRefs::default(),
        }
    }

    fn apply(
        &self,
        _envelope: &ProjectCommandEnvelope,
        project: &LockedProject,
        _sequences: &StructureTransitionSequences,
        chapters: VolumeChapters,
        applied: CreateChapterApplied,
    ) -> Result<CommandWrite<'_, Self>, ProjectCommandError> {
        let identity = self.identity.clone().unwrap_or_else(server_identity);
        let chapter_id = identity.chapter_id.clone();
        let revision_id = Uuid::now_v7().to_string();
        let incoming = chapters.incoming(&chapter_id, chapters.live_at(applied.order))?;
        let inserted = (identity, revision_id.clone());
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
        Ok(CommandWrite::with_rows(
            StructureWrite {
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
            move |input: &Self, client, envelope| {
                Box::pin(async move {
                    let scope = &envelope.project_scope;
                    let volume_id = &input.volume_id;
                    let (identity, revision_id) = &inserted;
                    let (inserted, ordered) = tokio::join!(
                        biased;
                        insert_chapter(
                            client,
                            scope,
                            (volume_id, incoming.key),
                            identity,
                            revision_id,
                            &input.title,
                        ),
                        write_incoming_order(client, scope, incoming.order.as_ref()),
                    );
                    inserted.and(ordered)
                })
            },
        ))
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

/// Whether `volume_id` is a live Volume of the Project.
pub(crate) async fn read_volume_join(
    client: &Client,
    scope: &ProjectScope,
    volume_id: &str,
) -> Result<VolumeJoin, ProjectCommandError> {
    let volume = client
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
                &volume_id,
            ],
        )
        .await
        .map_err(unavailable)?;
    Ok(match volume {
        Some(_) => VolumeJoin::ExactScope,
        None => VolumeJoin::Invalid,
    })
}

/// The identity of a new Chapter for which the page gives none.
pub(crate) fn server_identity() -> NewChapterIdentity {
    NewChapterIdentity {
        chapter_id: Uuid::now_v7().to_string(),
        first_block_id: Uuid::now_v7().to_string(),
    }
}

/// Inserts a Chapter with the storage key `tree_order` in its Volume, and its empty first Revision
/// `revision_id`.
pub(crate) async fn insert_chapter(
    client: &Client,
    scope: &ProjectScope,
    (volume_id, tree_order): (&str, i64),
    identity: &NewChapterIdentity,
    revision_id: &str,
    title: &str,
) -> Result<(), ProjectCommandError> {
    let owner = scope.owner_user_id.as_ref();
    let project_id = scope.project_id.as_ref();
    let payload_id = Uuid::now_v7().to_string();
    let (chapter_id, block_id) = (&identity.chapter_id, &identity.first_block_id);
    let empty: &[u8] = &[];
    let chapter_row: [&(dyn ToSql + Sync); 6] = [
        &owner,
        &project_id,
        &chapter_id,
        &title,
        &tree_order,
        &volume_id,
    ];
    let payload_row: [&(dyn ToSql + Sync); 4] = [&owner, &project_id, &payload_id, &empty];
    let revision_row: [&(dyn ToSql + Sync); 5] =
        [&owner, &project_id, &chapter_id, &revision_id, &payload_id];
    let head_row: [&(dyn ToSql + Sync); 4] = [&owner, &project_id, &chapter_id, &revision_id];
    let (chapter, payload, revision, head, paragraph, member) = tokio::join!(
        biased;
        client.execute(
            "INSERT INTO storyos.manuscript_objects
               (owner_user_id, project_id, manuscript_object_id, object_kind, title, tree_order,
                parent_volume_id)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, 'chapter', $4, $5,
                     $6::text::uuid)",
            &chapter_row,
        ),
        client.execute(
            "INSERT INTO storyos.authoritative_payloads
               (owner_user_id, project_id, payload_id, canonical_bytes)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4)",
            &payload_row,
        ),
        client.execute(
            "INSERT INTO storyos.authoritative_revisions
               (owner_user_id, project_id, manuscript_object_id, revision_id, payload_id)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid,
                     $5::text::uuid)",
            &revision_row,
        ),
        client.execute(
            "INSERT INTO storyos.authoritative_heads
               (owner_user_id, project_id, manuscript_object_id, current_revision_id)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid)",
            &head_row,
        ),
        insert_paragraph(client, owner, project_id, chapter_id, block_id),
        insert_only_member(client, owner, project_id, chapter_id, revision_id, block_id),
    );
    one_row(chapter, "the new Chapter has no row")?;
    one_row(payload, "the empty payload has no row")?;
    one_row(revision, "the first Revision has no row")?;
    one_row(head, "the Head of the new Chapter has no row")?;
    one_row(paragraph, "the first paragraph has no row")?;
    one_row(member, "the first Revision has no member")
}
