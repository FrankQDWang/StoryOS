use crate::statement_cache::GenericClient;
use storyos_application::{
    CanonicalManuscriptTree, ChapterId, ChapterNode, DeletedManuscript, GetManuscriptTree,
    ProjectReadError, ProjectScope, VolumeId, VolumeNode,
};

use super::{PostgresProjectReader, read_error, set_scope};
use crate::deleted_manuscript::read_deleted_manuscript;
use crate::open_author_action::latest_open_author_action;
use crate::snapshot::CanonicalSnapshotQuery;

impl PostgresProjectReader {
    /// Reads the live tree and the deleted Chapters and Volumes, with the latest Snapshot.
    pub async fn get_manuscript_tree(
        &self,
        scope: &ProjectScope,
    ) -> Result<GetManuscriptTree, ProjectReadError> {
        let client = self.connect().await?;
        client
            .batch_execute("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
            .await
            .map_err(read_error)?;
        let outcome = async {
            set_scope(&*client, scope).await?;
            let Some(project) = client
                .query_opt(
                    "SELECT current_chapter_id IS NULL
                       FROM storyos.projects
                      WHERE owner_user_id = $1::text::uuid
                        AND project_id = $2::text::uuid",
                    &[&scope.owner_user_id.as_ref(), &scope.project_id.as_ref()],
                )
                .await
                .map_err(read_error)?
            else {
                return Ok(GetManuscriptTree::Missing);
            };
            match crate::snapshot::load_latest_canonical_snapshot_query(&*client, scope).await? {
                CanonicalSnapshotQuery::Missing => Ok(GetManuscriptTree::Missing),
                CanonicalSnapshotQuery::Expired => Ok(GetManuscriptTree::SnapshotExpired),
                CanonicalSnapshotQuery::Available(snapshot) => {
                    let (facts, deleted) = tokio::join!(
                        biased;
                        load_live_tree_facts(&*client, scope, snapshot),
                        read_deleted_manuscript(&*client, scope),
                    );
                    let mut facts = facts?;
                    facts.deleted = deleted?;
                    if project.get(/*idx*/ 0) {
                        facts.author_undo_frontier_sequence =
                            latest_open_author_action(&client, scope)
                                .await
                                .map_err(|error| {
                                    ProjectReadError::unavailable(std::io::Error::other(error))
                                })?
                                .map(|frontier| frontier.sequence);
                    }
                    Ok(GetManuscriptTree::Found(Box::new(facts)))
                }
            }
        }
        .await;
        match &outcome {
            Ok(_) => client.batch_execute("COMMIT").await.map_err(read_error)?,
            Err(_) => {
                let _rollback = client.batch_execute("ROLLBACK").await;
            }
        }
        outcome
    }
}

pub(crate) async fn load_live_tree_facts(
    client: &impl GenericClient,
    scope: &ProjectScope,
    snapshot: storyos_application::CanonicalSnapshot,
) -> Result<CanonicalManuscriptTree, ProjectReadError> {
    let tree_revision = client
        .query_one(
            "SELECT tree_revision::text FROM storyos.projects
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid",
            &[&scope.owner_user_id.as_ref(), &scope.project_id.as_ref()],
        )
        .await
        .map_err(read_error)?
        .get::<_, String>(0)
        .parse()
        .map_err(ProjectReadError::unavailable)?;
    // Order by the numeric storage column. A text cast with the same output
    // name changes ORDER BY to text order, and rank 10 comes before rank 2.
    let volume_rows = client
        .query(
            "SELECT manuscript_object_id::text, title
               FROM storyos.manuscript_objects AS volume
              WHERE owner_user_id = $1::text::uuid
                AND project_id = $2::text::uuid
                AND object_kind = 'volume'
                AND NOT EXISTS (
                  SELECT 1 FROM storyos.volume_removal_decisions AS removal
                   WHERE removal.owner_user_id = volume.owner_user_id
                     AND removal.project_id = volume.project_id
                     AND removal.volume_id = volume.manuscript_object_id
                )
              ORDER BY volume.tree_order",
            &[&scope.owner_user_id.as_ref(), &scope.project_id.as_ref()],
        )
        .await
        .map_err(read_error)?;
    let chapter_rows = client
        .query(
            "SELECT parent_volume_id::text, manuscript_object_id::text, title
               FROM storyos.manuscript_objects AS chapter
              WHERE owner_user_id = $1::text::uuid
                AND project_id = $2::text::uuid
                AND object_kind = 'chapter'
                AND parent_volume_id IS NOT NULL
                AND NOT EXISTS (
                  SELECT 1 FROM storyos.chapter_removal_decisions AS removal
                   WHERE removal.owner_user_id = chapter.owner_user_id
                     AND removal.project_id = chapter.project_id
                     AND removal.chapter_id = chapter.manuscript_object_id
                )
              ORDER BY chapter.parent_volume_id, chapter.tree_order",
            &[&scope.owner_user_id.as_ref(), &scope.project_id.as_ref()],
        )
        .await
        .map_err(read_error)?;
    let mut chapters_by_volume = std::collections::BTreeMap::<String, Vec<ChapterNode>>::new();
    for chapter in chapter_rows {
        let volume_id = chapter.get::<_, String>(0);
        let chapters = chapters_by_volume.entry(volume_id).or_default();
        let next_order = chapters.len() as u64 + 1;
        chapters.push(ChapterNode {
            chapter_id: ChapterId::new(chapter.get::<_, String>(1)),
            title: chapter.get(2),
            order: next_order,
        });
    }
    let mut volumes = Vec::with_capacity(volume_rows.len());
    for volume in volume_rows {
        let volume_id = volume.get::<_, String>(0);
        let next_order = volumes.len() as u64 + 1;
        volumes.push(VolumeNode {
            chapters: chapters_by_volume.remove(&volume_id).unwrap_or_default(),
            volume_id: VolumeId::new(volume_id),
            title: volume.get(1),
            order: next_order,
        });
    }
    Ok(CanonicalManuscriptTree {
        snapshot,
        tree_revision,
        volumes,
        author_undo_frontier_sequence: None,
        deleted: DeletedManuscript::default(),
    })
}

#[cfg(test)]
#[path = "manuscript_tree_tests.rs"]
mod tests;
