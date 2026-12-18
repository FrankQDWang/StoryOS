//! The list `used_memory` of the `finish` call of a Run of the author (ADR 0131): each Memory
//! Entry whose text the final answer used, with one sentence of its text. The list is the
//! statement of the model, and the Host keeps only what the facts of the Run support.

/// One row of `used_memory`: the number of an entry in the Memory Index and one sentence of its
/// text, as the model gave them.
#[derive(Clone, Debug, Eq, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct UsedMemoryRow {
    pub entry: i64,
    pub sentence: String,
}

/// The sentences of `text`, in order: each part up to and with `。`, `！`, or `？`, or up to a
/// line break or the end. White space at the two ends of a part goes, and an empty part is no
/// sentence.
pub fn sentences(text: &str) -> Vec<&str> {
    text.split_inclusive(['。', '！', '？', '\n'])
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .collect()
}

/// The place, from 1, of `sentence` among the sentences of `text`, or `None` when `sentence` is
/// not exactly one of them. White space at the two ends of `sentence` does not count.
pub fn sentence_number(text: &str, sentence: &str) -> Option<u32> {
    let wanted = sentence.trim();
    let place = sentences(text).iter().position(|part| *part == wanted)?;
    u32::try_from(place + 1).ok()
}

#[cfg(test)]
#[path = "used_memory_tests.rs"]
mod tests;
