//! The change texts and the answer text of a Run Preview (ADR 0109, ADR 0111). The
//! arguments text of a `propose_edit` call or of a `finish` call grows while the model writes it,
//! so it can stop at any character.

use std::iter::Peekable;
use std::str::Chars;

/// The decoded text of each started `candidate_text` of `changes`, in item order, up to the last
/// complete character. A value that has not started gives no entry.
pub(crate) fn started_candidate_texts(arguments: &str) -> Vec<String> {
    started_texts(arguments, in_candidate_text)
}

/// The decoded text of the started `answer` of the arguments of a `finish` call, up to the last
/// complete character, or `None` when the value has not started.
pub(crate) fn started_answer(arguments: &str) -> Option<String> {
    started_texts(arguments, in_answer).pop()
}

/// The decoded text of the started Work Note `note` of the arguments of a call (ADR 0144), or
/// `None` when the value has not started.
pub(crate) fn started_note(arguments: &str) -> Option<String> {
    started_texts(arguments, in_note).pop()
}

/// The decoded text of each started string value at a path that `target` accepts.
fn started_texts(arguments: &str, target: fn(&[Frame]) -> bool) -> Vec<String> {
    let mut scan = Scan {
        chars: arguments.chars().peekable(),
        path: Vec::new(),
        texts: Vec::new(),
        target,
    };
    scan.run();
    scan.texts
}

/// Whether the next string is the value of `candidate_text` in an item of `changes`.
fn in_candidate_text(path: &[Frame]) -> bool {
    match path {
        [
            Frame::Object {
                key: Some(changes),
                value: true,
            },
            Frame::Array,
            Frame::Object {
                key: Some(field),
                value: true,
            },
        ] => changes == "changes" && field == "candidate_text",
        _ => false,
    }
}

/// Whether the next string is the value of the top member `answer`.
fn in_answer(path: &[Frame]) -> bool {
    matches!(path, [Frame::Object { key: Some(key), value: true }] if key == "answer")
}

/// Whether the next string is the value of the top member `note`.
fn in_note(path: &[Frame]) -> bool {
    matches!(path, [Frame::Object { key: Some(key), value: true }] if key == crate::WORK_NOTE)
}

enum Frame {
    Array,
    /// `value` is true after the colon of the member `key`.
    Object {
        key: Option<String>,
        value: bool,
    },
}

struct Scan<'a> {
    chars: Peekable<Chars<'a>>,
    path: Vec<Frame>,
    texts: Vec<String>,
    target: fn(&[Frame]) -> bool,
}

impl Scan<'_> {
    fn run(&mut self) {
        while let Some(char) = self.chars.next() {
            match char {
                '{' => self.path.push(Frame::Object {
                    key: None,
                    value: false,
                }),
                '[' => self.path.push(Frame::Array),
                '}' | ']' => {
                    self.path.pop();
                }
                ':' => {
                    if let Some(Frame::Object { value, .. }) = self.path.last_mut() {
                        *value = true;
                    }
                }
                ',' => {
                    if let Some(Frame::Object { key, value }) = self.path.last_mut() {
                        *key = None;
                        *value = false;
                    }
                }
                // The text stops in the string.
                '"' if !self.string() => return,
                _ => {}
            }
        }
    }

    /// Reads one string after its opening quote. Returns false when the text stops in it.
    fn string(&mut self) -> bool {
        let target = (self.target)(&self.path);
        let (text, complete) = read_string(&mut self.chars);
        match self.path.last_mut() {
            Some(Frame::Object { key, value: false }) => *key = Some(text),
            Some(Frame::Object { value: true, .. }) | Some(Frame::Array) | None => {
                if target {
                    self.texts.push(text);
                }
            }
        }
        complete
    }
}

/// The decoded string after its opening quote, up to the last complete character, and whether
/// its closing quote came. An escape that is not valid ends the string as if the text stopped.
fn read_string(chars: &mut Peekable<Chars<'_>>) -> (String, bool) {
    let mut text = String::new();
    // The high half of a surrogate pair, until its low half comes.
    let mut high: Option<u32> = None;
    loop {
        let Some(char) = chars.next() else {
            return (text, false);
        };
        let decoded = match char {
            '"' => {
                if high.is_some() {
                    text.push(char::REPLACEMENT_CHARACTER);
                }
                return (text, true);
            }
            '\\' => match chars.next() {
                Some('"') => '"',
                Some('\\') => '\\',
                Some('/') => '/',
                Some('b') => '\x08',
                Some('f') => '\x0c',
                Some('n') => '\n',
                Some('r') => '\r',
                Some('t') => '\t',
                Some('u') => {
                    let Some(unit) = hex_unit(chars) else {
                        return (text, false);
                    };
                    match unit {
                        0xd800..=0xdbff => {
                            if high.replace(unit).is_some() {
                                text.push(char::REPLACEMENT_CHARACTER);
                            }
                            continue;
                        }
                        0xdc00..=0xdfff => match high.take() {
                            Some(high) => {
                                char::from_u32(0x10000 + ((high - 0xd800) << 10) + (unit - 0xdc00))
                                    .unwrap_or(char::REPLACEMENT_CHARACTER)
                            }
                            None => char::REPLACEMENT_CHARACTER,
                        },
                        _ => char::from_u32(unit).unwrap_or(char::REPLACEMENT_CHARACTER),
                    }
                }
                Some(_) | None => return (text, false),
            },
            other => other,
        };
        if high.take().is_some() {
            text.push(char::REPLACEMENT_CHARACTER);
        }
        text.push(decoded);
    }
}

/// The value of the four hex digits of a `\u` escape, or `None` when the text stops in them.
fn hex_unit(chars: &mut Peekable<Chars<'_>>) -> Option<u32> {
    let mut unit = 0;
    for _ in 0..4 {
        unit = unit * 16 + chars.next()?.to_digit(16)?;
    }
    Some(unit)
}

#[cfg(test)]
#[path = "propose_edit_preview_tests.rs"]
mod tests;
