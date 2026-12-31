//! The input and settlement of the Replace All Matches command.

use std::convert::Infallible;

use storyos_core::{ReplaceAllMatchesNoEffect, ReplaceAllMatchesRefusal};

use crate::{
    EditorSessionId, Project, ProjectCommandSettlement, ReplacementSource, RevisionsApplied,
};

/// One replacement in the live manuscript, of the text that the author searches or of a suggestion of the
/// assistant.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReplaceAllMatchesInput {
    pub editor_session_id: EditorSessionId,
    pub source: ReplacementSource,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MatchesReplaced {
    pub replaced_count: u64,
    /// The Blocks that keep their text, because each one has a match that changes and an open suggestion.
    pub kept_block_ids: Vec<String>,
}

/// The effect of a replacement that changed no text.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NothingReplaced {
    pub kept_block_ids: Vec<String>,
    /// The Chapter that the store does not hold with its new text. A refusal has it.
    pub too_large_chapter_id: Option<String>,
}

/// The settled replacement.
pub type ReplaceAllMatchesSettlement = ProjectCommandSettlement<
    RevisionsApplied<MatchesReplaced>,
    ReplaceAllMatchesNoEffect,
    Infallible,
    ReplaceAllMatchesRefusal,
    Project,
    NothingReplaced,
>;
