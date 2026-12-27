//! The shared test support from `create_structure_tests.rs`.

use storyos_application::{Chapter, ChapterId, OpenChapter, ProjectReadError, ProjectScope};

/// The Chapter `chapter_id` when it is the current Chapter of the Project of `scope`.
pub(crate) async fn current_chapter(
    reader: &crate::PostgresProjectReader,
    scope: &ProjectScope,
    chapter_id: &ChapterId,
) -> Result<Option<Chapter>, ProjectReadError> {
    let Some(project) = reader.read_project(scope).await? else {
        return Ok(None);
    };
    if project.project.current_chapter_id.as_ref() != Some(chapter_id) {
        return Ok(None);
    }
    Ok(match reader.open_chapter(scope, chapter_id).await? {
        OpenChapter::Found(chapter) => Some(*chapter),
        OpenChapter::Missing => None,
        OpenChapter::SnapshotExpired => panic!("the Snapshot of the Project is current"),
    })
}
