//! The Chapters and the Volumes that the author deleted and can restore.

use std::collections::BTreeMap;

use storyos_application::{
    ChapterId, DeletedChapter, DeletedManuscript, DeletedVolume, ProjectReadError, ProjectScope,
    VolumeId,
};

use crate::listed_chapters::read_removed_chapters;
use crate::read_error;
use crate::statement_cache::GenericClient;

/// Reads each deleted Chapter and each deleted Volume, with the latest delete first. The time of a
/// delete is the time of its Receipt.
///
/// The Undo of a creation also removes its item, and that item is not in the result. It holds nothing:
/// the Undo takes the latest open Author Action, so it takes each edit and each Acceptance in the
/// Chapter back before the creation.
pub(crate) async fn read_deleted_manuscript(
    client: &impl GenericClient,
    scope: &ProjectScope,
) -> Result<DeletedManuscript, ProjectReadError> {
    let project: [&(dyn tokio_postgres::types::ToSql + Sync); 2] =
        [&scope.owner_user_id.as_ref(), &scope.project_id.as_ref()];
    let (items, chapters) = tokio::join!(
        biased;
        client.query(
            "SELECT placed.id::text, placed.parent_volume_id::text, placed.title,
                    placed.next_id::text,
                    to_char(placed.deleted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')
               FROM (
                 SELECT item.manuscript_object_id AS id, item.parent_volume_id, item.title,
                        receipt.created_at AS deleted_at,
                        lead(item.manuscript_object_id) OVER (
                          PARTITION BY item.object_kind, item.parent_volume_id
                              ORDER BY item.tree_order) AS next_id
                   FROM storyos.manuscript_objects AS item
                   LEFT JOIN (
                     SELECT chapter_id AS object_id, receipt_id
                       FROM storyos.chapter_removal_decisions
                      WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                     UNION ALL
                     SELECT volume_id, receipt_id
                       FROM storyos.volume_removal_decisions
                      WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                   ) AS removal ON removal.object_id = item.manuscript_object_id
                   LEFT JOIN storyos.domain_receipts AS receipt
                     ON (receipt.owner_user_id, receipt.project_id, receipt.receipt_id) =
                        (item.owner_user_id, item.project_id, removal.receipt_id)
                  WHERE item.owner_user_id = $1::text::uuid AND item.project_id = $2::text::uuid
                    AND (item.object_kind = 'volume' OR item.parent_volume_id IS NOT NULL)
                    AND (removal.object_id IS NULL
                         OR receipt.command_kind IN ('deleteChapter', 'deleteVolume'))
               ) AS placed
              WHERE placed.deleted_at IS NOT NULL
              ORDER BY placed.deleted_at DESC",
            &project,
        ),
        read_removed_chapters(client, scope),
    );
    let mut lengths: BTreeMap<String, u64> = (chapters?.into_iter())
        .map(|chapter| (chapter.entry.chapter_id, chapter.entry.length))
        .collect();
    let mut deleted = DeletedManuscript::default();
    for item in items.map_err(read_error)? {
        let id: String = item.get(/*idx*/ 0);
        let title = item.get(/*idx*/ 2);
        let next: Option<String> = item.get(/*idx*/ 3);
        match item.get::<_, Option<String>>(/*idx*/ 1) {
            Some(volume_id) => deleted.chapters.push(DeletedChapter {
                character_count: lengths.remove(&id).unwrap_or_default(),
                chapter_id: ChapterId::new(id),
                volume_id: VolumeId::new(volume_id),
                title,
                deleted_at: item.get(/*idx*/ 4),
                next_chapter_id: next.map(ChapterId::new),
            }),
            None => deleted.volumes.push(DeletedVolume {
                volume_id: VolumeId::new(id),
                title,
                next_volume_id: next.map(VolumeId::new),
            }),
        }
    }
    Ok(deleted)
}
