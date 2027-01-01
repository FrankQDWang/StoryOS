//! The Host Tool `search_manuscript` (ADR 0095): the Agent finds an exact term in the
//! whole manuscript. The Tool and the author search of the writing workspace use one exact match.
//! The result is the authoritative head text of each Block that has a match, at the time of the
//! call, in the bounds of one Context item, and a later call goes on after its last Block. The
//! call has no external effect and gives the Agent no target.

use serde::Deserialize;
use serde_json::{Value, json};

use crate::read_chapter::{block_line, bounded_result};
use crate::readable_manuscript::TEXT_BEFORE_THE_PLACE;
use crate::unshown_blocks::cut_chars;
use crate::{
    IntakeRefusal, ReadableManuscript, TOOL_RESULT_TEXT_MAX_BYTES, ToolIntake, ToolOperation,
    ToolResultText, ToolSpec,
};

/// The count of matches at which the author search stops. The Tool has no such limit, because the
/// Agent needs each place of a name before a replacement in the whole manuscript.
pub const MANUSCRIPT_SEARCH_MATCH_LIMIT: usize = 500;

pub const SEARCH_MANUSCRIPT_TOOL_SPEC: ToolSpec = ToolSpec {
    revision: "storyos.tool.search-manuscript.v1",
    operation: ToolOperation::SearchManuscript,
    intake_contract: &[],
    envelope: None,
    // The Context item of a result is at or below the item limit (ADR 0052).
    result_text_max_bytes: TOOL_RESULT_TEXT_MAX_BYTES,
};

pub(crate) const DESCRIPTION: &str = "Finds each place where an exact word or phrase occurs in \
the manuscript, for example a name. The result gives each Block that has the text. Then read the \
Blocks near a match with read_chapter.";

const NO_MATCH: &str = "No Block of the manuscript text that you can read has this exact text, and \
this is not a failure.";

const NO_LATER_MATCH: &str = "No Block after this Block in the text that you can read has this exact \
text, and this is not a failure.";

/// The strict JSON Schema of the arguments.
pub(crate) fn parameters() -> Value {
    json!({
        "type": "object",
        "properties": {
            "query": {
                "type": "string",
                "description": "The exact text to find, with the same letter case. It is not a \
                                question."
            },
            "after_block_id": {
                "type": ["string", "null"],
                "description": "Null starts at the first Block of the manuscript. When a result \
                                is not complete, give the block_id that its last line names, and \
                                the search goes on after that Block."
            }
        },
        "required": ["query", "after_block_id"],
        "additionalProperties": false
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Arguments {
    query: String,
    // A stored call from before the field does not have it.
    #[serde(default)]
    after_block_id: Option<String>,
}

/// The typed intake: a query by the query rule of `web_search`, and a Block that the manuscript at
/// the time of the call decides.
pub(crate) fn intake(arguments: &Value) -> Result<ToolIntake, IntakeRefusal> {
    let Arguments {
        query,
        after_block_id,
    } = Arguments::deserialize(arguments).map_err(|_| IntakeRefusal::Malformed)?;
    if !crate::tool_spec::query_fits(&query) {
        return Err(IntakeRefusal::Query);
    }
    if (after_block_id.as_ref()).is_some_and(|block_id| block_id.contains('\0')) {
        return Err(IntakeRefusal::UnstorableText);
    }
    Ok(ToolIntake::SearchManuscript {
        query,
        after_block_id,
    })
}

/// Why the Host refused one validated `search_manuscript` call: the text that the call can read does not have the Block to go on after.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SearchStartNotFound;

impl SearchStartNotFound {
    /// The stable label of the refusal, for the `refusal` of the ToolCall row.
    pub fn label(self) -> &'static str {
        "block_not_found"
    }

    /// The result of the refused call: the reason in one sentence.
    pub fn result(self) -> ToolResultText {
        crate::host_tool_result(
            "The Host refused this call because no Block of the manuscript text that you can read \
             has this after_block_id now: search again with after_block_id null, so no result is \
             available, and this is not an empty result.",
        )
    }
}

/// The byte position of the start of each exact match of `query` in the text `text` of one Block:
/// the same text with the same letter case, from the start of the Block, with no overlap. An
/// empty query has no match.
pub fn exact_matches<'a>(text: &'a str, query: &'a str) -> impl Iterator<Item = usize> + 'a {
    text.match_indices(query)
        .take_while(move |_| !query.is_empty())
        .map(|(start, _)| start)
}

/// The result of a search of `query` in `manuscript`, in manuscript order, for the native call
/// `call_id`. The result has one header line and then each Block that has a match, below the line of its Chapter, from the start of the manuscript or after the Block
/// `after_block_id`, while the `tool_result` item of the call, with its boundary and its escape,
/// fits in the item limit. The header has the counts of all of `manuscript`. When a later Block
/// has a match, the last line gives the Block that the next search goes on after. When the first
/// Block does not fit with that line, the result has only the first Block and the line, and the
/// bounded projection cuts it.
pub fn admit_manuscript_search(
    manuscript: &ReadableManuscript,
    query: &str,
    after_block_id: Option<&str>,
    call_id: &str,
) -> Result<ToolResultText, SearchStartNotFound> {
    let chapters = &manuscript.chapters;
    // Each Block with a match: the index of its Chapter, its index, and its count of matches.
    let mut hits: Vec<(usize, usize, usize)> = Vec::new();
    // The count of the first hits that the result does not have.
    let mut skipped = after_block_id.is_none().then_some(0);
    for (chapter, read) in chapters.iter().enumerate() {
        for (block, readable) in read.blocks.iter().enumerate() {
            let count = exact_matches(&readable.text, query).count();
            if count > 0 {
                hits.push((chapter, block, count));
            }
            if after_block_id == Some(readable.block_id.as_str()) {
                skipped = Some(hits.len());
            }
        }
    }
    let skipped = skipped.ok_or(SearchStartNotFound)?;
    let found: usize = hits.iter().map(|(_, _, count)| count).sum();
    let blocks = hits.len();
    let hits = &hits[skipped..];
    let header = |returned: usize| {
        crate::project_archive::canonical_json(&json!({
            "query": query,
            "matches": found,
            "complete": returned == hits.len(),
            "blocks": blocks,
            "blocks_returned": returned,
        }))
    };
    if hits.is_empty() {
        let sentence = match blocks {
            0 => NO_MATCH,
            _ => NO_LATER_MATCH,
        };
        return Ok(crate::host_tool_result(&format!(
            "{}\n{sentence}",
            header(0)
        )));
    }
    let readable = |(chapter, block, _): (usize, usize, usize)| &chapters[chapter].blocks[block];
    let matches = |count: usize| match count {
        1 => "1 match".to_owned(),
        count => format!("{count} matches"),
    };
    let line = |hit: (usize, usize, usize)| {
        let (chapter, block, count) = hit;
        let note = match manuscript.hidden_rest(chapter, block) {
            Some(_) => format!("{}, {TEXT_BEFORE_THE_PLACE}", matches(count)),
            None => matches(count),
        };
        block_line(block + 1, Some(&note), &readable(hit).block_id)
    };
    let parts: Vec<String> = (hits.iter().enumerate())
        .map(|(index, &hit)| {
            let chapter = hit.0;
            let read = &chapters[chapter];
            let chapter_line = match index == 0 || hits[index - 1].0 != chapter {
                true => format!(
                    "\n{}",
                    crate::project_archive::canonical_json(&json!({
                        "chapter": read.address,
                        "title": read.title,
                        "chapter_id": read.chapter_id,
                        "revision_id": read.revision_id,
                    }))
                ),
                false => String::new(),
            };
            format!("{chapter_line}\n{}\n{}", line(hit), readable(hit).text)
        })
        .collect();
    // An incomplete result keeps one Block or more.
    let more = |kept: usize| {
        format!(
            "\n[This result does not have the other {} Blocks with a match. To go on, search the \
             same text with after_block_id \"{}\".]",
            hits.len() - kept,
            readable(hits[kept - 1]).block_id
        )
    };
    let (mut result, kept) = bounded_result(&parts, header, more, call_id);
    // The projection cuts one Block that is over the limit, and a part is no read of the Block.
    let chars = |hit| readable(hit).text.chars().count();
    let cut = cut_chars(&result.text, &line(hits[0]), chars(hits[0]), call_id);
    // The Block of the caret is the last one of the manuscript here.
    let last = hits[kept - 1];
    let part = (cut.map(|cut| (hits[0], cut)))
        .or_else(|| (manuscript.hidden_rest(last.0, last.1)).map(|_| (last, chars(last))));
    result.shown_chapters = crate::ShownChapter::each_once(
        (hits[..kept].iter()).map(|&hit| {
            let whole = part.is_none_or(|(part, _)| part != hit);
            (hit.0, whole.then_some(readable(hit).block_id.as_str()))
        }),
        |chapter| crate::ShownChapter::of(&chapters[chapter]),
    );
    let unshown = &mut result.unshown_blocks;
    unshown.partial.extend(
        part.map(|((chapter, block, _), chars)| crate::PartialBlock {
            chapter_id: chapters[chapter].chapter_id.clone(),
            revision_id: chapters[chapter].revision_id.clone(),
            block: block + 1,
            first_char: 0,
            chars,
        }),
    );
    unshown.omit(
        crate::OmissionReason::ResultLimit,
        (hits[kept..].iter()).map(|&(chapter, block, _)| (chapter, block + 1)),
        |chapter| {
            (
                &chapters[chapter].chapter_id,
                &chapters[chapter].revision_id,
            )
        },
    );
    Ok(result)
}

#[cfg(test)]
#[path = "search_manuscript_tests.rs"]
mod tests;
