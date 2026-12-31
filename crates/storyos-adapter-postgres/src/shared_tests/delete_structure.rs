//! The shared test support from `delete_structure_tests.rs`.

use crate::PostgresProjectReader;
use crate::shared_tests::command_sequence_structure::{
    DELETE_CHAPTER, DELETE_VOLUME, RESTORE_MANUSCRIPT_OBJECT, delete_chapter, delete_volume,
    named_call, restore_manuscript_object,
};
use crate::statement_cache::Client;
use storyos_application::{
    ChapterId, DeleteChapterInput, DeleteChapterSettlement, DeleteVolumeInput,
    DeleteVolumeSettlement, ProjectScope, RestoreManuscriptObjectInput,
    RestoreManuscriptObjectSettlement, VolumeId,
};

/// Settles one Delete Volume whose ids derive from the four hex digits `suffix`.
pub(crate) async fn settle_delete_volume(
    store: &PostgresProjectReader,
    scope: &ProjectScope,
    suffix: &str,
    volume_id: &str,
    expected_tree_revision: u64,
) -> DeleteVolumeSettlement {
    let input = DeleteVolumeInput {
        volume_id: VolumeId::new(volume_id),
        expected_tree_revision,
    };
    let call = named_call(store, scope, suffix, &DELETE_VOLUME, input).await;
    delete_volume(store, &call).await.unwrap()
}

/// Settles one Delete Chapter whose ids derive from the four hex digits `suffix`.
pub(crate) async fn settle_delete_chapter(
    store: &PostgresProjectReader,
    scope: &ProjectScope,
    suffix: &str,
    chapter_id: &str,
    expected_tree_revision: u64,
) -> DeleteChapterSettlement {
    let input = DeleteChapterInput {
        chapter_id: ChapterId::new(chapter_id),
        expected_tree_revision,
    };
    let call = named_call(store, scope, suffix, &DELETE_CHAPTER, input).await;
    delete_chapter(store, &call).await.unwrap()
}

/// Settles one restore whose ids derive from the four hex digits `suffix`.
pub(crate) async fn settle_restore(
    store: &PostgresProjectReader,
    scope: &ProjectScope,
    suffix: &str,
    manuscript_object_id: &str,
    expected_tree_revision: u64,
) -> RestoreManuscriptObjectSettlement {
    let input = RestoreManuscriptObjectInput {
        manuscript_object_id: manuscript_object_id.to_owned(),
        expected_tree_revision,
    };
    let call = named_call(store, scope, suffix, &RESTORE_MANUSCRIPT_OBJECT, input).await;
    restore_manuscript_object(store, &call).await.unwrap()
}

/// Deletes `chapter_id` at the tree revision that the Project has now.
pub(crate) async fn delete_chapter_now(
    store: &PostgresProjectReader,
    admin: &Client,
    scope: &ProjectScope,
    suffix: &str,
    chapter_id: &str,
) {
    let tree_revision: i64 = admin
        .query_one(
            "SELECT tree_revision FROM storyos.projects WHERE project_id = $1::text::uuid",
            &[&scope.project_id.as_ref()],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    let revision = u64::try_from(tree_revision).unwrap();
    settle_delete_chapter(store, scope, suffix, chapter_id, revision).await;
}
