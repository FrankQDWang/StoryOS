//! Pure Core classification of one change of the title and the text of a Memory Entry by the
//! author (ADR 0132). The rules of `write_memory` for a title and a text apply.

use super::TransitionOutcome;
use crate::transition_outcome::reason_codes;

use crate::{
    CurrentMemoryEntry, LastMemoryVersion, MEMORY_DESCRIPTION_MAX_CHARS, MemoryEntryState,
    MemoryEntryType, MemoryVersionWrite, MemoryWrite, MemoryWriteAction, MemoryWriteRefusal,
    MemoryWriter, decide_memory_write,
};

/// The facts of one change: the last version of the named entry, or `None` when the Project has
/// no entry with the identity, the current entries of the Project with the number of the next
/// entry, the version that the page showed, and the new title and text.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UpdateMemoryEntry {
    pub last: Option<LastMemoryVersion>,
    pub entries: Vec<CurrentMemoryEntry>,
    pub next_entry_number: u64,
    pub expected_version: u64,
    pub title: String,
    pub text: String,
}

pub type UpdateMemoryEntryResult = TransitionOutcome<
    MemoryVersionWrite,
    UpdateMemoryEntryNoEffect,
    UpdateMemoryEntryConflict,
    UpdateMemoryEntryRefusal,
>;

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum UpdateMemoryEntryNoEffect {
    Unchanged,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum UpdateMemoryEntryConflict {
    EntryChanged,
    EntryDeleted,
}

/// A refusal that the adapter returns before Admission. No Receipt records it.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum UpdateMemoryEntryRefusal {
    EntryNotFound,
    /// The author does not edit a character entry.
    CharacterEntry,
    /// A refusal of the rules of `write_memory`.
    Write(MemoryWriteRefusal),
}

reason_codes!(UpdateMemoryEntryNoEffect { Unchanged => "unchanged" });
reason_codes!(UpdateMemoryEntryConflict {
    EntryChanged => "entry_changed",
    EntryDeleted => "entry_deleted",
});

/// Classify one change. The applied outcome is the next version of the entry with the new title
/// and text and no conflict flag. When the text changes, the description is the start of the new
/// text: each run of white space becomes one space, and the description stops at its limit. When
/// only the title changes, the description stays.
pub fn update_memory_entry(command: &UpdateMemoryEntry) -> UpdateMemoryEntryResult {
    let Some(last) = &command.last else {
        return TransitionOutcome::Refused(UpdateMemoryEntryRefusal::EntryNotFound);
    };
    if last.entry_type == MemoryEntryType::Character {
        return TransitionOutcome::Refused(UpdateMemoryEntryRefusal::CharacterEntry);
    }
    if last.state == MemoryEntryState::Deleted {
        return TransitionOutcome::Conflicted(UpdateMemoryEntryConflict::EntryDeleted);
    }
    if last.version != command.expected_version {
        return TransitionOutcome::Conflicted(UpdateMemoryEntryConflict::EntryChanged);
    }
    let Some(entry) = command
        .entries
        .iter()
        .find(|entry| entry.memory_entry_id == last.memory_entry_id)
    else {
        return TransitionOutcome::Refused(UpdateMemoryEntryRefusal::EntryNotFound);
    };
    let text_changed = command.text != entry.text;
    let write = MemoryWrite {
        action: MemoryWriteAction::Change,
        entry: i64::try_from(entry.number).ok(),
        entry_type: None,
        title: Some(command.title.clone()),
        description: text_changed.then(|| description_of(&command.text)),
        text: Some(command.text.clone()),
    };
    let version = match decide_memory_write(
        MemoryWriter::Author,
        &write,
        &command.entries,
        command.next_entry_number,
    ) {
        Ok(version) => version,
        Err(refusal) => {
            return TransitionOutcome::Refused(UpdateMemoryEntryRefusal::Write(refusal));
        }
    };
    // The values that `write_memory` decided: it trims the white space at the two ends of the
    // title, and it keeps the text as the author wrote it.
    if version.title == entry.title && version.text == entry.text {
        return TransitionOutcome::NoEffect(UpdateMemoryEntryNoEffect::Unchanged);
    }
    TransitionOutcome::Applied(version)
}

/// The start of `text` as one line of at most the limit of a description.
fn description_of(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(MEMORY_DESCRIPTION_MAX_CHARS)
        .collect::<String>()
        .trim_end()
        .to_owned()
}

#[cfg(test)]
#[path = "update_memory_entry_tests.rs"]
mod tests;
