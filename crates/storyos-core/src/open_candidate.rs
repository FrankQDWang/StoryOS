//! An open suggestion that the Run read: the pending candidate of one Block, with the text that
//! the model got (ADR 0117). A change of its Block puts the new text in its place.

use serde::{Deserialize, Serialize};

/// The pending Operation of one Block, and its text at the read.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct OpenCandidate {
    pub chapter_id: String,
    pub manuscript_block_id: String,
    pub base_authoritative_revision_id: String,
    pub proposal_id: String,
    pub operation_id: String,
    pub revision_id: String,
    pub candidate_text: String,
}

/// The words for the model that go with the text `candidate_text` of an open suggestion.
pub fn open_suggestion_mark(candidate_text: &str) -> &'static str {
    match candidate_text.is_empty() {
        true => "(open suggestion: remove the text)",
        false => "(open suggestion)",
    }
}
