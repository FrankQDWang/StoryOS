//! The records of the manuscript evidence of a Run.

use std::collections::BTreeSet;

use crate::{GivenText, OmittedBlocks};

/// The Working text of one request that differs from the one before it.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OpeningText {
    pub decision_position: u64,
    pub chapter_id: String,
    pub revision_id: String,
    pub blocks: usize,
    pub chars: usize,
}

/// The text of one Block in one result. It is a part when `chars` is less than `block_chars`.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReturnedSpan {
    pub chapter_id: String,
    pub revision_id: String,
    pub block: usize,
    pub block_id: String,
    pub first_char: usize,
    pub chars: usize,
    pub block_chars: usize,
    pub given: GivenText,
}

/// The Blocks of one Revision of which a call gives more than the call `tool_call_id` of an earlier
/// response, which found them and cut them or left them out.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BlockExpansion {
    pub tool_call_id: String,
    pub chapter_id: String,
    pub revision_id: String,
    pub blocks: Vec<usize>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ManuscriptCallEvidence {
    pub tool_call_id: String,
    pub returned: Vec<ReturnedSpan>,
    pub omitted: Vec<OmittedBlocks>,
    pub omitted_unnamed: usize,
    pub expands: Vec<BlockExpansion>,
    pub given: GivenText,
}

/// The calls of one response.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BatchEvidence {
    pub decision_position: u64,
    pub calls: usize,
    pub given: GivenText,
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct ManuscriptEvidence {
    pub opening: Vec<OpeningText>,
    pub calls: Vec<ManuscriptCallEvidence>,
    pub batches: Vec<BatchEvidence>,
    /// Each shown Revision whose text the store does not have. The counts leave it out.
    pub missing_revisions: BTreeSet<String>,
}
