use crate::statement_cache::Client;
use storyos_application::{
    ChapterDeleted, DeleteChapterInput, DeleteChapterSettlement, ProjectCommandEnvelope,
    ProjectCommandError,
};
use storyos_contracts::CommandKind;
use storyos_core::{
    ChapterJoin, ChapterRemovalLifecycle, DeleteChapter as CoreDeleteChapter, DeleteChapterApplied,
    DeleteChapterCurrent, delete_chapter as classify_delete_chapter,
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
use crate::structural_authority_settlement::{StructureTransitionSequences, sessions_on_chapter};
use crate::undo_compensation::{ForwardCommand, StructureCommand};

impl PostgresProjectReader {
    /// Settles one author-initiated Chapter removal as a Manuscript Structure Transition.
    pub async fn delete_chapter(
        &self,
        envelope: &ProjectCommandEnvelope,
        input: &DeleteChapterInput,
    ) -> Result<DeleteChapterSettlement, ProjectCommandError> {
        settle_project_command(self, envelope, input).await
    }
}

/// The target Chapter, the live Chapters in tree order, and the Editor Sessions on the target.
pub(crate) struct RemovalReads {
    target: Option<Row>,
    ordered_active_chapter_ids: Vec<String>,
    editor_session_ids: Vec<String>,
}

/// The parent Volume of the target Chapter, and the Editor Sessions on the Chapter.
pub(crate) struct Removal {
    volume_id: String,
    editor_session_ids: Vec<String>,
}

impl ProjectCommand for DeleteChapterInput {
    const SPEC: CommandSpec = CommandSpec {
        kind: CommandKind::DeleteChapter,
        applied: &[AppliedVariant::Forward(ForwardCommand::Structure(
            StructureCommand::DeleteChapter,
        ))],
        activity_kind: "chapter_deleted",
        replay_effect: ReplayEffect::NoQuery,
        response: CommandResponse::Project,
        contention_refusal: None,
        receipt_payload: "{}",
    };
    type Error = ProjectCommandError;
    type Profile = Structural;
    type Applied = DeleteChapterApplied;
    type Plan = Removal;
    type Settlement = DeleteChapterSettlement;
    type Reads = RemovalReads;
    const IN_ONE_GROUP: bool = true;

    async fn read(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
    ) -> Result<RemovalReads, ProjectCommandError> {
        let scope = &envelope.project_scope;
        let owner_user_id = scope.owner_user_id.as_ref();
        let project_id = scope.project_id.as_ref();
        let chapter_id = self.chapter_id.as_ref();
        let target: [&(dyn ToSql + Sync); 3] = [&owner_user_id, &project_id, &chapter_id];
        let (target, chapters, sessions) = tokio::join!(
            biased;
            client.query_opt(
                "SELECT chapter.parent_volume_id::text, removal.chapter_id IS NOT NULL
                   FROM storyos.manuscript_objects AS chapter
                   LEFT JOIN storyos.chapter_removal_decisions AS removal
                     ON (removal.owner_user_id, removal.project_id, removal.chapter_id) =
                        (chapter.owner_user_id, chapter.project_id, chapter.manuscript_object_id)
                  WHERE chapter.owner_user_id = $1::text::uuid
                    AND chapter.project_id = $2::text::uuid
                    AND chapter.manuscript_object_id = $3::text::uuid
                    AND chapter.object_kind = 'chapter'
                  FOR UPDATE OF chapter",
                &target,
            ),
            client.query(
                "SELECT chapter.manuscript_object_id::text
                   FROM storyos.manuscript_objects AS chapter
                   JOIN storyos.manuscript_objects AS volume
                     ON (volume.owner_user_id, volume.project_id, volume.manuscript_object_id) =
                        (chapter.owner_user_id, chapter.project_id, chapter.parent_volume_id)
                    AND volume.object_kind = 'volume'
                  WHERE chapter.owner_user_id = $1::text::uuid
                    AND chapter.project_id = $2::text::uuid
                    AND chapter.object_kind = 'chapter'
                    AND NOT EXISTS (
                      SELECT 1 FROM storyos.chapter_removal_decisions AS removal
                       WHERE removal.owner_user_id = chapter.owner_user_id
                         AND removal.project_id = chapter.project_id
                         AND removal.chapter_id = chapter.manuscript_object_id
                    )
                  ORDER BY volume.tree_order, chapter.tree_order
                  FOR UPDATE",
                &target[..2],
            ),
            sessions_on_chapter(client, scope, chapter_id),
        );
        let target = target.map_err(unavailable)?;
        let chapters = chapters.map_err(unavailable)?;
        Ok(RemovalReads {
            target,
            ordered_active_chapter_ids: chapters.iter().map(|chapter| chapter.get(0)).collect(),
            editor_session_ids: sessions?,
        })
    }

    async fn classify(
        &self,
        _client: &Client,
        _envelope: &ProjectCommandEnvelope,
        project: &LockedProject,
        reads: RemovalReads,
    ) -> Result<Classification<Self>, ProjectCommandError> {
        let (chapter_join, chapter_lifecycle, volume_id) = match reads.target {
            Some(target) => (
                ChapterJoin::ExactScope,
                if target.get::<_, bool>(1) {
                    ChapterRemovalLifecycle::Removed
                } else {
                    ChapterRemovalLifecycle::Active
                },
                target.get::<_, String>(0),
            ),
            None => (
                ChapterJoin::Invalid,
                ChapterRemovalLifecycle::Active,
                String::new(),
            ),
        };
        let classified = classify_delete_chapter(&CoreDeleteChapter {
            chapter_join,
            chapter_lifecycle,
            expected_tree_revision: self.expected_tree_revision,
            current_tree_revision: project.tree_revision,
            chapter_id: self.chapter_id.as_ref().to_owned(),
            current_chapter_id: project.current_chapter_id.clone(),
            ordered_active_chapter_ids: reads.ordered_active_chapter_ids,
        });
        let removal = Removal {
            volume_id,
            editor_session_ids: reads.editor_session_ids,
        };
        Ok(Classification::project_command(
            classified.map_applied(|applied| (applied, removal)),
        ))
    }

    async fn apply(
        &self,
        _client: &Client,
        _envelope: &ProjectCommandEnvelope,
        project: &LockedProject,
        _sequences: &StructureTransitionSequences,
        removal: Removal,
        applied: DeleteChapterApplied,
    ) -> Result<CommandWrite<'_, Self>, ProjectCommandError> {
        let volume_id = removal.volume_id;
        let removed_from = volume_id.clone();
        let tree_revision = applied.tree_revision.to_string();
        let (current_chapter, resulting_current) = match &applied.current {
            DeleteChapterCurrent::PreserveExisting => (
                CurrentChapterChange::Preserve,
                project.current_chapter_id.clone(),
            ),
            DeleteChapterCurrent::SelectSuccessor { chapter_id } => (
                CurrentChapterChange::Select(chapter_id.clone()),
                Some(chapter_id.clone()),
            ),
            DeleteChapterCurrent::Empty => (CurrentChapterChange::Clear, None),
        };
        Ok(CommandWrite::with_rows(
            StructureWrite {
                resulting_tree_revision: applied.tree_revision,
                identity: StructureIdentity::Chapter(self.chapter_id.as_ref().to_owned()),
                current_chapter,
                session_base: SessionBase::RebindFromRemovedChapter(removal.editor_session_ids),
                activity: serde_json::json!({
                    "chapter_id": self.chapter_id.as_ref(),
                    "volume_id": volume_id,
                    "current_chapter_id": resulting_current,
                    "prior_current_chapter_id": project.current_chapter_id,
                }),
                effect: ChapterDeleted {
                    volume_id,
                    tree_revision: applied.tree_revision,
                    current: applied.current,
                },
            },
            move |input: &Self, client, envelope| {
                Box::pin(async move {
                    let scope = &envelope.project_scope;
                    let inserted = client
                        .execute(
                            "INSERT INTO storyos.chapter_removal_decisions
                               (owner_user_id, project_id, chapter_removal_decision_id, receipt_id,
                                chapter_id, volume_id, tree_revision)
                             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid,
                                     $5::text::uuid, $6::text::uuid, $7::text::bigint)",
                            &[
                                &scope.owner_user_id.as_ref(),
                                &scope.project_id.as_ref(),
                                &Uuid::now_v7().to_string(),
                                &envelope.ids.receipt_id,
                                &input.chapter_id.as_ref(),
                                &removed_from,
                                &tree_revision,
                            ],
                        )
                        .await;
                    one_row(inserted, "the removal of the Chapter has no row")
                })
            },
        ))
    }

    fn decode(&self, replay: &CommandReplay) -> Result<ChapterDeleted, ReplayFault> {
        let tree_revision = replay.activity_u64("tree_revision")?;
        let volume_id = replay.activity_uuid("volume_id")?;
        let current = match (
            replay.activity_historical_uuid("prior_current_chapter_id")?,
            replay.activity_nullable_uuid("current_chapter_id")?,
        ) {
            // The resulting Current alone cannot show that a different prior Current stayed.
            (Some(prior), _) if prior != self.chapter_id.as_ref() => {
                DeleteChapterCurrent::PreserveExisting
            }
            (_, None) => DeleteChapterCurrent::Empty,
            (_, Some(chapter_id)) => DeleteChapterCurrent::SelectSuccessor { chapter_id },
        };
        Ok(ChapterDeleted {
            volume_id,
            tree_revision,
            current,
        })
    }
}
