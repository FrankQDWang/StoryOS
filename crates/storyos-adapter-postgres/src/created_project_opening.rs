//! How a new Project opens: its first Chapter, and the stored form of the Activity `project_created`
//! (ADR 0156).

use serde_json::{Value, json};
use storyos_application::{
    CreateProjectCommand, CreateProjectError, FirstChapterTitles, ProjectCommandError,
};
use uuid::Uuid;

use super::*;
use crate::command_sequence::one_row;
use crate::create_volume::insert_volume;

/// Writes the first Volume of a new Project and its one Chapter, and opens that Chapter. The two are
/// part of the Project, so they get no Author Action, no commit, and no Receipt of their own, and
/// they do not move the tree revision (ADR 0156).
pub(crate) async fn insert_first_chapter(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    titles: &FirstChapterTitles,
) -> Result<ChapterId, ProjectCommandError> {
    let volume_id = Uuid::now_v7().to_string();
    let chapter_id = Uuid::now_v7().to_string();
    let revision_id = Uuid::now_v7().to_string();
    let volume = insert_volume(client, scope, &volume_id, &titles.volume).await;
    one_row(volume, "the first Volume has no row")?;
    crate::create_chapter::insert_chapter(
        client,
        scope,
        (&volume_id, /*tree_order*/ 1),
        &chapter_id,
        &revision_id,
        &Uuid::now_v7().to_string(),
        &titles.chapter,
    )
    .await?;
    let opened = client
        .execute(
            "UPDATE storyos.projects SET current_chapter_id = $3::text::uuid
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &chapter_id,
            ],
        )
        .await;
    one_row(opened, "the new Project has no row")?;
    Ok(ChapterId::new(chapter_id))
}

/// The complete payload of `project_created`: an empty Project, or one that opens on its first Chapter.
pub(crate) fn project_created_payload(title: &str, first_chapter_id: Option<&ChapterId>) -> Value {
    match first_chapter_id {
        None => json!({ "kind": "project_created", "open_kind": "empty", "title": title }),
        Some(chapter_id) => json!({
            "kind": "project_created",
            "open_kind": "current_chapter",
            "title": title,
            "chapter_id": chapter_id.as_ref(),
        }),
    }
}

/// The first Chapter of the stored payload, for an exact retry of `command`. The digest binds the
/// titles, so the payload has a first Chapter exactly when the command asks for one. Each other form
/// is damaged evidence.
pub(crate) fn read_project_created_payload(
    stored: &str,
    command: &CreateProjectCommand,
) -> Result<Option<ChapterId>, CreateProjectError> {
    let payload: Value = serde_json::from_str(stored)
        .map_err(|error| CreateProjectError::Unavailable(Box::new(error)))?;
    let first_chapter_id = payload["chapter_id"]
        .as_str()
        .filter(|chapter_id| Uuid::parse_str(chapter_id).is_ok())
        .map(ChapterId::new);
    if first_chapter_id.is_some() != command.first_chapter.is_some()
        || payload != project_created_payload(&command.title, first_chapter_id.as_ref())
    {
        return Err(CreateProjectError::Unavailable(Box::new(
            std::io::Error::other("The original Create Project evidence is invalid"),
        )));
    }
    Ok(first_chapter_id)
}
