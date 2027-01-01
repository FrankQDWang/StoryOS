//! The Memory Entry of a Project (ADR 0094): its closed lists, its source references,
//! and the pin of the Memory revision of a Run. A Memory Entry is Data-only Context. No rule of
//! the Host reads its text as an instruction or as a permission.

use crate::{AgentRunKind, WritingScope};

/// The type of a Memory Entry. The order of the variants is the order of the groups of the
/// Memory Index (ADR 0094).
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub enum MemoryEntryType {
    WritingPreference,
    Foreshadowing,
    Character,
    Relationship,
    MajorEvent,
    Other,
}

impl MemoryEntryType {
    pub const ALL: [Self; 6] = [
        Self::WritingPreference,
        Self::Foreshadowing,
        Self::Character,
        Self::Relationship,
        Self::MajorEvent,
        Self::Other,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::WritingPreference => "writing_preference",
            Self::Foreshadowing => "foreshadowing",
            Self::Character => "character",
            Self::Relationship => "relationship",
            Self::MajorEvent => "major_event",
            Self::Other => "other",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|kind| kind.as_str() == value)
    }
}

/// The origin of a Memory Entry.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum MemoryEntryOrigin {
    AuthorRequest,
    Conversation,
    Chapter,
}

impl MemoryEntryOrigin {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::AuthorRequest => "author_request",
            Self::Conversation => "conversation",
            Self::Chapter => "chapter",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        [Self::AuthorRequest, Self::Conversation, Self::Chapter]
            .into_iter()
            .find(|origin| origin.as_str() == value)
    }
}

/// A character entry with the origin `author_request` is the part of the author of a character
/// file, and each other character entry is the part of the background work (ADR 0101).
/// An entry of another type has no part.
pub fn memory_author_part(entry_type: MemoryEntryType, origin: MemoryEntryOrigin) -> bool {
    entry_type == MemoryEntryType::Character && origin == MemoryEntryOrigin::AuthorRequest
}

impl AgentRunKind {
    /// Whether the work can use each Memory Entry. With text after the Insertion Point, or with no scope,
    /// a Run of the author and its Subrun cannot: no record proves which text an entry had.
    pub fn uses_all_memory(self, scope: Option<&WritingScope>) -> bool {
        match self {
            Self::MemoryCapture | Self::MemoryConsolidation | Self::IntentPass => true,
            Self::Author | Self::Subrun => match scope {
                Some(WritingScope::NoLaterText { .. } | WritingScope::WholeBookReview) => true,
                Some(WritingScope::PermittedPrefix { .. }) | None => false,
            },
        }
    }

    /// Whether the work gets the Tools that read the Memory, when the settings of the author permit its use.
    /// `index_listed` tells if the request has a Memory Index. With only a part of the Memory and no entry
    /// in the Index, each call gives nothing.
    pub fn has_memory_tools(self, scope: Option<&WritingScope>, index_listed: bool) -> bool {
        self.uses_all_memory(scope) || index_listed
    }

    /// Whether the work can use this Memory Entry. A writing preference that the author asked for is a
    /// rule of the author, as the Project Instruction is, so it always stays.
    pub fn uses_memory_entry(
        self,
        scope: Option<&WritingScope>,
        entry_type: MemoryEntryType,
        origin: MemoryEntryOrigin,
    ) -> bool {
        self.uses_all_memory(scope)
            || (origin == MemoryEntryOrigin::AuthorRequest
                && entry_type == MemoryEntryType::WritingPreference)
    }
}

/// The state of one version of a Memory Entry. A `Deleted` version keeps the title and the
/// description as the mark of the delete.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum MemoryEntryState {
    Current,
    Deleted,
}

impl MemoryEntryState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Current => "current",
            Self::Deleted => "deleted",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        [Self::Current, Self::Deleted]
            .into_iter()
            .find(|state| state.as_str() == value)
    }
}

/// One source reference of a Memory Entry version. A reference to a Project Conversation names
/// the Run and the ToolCall when the origin is the request of the author.
#[derive(Clone, Debug, Eq, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum MemorySourceReference {
    Conversation {
        conversation_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        run_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tool_call_id: Option<String>,
    },
    Chapter {
        chapter_id: String,
    },
}

/// The Memory revision that `createAgentRun` pins for a Run. A Run whose captured Conversation
/// Memory Settings do not have `use_enabled` has no pin. The revision 0 has no entry, so a
/// Project with no change of Memory gives no pin either, and its requests stay as before.
pub fn memory_revision_pin(use_enabled: bool, memory_revision: u64) -> Option<u64> {
    (use_enabled && memory_revision > 0).then_some(memory_revision)
}

#[cfg(test)]
#[path = "memory_entry_tests.rs"]
mod tests;
