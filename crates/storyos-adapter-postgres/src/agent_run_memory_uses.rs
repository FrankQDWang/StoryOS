//! The Memory Entries that the final answer of a Run used (ADR 0131). The `finish` call keeps
//! the list `used_memory` of the model in its arguments, and each read of the Run checks each
//! row against the frozen facts of the Run: its `read_memory_entry` reads and the Memory at its
//! pinned Memory revision. The check is a part of the one query of the counted `finish` call, so
//! it adds no query to a Run read or a Conversation read.

use storyos_application::CreateAgentRunError;
use storyos_contracts::AgentRunResultInspect;
use storyos_core::{MemoryEntryType, RunCallPosition};

use crate::agent_run_results::CallResult;
use crate::create_agent_run::agent_run_parse_error;

/// The SQL of the checked rows of the counted `finish` call with the alias `$finish` of the Run
/// with the alias `$run`, as one JSON list in the order of the list of the model. A row stays
/// when the Run read its entry, or when the entry was current at the Memory pin of the Run. The
/// type, the title, and the text are of the version that the Run read last, or of the version at
/// the pin; only `current` is of the time of the read. A stored call with no list, of the form
/// before ADR 0131, gives an empty list.
macro_rules! memory_use_rows {
    ($run:literal, $finish:literal) => {
        concat!(
            "SELECT COALESCE(jsonb_agg(jsonb_build_object(
                        'memory_entry_id', entry.memory_entry_id::text,
                        'entry_type', COALESCE(reading.entry_type, pinned.entry_type),
                        'title', COALESCE(reading.title, pinned.title),
                        'version', COALESCE(reading.version, pinned.version),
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
                AND entry.entry_number = (item.value ->> 'entry')::numeric
               CROSS JOIN LATERAL (
                 SELECT version.state
                   FROM storyos.memory_entry_versions AS version
                  WHERE (version.owner_user_id, version.project_id, version.memory_entry_id) =
                        (entry.owner_user_id, entry.project_id, entry.memory_entry_id)
                  ORDER BY version.version DESC LIMIT 1) AS latest
               LEFT JOIN LATERAL (
                 SELECT version.text, version.entry_type, version.title, version.version
                   FROM storyos.memory_entry_reads AS read
                   JOIN storyos.tool_calls AS call
                     ON (call.owner_user_id, call.project_id, call.tool_call_id) =
                        (read.owner_user_id, read.project_id, read.tool_call_id)
                   JOIN storyos.memory_entry_versions AS version
                     ON (version.owner_user_id, version.project_id, version.memory_entry_id,
                         version.version) =
                        (read.owner_user_id, read.project_id, read.memory_entry_id, read.version)
                  WHERE (read.owner_user_id, read.project_id, read.run_id, read.memory_entry_id) =
                        (entry.owner_user_id, entry.project_id, ", $run, ".run_id, entry.memory_entry_id)
                  ORDER BY read.read_at DESC, call.decision_position DESC, call.call_position DESC
                  LIMIT 1) AS reading ON TRUE
               LEFT JOIN LATERAL (
                 SELECT version.state, version.entry_type, version.title, version.version
                   FROM storyos.memory_entry_versions AS version
                  WHERE (version.owner_user_id, version.project_id, version.memory_entry_id) =
                        (entry.owner_user_id, entry.project_id, entry.memory_entry_id)
                    AND version.memory_revision <= (
                      SELECT (manifest.payload #>> '{operation_requirement,memory_revision}')::numeric
                        FROM storyos.context_assembly_manifests AS manifest
                       WHERE (manifest.owner_user_id, manifest.project_id, manifest.run_id) =
                             (", $run, ".owner_user_id, ", $run, ".project_id, ", $run, ".run_id)
                         AND manifest.manifest_role = 'decision'
                       ORDER BY manifest.decision_position LIMIT 1)
                  ORDER BY version.memory_revision DESC LIMIT 1) AS at_pin ON TRUE
               LEFT JOIN LATERAL (
                 SELECT at_pin.entry_type, at_pin.title, at_pin.version WHERE at_pin.state = 'current') AS pinned
                 ON TRUE
              WHERE reading.text IS NOT NULL OR at_pin.state = 'current'"
        )
    };
}
pub(crate) use memory_use_rows;

/// The first checked row of one Memory Entry.
pub(crate) struct EntryUse {
    pub(crate) row: serde_json::Value,
    /// The sentence, with its number, of the first row of the entry whose sentence the text that the
    /// Run read last has, by the one sentence rule of the Host (`storyos_core::used_sentence`).
    pub(crate) sentence: Option<(u32, String)>,
}

fn invalid_row() -> CreateAgentRunError {
    agent_run_parse_error(std::io::Error::other("A Memory use row is invalid"))
}

/// One use for each entry of the checked rows `rows`, in the order of its first row.
pub(crate) fn entry_uses(rows: &str) -> Result<Vec<EntryUse>, CreateAgentRunError> {
    let rows: Vec<serde_json::Value> = serde_json::from_str(rows).map_err(agent_run_parse_error)?;
    let mut uses: Vec<EntryUse> = Vec::new();
    for row in rows {
        let sentence = row["read_text"].as_str().and_then(|read| {
            let (number, found) = storyos_core::used_sentence(read, row["sentence"].as_str()?)?;
            Some((number, found.to_owned()))
        });
        let known =
            (uses.iter_mut()).find(|known| known.row["memory_entry_id"] == row["memory_entry_id"]);
        match known {
            Some(known) => known.sentence = known.sentence.take().or(sentence),
            None => uses.push(EntryUse { row, sentence }),
        }
    }
    Ok(uses)
}

/// The `memory_use` results of the checked rows `rows` of the `finish` call of `decision_id` at
/// `position`: one result for each entry (`entry_uses`).
pub(crate) fn memory_uses(
    decision_id: &str,
    position: RunCallPosition,
    rows: &str,
) -> Result<Vec<CallResult>, CreateAgentRunError> {
    (entry_uses(rows)?.into_iter())
        .map(|EntryUse { row, sentence }| {
            let text = |key: &str| row[key].as_str().map(str::to_owned).ok_or_else(invalid_row);
            let entry_type =
                MemoryEntryType::parse(&text("entry_type")?).ok_or_else(invalid_row)?;
            let (sentence_number, sentence) = sentence.unzip();
            let used = AgentRunResultInspect::MemoryUse {
                decision_id: decision_id.to_owned(),
                memory_entry_id: text("memory_entry_id")?,
                entry_type: storyos_application::memory_entry_type_inspect(entry_type),
                title: text("title")?,
                sentence,
                sentence_number,
                current: row["current"].as_bool().ok_or_else(invalid_row)?,
            };
            Ok((position, used))
        })
        .collect()
}

#[cfg(test)]
#[path = "agent_run_memory_uses_tests.rs"]
mod tests;
