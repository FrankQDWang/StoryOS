//! The sources of a Memory Entry at the time of a read (issue 2801). The version of an entry names
//! each source Chapter and Project Conversation. The pass that wrote a version names its
//! observations, and the capture of an observation has the Revision or the Runs that it read.

use std::collections::HashMap;

use storyos_application::ProjectScope;
use storyos_core::{MemoryEntrySource, MemoryFlagSource, MemorySourceReference, MemorySourceText};

use crate::listed_chapters::live_chapter_titles;
use crate::statement_cache::Client;

type BoxError = Box<dyn std::error::Error + Send + Sync>;

/// One source of an entry as the store has it.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum StoredSource {
    Chapter {
        chapter_id: String,
        /// The Revision that the last capture of the Chapter for the entry read.
        revision_id: Option<String>,
        /// The Authoritative Revision now.
        head_revision_id: Option<String>,
    },
    Conversation {
        conversation_id: String,
        /// Whether the Project has the Conversation now.
        live: bool,
        runs: Vec<(String, String)>,
    },
}

/// Each capture that the text of the entry `memory_entry_id` comes from, in the order of their
/// starts. Each `part` is the entry, an entry that a merge put into it, or a capture that one of
/// them used. A flag is no source of the text. The path functions return arrays, because a scan of
/// each operation makes the planner expect millions of rows.
const CAPTURES_OF_ENTRY: &str = "
    WITH RECURSIVE part(entry_number, capture_id) AS (
      (SELECT entry_number::numeric, NULL::uuid
         FROM storyos.memory_entry_versions
        WHERE (owner_user_id, project_id, memory_entry_id) =
              ($1::text::uuid, $2::text::uuid, $3::text::uuid)
        LIMIT 1)
       UNION
      SELECT found.entry_number, found.capture_id
        FROM part
        JOIN storyos.memory_entry_versions AS version
          ON (version.owner_user_id, version.project_id, version.entry_number) =
             ($1::text::uuid, $2::text::uuid, part.entry_number)
        JOIN storyos.memory_consolidation_passes AS pass
          ON (pass.owner_user_id, pass.project_id, pass.pass_id) =
             ($1::text::uuid, $2::text::uuid, (version.cause ->> 'pass_id')::uuid)
       CROSS JOIN LATERAL jsonb_path_query_array(pass.operations,
               '$[*] ? (@.entry == $entry && @.operation.action != \"flag_conflict\").operation',
               jsonb_build_object('entry', part.entry_number)) AS used
       CROSS JOIN LATERAL (
               SELECT (number #>> '{}')::numeric, NULL::uuid
                 FROM jsonb_array_elements(
                        jsonb_path_query_array(used, '$[*].entries[*]')) AS number
                UNION ALL
               SELECT NULL, (pass.observations -> ((number #>> '{}')::int - 1) ->> 0)::uuid
                 FROM jsonb_array_elements(
                        jsonb_path_query_array(used, '$[*].observations[*]')) AS number
             ) AS found(entry_number, capture_id))
    SELECT capture.chapter_id::text, capture.chapter_revision_id::text,
           capture.conversation_id::text, capture.first_run_id::text, capture.last_run_id::text
      FROM part
      JOIN storyos.memory_captures AS capture
        ON (capture.owner_user_id, capture.project_id, capture.capture_id) =
           ($1::text::uuid, $2::text::uuid, part.capture_id)
     ORDER BY capture.started_at, capture.capture_id";

/// Each source reference of the last version of the entry `memory_entry_id`, in order, with the
/// Authoritative Revision of its Chapter now, and whether the Project has its Conversation now.
const REFERENCES_OF_ENTRY: &str = "
    SELECT source.reference::text,
           (SELECT head.current_revision_id::text FROM storyos.authoritative_heads AS head
             WHERE (head.owner_user_id, head.project_id, head.manuscript_object_id) =
                   ($1::text::uuid, $2::text::uuid, (source.reference ->> 'chapter_id')::uuid)),
           EXISTS (SELECT 1 FROM storyos.project_conversations AS talk
                    WHERE (talk.owner_user_id, talk.project_id, talk.conversation_id) =
                          ($1::text::uuid, $2::text::uuid,
                           (source.reference ->> 'conversation_id')::uuid))
      FROM (SELECT source_references FROM storyos.memory_entry_versions
             WHERE (owner_user_id, project_id, memory_entry_id) =
                   ($1::text::uuid, $2::text::uuid, $3::text::uuid)
             ORDER BY version DESC LIMIT 1) AS last
     CROSS JOIN LATERAL jsonb_array_elements(last.source_references)
             WITH ORDINALITY AS source(reference, place)
     ORDER BY source.place";

/// The sources of the last version of the entry `memory_entry_id`, in the order of its references,
/// with what its captures read. The reference of an entry of the author has the Run of the request.
pub(crate) async fn stored_sources(
    client: &Client,
    scope: &ProjectScope,
    memory_entry_id: &str,
) -> Result<Vec<StoredSource>, BoxError> {
    let (owner, project) = (scope.owner_user_id.as_ref(), scope.project_id.as_ref());
    let keys: [&(dyn tokio_postgres::types::ToSql + Sync); 3] =
        [&owner, &project, &memory_entry_id];
    let (captures, references) = tokio::join!(
        biased;
        client.query(CAPTURES_OF_ENTRY, &keys),
        client.query(REFERENCES_OF_ENTRY, &keys),
    );
    let mut revisions: HashMap<String, String> = HashMap::new();
    let mut runs: HashMap<String, Vec<(String, String)>> = HashMap::new();
    for capture in captures? {
        match capture.get::<_, Option<String>>(0) {
            // The last capture of a Chapter gives its Revision.
            Some(chapter_id) => {
                revisions.insert(chapter_id, capture.get(1));
            }
            None => {
                (runs.entry(capture.get(2)).or_default()).push((capture.get(3), capture.get(4)))
            }
        }
    }
    let sources = references?.into_iter().filter_map(|row| {
        // A reference in another form is no source, and the entry stays readable.
        Some(match serde_json::from_str(row.get(0)).ok()? {
            MemorySourceReference::Chapter { chapter_id } => StoredSource::Chapter {
                revision_id: revisions.remove(&chapter_id),
                head_revision_id: row.get(1),
                chapter_id,
            },
            MemorySourceReference::Conversation {
                conversation_id,
                run_id,
                ..
            } => StoredSource::Conversation {
                live: row.get(2),
                runs: match run_id {
                    Some(run_id) => vec![(run_id.clone(), run_id)],
                    None => runs.remove(&conversation_id).unwrap_or_default(),
                },
                conversation_id,
            },
        })
    });
    Ok(sources.collect())
}

/// The sources of the entry `memory_entry_id` now.
pub(crate) async fn read_sources(
    client: &Client,
    scope: &ProjectScope,
    memory_entry_id: &str,
) -> Result<Vec<MemoryEntrySource>, BoxError> {
    let (stored, live) = tokio::join!(
        biased;
        stored_sources(client, scope, memory_entry_id),
        live_chapter_titles(client, scope),
    );
    let addresses: HashMap<String, i64> = (live?.into_iter())
        .map(|(chapter_id, title)| (chapter_id, title.address))
        .collect();
    let sources = stored?.into_iter().map(|source| match source {
        StoredSource::Chapter {
            chapter_id,
            revision_id,
            head_revision_id,
        } => match addresses.get(&chapter_id) {
            Some(&address) => MemoryEntrySource::Chapter {
                address,
                text: match revision_id {
                    None => MemorySourceText::NotRecorded,
                    read if read == head_revision_id => MemorySourceText::Same,
                    Some(_) => MemorySourceText::Changed,
                },
            },
            None => MemoryEntrySource::MissingChapter,
        },
        StoredSource::Conversation {
            conversation_id,
            live: true,
            runs,
        } => MemoryEntrySource::Conversation {
            conversation_id,
            runs,
        },
        StoredSource::Conversation { live: false, .. } => MemoryEntrySource::MissingConversation,
    });
    Ok(sources.collect())
}

/// The source of a flag now: a live Chapter with its address in the Chapter list, a Project
/// Conversation of the Project, or a source that the Project does not have now.
pub(crate) async fn flag_source(
    client: &Client,
    scope: &ProjectScope,
    source: &str,
) -> Result<MemoryFlagSource, BoxError> {
    let source = serde_json::from_str::<MemorySourceReference>(source).ok();
    Ok(match source {
        Some(MemorySourceReference::Chapter { chapter_id }) => {
            let chapters = live_chapter_titles(client, scope).await?;
            (chapters.into_iter())
                .find(|(live, _)| *live == chapter_id)
                .map_or(MemoryFlagSource::Unavailable, |(_, title)| {
                    MemoryFlagSource::Chapter {
                        address: title.address,
                        title: title.shown,
                    }
                })
        }
        Some(MemorySourceReference::Conversation {
            conversation_id, ..
        }) => {
            let found = client
                .query_opt(
                    "SELECT 1 FROM storyos.project_conversations
                      WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                        AND conversation_id::text = $3",
                    &[
                        &scope.owner_user_id.as_ref(),
                        &scope.project_id.as_ref(),
                        &conversation_id,
                    ],
                )
                .await?;
            match found {
                Some(_) => MemoryFlagSource::Conversation,
                None => MemoryFlagSource::Unavailable,
            }
        }
        None => MemoryFlagSource::Unavailable,
    })
}

#[cfg(test)]
#[path = "memory_entry_sources_tests.rs"]
mod tests;
