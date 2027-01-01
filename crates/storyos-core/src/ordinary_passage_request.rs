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
    /// `第`, which makes the number after it an ordinal.
    Di,
    Duan,
    /// `倒数`, which counts the number after `第` from the end.
    Backward,
    /// `前` and `后`.
    Before,
    After,
    Last,
    Paragraph,
    Paragraphs,
    Number(usize),
    /// `first` to `fifth`.
    Ordinal(usize),
    Dash,
    To,
    Other,
}

/// The first and the last paragraph that `clause` names, and whether they count from the end. A number names a
/// paragraph only in an ordinal form, so a count, as in `写成 3 段`, names nothing. Two named places name nothing.
fn positions(clause: &str) -> Option<(usize, usize, bool)> {
    let words = words(clause);
    let mut found = None;
    let mut at = 0;
    while at < words.len() {
        let Some((place, length)) = named(&words[at..]) else {
            at += 1;
            continue;
        };
        if found.replace(place).is_some() {
            return None;
        }
        at += length;
    }
    found
}

/// The place that the start of `words` names, and the count of its words.
fn named(words: &[Word]) -> Option<((usize, usize, bool), usize)> {
    use Word::{
        After, Backward, Before, Dash, Di, Duan, Last, Number, Ordinal, Paragraph, Paragraphs, To,
    };
    Some(match *words {
        [Di, Number(first), Duan, Dash, Di, Number(last), Duan, ..] => ((first, last, false), 7),
        [Backward, Di, ..] => {
            let ((first, last, _), length) = named(&words[1..])?;
            ((first, last, true), length + 1)
        }
        [Di, Number(first), Dash, Di, Number(last), Duan, ..] => ((first, last, false), 6),
        [Di, Number(first), Dash, Number(last), Duan, ..] => ((first, last, false), 5),
        [Di, Number(one), Duan, ..] => ((one, one, false), 3),
        [Before, Number(count), Duan, ..] => ((1, count, false), 3),
        [After, Number(count), Duan, ..] => ((1, count, true), 3),
        [Ordinal(1), Number(count), Paragraph | Paragraphs, ..] => ((1, count, false), 3),
        [Last, Number(count), Paragraph | Paragraphs, ..] => ((1, count, true), 3),
        [Last, Paragraph, ..] => ((1, 1, true), 2),
        [Ordinal(one), Paragraph, ..] => ((one, one, false), 2),
        [
            Paragraph | Paragraphs,
            Number(first),
            Dash,
            Number(last),
            ..,
        ]
        | [Paragraphs, Number(first), To, Number(last), ..] => ((first, last, false), 4),
        // "paragraph 2 to 3 sentences" names one paragraph.
        [Paragraph, Number(one), ..] => ((one, one, false), 2),
        _ => return None,
    })
}

fn words(clause: &str) -> Vec<Word> {
    let mut text = clause.to_ascii_lowercase();
    // These words have `前` or `后` and name no place.
    for other in ["然后", "之后", "以后", "之前", "以前", "目前"] {
        text = text.replace(other, " , ");
    }
    for mark in ["倒数", "第", "段", "前", "后", "至", "到", "-"] {
        text = text.replace(mark, &format!(" {mark} "));
    }
    (text.split_whitespace())
        .map(|token| match token {
            "倒数" => Word::Backward,
            "第" => Word::Di,
            "段" => Word::Duan,
            "前" => Word::Before,
            "后" => Word::After,
            "至" | "到" | "-" => Word::Dash,
            "to" | "through" => Word::To,
            "last" => Word::Last,
            "first" => Word::Ordinal(1),
            "second" => Word::Ordinal(2),
            "third" => Word::Ordinal(3),
            "fourth" => Word::Ordinal(4),
            "fifth" => Word::Ordinal(5),
            _ if token.starts_with("paragraphs") => Word::Paragraphs,
            _ if token.starts_with("paragraph") => Word::Paragraph,
            _ => number(token).map_or(Word::Other, Word::Number),
        })
        .collect()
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
