//! The list `used_memory` of the `finish` call of a Run of the author (ADR 0131): each Memory
//! Entry whose text the final answer used, with one sentence of its text. The list is the
//! statement of the model, and the Host keeps only what the facts of the Run support.

/// The strict JSON Schema of the arguments of the `finish` call of a Run of the author: the
/// answer and the list `used_memory` (ADR 0131).
pub(crate) fn author_finish_parameters() -> serde_json::Value {
    serde_json::json!({
        "type": "object",
        "properties": {
            "answer": {
                "type": "string",
                "description": "The complete final answer, also a question that you must ask.",
            },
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
        "required": ["answer", "used_memory"],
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

/// The marks that end a sentence.
const END_MARKS: [char; 3] = ['。', '！', '？'];
/// The closing quotation marks that stay with the sentence after its end mark.
const CLOSING_MARKS: [char; 6] = ['”', '’', '」', '』', '》', '）'];

/// The sentences of `text`, in order: each part up to and with `。`, `！`, or `？` and the closing
/// quotation marks after it, or up to a line break or the end. White space at the two ends of a
/// part goes, and an empty part is no sentence. The Host is the one owner of this rule (ADR 0131).
pub fn sentences(text: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut start = 0;
    let mut chars = text.char_indices().peekable();
    while let Some((at, character)) = chars.next() {
        let end = if character == '\n' {
            Some(at)
        } else if END_MARKS.contains(&character) {
            let mut end = at + character.len_utf8();
            while let Some(&(next, mark)) = chars.peek() {
                if !CLOSING_MARKS.contains(&mark) {
                    break;
                }
                end = next + mark.len_utf8();
                chars.next();
            }
            Some(end)
        } else {
            None
        };
        if let Some(end) = end {
            parts.push(&text[start..end]);
            start = if character == '\n' { at + 1 } else { end };
        }
    }
    parts.push(&text[start..]);
    parts
        .into_iter()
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
