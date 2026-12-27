use storyos_application::{ProjectCommandError, ProjectScope};
use tokio_postgres::types::ToSql;

use crate::command_sequence::unavailable;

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

/// Gives the siblings their keys in the new order. A removed sibling keeps its key, so the Undo of its
/// removal restores its place. The first statement moves the keys above each key of the Project,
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
