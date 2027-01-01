//! Qualify bounded human passage references for the Host-fake request profile.

use serde::{Deserialize, Serialize};

pub const ORDINARY_PASSAGE_PROFILE: &str = "storyos.host-fake.passage-resolution.v1";
// The finite fake metadata profile uses the absolute Query ceilings in protocol section 15.2.
pub const ORDINARY_REFERENCE_POSITION_LIMIT: usize = 500;
pub const ORDINARY_REFERENCE_CLAUSE_LIMIT: usize = 128;
pub const PASSAGE_REFERENCE_QUESTION: &str =
    "Which unique Chapter and paragraph numbers should I revise?";

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum OrdinaryPassageResolution {
    Resolved,
    Clarification,
}

#[derive(Debug, Eq, PartialEq)]
pub enum HumanChapterReference {
    /// A shown title, or only the name in it.
    Title(String),
    /// The shown number.
    Ordinal(usize),
    Current,
}

#[derive(Debug, Eq, PartialEq)]
pub struct HumanPassageReference {
    pub chapter: HumanChapterReference,
    pub first: usize,
    pub last: usize,
    pub from_end: bool,
}

/// Legacy input has no resolution; a malformed qualified request needs clarification.
pub fn parse_ordinary_passage_request(
    text: &str,
) -> Option<Result<Vec<HumanPassageReference>, ()>> {
    if crate::assemble_context::count_context_item_tokens(text) > crate::CONTEXT_ITEM_TOKEN_LIMIT {
        return None;
    }
    let text = text
        .trim()
        .trim_start_matches("Please ")
        .trim_start_matches("please ")
        .trim_start_matches('请');
    let lower = text.to_ascii_lowercase();
    if ![
        "revise ", "rewrite ", "tighten ", "修改", "改写", "润色", "精简",
    ]
    .iter()
    .any(|verb| lower.starts_with(verb))
        || [
            "Revise this passage:",
            "Revise these passages",
            "Tighten this paragraph",
        ]
        .iter()
        .any(|prefix| text.starts_with(prefix))
    {
        return None;
    }
    let quoted = text.replace(['“', '”', '《', '》'], "\"");
    let normalized = quoted
        .split('"')
        .enumerate()
        .map(|(index, part)| {
            if index % 2 == 0 {
                part.replace(" and ", "|")
                    .replace(['和', '、', '；', ';'], "|")
            } else {
                part.to_owned()
            }
        })
        .collect::<Vec<_>>()
        .join("\"");
    if normalized.split('|').count() > ORDINARY_REFERENCE_CLAUSE_LIMIT {
        return Some(Err(()));
    }
    Some(
        normalized
            .split('|')
            .map(|clause| {
                let mut remainder = clause.to_owned();
                let chapter = if let Some(start) = clause.find('"') {
                    let end = clause[start + 1..].find('"').ok_or(())? + start + 1;
                    let title = clause[start + 1..end].to_owned();
                    remainder.replace_range(start..=end, "");
                    HumanChapterReference::Title(title)
                } else if clause.contains("this chapter")
                    || clause.contains("current chapter")
                    || clause.contains("当前章")
                    || clause.contains("本章")
                {
                    HumanChapterReference::Current
                } else if let Some((before, after)) = clause.split_once("chapter ") {
                    let ordinal = after.split_whitespace().next().ok_or(())?;
                    remainder = before.to_owned() + after.strip_prefix(ordinal).ok_or(())?;
                    let ordinal = number(ordinal).ok_or(())?;
                    if ordinal == 0 || ordinal > ORDINARY_REFERENCE_POSITION_LIMIT {
                        return Err(());
                    }
                    HumanChapterReference::Ordinal(ordinal)
                } else {
                    return Err(());
                };
                let (first, last, from_end) = positions(&remainder).ok_or(())?;
                if first == 0 || last < first || last > ORDINARY_REFERENCE_POSITION_LIMIT {
                    return Err(());
                }
                Ok(HumanPassageReference {
                    chapter,
                    first,
                    last,
                    from_end,
                })
            })
            .collect(),
    )
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Word {
    Paragraph,
    Paragraphs,
    /// `段`, which has its number before it.
    Duan,
    Number(usize),
    /// `前`, or `first` before a number.
    First,
    /// `后` after which a number comes, or `last`.
    Last,
    /// A mark between two numbers.
    Dash,
    To,
    Other,
}

/// The numbers at one word for a paragraph, and the places of their first and their last word.
struct Numbered {
    words: (usize, usize),
    first: usize,
    last: usize,
    from_end: bool,
}

/// The first and the last paragraph that `clause` names, and whether they count from the end. A number names a
/// paragraph only at a word for a paragraph, and two numbers are a range only with a word between them.
fn positions(clause: &str) -> Option<(usize, usize, bool)> {
    let mut text = clause.to_ascii_lowercase().replace('第', " ");
    for (mark, spaced) in [
        ("段", " 段 "),
        ("前", " 前 "),
        ("后", " 后 "),
        ("至", " - "),
        ("到", " - "),
        ("-", " - "),
    ] {
        text = text.replace(mark, spaced);
    }
    let tokens: Vec<_> = text.split_whitespace().collect();
    let words: Vec<Word> = (tokens.iter().enumerate())
        .map(|(index, token)| {
            let before_number = (tokens.get(index + 1)).is_some_and(|next| number(next).is_some());
            match *token {
                "段" => Word::Duan,
                "-" => Word::Dash,
                "to" | "through" => Word::To,
                "前" => Word::First,
                "first" if before_number => Word::First,
                "后" if before_number => Word::Last,
                "last" => Word::Last,
                _ if token.starts_with("paragraphs") => Word::Paragraphs,
                _ if token.starts_with("paragraph") => Word::Paragraph,
                _ => number(token).map_or(Word::Other, Word::Number),
            }
        })
        .collect();
    let numbered: Vec<_> = (0..words.len())
        .filter_map(|at| numbered(&words, at))
        .collect();
    match numbered.as_slice() {
        [one] => Some((one.first, one.last, one.from_end)),
        [first, second]
            if matches!(words[first.words.1 + 1], Word::Dash | Word::To)
                && first.words.1 + 2 == second.words.0
                && !first.from_end
                && !second.from_end =>
        {
            Some((first.first, second.last, false))
        }
        _ => None,
    }
}

fn numbered(words: &[Word], at: usize) -> Option<Numbered> {
    let before = |distance: usize| at.checked_sub(distance).map(|index| words[index]);
    let after = |distance: usize| words.get(at + distance).copied();
    if !matches!(words[at], Word::Duan | Word::Paragraph | Word::Paragraphs) {
        return None;
    }
    let (first, last, start) = match (before(3), before(2), before(1)) {
        (Some(Word::Number(first)), Some(Word::Dash | Word::To), Some(Word::Number(last))) => {
            (first, last, at - 3)
        }
        (_, range, Some(Word::Number(count))) => match range {
            Some(Word::First) => (1, count, at - 2),
            Some(Word::Last) => {
                return Some(Numbered {
                    words: (at - 2, at),
                    first: 1,
                    last: count,
                    from_end: true,
                });
            }
            _ => (count, count, at - 1),
        },
        (.., Some(Word::Last)) if words[at] != Word::Duan => {
            return Some(Numbered {
                words: (at - 1, at),
                first: 1,
                last: 1,
                from_end: true,
            });
        }
        _ if words[at] == Word::Duan => return None,
        _ => {
            let Some(Word::Number(first)) = after(1) else {
                return None;
            };
            // "paragraph 2 to 3 sentences" names one paragraph.
            let (last, end) = match (after(2), after(3)) {
                (Some(Word::Dash), Some(Word::Number(last))) => (last, at + 3),
                (Some(Word::To), Some(Word::Number(last))) if words[at] == Word::Paragraphs => {
                    (last, at + 3)
                }
                _ => (first, at + 1),
            };
            return Some(Numbered {
                words: (at, end),
                first,
                last,
                from_end: false,
            });
        }
    };
    Some(Numbered {
        words: (start, at),
        first,
        last,
        from_end: false,
    })
}

fn number(word: &str) -> Option<usize> {
    match word.trim_matches(['.', ',', '。', '的']) {
        "first" | "one" | "一" => Some(1),
        "second" | "two" | "二" | "两" => Some(2),
        "third" | "three" | "三" => Some(3),
        "fourth" | "four" | "四" => Some(4),
        "fifth" | "five" | "五" => Some(5),
        value => value.parse().ok(),
    }
}

#[cfg(test)]
#[path = "ordinary_passage_request_tests.rs"]
mod tests;
