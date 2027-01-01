//! The title that a reader shows for a Chapter: its number by its place in the book, and its name.
//! The stored title stays as the author typed it. `apps/web/src/chapter-number.ts` has the same rule
//! for the page, and `fixtures/chapter-titles/books.json` tests both.

/// The names that take no number, alone or before a character that is no letter and no digit.
const UNNUMBERED: [&str; 9] = [
    "楔子", "序", "序章", "序言", "序幕", "引子", "前言", "后记", "尾声",
];
const CHINESE_DIGITS: &str = "零〇一二两三四五六七八九十百千万";

/// The title of one live Chapter of the book.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChapterTitle {
    /// The address of the Chapter in the Host Tools: its number, or, for a Chapter with no number,
    /// its place among those Chapters as a number below 0.
    pub address: i64,
    pub shown: String,
}

/// The name in the stored or shown title `title`: the title with no number at its start.
pub fn chapter_name(title: &str) -> &str {
    let title = title.trim();
    after_number(title).unwrap_or(title)
}

fn after_number(title: &str) -> Option<&str> {
    let separates = |letter: char| letter.is_whitespace() || "：:、.·-—".contains(letter);
    let start = title.strip_prefix('第')?;
    let rest = start.trim_start_matches(|letter: char| letter.is_ascii_digit());
    let rest = match rest.len() == start.len() {
        true => start.trim_start_matches(|letter| CHINESE_DIGITS.contains(letter)),
        false => rest,
    };
    if rest.len() == start.len() {
        return None;
    }
    let name = match rest.strip_prefix('章') {
        Some(name) => name,
        // 第一回合 and 第一节课 are names.
        None => (rest.strip_prefix(['回', '节']))
            .filter(|name| name.is_empty() || name.starts_with(separates))?,
    };
    Some(name.trim_start_matches(separates))
}

fn takes_number(name: &str) -> bool {
    !name.starts_with("番外")
        && !UNNUMBERED.iter().any(|word| {
            (name.strip_prefix(word)).is_some_and(|rest| !rest.starts_with(char::is_alphanumeric))
        })
}

/// The titles of the live Chapters with the stored titles `stored`, in the order of the book.
pub fn chapter_titles<'a>(stored: impl IntoIterator<Item = &'a str>) -> Vec<ChapterTitle> {
    let (mut numbered, mut unnumbered) = (0, 0);
    (stored.into_iter())
        .map(|title| {
            let name = chapter_name(title);
            if !takes_number(name) {
                unnumbered -= 1;
                return ChapterTitle {
                    address: unnumbered,
                    shown: name.to_owned(),
                };
            }
            numbered += 1;
            let shown = match name {
                "" => format!("第{numbered}章"),
                name => format!("第{numbered}章 {name}"),
            };
            ChapterTitle {
                address: numbered,
                shown,
            }
        })
        .collect()
}

#[cfg(test)]
#[path = "chapter_title_tests.rs"]
mod tests;
