//! Pure Core classification of one change of the title and the text of a Memory Entry by the
//! author (ADR 0132). The rules of `write_memory` for a title and a text apply.

use super::TransitionOutcome;
use crate::transition_outcome::reason_codes;
use crate::write_memory::memory_title;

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

/// One applied edit.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MemoryEntryEdit {
    pub version: MemoryVersionWrite,
    pub text_changed: bool,
    /// The version of the other part of the character file with the new name.
    pub renamed: Option<MemoryVersionWrite>,
}

pub type UpdateMemoryEntryResult = TransitionOutcome<
    MemoryEntryEdit,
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
    /// A refusal of the rules of `write_memory`.
    Write(MemoryWriteRefusal),
}

impl UpdateMemoryEntryRefusal {
    /// The stable label of the refusal, which is the problem code of the Server.
    pub fn label(self) -> &'static str {
        match self {
            Self::EntryNotFound => "memory_entry_not_found",
            Self::Write(refusal) => refusal.label(),
        }
    }
}

reason_codes!(UpdateMemoryEntryNoEffect { Unchanged => "unchanged" });
reason_codes!(UpdateMemoryEntryConflict {
    EntryChanged => "entry_changed",
    EntryDeleted => "entry_deleted",
});

/// Classify one change. The applied outcome is the next version of the entry with the new title
/// and text and no conflict flag. A new name of a character is also the name of the other part of
/// its file. When the text changes, the description is the start of the new
/// text: each run of white space becomes one space, and the description stops at its limit. When
/// only the title changes, the description stays.
pub fn update_memory_entry(command: &UpdateMemoryEntry) -> UpdateMemoryEntryResult {
    let Some(last) = &command.last else {
        return TransitionOutcome::Refused(UpdateMemoryEntryRefusal::EntryNotFound);
    };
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
    // The title that `write_memory` keeps, and the text as the author wrote it.
    let unchanged = memory_title(&command.title) == entry.title && !text_changed;
    // The room of the Memory Index is the last rule of `write_memory`, so a change that keeps each
    // value is `unchanged` also when the Index is above its limit.
    match decide_memory_write(
        MemoryWriter::AuthorEdit,
        &write,
        &command.entries,
        command.next_entry_number,
    ) {
        Ok(_) | Err(MemoryWriteRefusal::IndexFull) if unchanged => {
            TransitionOutcome::NoEffect(UpdateMemoryEntryNoEffect::Unchanged)
        }
        Ok(version) => TransitionOutcome::Applied(MemoryEntryEdit {
            renamed: (command.entries.iter())
                .find(|other| {
                    entry.entry_type == MemoryEntryType::Character
                        && other.entry_type == entry.entry_type
                        && other.number != entry.number
                        && other.title == entry.title
                        && version.title != entry.title
                })
                .map(|other| MemoryVersionWrite {
                    action: MemoryWriteAction::Change,
                    memory_entry_id: Some(other.memory_entry_id.clone()),
                    number: other.number,
                    version: other.version + 1,
                    state: MemoryEntryState::Current,
                    entry_type: other.entry_type,
                    title: version.title.clone(),
                    description: other.description.clone(),
                    text: other.text.clone(),
                    flag: None,
                }),
            version,
            text_changed,
        }),
        Err(refusal) => TransitionOutcome::Refused(UpdateMemoryEntryRefusal::Write(refusal)),
    }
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
