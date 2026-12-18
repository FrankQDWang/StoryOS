//! The Memory Entries that the final answer of a Run used (ADR 0131). The `finish` call keeps
//! the list `used_memory` of the model in its arguments, and each read of the Run checks each
//! row against the frozen facts of the Run: its Memory Index at the pinned Memory revision, its
//! `read_memory_entry` reads, and its `search_memory` results. The check is a part of the one
//! query of the counted `finish` call, so it adds no query to a Run read or a Conversation read.

use storyos_application::CreateAgentRunError;
use storyos_contracts::AgentRunResultInspect;
use storyos_core::{MemoryEntryType, RunCallPosition};

use crate::agent_run_results::CallResult;
use crate::create_agent_run::agent_run_parse_error;

/// The SQL of the checked rows of the `finish` call with the alias `$finish` of the Run with the
/// alias `$run`, as one JSON list in the order of the list of the model. A row stays when the
/// Run saw its entry: a read, the Memory Index at the pin, or a search result line. A stored
/// call with no list, of the form before ADR 0131, gives an empty list.
macro_rules! memory_use_rows {
    ($run:literal, $finish:literal) => {
        concat!(
            "SELECT COALESCE(jsonb_agg(jsonb_build_object(
                        'memory_entry_id', entry.memory_entry_id::text,
                        'entry_type', COALESCE(reading.entry_type, pinned.entry_type, latest.entry_type),
                        'title', COALESCE(reading.title, pinned.title, latest.title),
                        'sentence', item.value ->> 'sentence', 'read_text', reading.text,
                        'current', latest.state = 'current') ORDER BY item.place), '[]')::text
               FROM jsonb_array_elements(CASE WHEN jsonb_typeof(", $finish, ".arguments -> 'used_memory')
                                               = 'array'
                                              THEN ", $finish, ".arguments -> 'used_memory'
                                              ELSE '[]'::jsonb END)
                    WITH ORDINALITY AS item(value, place)
               JOIN storyos.memory_entry_versions AS entry
                 ON (entry.owner_user_id, entry.project_id) = (", $run, ".owner_user_id, ", $run, ".project_id)
                AND entry.version = 1
                AND entry.entry_number::text = item.value ->> 'entry'
               CROSS JOIN LATERAL (
                 SELECT version.state, version.entry_type, version.title
                   FROM storyos.memory_entry_versions AS version
                  WHERE (version.owner_user_id, version.project_id, version.memory_entry_id) =
                        (entry.owner_user_id, entry.project_id, entry.memory_entry_id)
                  ORDER BY version.version DESC LIMIT 1) AS latest
               LEFT JOIN LATERAL (
                 SELECT version.text, version.entry_type, version.title
                   FROM storyos.memory_entry_reads AS read
                   JOIN storyos.memory_entry_versions AS version
                     ON (version.owner_user_id, version.project_id, version.memory_entry_id,
                         version.version) =
                        (read.owner_user_id, read.project_id, read.memory_entry_id, read.version)
                  WHERE (read.owner_user_id, read.project_id, read.run_id, read.memory_entry_id) =
                        (entry.owner_user_id, entry.project_id, ", $run, ".run_id, entry.memory_entry_id)
                  ORDER BY read.read_at DESC LIMIT 1) AS reading ON TRUE
               LEFT JOIN LATERAL (
                 SELECT version.entry_type, version.title
                   FROM storyos.memory_entry_versions AS version
                  WHERE (version.owner_user_id, version.project_id, version.memory_entry_id) =
                        (entry.owner_user_id, entry.project_id, entry.memory_entry_id)
                    AND version.state = 'current'
                    AND version.memory_revision = (
                      SELECT max(earlier.memory_revision)
                        FROM storyos.memory_entry_versions AS earlier
                       WHERE (earlier.owner_user_id, earlier.project_id, earlier.memory_entry_id) =
                             (entry.owner_user_id, entry.project_id, entry.memory_entry_id)
                         AND earlier.memory_revision <= (
                           SELECT (manifest.payload #>> '{operation_requirement,memory_revision}')::numeric
                             FROM storyos.context_assembly_manifests AS manifest
                            WHERE (manifest.owner_user_id, manifest.project_id, manifest.run_id) =
                                  (", $run, ".owner_user_id, ", $run, ".project_id, ", $run, ".run_id)
                              AND manifest.manifest_role = 'decision'
                            ORDER BY manifest.decision_position LIMIT 1))) AS pinned ON TRUE
              WHERE reading.text IS NOT NULL OR pinned.title IS NOT NULL
                 OR EXISTS (
                   SELECT 1 FROM storyos.tool_calls AS search
                    WHERE (search.owner_user_id, search.project_id, search.run_id) =
                          (", $run, ".owner_user_id, ", $run, ".project_id, ", $run, ".run_id)
                      AND search.function_name = 'search_memory' AND search.state = 'settled'
                      AND strpos(search.result_text,
                                 '\"id\":' || entry.entry_number::text || ',\"matched\"') > 0)"
        )
    };
}
pub(crate) use memory_use_rows;

/// The `memory_use` results of the checked rows `rows` of the `finish` call of `decision_id` at
/// `position`. The number of a sentence is its place in the text that the Run read last, by the
/// one sentence rule of the Host (`storyos_core::sentence_number`).
pub(crate) fn memory_uses(
    decision_id: &str,
    position: RunCallPosition,
    rows: &str,
) -> Result<Vec<CallResult>, CreateAgentRunError> {
    let invalid = || agent_run_parse_error(std::io::Error::other("A Memory use row is invalid"));
    let rows: Vec<serde_json::Value> = serde_json::from_str(rows).map_err(agent_run_parse_error)?;
    rows.iter()
        .map(|row| {
            let text = |key: &str| row[key].as_str().map(str::to_owned).ok_or_else(invalid);
            let entry_type = MemoryEntryType::parse(&text("entry_type")?).ok_or_else(invalid)?;
            let sentence = text("sentence")?;
            // The text of the version that the Run read last, when it read the entry.
            let sentence_number = (row["read_text"].as_str())
                .and_then(|read| storyos_core::sentence_number(read, &sentence));
            let used = AgentRunResultInspect::MemoryUse {
                decision_id: decision_id.to_owned(),
                memory_entry_id: text("memory_entry_id")?,
                entry_type: storyos_application::memory_entry_type_inspect(entry_type),
                title: text("title")?,
                sentence,
                sentence_number,
                current: row["current"].as_bool().ok_or_else(invalid)?,
            };
            Ok((position, used))
        })
        .collect()
}

#[cfg(test)]
#[path = "agent_run_memory_uses_tests.rs"]
mod tests;
