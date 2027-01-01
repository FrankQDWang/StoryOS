//! The list `used_memory` of the `finish` call of a Run of the author (ADR 0131): each Memory
//! Entry whose text the final answer used, with one sentence of its text. The list is the
//! statement of the model, and the Host keeps only what the facts of the Run support.

use std::ops::Range;

pub(crate) const AUTHOR_FINISH_DESCRIPTION: &str = "Ends your work on the request. The author gets \
the text of this response as the answer, so write the complete final answer as text before this call.";

/// The strict JSON Schema of the arguments of the `finish` call of a Run of the author: the list
/// `used_memory` (ADR 0131). The text beside the call is the answer (ADR 0174).
pub(crate) fn author_finish_parameters() -> serde_json::Value {
    serde_json::json!({
        "type": "object",
        "properties": {
            "used_memory": {
                "type": "array",
                "description": "Each Memory entry whose text you used for the answer or for the \
                                proposed change. An empty list when you used no entry.",
                "items": {
                    "type": "object",
                    "properties": {
                        "entry": {
                            "type": "integer",
                            "description": "The id of the entry in the section Memory index.",
                        },
                        "sentence": {
                            "type": "string",
                            "description": "Exactly one sentence of the entry text, copied exactly.",
                        },
                    },
                    "required": ["entry", "sentence"],
                    "additionalProperties": false,
                },
            },
        },
        "required": ["used_memory"],
        "additionalProperties": false,
    })
}

/// One row of `used_memory`: the number of an entry in the Memory Index and one sentence of its
/// text, as the model gave them.
#[derive(Clone, Debug, Eq, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct UsedMemoryRow {
    pub entry: i64,
    pub sentence: String,
}

/// The marks that end a sentence. Marks in a row are one end.
const END_MARKS: [char; 3] = ['。', '！', '？'];
/// The closing marks that stay with the sentence after its end: the closing quotation marks and
/// brackets of Chinese text, and `"` and `'`.
const CLOSING_MARKS: [char; 8] = ['”', '’', '」', '』', '》', '）', '"', '\''];

/// The byte range of each sentence of `text`, in order: each part up to and with its end marks and
/// the closing marks after them, or up to a line break or the end. A part can have white space at
/// its two ends, and it can be empty. The Host is the one owner of this rule (ADR 0131).
pub fn sentence_ranges(text: &str) -> Vec<Range<usize>> {
    let mut parts = Vec::new();
    let mut start = 0;
    let mut chars = text.char_indices().peekable();
    while let Some((at, character)) = chars.next() {
        if character == '\n' {
            parts.push(start..at);
            start = at + 1;
        } else if END_MARKS.contains(&character) {
            let mut end = at + character.len_utf8();
            while let Some(&(next, mark)) = chars.peek() {
                if !END_MARKS.contains(&mark) && !CLOSING_MARKS.contains(&mark) {
                    break;
                }
                end = next + mark.len_utf8();
                chars.next();
            }
            parts.push(start..end);
            start = end;
        }
    }
    parts.push(start..text.len());
    parts
}

/// The sentences of `text`, in order. White space at the two ends of a part goes, and an empty part
/// is no sentence.
pub(crate) fn sentences(text: &str) -> Vec<&str> {
    sentence_ranges(text)
        .into_iter()
        .map(|part| text[part].trim())
        .filter(|part| !part.is_empty())
        .collect()
}

/// The sentence of `text` that `sentence` names, with its place from 1, or `None`. A sentence of
/// the model names a sentence of the Host that is equal to it, or equal to it without the closing
/// marks at its end, with no white space at the two ends.
pub fn used_sentence<'a>(text: &'a str, sentence: &str) -> Option<(u32, &'a str)> {
    let wanted = sentence.trim();
    if wanted.is_empty() {
        return None;
    }
    let (place, found) = sentences(text)
        .into_iter()
        .enumerate()
        .find(|(_, part)| *part == wanted || part.trim_end_matches(CLOSING_MARKS) == wanted)?;
    Some((u32::try_from(place + 1).ok()?, found))
}

#[cfg(test)]
#[path = "used_memory_tests.rs"]
mod tests;
