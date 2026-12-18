//! Pinned UTF-8/LF human-readable manuscript export profile.

use std::fmt::{self, Write};

use crate::{FirstLine, ManuscriptBlockKind};

/// The profile of a new export: the layout of v1, and the first line of each paragraph (ADR 0127). An Artifact of v1
/// keeps its bytes.
pub const READABLE_EXPORT_PROFILE: &str = "storyos.readable-export.utf8-lf.v2";
/// The start of an indented paragraph in the profile v2: two ideographic spaces.
const READABLE_EXPORT_INDENT: &str = "\u{3000}\u{3000}";
pub const READABLE_EXPORT_UNAVAILABLE_MARKER: &str = "[unavailable]";

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReadableExportChapter {
    pub title: String,
    pub body: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReadableExportVolume {
    pub title: String,
    pub chapters: Vec<ReadableExportChapter>,
}

/// The body of a Chapter in the profile v2: the kind, the text, and the first line of each Block, with LF between
/// them. A paragraph that is indented, or that has no first line of its own while `default` is indented, starts with
/// `READABLE_EXPORT_INDENT`. A flush paragraph, a heading, and an empty paragraph start with nothing. No character of
/// a text changes.
pub fn readable_chapter_body<'a>(
    blocks: impl IntoIterator<Item = (&'a ManuscriptBlockKind, &'a str, Option<FirstLine>)>,
    default: FirstLine,
) -> String {
    let mut body = String::new();
    for (index, (kind, text, first_line)) in blocks.into_iter().enumerate() {
        if index > 0 {
            body.push('\n');
        }
        if *kind == ManuscriptBlockKind::Paragraph
            && !text.is_empty()
            && first_line.unwrap_or(default) == FirstLine::Indented
        {
            body.push_str(READABLE_EXPORT_INDENT);
        }
        body.push_str(text);
    }
    body
}

/// Render one manuscript as UTF-8 with LF separators and a final newline.
///
/// Volume and Chapter order is the caller-supplied order. Missing Chapter body
/// is the explicit non-prose marker, never invented text.
pub fn render_readable_manuscript(volumes: &[ReadableExportVolume]) -> String {
    let mut output = String::new();
    append_readable_manuscript(&mut output, volumes).expect("writing to String cannot fail");
    output
}

fn append_readable_manuscript(
    output: &mut impl Write,
    volumes: &[ReadableExportVolume],
) -> fmt::Result {
    for (volume_index, volume) in volumes.iter().enumerate() {
        if volume_index > 0 {
            output.write_str("\n\n")?;
        }
        write!(output, "# {}", volume.title)?;
        for chapter in &volume.chapters {
            write!(output, "\n\n## {}", chapter.title)?;
            output.write_str("\n\n")?;
            output.write_str(
                chapter
                    .body
                    .as_deref()
                    .unwrap_or(READABLE_EXPORT_UNAVAILABLE_MARKER),
            )?;
        }
    }
    output.write_char('\n')
}

#[cfg(test)]
#[path = "readable_export_tests.rs"]
mod tests;
