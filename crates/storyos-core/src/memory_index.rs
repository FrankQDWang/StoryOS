//! The Memory Index of a Run (ADR 0094): one `memory_index` Context item with the type,
//! the title, and the description of each current Memory Entry at the pinned Memory revision.
//! The Index does not hold the text of an entry.

use crate::assemble_context::{
    ConsideredSource, ProjectionMode, SelectedProjection, count_context_item_tokens,
};
use crate::{
    AgentRunKind, ContextSourceClass, CurrentPassageAssemblyRecord, MemoryEntryOrigin,
    MemoryEntryType, WritingScope, canonical_json,
};

/// The Host limit of the entries that the Index lists (initial value, parent default 1).
pub const MEMORY_INDEX_MAX_ENTRIES: usize = 300;
/// The Host limit of the counted tokens of the Index text (initial value, ADR 0052).
pub const MEMORY_INDEX_TOKEN_LIMIT: u64 = 32_000;

/// One current Memory Entry at the pinned Memory revision.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MemoryIndexEntry {
    /// The number of the entry in the Project. The model names an entry by this number.
    pub number: u64,
    pub entry_type: MemoryEntryType,
    pub title: String,
    pub description: String,
    /// `true` when the last version of the entry at the pinned revision is a flag version (ADR
    /// 0094). The Index does not hold the reason of the flag.
    pub flagged: bool,
    /// The entry is the part of the author of a character file (ADR 0101).
    pub author_part: bool,
    /// The author edited the text of the character entry on the memory page (ADR 0171).
    pub author_edited: bool,
    /// The text of the current intent of the character, when the entry is the part of the
    /// background work and the reader is a Run of the author (ADR 0101).
    pub intent: Option<String>,
}

impl MemoryIndexEntry {
    /// The entry with the origin `origin` in the Index of `reader` with `scope`. Without all of the
    /// Memory it has no flag, because the conflict can come from later text.
    pub fn for_reader(
        self,
        reader: AgentRunKind,
        scope: Option<&WritingScope>,
        origin: MemoryEntryOrigin,
    ) -> Option<Self> {
        let flagged = self.flagged && reader.uses_all_memory(scope);
        reader
            .uses_memory_entry(scope, self.entry_type, origin)
            .then_some(Self { flagged, ..self })
    }
}

/// The key of the order of the current entries, in the Memory Index and on the memory page: the
/// order of the type list, and then the number.
pub fn memory_entry_order(entry_type: MemoryEntryType, number: u64) -> (MemoryEntryType, u64) {
    (entry_type, number)
}

/// The text of the `memory_index` item and its projection mode. Each type that has an entry is
/// one group, in the order of the type list. A group starts with the line `{"type": type}`, and
/// each entry is the line `{"description", "id", "title"}`, in the order of the numbers. The line
/// of an entry with a conflict flag also has the field `"conflict_flag": true`, and the line of
/// the part of the author of a character file has the field `"author_part": true`. The line of
/// a character entry whose text the author edited has `"author_edited": true` (ADR 0171). The line of
/// an entry with an intent has the field `"intent"` with its text. When the
/// entries are above a Host limit, the text lists the entries in order up to the limit and ends
/// with the line `{"not_listed": count}`. Then the mode is `deterministic_excerpt`.
pub fn memory_index_text(entries: &[MemoryIndexEntry]) -> (String, ProjectionMode) {
    let mut ordered: Vec<&MemoryIndexEntry> = entries.iter().collect();
    ordered.sort_by_key(|entry| memory_entry_order(entry.entry_type, entry.number));
    let complete = render(&ordered);
    if ordered.len() <= MEMORY_INDEX_MAX_ENTRIES
        && count_context_item_tokens(&complete) <= MEMORY_INDEX_TOKEN_LIMIT
    {
        return (complete, ProjectionMode::ExactRequired);
    }
    let mut listed = ordered.len().min(MEMORY_INDEX_MAX_ENTRIES);
    loop {
        let text = excerpt(&ordered, listed);
        if count_context_item_tokens(&text) <= MEMORY_INDEX_TOKEN_LIMIT || listed == 0 {
            return (text, ProjectionMode::DeterministicExcerpt);
        }
        listed -= 1;
    }
}

fn render(entries: &[&MemoryIndexEntry]) -> String {
    let mut lines = Vec::new();
    for (index, entry) in entries.iter().enumerate() {
        if index == 0 || entries[index - 1].entry_type != entry.entry_type {
            lines.push(canonical_json(
                &serde_json::json!({ "type": entry.entry_type.as_str() }),
            ));
        }
        lines.push(index_line(entry));
    }
    lines.join("\n")
}

/// The line of one entry. An entry with no flag and no part of the author has the line of S7-D1a.
fn index_line(entry: &MemoryIndexEntry) -> String {
    let mut line = serde_json::json!({
        "id": entry.number,
        "title": entry.title,
        "description": entry.description,
    });
    if entry.flagged {
        line["conflict_flag"] = serde_json::Value::Bool(true);
    }
    if entry.author_part {
        line["author_part"] = serde_json::Value::Bool(true);
    }
    if entry.author_edited {
        line["author_edited"] = serde_json::Value::Bool(true);
    }
    if let Some(intent) = &entry.intent {
        line["intent"] = serde_json::Value::String(intent.clone());
    }
    canonical_json(&line)
}

fn excerpt(entries: &[&MemoryIndexEntry], listed: usize) -> String {
    let count_line = canonical_json(&serde_json::json!({ "not_listed": entries.len() - listed }));
    match listed {
        0 => count_line,
        _ => format!("{}\n{count_line}", render(&entries[..listed])),
    }
}

/// Records the pin of the Memory revision of the Run in the Operation Requirement and adds the
/// `memory_index` item of `entries` after the items of before. A Run with no pin, or with no
/// current entry at the pinned revision, adds no item.
pub fn assemble_memory_index(
    record: &mut CurrentPassageAssemblyRecord,
    pin: Option<u64>,
    entries: &[MemoryIndexEntry],
) {
    record.operation_requirement.memory_revision = pin;
    if pin.is_none() || entries.is_empty() {
        return;
    }
    let (text, projection_mode) = memory_index_text(entries);
    let token_count = count_context_item_tokens(&text);
    let source_version = format!("sha256:{}", crate::hex_sha256(text.as_bytes()));
    record.considered.push(ConsideredSource {
        source_class: ContextSourceClass::MemoryIndex,
        source_version: source_version.clone(),
        token_count,
        eligible: true,
    });
    record.selected.push(SelectedProjection {
        source_class: ContextSourceClass::MemoryIndex,
        source_version,
        projection_mode,
        token_count,
        content: text,
    });
}

#[cfg(test)]
#[path = "memory_index_tests.rs"]
mod tests;
