//! The one pass of a replacement with several pairs over the text of a Block.

use serde::{Deserialize, Serialize};

/// The largest length of an old text and of a new text, in UTF-16 code units. The search field of the
/// page has this limit.
pub const REPLACEMENT_TEXT_MAX_UTF16: usize = 1024;

/// One old text and the text that takes its place.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct ReplacementPair {
    pub text: String,
    pub replacement: String,
}

/// One match of the pass: the index of its pair, and the byte position of its start in the Block.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct PairMatch {
    pub pair: usize,
    pub start: usize,
}

/// The matches of `pairs` in `block`, from its start and with no overlap. At each position the longest
/// old text wins. With one pair they are the matches of `exact_matches`.
pub fn pair_matches(block: &str, pairs: &[ReplacementPair]) -> Vec<PairMatch> {
    // At one position, an old text that starts with another one comes first.
    let mut longest_first: Vec<usize> = (0..pairs.len())
        .filter(|&pair| !pairs[pair].text.is_empty())
        .collect();
    longest_first.sort_by_key(|&pair| std::cmp::Reverse(pairs[pair].text.len()));
    let mut matches = Vec::new();
    let mut free_from = 0;
    for (start, _) in block.char_indices() {
        if start < free_from {
            continue;
        }
        let rest = &block[start..];
        if let Some(&pair) =
            (longest_first.iter()).find(|&&pair| rest.starts_with(&pairs[pair].text))
        {
            matches.push(PairMatch { pair, start });
            free_from = start + pairs[pair].text.len();
        }
    }
    matches
}

/// `block` with the new text in the place of each match that `changes` names, and the count of these
/// matches. Each other match keeps all of its text.
pub fn with_matches_replaced(
    block: &str,
    pairs: &[ReplacementPair],
    mut changes: impl FnMut(&PairMatch) -> bool,
) -> (String, u64) {
    let mut new_text = String::with_capacity(block.len());
    let mut count = 0;
    let mut end = 0;
    for found in pair_matches(block, pairs) {
        if !changes(&found) {
            continue;
        }
        let pair = &pairs[found.pair];
        new_text.push_str(&block[end..found.start]);
        new_text.push_str(&pair.replacement);
        end = found.start + pair.text.len();
        count += 1;
    }
    new_text.push_str(&block[end..]);
    (new_text, count)
}

/// Whether a replacement can have the old text `text` and the new text `replacement`. The new text can
/// be empty. The two are one line, as the fields of the page.
pub fn replacement_texts_are_valid(text: &str, replacement: &str) -> bool {
    !text.is_empty()
        && [text, replacement].iter().all(|text| {
            !text.contains(['\0', '\n', '\r'])
                && text.encode_utf16().count() <= REPLACEMENT_TEXT_MAX_UTF16
        })
}

#[cfg(test)]
#[path = "replacement_pass_tests.rs"]
mod tests;
