//! The sources of a Memory Entry at the time of a read (issue 2801). The version of an entry names
//! each source Chapter and Project Conversation. The pass that wrote a version names its
//! observations, and the capture of an observation has the Revision of the Chapter that it read.

use std::collections::HashMap;

use storyos_application::ProjectScope;
use storyos_core::{ChapterTitle, MemoryEntrySource, MemoryFlagSource, MemorySourceReference};

use crate::listed_chapters::live_chapter_titles;
use crate::statement_cache::Client;

type BoxError = Box<dyn std::error::Error + Send + Sync>;

/// Each Revision of a Chapter that a capture read for the text of the entry `memory_entry_id`, one
/// time. Each `part` is the entry, an entry that a merge put into it, or a capture that one of
/// them used. A flag is no source of the text. The path functions return arrays, because a scan of
/// each operation makes the planner expect millions of rows.
const REVISIONS_OF_ENTRY: &str = "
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
    SELECT DISTINCT capture.chapter_id::text, capture.chapter_revision_id::text
      FROM part
      JOIN storyos.memory_captures AS capture
        ON (capture.owner_user_id, capture.project_id, capture.capture_id) =
           ($1::text::uuid, $2::text::uuid, part.capture_id)
     WHERE capture.chapter_id IS NOT NULL
     ORDER BY 1, 2";

/// Each source reference of the last version of the entry `memory_entry_id`, in order, with the
/// Authoritative Revision of its Chapter now, and whether the Project has its Conversation now. An
/// ID that is no UUID names nothing.
const REFERENCES_OF_ENTRY: &str = "
    SELECT source.reference::text,
           (SELECT head.current_revision_id::text FROM storyos.authoritative_heads AS head
             WHERE (head.owner_user_id, head.project_id, head.manuscript_object_id) =
                   ($1::text::uuid, $2::text::uuid,
                    CASE WHEN pg_input_is_valid(source.reference ->> 'chapter_id', 'uuid')
                         THEN (source.reference ->> 'chapter_id')::uuid END)),
           EXISTS (SELECT 1 FROM storyos.project_conversations AS talk
                    WHERE (talk.owner_user_id, talk.project_id, talk.conversation_id) =
                          ($1::text::uuid, $2::text::uuid,
                           CASE WHEN pg_input_is_valid(
                                       source.reference ->> 'conversation_id', 'uuid')
                                THEN (source.reference ->> 'conversation_id')::uuid END))
      FROM (SELECT source_references FROM storyos.memory_entry_versions
             WHERE (owner_user_id, project_id, memory_entry_id) =
                   ($1::text::uuid, $2::text::uuid, $3::text::uuid)
             ORDER BY version DESC LIMIT 1) AS last
     CROSS JOIN LATERAL jsonb_array_elements(last.source_references)
             WITH ORDINALITY AS source(reference, place)
     ORDER BY source.place";

/// The sources of the last version of the entry `memory_entry_id` now, in the order of its
/// references, and the source of its flag `flag` now.
pub(crate) async fn read_sources(
    client: &Client,
    scope: &ProjectScope,
    memory_entry_id: &str,
    flag: Option<&str>,
) -> Result<(Vec<MemoryEntrySource>, Option<MemoryFlagSource>), BoxError> {
    let (owner, project) = (scope.owner_user_id.as_ref(), scope.project_id.as_ref());
    let keys: [&(dyn tokio_postgres::types::ToSql + Sync); 3] =
        [&owner, &project, &memory_entry_id];
    let (captured, references, live) = tokio::join!(
        biased;
        client.query(REVISIONS_OF_ENTRY, &keys),
        client.query(REFERENCES_OF_ENTRY, &keys),
        live_chapter_titles(client, scope),
    );
    let live: HashMap<String, ChapterTitle> = live?.into_iter().collect();
    let mut revisions: HashMap<String, Vec<String>> = HashMap::new();
    for row in captured? {
        (revisions.entry(row.get(0)).or_default()).push(row.get(1));
    }
    let sources = references?.into_iter().filter_map(|row| {
        // A reference in another form is no source, and the entry stays readable.
        Some(match serde_json::from_str(row.get(0)).ok()? {
            MemorySourceReference::Chapter { chapter_id } => MemoryEntrySource::Chapter {
                address: live.get(&chapter_id).map(|title| title.address),
                captured_revision_ids: revisions.remove(&chapter_id).unwrap_or_default(),
                current_revision_id: row.get(1),
            },
            MemorySourceReference::Conversation { .. } => {
                MemoryEntrySource::Conversation { live: row.get(2) }
            }
        })
    });
    let flag = match flag {
        Some(flag) => Some(flag_source(client, scope, &live, flag).await?),
        None => None,
    };
    Ok((sources.collect(), flag))
}

/// The source of a flag now: a Chapter of `live` with its address in the Chapter list, a Project
/// Conversation of the Project, or a source that the Project does not have now.
async fn flag_source(
    client: &Client,
    scope: &ProjectScope,
    live: &HashMap<String, ChapterTitle>,
    source: &str,
) -> Result<MemoryFlagSource, BoxError> {
    let source = serde_json::from_str::<MemorySourceReference>(source).ok();
    Ok(match source {
        Some(MemorySourceReference::Chapter { chapter_id }) => {
            (live.get(&chapter_id)).map_or(MemoryFlagSource::Unavailable, |title| {
                MemoryFlagSource::Chapter {
                    address: title.address,
                    title: title.shown.clone(),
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
