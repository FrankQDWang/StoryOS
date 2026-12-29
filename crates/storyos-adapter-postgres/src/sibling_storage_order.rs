use storyos_application::{ProjectCommandError, ProjectScope};
use tokio_postgres::types::ToSql;

use crate::command_sequence::{one_row, unavailable};

/// A new order of the live Volumes of a Project, or of the live Chapters of a Volume.
#[derive(Clone)]
pub(crate) struct SiblingOrder {
    pub(crate) ids: Vec<String>,
    /// The present storage keys of `ids`, in ascending order.
    pub(crate) keys: Vec<i64>,
}

impl SiblingOrder {
    /// Moves the sibling at the place `from` to the place `to`. The first place is 1.
    pub(crate) fn moved(mut self, from: u64, to: u64) -> Self {
        let moved = self.ids.remove((from - 1) as usize);
        self.ids.insert((to - 1) as usize, moved);
        self
    }
}

/// Each Chapter of a Volume in the order of its storage key, also a removed one, because the Undo of its
/// removal restores its place.
#[derive(Default)]
pub(crate) struct VolumeChapters(Vec<StoredChapter>);

pub(crate) struct StoredChapter {
    pub(crate) id: String,
    pub(crate) key: i64,
    pub(crate) removed: bool,
}

/// The storage key of a Chapter that comes into a Volume.
#[derive(Clone)]
pub(crate) struct IncomingChapter {
    /// The key after each Chapter of the Volume.
    pub(crate) key: i64,
    /// The incoming Chapter and each Chapter after it, or None when it comes to the end.
    pub(crate) order: Option<SiblingOrder>,
}

impl VolumeChapters {
    /// `chapters` are in the order of their keys.
    pub(crate) fn new(chapters: impl IntoIterator<Item = StoredChapter>) -> Self {
        Self(chapters.into_iter().collect())
    }

    pub(crate) fn live(&self) -> SiblingOrder {
        let (ids, keys) = (self.0.iter())
            .filter(|chapter| !chapter.removed)
            .map(|chapter| (chapter.id.clone(), chapter.key))
            .unzip();
        SiblingOrder { ids, keys }
    }

    /// The live Chapter at the place `order`. The first place is 1.
    pub(crate) fn live_at(&self, order: u64) -> Option<&str> {
        let mut live = self.0.iter().filter(|chapter| !chapter.removed);
        live.nth((order - 1) as usize)
            .map(|chapter| chapter.id.as_str())
    }

    /// The Chapter directly after `chapter_id`, also a removed one.
    pub(crate) fn next_of(&self, chapter_id: &str) -> Option<&str> {
        let mut after = self.0.iter().skip_while(|chapter| chapter.id != chapter_id);
        after.nth(1).map(|chapter| chapter.id.as_str())
    }

    /// `chapter_id` comes directly before the Chapter `next`, or to the end with no `next`.
    pub(crate) fn incoming(
        &self,
        chapter_id: &str,
        next: Option<&str>,
    ) -> Result<IncomingChapter, ProjectCommandError> {
        let key = self.0.last().map_or(1, |last| last.key + 1);
        let order = match next {
            None => None,
            Some(next) => {
                let at = (self.0.iter().position(|chapter| chapter.id == next))
                    .ok_or_else(|| unavailable("the next Chapter is not in the Volume"))?;
                let moved = &self.0[at..];
                let ids = moved.iter().map(|chapter| chapter.id.clone());
                Some(SiblingOrder {
                    ids: [chapter_id.to_owned()].into_iter().chain(ids).collect(),
                    keys: moved
                        .iter()
                        .map(|chapter| chapter.key)
                        .chain([key])
                        .collect(),
                })
            }
        };
        Ok(IncomingChapter { key, order })
    }
}

/// The storage writes of the new place of a Volume or a Chapter.
pub(crate) enum PlaceWrite {
    Keep,
    Reorder(SiblingOrder),
    ToVolume(String, IncomingChapter),
}

impl PlaceWrite {
    pub(crate) async fn write(
        &self,
        client: &crate::statement_cache::Client,
        scope: &ProjectScope,
        object_id: &str,
    ) -> Result<(), ProjectCommandError> {
        match self {
            Self::Keep => Ok(()),
            Self::Reorder(order) => write_sibling_order(client, scope, order).await,
            Self::ToVolume(volume_id, incoming) => {
                move_to_volume(client, scope, object_id, volume_id, incoming).await
            }
        }
    }
}

/// Moves the Chapter `chapter_id` to the Volume `volume_id`. Its old key stays free.
async fn move_to_volume(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    chapter_id: &str,
    volume_id: &str,
    IncomingChapter { key, order }: &IncomingChapter,
) -> Result<(), ProjectCommandError> {
    let chapter: [&(dyn ToSql + Sync); 5] = [
        &scope.owner_user_id.as_ref(),
        &scope.project_id.as_ref(),
        &chapter_id,
        &volume_id,
        key,
    ];
    let (moved, ordered) = tokio::join!(
        biased;
        client.execute(
            "UPDATE storyos.manuscript_objects
                SET parent_volume_id = $4::text::uuid, tree_order = $5
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND manuscript_object_id = $3::text::uuid AND object_kind = 'chapter'",
            &chapter,
        ),
        write_incoming_order(client, scope, order.as_ref()),
    );
    one_row(moved, "the moved Chapter changed under FOR UPDATE")?;
    ordered
}

/// Gives the Chapters from an incoming one on their keys. None: it came to the end with its key.
pub(crate) async fn write_incoming_order(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    order: Option<&SiblingOrder>,
) -> Result<(), ProjectCommandError> {
    match order {
        Some(order) => write_sibling_order(client, scope, order).await,
        None => Ok(()),
    }
}

/// Gives the siblings their keys in the new order. In a reorder a removed sibling keeps its key, so
/// the Undo of its removal restores its place. The first statement moves the keys above each key of the Project,
/// because the index of the keys has no duplicate at any time.
pub(crate) async fn write_sibling_order(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    SiblingOrder { ids, keys }: &SiblingOrder,
) -> Result<(), ProjectCommandError> {
    let owner_user_id = scope.owner_user_id.as_ref();
    let project_id = scope.project_id.as_ref();
    let siblings: [&(dyn ToSql + Sync); 3] = [&owner_user_id, &project_id, ids];
    let order: [&(dyn ToSql + Sync); 4] = [&owner_user_id, &project_id, ids, keys];
    let (moved_away, ranked) = tokio::join!(
        biased;
        client.execute(
            "UPDATE storyos.manuscript_objects
                SET tree_order = tree_order + (
                      SELECT max(tree_order) FROM storyos.manuscript_objects
                       WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                    )
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND manuscript_object_id = ANY($3::text[]::uuid[])",
            &siblings,
        ),
        client.execute(
            "UPDATE storyos.manuscript_objects AS sibling
                SET tree_order = ranked.storage_key
               FROM unnest($3::text[], $4::bigint[]) AS ranked(object_id, storage_key)
              WHERE sibling.owner_user_id = $1::text::uuid
                AND sibling.project_id = $2::text::uuid
                AND sibling.manuscript_object_id = ranked.object_id::uuid",
            &order,
        ),
    );
    let live = ids.len() as u64;
    if moved_away.map_err(unavailable)? != live || ranked.map_err(unavailable)? != live {
        return Err(unavailable("the live siblings changed under FOR UPDATE"));
    }
    Ok(())
}
