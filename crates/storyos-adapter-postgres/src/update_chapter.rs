use crate::statement_cache::Client;
use storyos_application::{
    ProjectCommandEnvelope, ProjectCommandError, UpdateChapterInput, UpdateChapterSettlement,
};
use storyos_contracts::CommandKind;
use storyos_core::{
    ChapterJoin, ChapterVolume, UpdateChapter as CoreUpdateChapter, UpdateChapterApplied,
    VolumeJoin, update_chapter as classify_update_chapter,
};
use tokio_postgres::{Row, types::ToSql};

use crate::PostgresProjectReader;
use crate::command_replay::{CommandReplay, ReplayFault};
use crate::command_sequence::{
    AppliedVariant, Classification, CommandResponse, CommandSpec, CommandWrite,
    CurrentChapterChange, LockedProject, ProjectCommand, ReplayEffect, SessionBase, Structural,
    StructureIdentity, StructureWrite, settle_project_command, unavailable,
};
use crate::create_chapter::read_volume_join;
use crate::sibling_storage_order::{
    IncomingChapter, SiblingOrder, StoredChapter, VolumeChapters, move_to_volume,
    write_sibling_order,
};
use crate::structural_authority_settlement::{
    StructureTransitionSequences, TreeObject, rename_object,
};
use crate::undo_compensation::{ForwardCommand, StructureCommand};

impl PostgresProjectReader {
    /// Settles one Update Chapter (rename, reorder, and move to another Volume) as a Manuscript Structure Transition.
    pub async fn update_chapter(
        &self,
        envelope: &ProjectCommandEnvelope,
        input: &UpdateChapterInput,
    ) -> Result<UpdateChapterSettlement, ProjectCommandError> {
        settle_project_command(self, envelope, input).await
    }
}

/// The rows that `read` locks: each Chapter of the Project, and the Volume of the command.
pub(crate) struct UpdateReads {
    chapters: Vec<Row>,
    volume_join: Option<VolumeJoin>,
}

/// The title and the place of the target Chapter before the update, and its new place.
pub(crate) struct ChapterChange {
    current_title: String,
    current_order: u64,
    place: Place,
}

enum Place {
    /// The live Chapters of the present Volume.
    Present(SiblingOrder),
    Other {
        volume_id: String,
        chapters: VolumeChapters,
        prior_volume_id: String,
        prior_next_chapter_id: Option<String>,
    },
}

/// The storage writes of the new place.
enum PlaceWrite {
    Keep,
    Reorder(SiblingOrder),
    Move(String, IncomingChapter),
}

impl ProjectCommand for UpdateChapterInput {
    const SPEC: CommandSpec = CommandSpec {
        kind: CommandKind::UpdateChapter,
        applied: &[AppliedVariant::Forward(ForwardCommand::Structure(
            StructureCommand::UpdateChapter,
        ))],
        activity_kind: "chapter_updated",
        replay_effect: ReplayEffect::NoQuery,
        response: CommandResponse::Project,
        contention_refusal: None,
        receipt_payload: "{}",
    };
    type Error = ProjectCommandError;
    type Profile = Structural;
    type Applied = UpdateChapterApplied;
    type Plan = ChapterChange;
    type Settlement = UpdateChapterSettlement;
    type Reads = UpdateReads;

    async fn read(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
    ) -> Result<UpdateReads, ProjectCommandError> {
        let scope = &envelope.project_scope;
        let project: [&(dyn ToSql + Sync); 2] =
            [&scope.owner_user_id.as_ref(), &scope.project_id.as_ref()];
        let (chapters, volume_join) = tokio::join!(
            biased;
            client.query(
                "SELECT manuscript_object_id::text, title, parent_volume_id::text, tree_order,
                        EXISTS (
                          SELECT 1 FROM storyos.chapter_removal_decisions AS removal
                           WHERE removal.owner_user_id = chapter.owner_user_id
                             AND removal.project_id = chapter.project_id
                             AND removal.chapter_id = chapter.manuscript_object_id
                        )
                   FROM storyos.manuscript_objects AS chapter
                  WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                    AND object_kind = 'chapter'
                  ORDER BY parent_volume_id, tree_order
                  FOR UPDATE",
                &project,
            ),
            async {
                match &self.volume_id {
                    Some(volume_id) => {
                        read_volume_join(client, scope, volume_id.as_ref()).await.map(Some)
                    }
                    None => Ok(None),
                }
            },
        );
        Ok(UpdateReads {
            chapters: chapters.map_err(unavailable)?,
            volume_join: volume_join?,
        })
    }

    async fn classify(
        &self,
        _client: &Client,
        _envelope: &ProjectCommandEnvelope,
        project: &LockedProject,
        UpdateReads {
            chapters,
            volume_join,
        }: UpdateReads,
    ) -> Result<Classification<Self>, ProjectCommandError> {
        let chapters_of = |volume_id: &str| {
            let rows = chapters
                .iter()
                .filter(|row| row.get::<_, Option<&str>>(2) == Some(volume_id));
            VolumeChapters::new(rows.map(|row| StoredChapter {
                id: row.get(0),
                key: row.get(3),
                removed: row.get(4),
            }))
        };
        let chapter_id = self.chapter_id.as_ref();
        let target = chapters
            .iter()
            .find(|row| row.get::<_, &str>(0) == chapter_id && !row.get::<_, bool>(4));
        let (chapter_join, volume, change) = match target {
            Some(chapter) => {
                let present_id = chapter.get::<_, String>(2);
                let present = chapters_of(&present_id);
                let live = present.live();
                let current_order =
                    (live.ids.iter().position(|id| id == chapter_id)).map_or(1, |at| at as u64 + 1);
                let other = (self.volume_id.as_ref()).filter(|id| id.as_ref() != present_id);
                let (volume, place) = match other {
                    None => (
                        ChapterVolume::Present {
                            chapter_count: live.ids.len() as u64,
                        },
                        Place::Present(live),
                    ),
                    Some(volume_id) => {
                        let chapters = chapters_of(volume_id.as_ref());
                        let volume = match volume_join {
                            Some(VolumeJoin::ExactScope) => ChapterVolume::Other {
                                chapter_count: chapters.live().ids.len() as u64,
                            },
                            Some(VolumeJoin::Invalid) | None => ChapterVolume::Invalid,
                        };
                        let place = Place::Other {
                            volume_id: volume_id.as_ref().to_owned(),
                            chapters,
                            prior_next_chapter_id: present.next_of(chapter_id).map(str::to_owned),
                            prior_volume_id: present_id,
                        };
                        (volume, place)
                    }
                };
                let change = ChapterChange {
                    current_title: chapter.get(1),
                    current_order,
                    place,
                };
                (ChapterJoin::ExactScope, volume, change)
            }
            None => (
                ChapterJoin::Invalid,
                ChapterVolume::Invalid,
                ChapterChange {
                    current_title: String::new(),
                    current_order: 1,
                    place: Place::Present(VolumeChapters::default().live()),
                },
            ),
        };
        let classified = classify_update_chapter(&CoreUpdateChapter {
            chapter_join,
            expected_tree_revision: self.expected_tree_revision,
            current_tree_revision: project.tree_revision,
            title: self.title.clone(),
            current_title: change.current_title.clone(),
            order: self.order,
            current_order: change.current_order,
            volume,
        });
        Ok(Classification::project_command(
            classified.map_applied(|applied| (applied, change)),
        ))
    }

    fn apply(
        &self,
        _envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        _sequences: &StructureTransitionSequences,
        change: ChapterChange,
        applied: UpdateChapterApplied,
    ) -> Result<CommandWrite<'_, Self>, ProjectCommandError> {
        let chapter_id = self.chapter_id.as_ref();
        let title = applied.title.clone();
        let mut activity = serde_json::json!({
            "chapter_id": chapter_id,
            "title": applied.title,
            "order": applied.order.to_string(),
            "prior_title": change.current_title,
            "prior_order": change.current_order.to_string(),
        });
        let write = match change.place {
            Place::Present(_) if change.current_order == applied.order => PlaceWrite::Keep,
            Place::Present(live) => {
                PlaceWrite::Reorder(live.moved(change.current_order, applied.order))
            }
            Place::Other {
                volume_id,
                chapters,
                prior_volume_id,
                prior_next_chapter_id,
            } => {
                activity["volume_id"] = volume_id.clone().into();
                activity["prior_volume_id"] = prior_volume_id.into();
                activity["prior_next_chapter_id"] = prior_next_chapter_id.into();
                let incoming = chapters.incoming(chapter_id, chapters.live_at(applied.order))?;
                PlaceWrite::Move(volume_id, incoming)
            }
        };
        Ok(CommandWrite::with_rows(
            StructureWrite {
                resulting_tree_revision: applied.tree_revision,
                identity: StructureIdentity::Chapter(chapter_id.to_owned()),
                current_chapter: CurrentChapterChange::Preserve,
                session_base: SessionBase::Keep,
                activity,
                effect: applied,
            },
            move |input: &Self, client, envelope| {
                Box::pin(async move {
                    let scope = &envelope.project_scope;
                    let chapter_id = input.chapter_id.as_ref();
                    let (renamed, placed) = tokio::join!(
                        biased;
                        rename_object(client, scope, TreeObject::Chapter, chapter_id, &title),
                        async {
                            match &write {
                                PlaceWrite::Keep => Ok(()),
                                PlaceWrite::Reorder(order) => {
                                    write_sibling_order(client, scope, order).await
                                }
                                PlaceWrite::Move(volume_id, incoming) => {
                                    move_to_volume(client, scope, chapter_id, volume_id, incoming)
                                        .await
                                }
                            }
                        },
                    );
                    renamed.and(placed)
                })
            },
        ))
    }

    fn decode(&self, replay: &CommandReplay) -> Result<UpdateChapterApplied, ReplayFault> {
        let tree_revision = replay.activity_u64("tree_revision")?;
        Ok(UpdateChapterApplied {
            title: replay.activity_text("title")?,
            order: replay.activity_u64("order")?,
            tree_revision,
        })
    }
}
