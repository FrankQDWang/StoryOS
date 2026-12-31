//! The query of the current Memory Entries of a Project for the settings card (ADR 0094).
//! The list has each current entry that the Agent can read. It does not read the
//! Conversation Memory Settings, and it has no pages: the Host limits of S7-D1a and S7-D1a2 bound
//! it.

use storyos_contracts::MemoryEntryTypeInspect;
use storyos_core::{MemoryEntryOrigin, MemoryEntryType};

/// The first source reference of the current version of an entry. `available` is true when the
/// Project has the record now (Memory contract, section 10).
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum MemoryEntrySourceItem {
    Conversation {
        conversation_id: String,
        available: bool,
    },
    /// `title` is the title of the Chapter when it is in the manuscript tree now.
    Chapter {
        chapter_id: String,
        title: Option<String>,
        available: bool,
    },
}

/// The conflict flag of the current version of an entry (ADR 0094).
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MemoryEntryFlagItem {
    pub reason: String,
    pub source: MemoryEntrySourceItem,
    /// The time of the flag version, RFC 3339 in UTC with milliseconds.
    pub flagged_at: String,
}

/// The Chapter of an intent result. `title` is the title of the Chapter when it is in the
/// manuscript tree now.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MemoryIntentChapterItem {
    pub chapter_id: String,
    pub title: Option<String>,
    pub available: bool,
}

/// The current result of the intent pass of a character entry of the background work (ADR 0101).
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MemoryEntryIntentItem {
    pub text: String,
    pub questions: Vec<String>,
    /// `None` when the pass had no Chapter.
    pub chapter: Option<MemoryIntentChapterItem>,
    /// The time of the intent version, RFC 3339 in UTC with milliseconds.
    pub recorded_at: String,
}

/// The origin of an entry as the memory page shows it: the stored origin, or a change of the author
/// when the entry has a text that the author wrote with `updateMemoryEntry` (ADR 0132).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum MemoryEntryListOrigin {
    AuthorRequest,
    AuthorEdit,
    Conversation,
    Chapter,
}

impl MemoryEntryListOrigin {
    /// The stored origin `origin`, or a change of the author when `author_edit` is true.
    pub fn new(origin: MemoryEntryOrigin, author_edit: bool) -> Self {
        if author_edit {
            return Self::AuthorEdit;
        }
        match origin {
            MemoryEntryOrigin::AuthorRequest => Self::AuthorRequest,
            MemoryEntryOrigin::Conversation => Self::Conversation,
            MemoryEntryOrigin::Chapter => Self::Chapter,
        }
    }
}

/// The current version of one Memory Entry.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MemoryEntryListItem {
    pub memory_entry_id: String,
    pub number: u64,
    pub version: u64,
    pub entry_type: MemoryEntryType,
    pub title: String,
    pub description: String,
    pub text: String,
    pub origin: MemoryEntryListOrigin,
    /// The entry is the part of the author of a character file (ADR 0101).
    pub author_part: bool,
    /// `None` when the version has no source reference that decodes.
    pub source: Option<MemoryEntrySourceItem>,
    /// RFC 3339 in UTC with milliseconds.
    pub changed_at: String,
    /// `Some` when the current version is a flag version.
    pub flag: Option<MemoryEntryFlagItem>,
    /// `Some` for a character entry of the background work with a current result at the current
    /// Memory revision.
    pub intent: Option<MemoryEntryIntentItem>,
}

/// The wire form of the type of a Memory Entry.
pub fn memory_entry_type_inspect(entry_type: MemoryEntryType) -> MemoryEntryTypeInspect {
    match entry_type {
        MemoryEntryType::WritingPreference => MemoryEntryTypeInspect::WritingPreference,
        MemoryEntryType::Foreshadowing => MemoryEntryTypeInspect::Foreshadowing,
        MemoryEntryType::Character => MemoryEntryTypeInspect::Character,
        MemoryEntryType::Relationship => MemoryEntryTypeInspect::Relationship,
        MemoryEntryType::MajorEvent => MemoryEntryTypeInspect::MajorEvent,
        MemoryEntryType::Other => MemoryEntryTypeInspect::Other,
    }
}
