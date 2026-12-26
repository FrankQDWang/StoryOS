use storyos_application::{ProjectCommandError, ProjectScope};
use tokio_postgres::types::ToSql;

use crate::command_sequence::unavailable;

/// Gives the live Volumes `ordered_ids` the storage keys `keys`, which are the present keys of these
/// Volumes in ascending order. A removed Volume keeps its key, so the Undo of its removal restores its
/// position. The first statement moves the keys away, because the index of the keys has no
/// duplicate at any time.
pub(crate) async fn persist_volume_storage_order(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    ordered_ids: &[String],
    keys: &[i64],
) -> Result<(), ProjectCommandError> {
    let owner_user_id = scope.owner_user_id.as_ref();
    let project_id = scope.project_id.as_ref();
    let volumes: [&(dyn ToSql + Sync); 3] = [&owner_user_id, &project_id, &ordered_ids];
    let order: [&(dyn ToSql + Sync); 4] = [&owner_user_id, &project_id, &ordered_ids, &keys];
    let (moved_away, ranked) = tokio::join!(
        biased;
        client.execute(
            "UPDATE storyos.manuscript_objects
                SET tree_order = tree_order + (
                      SELECT max(tree_order) FROM storyos.manuscript_objects
                       WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                         AND object_kind = 'volume'
                    )
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND object_kind = 'volume'
                AND manuscript_object_id = ANY($3::text[]::uuid[])",
            &volumes,
        ),
        client.execute(
            "UPDATE storyos.manuscript_objects AS volume
                SET tree_order = ranked.storage_key
               FROM unnest($3::text[], $4::bigint[]) AS ranked(volume_id, storage_key)
              WHERE volume.owner_user_id = $1::text::uuid AND volume.project_id = $2::text::uuid
                AND volume.object_kind = 'volume'
                AND volume.manuscript_object_id = ranked.volume_id::uuid",
            &order,
        ),
    );
    let live = ordered_ids.len() as u64;
    if moved_away.map_err(unavailable)? != live || ranked.map_err(unavailable)? != live {
        return Err(unavailable("live Volume set changed under FOR UPDATE"));
    }
    Ok(())
}
