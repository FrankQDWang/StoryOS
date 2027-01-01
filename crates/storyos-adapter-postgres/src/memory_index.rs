//! The read of the Memory Index (ADR 0094).

use storyos_application::ProjectScope;
use storyos_core::{
    AgentRunKind, MemoryEntryOrigin, MemoryEntryType, MemoryIndexEntry, WritingScope,
};

use crate::memory_entries::{entry_origin, intents, invalid, numeric};
use crate::memory_entry_facts::ENTRY_FACTS;

/// The current Memory Entries of the Project at `memory_revision` for a Run of the kind
/// `reader`: for each entry, the version with the highest Memory revision that is not above it,
/// when its state is `current`. The entry is flagged when that version is a flag version
/// (ADR 0094), and it has its current intent when the reader gets the intents.
/// Each entry comes with its origin, and `index_in_scope` gives the Index of a request.
pub(crate) async fn read_memory_index(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    memory_revision: u64,
    reader: AgentRunKind,
) -> Result<Vec<(MemoryEntryOrigin, MemoryIndexEntry)>, Box<dyn std::error::Error + Send + Sync>> {
    let memory_revision_text = memory_revision.to_string();
    let entries: [&(dyn tokio_postgres::types::ToSql + Sync); 3] = [
        &scope.owner_user_id.as_ref(),
        &scope.project_id.as_ref(),
        &memory_revision_text,
    ];
    let statement = format!(
        "SELECT entry_number::text, entry_type, title, description,
                    facts.flag_reason IS NOT NULL, origin, memory_entry_id::text,
                    entry_type = 'character' AND facts.author_text IS NOT NULL
               FROM (SELECT DISTINCT ON (memory_entry_id) *
                       FROM storyos.memory_entry_versions
                      WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                        AND memory_revision <= $3::text::numeric
                      ORDER BY memory_entry_id, memory_revision DESC) AS latest
                    {ENTRY_FACTS}
              WHERE state = 'current'"
    );
    let (intents, rows) = tokio::join!(
        biased;
        intents(client, scope, memory_revision, reader),
        client.query(
            &statement,
            &entries,
        ),
    );
    let (mut intents, rows) = (intents?, rows?);
    rows.iter()
        .map(|row| {
            let entry_type = MemoryEntryType::parse(row.get(1))
                .ok_or_else(|| invalid("A Memory Entry type is invalid"))?;
            let origin = entry_origin(row.get(5))?;
            let entry = MemoryIndexEntry {
                number: numeric(row.get(0))?,
                entry_type,
                title: row.get(2),
                description: row.get(3),
                flagged: row.get(4),
                author_part: storyos_core::memory_author_part(entry_type, origin),
                author_edited: row.get(7),
                intent: intents.remove(row.get::<_, &str>(6)),
            };
            Ok((origin, entry))
        })
        .collect()
}

/// The entries of `read` in the Index of `reader` with the Writing Scope `scope`.
pub(crate) fn index_in_scope(
    read: Vec<(MemoryEntryOrigin, MemoryIndexEntry)>,
    reader: AgentRunKind,
    scope: Option<&WritingScope>,
) -> Vec<MemoryIndexEntry> {
    (read.into_iter())
        .filter_map(|(origin, entry)| entry.for_reader(reader, scope, origin))
        .collect()
}
