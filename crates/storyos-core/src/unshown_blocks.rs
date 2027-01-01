//! The Blocks that a call of a manuscript Host Tool found and that its result does not show as whole
//! Blocks. The record has identities, numbers and quantities, and no text.

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use crate::{CONTEXT_ITEM_TOKEN_LIMIT, ToolResultProjection};

/// The record names this many omitted Blocks and counts the rest: a search for the name of the main
/// character of a long novel finds more than 20,000 Blocks.
const NAMED_OMITTED_BLOCKS: usize = 500;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum OmissionReason {
    /// The Block does not fit in the result.
    ResultLimit,
    /// The passage of the Block is below the last rank of a hybrid search.
    RankLimit,
}

/// The found Blocks of one Chapter Revision that the result leaves out, by their numbers from 1.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct OmittedBlocks {
    pub chapter_id: String,
    pub revision_id: String,
    pub reason: OmissionReason,
    pub blocks: Vec<usize>,
}

/// The part of one Block that the model gets: `chars` characters from the character `first_char`,
/// from 0.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct PartialBlock {
    pub chapter_id: String,
    pub revision_id: String,
    pub block: usize,
    pub first_char: usize,
    pub chars: usize,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct UnshownBlocks {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub partial: Vec<PartialBlock>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub omitted: Vec<OmittedBlocks>,
    /// The count of the omitted Blocks after the named ones.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub omitted_unnamed: usize,
}

#[expect(clippy::trivially_copy_pass_by_ref, reason = "serde gives a reference")]
fn is_zero(count: &usize) -> bool {
    *count == 0
}

impl UnshownBlocks {
    pub fn is_empty(&self) -> bool {
        self.partial.is_empty() && self.omitted.is_empty()
    }

    /// Adds the found Blocks `blocks`, each one the index of its Chapter and its number. `chapter`
    /// gives the identity and the Revision of a Chapter.
    pub(crate) fn omit<'a>(
        &mut self,
        reason: OmissionReason,
        blocks: impl IntoIterator<Item = (usize, usize)>,
        chapter: impl Fn(usize) -> (&'a str, &'a str),
    ) {
        let mut seen = BTreeSet::new();
        for (index, block) in blocks.into_iter().filter(|place| seen.insert(*place)) {
            let named: usize = self.omitted.iter().map(|known| known.blocks.len()).sum();
            if named >= NAMED_OMITTED_BLOCKS {
                self.omitted_unnamed += 1;
                continue;
            }
            let (chapter_id, revision_id) = chapter(index);
            let known = (self.omitted.iter_mut())
                .find(|known| known.chapter_id == chapter_id && known.reason == reason);
            match known {
                Some(known) => known.blocks.push(block),
                None => self.omitted.push(OmittedBlocks {
                    chapter_id: chapter_id.to_owned(),
                    revision_id: revision_id.to_owned(),
                    reason,
                    blocks: vec![block],
                }),
            }
        }
    }
}

/// The count of the characters of the Block text after the line `line` that the bounded projection
/// of `result` keeps, at most `chars`. `None`: the projection does not cut the result.
pub(crate) fn cut_chars(result: &str, line: &str, chars: usize, call_id: &str) -> Option<usize> {
    let kept = ToolResultProjection::Ok(result)
        .bounded_text(call_id, CONTEXT_ITEM_TOKEN_LIMIT)
        .kept_result_tokens?;
    let before = result
        .find(line)
        .map_or(0, |start| result[..start + line.len()].chars().count() + 1);
    Some(
        usize::try_from(kept)
            .unwrap_or(usize::MAX)
            .saturating_sub(before)
            .min(chars),
    )
}

#[cfg(test)]
#[path = "unshown_blocks_tests.rs"]
mod tests;
