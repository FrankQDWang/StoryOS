//! The read of the delete marks of a capture and of a consolidation pass (ADR 0094).

use storyos_application::ProjectScope;
use storyos_core::{MemoryDeleteMark, MemoryEntryType};

use crate::memory_entries::{author_part, invalid};

/// The marks of the entries that the author deleted, newest first (ADR 0094). A mark is
/// the last version of an entry with the state `deleted`. Its cause is a delete by the author. A
/// capture and the consolidation pass of S7-D4b read the marks. The read takes no lock. A delete
/// writes the origin `author_request`, so the origin of the deleted entry is the origin of the
/// version before the mark (ADR 0101). A mark does not apply to the title of a current entry of the
/// same type and class (ADR 0171).
pub(crate) async fn read_delete_marks(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
) -> Result<Vec<MemoryDeleteMark>, Box<dyn std::error::Error + Send + Sync>> {
    let causes = storyos_core::MEMORY_DELETE_MARK_CAUSES;
    let rows = client
        .query(
            "WITH latest AS (
                 SELECT DISTINCT ON (memory_entry_id) *
                   FROM storyos.memory_entry_versions
                  WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                  ORDER BY memory_entry_id, memory_revision DESC),
             mark AS (
                 SELECT latest.*,
                        COALESCE((SELECT prior.origin
                                    FROM storyos.memory_entry_versions AS prior
                                   WHERE (prior.owner_user_id, prior.project_id,
                                          prior.memory_entry_id) =
                                         (latest.owner_user_id, latest.project_id,
                                          latest.memory_entry_id)
                                     AND prior.memory_revision < latest.memory_revision
                                   ORDER BY prior.memory_revision DESC
                                   LIMIT 1), origin) AS deleted_origin
                   FROM latest
                  WHERE state = 'deleted' AND cause->>'kind' = ANY($3::text[]))
             SELECT entry_type, title, description, deleted_origin
               FROM mark
              WHERE NOT EXISTS (
                  SELECT 1 FROM latest AS named
                   WHERE named.state = 'current'
                     AND (named.entry_type, btrim(named.title)) = (mark.entry_type, btrim(mark.title))
                     AND (mark.entry_type <> 'character'
                          OR (named.origin = 'author_request') =
                             (mark.deleted_origin = 'author_request')))
              ORDER BY memory_revision DESC",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &causes.as_slice(),
            ],
        )
        .await?;
    rows.iter()
        .map(|row| {
            let entry_type = MemoryEntryType::parse(row.get(0))
                .ok_or_else(|| invalid("A Memory Entry type is invalid"))?;
            Ok(MemoryDeleteMark {
                entry_type,
                title: row.get(1),
                description: row.get(2),
                author_part: author_part(entry_type, row.get(3))?,
            })
        })
        .collect()
}
