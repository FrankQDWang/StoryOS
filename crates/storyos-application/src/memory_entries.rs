//! The query of the current Memory Entries of a Project for the settings card (ADR 0094).
//! The list has each current entry that the Agent can read. It does not read the
//! Conversation Memory Settings, and it has no pages: the Host limits of S7-D1a and S7-D1a2 bound
//! it.

use std::future::Future;

use storyos_contracts::MemoryEntryTypeInspect;
use storyos_core::{MemoryEntryOrigin, MemoryEntryType};

use crate::{ProjectReadError, ProjectScope};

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
/// when the last version that changed the title or the text came from `updateMemoryEntry` (ADR 0132).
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
        match (author_edit, origin) {
            (true, _) => Self::AuthorEdit,
            (false, MemoryEntryOrigin::AuthorRequest) => Self::AuthorRequest,
            (false, MemoryEntryOrigin::Conversation) => Self::Conversation,
            (false, MemoryEntryOrigin::Chapter) => Self::Chapter,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::AuthorRequest => "author_request",
            Self::AuthorEdit => "author_edit",
            Self::Conversation => "conversation",
            Self::Chapter => "chapter",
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

/// Reads the current Memory Entries under an already authenticated exact Project Scope. The read
/// writes no row.
pub trait MemoryEntryReader: Sync {
    /// Gives each current entry of the Project, or `None` when the Project is not visible in the
    /// Project Scope.
    fn read_memory_entries(
        &self,
        scope: &ProjectScope,
    ) -> impl Future<Output = Result<Option<Vec<MemoryEntryListItem>>, ProjectReadError>> + Send;
}

/// The current entries of the Project in the order of the Memory Index: the order of the entry
/// types, and then the entry number.
pub async fn list_memory_entries(
    reader: &impl MemoryEntryReader,
    scope: &ProjectScope,
) -> Result<Option<Vec<MemoryEntryListItem>>, ProjectReadError> {
    let mut entries = reader.read_memory_entries(scope).await?;
    if let Some(entries) = entries.as_mut() {
        entries.sort_by_key(|entry| (entry.entry_type, entry.number));
    }
    Ok(entries)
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
