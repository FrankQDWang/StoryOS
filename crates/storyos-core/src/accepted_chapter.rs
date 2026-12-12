//! The kind of a Proposal Operation and the Chapter Blocks after an Acceptance (ADR 0106,
//! ADR 0116).

use crate::{ManuscriptBlock, split_accepted_candidate};

/// What one Proposal Operation does to its Block.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ProposalOperationKind {
    /// The candidate text replaces the text of the Block.
    Replacement,
    /// The Block leaves the Chapter. Its candidate text is empty.
    Removal,
}

impl ProposalOperationKind {
    pub fn code(self) -> &'static str {
        match self {
            Self::Replacement => "replacement",
            Self::Removal => "removal",
        }
    }

    pub fn from_code(code: &str) -> Option<Self> {
        [Self::Replacement, Self::Removal]
            .into_iter()
            .find(|kind| kind.code() == code)
    }

    /// Whether the Operation has a candidate that the author edits or a request reads: a removal
    /// has none (ADR 0116).
    pub fn has_candidate(self) -> bool {
        self == Self::Replacement
    }

    /// The kind of a `propose_edit` change of a Chapter block: the empty text removes the block.
    pub fn of_proposed_text(candidate_text: &str) -> Self {
        if candidate_text.is_empty() {
            Self::Removal
        } else {
            Self::Replacement
        }
    }
}

/// The accepted Operation of one Block.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AcceptedChange<'a> {
    Replacement(&'a str),
    Removal,
}

/// The Blocks of the Chapter after an Acceptance. A replacement splits its candidate at line
/// feeds (`split_accepted_candidate`), a removed Block leaves, and the other Blocks stay in their
/// order. A Chapter keeps one Block: when each Block leaves, the first Block stays with empty
/// text.
pub fn accepted_chapter_blocks<'a>(
    blocks: &[ManuscriptBlock],
    change: impl Fn(&str) -> Option<AcceptedChange<'a>>,
    mut new_block_id: impl FnMut() -> String,
) -> Vec<ManuscriptBlock> {
    let mut accepted = Vec::with_capacity(blocks.len());
    for block in blocks {
        match change(&block.manuscript_block_id) {
            Some(AcceptedChange::Replacement(candidate)) => {
                accepted.extend(split_accepted_candidate(
                    block,
                    candidate,
                    &mut new_block_id,
                ));
            }
            Some(AcceptedChange::Removal) => {}
            None => accepted.push(block.clone()),
        }
    }
    if accepted.is_empty()
        && let Some(first) = blocks.first()
    {
        accepted.push(ManuscriptBlock {
            text: String::new(),
            ..first.clone()
        });
    }
    accepted
}

#[cfg(test)]
#[path = "accepted_chapter_tests.rs"]
mod tests;
