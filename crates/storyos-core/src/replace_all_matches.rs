//! Pure Core classification for the replacement of each exact match in the manuscript.

use std::collections::HashSet;

use crate::transition_outcome::reason_codes;
use crate::{
    CHAPTER_STORED_MAX_BYTES, ManuscriptBlock, StoredChapter, TransitionOutcome, exact_matches,
    stored_chapter,
};

/// The largest length of the search text and of the new text, in UTF-16 code units. The search field
/// of the page has this limit.
pub const REPLACEMENT_TEXT_MAX_UTF16: usize = 1024;

/// One live Chapter at its current Head.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReplacementChapter {
    pub chapter_id: String,
    pub revision_id: String,
    pub blocks: Vec<ManuscriptBlock>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReplaceAllMatches {
    pub text: String,
    pub replacement: String,
    /// The live Chapters in manuscript order.
    pub chapters: Vec<ReplacementChapter>,
    /// The Blocks that have an open suggestion. A replacement does not change them (ADR 0125).
    pub suggested_block_ids: HashSet<String>,
}

/// One Chapter with its new text.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReplacedChapter {
    pub chapter_id: String,
    pub prior_revision_id: String,
    pub text: StoredChapter,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReplaceAllMatchesApplied {
    pub replaced_count: u64,
    /// Each Chapter that has a new text, in manuscript order.
    pub chapters: Vec<ReplacedChapter>,
}

pub type ReplaceAllMatchesOutcome = TransitionOutcome<
    ReplaceAllMatchesApplied,
    ReplaceAllMatchesNoEffect,
    std::convert::Infallible,
    ReplaceAllMatchesRefusal,
>;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReplaceAllMatchesResult {
    pub outcome: ReplaceAllMatchesOutcome,
    /// Each Block that has a match and an open suggestion, in manuscript order.
    pub kept_block_ids: Vec<String>,
    /// The first Chapter that the store does not hold with its new text.
    pub too_large_chapter_id: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ReplaceAllMatchesNoEffect {
    NoMatchReplaced,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ReplaceAllMatchesRefusal {
    ChapterTooLarge,
}

reason_codes!(ReplaceAllMatchesNoEffect {
    NoMatchReplaced => "no_match_replaced",
});

reason_codes!(ReplaceAllMatchesRefusal {
    ChapterTooLarge => "chapter_too_large",
});

/// Whether a request can have the search text `text` and the new text `replacement`. The new text can
/// be empty. The two are one line, as the fields of the page.
pub fn replacement_texts_are_valid(text: &str, replacement: &str) -> bool {
    !text.is_empty()
        && [text, replacement].iter().all(|text| {
            !text.contains(['\0', '\n', '\r'])
                && text.encode_utf16().count() <= REPLACEMENT_TEXT_MAX_UTF16
        })
}

/// Puts the new text in the place of each match, also when the new text has the search text. Each
/// Block keeps its identity, its kind, and its first line. One Chapter that the store does not hold
/// refuses the complete command.
pub fn replace_all_matches(command: ReplaceAllMatches) -> ReplaceAllMatchesResult {
    let ReplaceAllMatches {
        text,
        replacement,
        chapters: live,
        suggested_block_ids,
    } = command;
    let mut kept_block_ids = Vec::new();
    let mut replaced_count = 0;
    let mut chapters = Vec::new();
    let mut too_large_chapter_id = None;
    for mut chapter in live {
        let count_before = replaced_count;
        let length = planned_length(&chapter.blocks, &text, &replacement, &suggested_block_ids);
        // The stored form is not shorter than its texts.
        if length > CHAPTER_STORED_MAX_BYTES {
            too_large_chapter_id.get_or_insert(chapter.chapter_id);
            continue;
        }
        for block in &mut chapter.blocks {
            if suggested_block_ids.contains(&block.manuscript_block_id) {
                if exact_matches(&block.text, &text).next().is_some() {
                    kept_block_ids.push(block.manuscript_block_id.clone());
                }
            } else if text != replacement {
                let (new_text, matches) =
                    with_each_match_replaced(&block.text, &text, &replacement);
                block.text = new_text;
                replaced_count += matches;
            }
        }
        if replaced_count == count_before {
            continue;
        }
        match stored_chapter(chapter.blocks) {
            Some(text) => chapters.push(ReplacedChapter {
                chapter_id: chapter.chapter_id,
                prior_revision_id: chapter.revision_id,
                text,
            }),
            None => _ = too_large_chapter_id.get_or_insert(chapter.chapter_id),
        }
    }
    let outcome = if too_large_chapter_id.is_some() {
        TransitionOutcome::Refused(ReplaceAllMatchesRefusal::ChapterTooLarge)
    } else if chapters.is_empty() {
        TransitionOutcome::NoEffect(ReplaceAllMatchesNoEffect::NoMatchReplaced)
    } else {
        TransitionOutcome::Applied(ReplaceAllMatchesApplied {
            replaced_count,
            chapters,
        })
    };
    ReplaceAllMatchesResult {
        outcome,
        kept_block_ids,
        too_large_chapter_id,
    }
}

/// The bytes of the texts of `blocks` after the replacement, with no new text made.
fn planned_length(
    blocks: &[ManuscriptBlock],
    text: &str,
    replacement: &str,
    kept: &HashSet<String>,
) -> usize {
    (blocks.iter())
        .map(|block| {
            let count = if kept.contains(&block.manuscript_block_id) {
                0
            } else {
                exact_matches(&block.text, text).count()
            };
            block.text.len() - count * text.len() + count * replacement.len()
        })
        .sum()
}

/// `block` with `replacement` in the place of each match of `text`, and the count of the matches.
fn with_each_match_replaced(block: &str, text: &str, replacement: &str) -> (String, u64) {
    let mut new_text = String::with_capacity(block.len());
    let mut count = 0;
    let mut end = 0;
    for start in exact_matches(block, text) {
        new_text.push_str(&block[end..start]);
        new_text.push_str(replacement);
        end = start + text.len();
        count += 1;
    }
    new_text.push_str(&block[end..]);
    (new_text, count)
}

#[cfg(test)]
#[path = "replace_all_matches_tests.rs"]
mod tests;
