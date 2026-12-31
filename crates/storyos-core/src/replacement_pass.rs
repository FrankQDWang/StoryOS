//! The one pass of a replacement with several pairs over the text of a Block.

use serde::{Deserialize, Serialize};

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

/// `block` with the new text in the place of each of `changes`, which are matches of the pass from its
/// start. Each other match keeps all of its text.
pub fn with_places_replaced(
    block: &str,
    pairs: &[ReplacementPair],
    changes: &[PairMatch],
) -> String {
    let mut new_text = String::with_capacity(block.len());
    let mut end = 0;
    for found in changes {
        let pair = &pairs[found.pair];
        new_text.push_str(&block[end..found.start]);
        new_text.push_str(&pair.replacement);
        end = found.start + pair.text.len();
    }
    new_text.push_str(&block[end..]);
    new_text
}

#[cfg(test)]
#[path = "replacement_pass_tests.rs"]
mod tests;
