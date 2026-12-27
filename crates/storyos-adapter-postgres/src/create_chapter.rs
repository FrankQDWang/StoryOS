use storyos_contracts::CommandKind;

use crate::statement_cache::Client;
use storyos_application::{
    ChapterCreated, CreateChapterInput, CreateChapterPublicOrder, CreateChapterSettlement,
    CreateStructureError, NewIdentityInUse, ProjectCommandEnvelope, ProjectCommandError,
    ProjectScope, RefusableCommandError,
};
use storyos_core::{
    CreateChapter as CoreCreateChapter, CreateChapterApplied, CreateChapterCurrent,
    CreateChapterOpen, CreateChapterPlacement, VolumeJoin,
    create_chapter as classify_create_chapter,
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
use crate::create_volume::identity_in_use;
use crate::manuscript_block::{insert_only_member, insert_paragraph};
use crate::sibling_storage_order::{SiblingOrder, write_sibling_order};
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

/// The live Chapter order of the target Volume, locked by `read`.
pub(crate) struct LiveChapters {
    siblings: SiblingOrder,
    /// The storage key after each Chapter of the Volume, also after a removed one.
    next_key: i64,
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
    type Plan = LiveChapters;
    type Settlement = CreateChapterSettlement;
    type Reads = (VolumeJoin, LiveChapters, Option<NewIdentityInUse>);

    async fn read(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
    ) -> Result<Self::Reads, CreateStructureError> {
        let identity = self.identity.as_ref();
        let scope = &envelope.project_scope;
        let volume: [&(dyn ToSql + Sync); 3] = [
            &scope.owner_user_id.as_ref(),
            &scope.project_id.as_ref(),
            &self.volume_id,
        ];
        let (volume, chapters, in_use) = tokio::join!(
            biased;
            client.query_opt(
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
                &volume,
            ),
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
            identity_in_use(
                client,
                scope,
                identity.map(|new| new.chapter_id.as_str()),
                identity.map(|new| new.first_block_id.as_str()),
            ),
        );
        let volume_join = match volume.map_err(unavailable)? {
            Some(_) => VolumeJoin::ExactScope,
            None => VolumeJoin::Invalid,
        };
        let chapters = chapters.map_err(unavailable)?;
        let next_key = chapters.last().map_or(1, |last| last.get::<_, i64>(1) + 1);
        let (ids, keys) = chapters
            .iter()
            .filter(|chapter| !chapter.get::<_, bool>(2))
            .map(|chapter| (chapter.get::<_, String>(0), chapter.get::<_, i64>(1)))
            .unzip();
        Ok((
            volume_join,
            LiveChapters {
                siblings: SiblingOrder { ids, keys },
                next_key,
            },
            in_use.map_err(unavailable)?,
        ))
    }

    async fn classify(
        &self,
        _client: &Client,
        _envelope: &ProjectCommandEnvelope,
        project: &LockedProject,
        (volume_join, chapters, in_use): Self::Reads,
    ) -> Result<Classification<Self>, CreateStructureError> {
        if let Some(refusal) = in_use {
            return Err(RefusableCommandError::RefusedBeforeAdmission(refusal));
        }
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
            ordered_chapter_ids: chapters.siblings.ids.clone(),
        });
        Ok(Classification::project_command(
            classified.map_applied(|applied| (applied, chapters)),
        ))
    }

    fn applied_receipt(
        &self,
        applied: &CreateChapterApplied,
        _plan: &LiveChapters,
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
        LiveChapters {
            mut siblings,
            next_key,
        }: LiveChapters,
        applied: CreateChapterApplied,
    ) -> Result<CommandWrite<'_, Self>, ProjectCommandError> {
        let new_id = || Uuid::now_v7().to_string();
        let (chapter_id, block_id) = match &self.identity {
            Some(new) => (new.chapter_id.clone(), new.first_block_id.clone()),
            None => (new_id(), new_id()),
        };
        let revision_id = new_id();
        let new_order = (self.placement != CreateChapterPlacement::Append).then(|| {
            siblings
                .ids
                .insert((applied.order - 1) as usize, chapter_id.clone());
            siblings.keys.push(next_key);
            siblings
        });
        let inserted = (chapter_id.clone(), revision_id.clone(), block_id);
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
                    let (chapter_id, revision_id, block_id) = &inserted;
                    let (inserted, ordered) = tokio::join!(
                        biased;
                        insert_chapter(
                            client,
                            scope,
                            (volume_id, next_key),
                            chapter_id,
                            revision_id,
                            block_id,
                            &input.title,
                        ),
                        async {
                            match &new_order {
                                Some(order) => write_sibling_order(client, scope, order).await,
                                None => Ok(()),
                            }
                        },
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

/// Inserts a Chapter with the storage key `tree_order` in its Volume, and its empty first Revision
/// `revision_id` with the paragraph `block_id`.
pub(crate) async fn insert_chapter(
    client: &Client,
    scope: &ProjectScope,
    (volume_id, tree_order): (&str, i64),
    chapter_id: &str,
    revision_id: &str,
    block_id: &str,
    title: &str,
) -> Result<(), ProjectCommandError> {
    let owner = scope.owner_user_id.as_ref();
    let project_id = scope.project_id.as_ref();
    let payload_id = Uuid::now_v7().to_string();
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
