use storyos_application::{ProjectCommandError, ProjectScope};
use tokio_postgres::types::ToSql;

use crate::command_sequence::unavailable;

/// Gives the live Chapters `ids` of the Volume the orders 1 to n. The first statement moves each
/// order away, because the index of the orders has no duplicate at any time.
pub(crate) async fn write_chapter_order(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    parent_volume_id: &str,
    ids: &[String],
) -> Result<(), ProjectCommandError> {
    let owner_user_id = scope.owner_user_id.as_ref();
    let project_id = scope.project_id.as_ref();
    let volume: [&(dyn ToSql + Sync); 3] = [&owner_user_id, &project_id, &parent_volume_id];
    let order: [&(dyn ToSql + Sync); 4] = [&owner_user_id, &project_id, &ids, &parent_volume_id];
    let (moved_away, ranked) = tokio::join!(
        biased;
        client.execute(
            "UPDATE storyos.manuscript_objects
                SET tree_order = tree_order + 1000000
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND object_kind = 'chapter' AND parent_volume_id = $3::text::uuid",
            &volume,
        ),
        client.execute(
            "UPDATE storyos.manuscript_objects AS chapter
                SET tree_order = ranked.tree_order
               FROM unnest($3::text[]) WITH ORDINALITY AS ranked(chapter_id, tree_order)
              WHERE chapter.owner_user_id = $1::text::uuid AND chapter.project_id = $2::text::uuid
                AND chapter.manuscript_object_id = ranked.chapter_id::uuid
                AND chapter.object_kind = 'chapter' AND chapter.parent_volume_id = $4::text::uuid",
            &order,
        ),
    );
    moved_away.map_err(unavailable)?;
    if ranked.map_err(unavailable)? != ids.len() as u64 {
        return Err(unavailable("live Chapter set changed under FOR UPDATE"));
    }
    Ok(())
}
