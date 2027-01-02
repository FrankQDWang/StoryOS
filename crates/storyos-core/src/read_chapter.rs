//! The Host Tool `read_chapter` (ADR 0095): the Agent reads the text of one Chapter of
//! the manuscript, or a range of its Blocks. The call names the Chapter by its number in the
//! Chapter list, and the range by the numbers of its first and last Block. The result is the
//! authoritative head text of the Chapter at the time of the call, in the bounds of one Context
//! item, and the next request sends it as the output of the call. A Block with an open suggestion
//! has the text of the suggestion after its text. The call has no external effect.

use serde::Deserialize;
use serde_json::{Value, json};

use crate::assemble_context::count_context_item_tokens;
use crate::{
    CONTEXT_ITEM_TOKEN_LIMIT, IntakeRefusal, OmissionReason, OpenCandidate, PartialBlock,
    TOOL_RESULT_TEXT_MAX_BYTES, ToolIntake, ToolOperation, ToolResultProjection, ToolResultText,
    ToolSpec, open_suggestion_mark,
};

pub const READ_CHAPTER_TOOL_SPEC: ToolSpec = ToolSpec {
    revision: "storyos.tool.read-chapter.v1",
    operation: ToolOperation::ReadChapter,
    intake_contract: &[],
    envelope: None,
    // The Context item of a result is at or below the item limit (ADR 0052).
    result_text_max_bytes: TOOL_RESULT_TEXT_MAX_BYTES,
};

pub(crate) const DESCRIPTION: &str = "Reads the text of one Chapter of the manuscript. Call it \
when the author request needs the text of a Chapter that is not the Working text. Give a range of \
Blocks to continue a Chapter after an earlier result or to read the Blocks near a match of \
search_manuscript.";

/// The strict JSON Schema of the arguments.
pub(crate) fn parameters() -> Value {
    json!({
        "type": "object",
        "properties": {
            "chapter": {
                "type": "integer",
                "description": "The number of a Chapter in the section Chapter list."
            },
            "first_block": {
                "type": ["integer", "null"],
                "description": "The number of the first Block to read, from 1. Null reads from \
                                the first Block of the Chapter."
            },
            "last_block": {
                "type": ["integer", "null"],
                "description": "The number of the last Block to read. Null reads to the last \
                                Block of the Chapter."
            }
        },
        "required": ["chapter", "first_block", "last_block"],
        "additionalProperties": false
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Arguments {
    chapter: i64,
    first_block: Option<i64>,
    last_block: Option<i64>,
}

/// The typed intake. A value that is not an integer or, for a Block, null does not fit. The
/// manuscript at the time of the call decides each integer.
pub(crate) fn intake(arguments: &Value) -> Result<ToolIntake, IntakeRefusal> {
    let Arguments {
        chapter,
        first_block,
        last_block,
    } = Arguments::deserialize(arguments).map_err(|_| IntakeRefusal::Malformed)?;
    Ok(ToolIntake::ReadChapter {
        chapter,
        first_block,
        last_block,
    })
}

/// Why the Host refused one validated `read_chapter` call. The result gives the reason.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChapterReadRefusal {
    /// No live Chapter of the Project has the number at the time of the call.
    NotFound,
    /// The first Block is below 1 or above the count `blocks` of the Blocks of the Chapter, or
    /// the last Block is below the first Block.
    BlockRangeInvalid { blocks: usize },
}

impl ChapterReadRefusal {
    /// The stable label of the refusal, for the `refusal` of the ToolCall row.
    pub fn label(self) -> &'static str {
        match self {
            Self::NotFound => "chapter_not_found",
            Self::BlockRangeInvalid { .. } => "block_range_invalid",
        }
    }

    /// The result of the refused call: the reason in one sentence.
    pub fn result(self) -> ToolResultText {
        let reason = match self {
            Self::NotFound => "no Chapter of the manuscript has this number now: use a number of \
                               the section Chapter list"
                .to_owned(),
            Self::BlockRangeInvalid { blocks } => format!(
                "the range of Blocks is not in this Chapter, which has {blocks} Blocks now: give a \
                 first_block from 1 to {blocks}, or null, and a last_block that is not below it"
            ),
        };
        crate::host_tool_result(&format!(
            "The Host refused this call because {reason}, so no result is available, and this is \
             not an empty result."
        ))
    }
}

/// One live Chapter of the Project at the time of the call, in manuscript order.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReadableChapter {
    pub chapter_id: String,
    /// The address of the Chapter in the Host Tools (`ChapterTitle`).
    pub address: i64,
    /// The shown title.
    pub title: String,
    /// The head revision of the Chapter that the read gave.
    pub revision_id: String,
    /// Each Block of the head, in Block order.
    pub blocks: Vec<ReadableBlock>,
}

/// A Chapter and the Chapter Revision whose Block text one manuscript tool result shows. The Host
/// compares the last text that the model read of a Block, also in an earlier Run whose response the Run
/// continues, with the text now (ADR 0173).
#[derive(Clone, Debug, Eq, PartialEq, serde::Deserialize, serde::Serialize)]
pub struct ShownChapter {
    pub chapter_id: String,
    pub revision_id: String,
    /// The open suggestions that the text shows. `None`: the text does not tell them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub open_candidates: Option<Vec<OpenCandidate>>,
    /// The Blocks that the text shows as a whole. `None`: each Block of the Chapter.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub read_blocks: Option<Vec<String>>,
}

impl ShownChapter {
    pub(crate) fn of(chapter: &ReadableChapter) -> Self {
        Self {
            chapter_id: chapter.chapter_id.clone(),
            revision_id: chapter.revision_id.clone(),
            open_candidates: None,
            read_blocks: None,
        }
    }

    /// The Chapters of the Blocks `blocks`, once each, in the order of their first Block. A Block is
    /// the index of its Chapter and its identity. `None`: the text shows only a part of a Block, which
    /// is no read of the Block. Each Chapter has the Blocks that the text shows.
    pub(crate) fn each_once<'a>(
        blocks: impl IntoIterator<Item = (usize, Option<&'a str>)>,
        chapter: impl Fn(usize) -> Self,
    ) -> Vec<Self> {
        let mut shown: Vec<(usize, Self)> = Vec::new();
        for (index, block_id) in blocks {
            let known = shown.iter().position(|(known, _)| *known == index);
            let position = known.unwrap_or(shown.len());
            if known.is_none() {
                shown.push((index, chapter(index)));
            }
            let read = shown[position].1.read_blocks.get_or_insert_default();
            if let Some(block_id) = block_id
                && !read.iter().any(|read| read == block_id)
            {
                read.push(block_id.to_owned());
            }
        }
        shown.into_iter().map(|(_, chapter)| chapter).collect()
    }
}

/// One Block of the authoritative head of a live Chapter.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReadableBlock {
    pub block_id: String,
    pub text: String,
}

/// The mark of the Block ID `block_id` in each manuscript text that the model gets: the Working
/// text of the request and the results of the manuscript Host Tools.
pub fn block_id_mark(block_id: &str) -> String {
    format!("[block_id: {block_id}]")
}

/// The line of the Block with the number `number` in a result of a manuscript Host Tool: the
/// number, the words `note` after it, and the mark of the Block ID.
pub(crate) fn block_line(number: usize, note: Option<&str>, block_id: &str) -> String {
    let note = note.map_or_else(String::new, |note| format!(": {note}"));
    format!("[block {number}{note}] {}", block_id_mark(block_id))
}

/// The numbers of the first and the last Block that a call names. `None` is the first or the last
/// Block of the Chapter.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct BlockRange {
    pub first: Option<i64>,
    pub last: Option<i64>,
}

/// The result of a read of the Blocks `range` of the Chapter `read`, for the native call `call_id`.
/// `None`: no live Chapter has the number of the call. `candidates` has the open suggestions of
/// that Chapter. A last Block above the count of the Blocks reads to the last Block. The result has
/// one header line and then whole Blocks from the first Block of the range while the `tool_result`
/// item of the call, with its boundary and its escape, fits in the item limit. The first Block that
/// does not fit ends the result with one line that says where the Chapter continues. When the first
/// Block does not fit with that line, the result has only the start of the first Block, the line
/// that says it, and the line of the next Blocks. That line says when the cut is in the open
/// suggestion of the Block, after its complete text.
pub fn admit_chapter_read(
    read: Option<&ReadableChapter>,
    range: BlockRange,
    candidates: Vec<OpenCandidate>,
    call_id: &str,
) -> Result<ToolResultText, ChapterReadRefusal> {
    let read = read.ok_or(ChapterReadRefusal::NotFound)?;
    let count = read.blocks.len();
    let invalid = ChapterReadRefusal::BlockRangeInvalid { blocks: count };
    // The index of the first Block of the range, and the index after its last Block.
    let start = match range.first {
        None => 0,
        Some(first) => {
            usize::try_from(first)
                .ok()
                .filter(|first| (1..=count).contains(first))
                .ok_or(invalid)?
                - 1
        }
    };
    let end = match range.last {
        None => count,
        Some(last) if last < i64::try_from(start + 1).unwrap_or(i64::MAX) => return Err(invalid),
        Some(last) => usize::try_from(last).map_or(count, |last| last.min(count)),
    };
    let header = |kept: usize| {
        crate::project_archive::canonical_json(&json!({
            "chapter": read.address,
            "title": read.title,
            "chapter_id": read.chapter_id,
            "revision_id": read.revision_id,
            "blocks": count,
            "first_block": start + 1,
            "last_block": start + kept,
        }))
    };
    let part = |index: usize| {
        let block = &read.blocks[index];
        let suggestion = (candidates.iter())
            .find(|candidate| candidate.manuscript_block_id == block.block_id)
            .map(|candidate| {
                let mark = open_suggestion_mark(&candidate.candidate_text);
                format!("\n{mark}\n{}", candidate.candidate_text)
            });
        BlockPart {
            before: format!("\n{}\n", block_line(index + 1, None, &block.block_id)),
            text: block.text.clone(),
            suggestion: suggestion.unwrap_or_default(),
        }
    };
    let continues = |next: usize| {
        format!(
            "\n[The Chapter continues at block {next}. This result does not have block {next} or \
             the blocks after it. Read them with first_block {next}.]"
        )
    };
    let blocks: Vec<BlockPart> = (start..end).map(part).collect();
    let number = start + 1;
    let cut_line = |place: CutPlace| match place {
        CutPlace::Text => format!(
            "\n[Block {number} is cut here because of the length limit of one result. This result \
             does not have its text after the cut.]"
        ),
        CutPlace::Suggestion => format!(
            "\n[The open suggestion of block {number} is cut here because of the length limit of one \
             result. The text of block {number} before it is complete.]"
        ),
    };
    let (mut result, kept, cut) = bounded_blocks(
        &blocks,
        |kept| header(kept.count()),
        |kept| continues(start + kept + 1),
        cut_line,
        call_id,
    );
    let shown: Vec<String> = (read.blocks[start..start + kept].iter())
        .filter(|_| cut.is_none())
        .map(|block| block.block_id.clone())
        .collect();
    let open = (candidates.iter())
        .filter(|candidate| shown.contains(&candidate.manuscript_block_id))
        .cloned()
        .collect();
    result.shown_chapters = vec![ShownChapter {
        open_candidates: Some(open),
        read_blocks: (shown.len() < count).then_some(shown),
        ..ShownChapter::of(read)
    }];
    let unshown = &mut result.unshown_blocks;
    unshown.partial.extend(cut.map(|chars| PartialBlock {
        chapter_id: read.chapter_id.clone(),
        revision_id: read.revision_id.clone(),
        block: start + 1,
        first_char: 0,
        chars,
    }));
    unshown.omit(
        OmissionReason::ResultLimit,
        (start + kept..end).map(|index| (0, index + 1)),
        |_| (&read.chapter_id, &read.revision_id),
    );
    Ok(result)
}

/// The result of the native call `call_id` with the first parts of `parts` that fit in the item
/// limit (`kept_prefix`), and the kept count. The text is `head` of the kept count, the kept
/// parts, and, when the result does not keep each part, `tail` of the kept count.
pub(crate) fn bounded_result(
    parts: &[String],
    head: impl Fn(usize) -> String,
    tail: impl Fn(usize) -> String,
    call_id: &str,
) -> (ToolResultText, usize) {
    let count = parts.len();
    let costs: Vec<u64> = parts.iter().map(|part| text_cost(part)).collect();
    let kept = kept_prefix(
        &costs,
        |kept| match kept < count {
            true => text_cost(&head(kept)) + text_cost(&tail(kept)),
            false => text_cost(&head(kept)),
        },
        call_id,
    );
    let tail = match kept < count {
        true => tail(kept),
        false => String::new(),
    };
    let text = format!("{}{}{tail}", head(kept), parts[..kept].concat());
    (crate::host_tool_result(&text), kept)
}

/// One Block of a result of a manuscript Host Tool: its lines, its text, and the lines of its open
/// suggestion, which are empty when it has none. A cut can shorten the text and the suggestion.
pub(crate) struct BlockPart {
    pub before: String,
    pub text: String,
    pub suggestion: String,
}

/// The Blocks that a result keeps.
#[derive(Clone, Copy)]
pub(crate) enum KeptBlocks {
    /// The first Blocks, each one complete.
    Complete(usize),
    /// Only a part of the first Block.
    PartOfFirst,
}

impl KeptBlocks {
    pub(crate) fn count(self) -> usize {
        match self {
            Self::Complete(count) => count,
            Self::PartOfFirst => 1,
        }
    }
}

/// Where the cut of a Block is.
#[derive(Clone, Copy)]
pub(crate) enum CutPlace {
    Text,
    /// After the complete text of the Block.
    Suggestion,
}

/// The result of `bounded_result` for the Blocks `blocks`, the kept count, and the kept characters of
/// the text of a cut first Block. When the first Block does not fit alone, the result has its start,
/// the line `cut_line`, and `tail`.
pub(crate) fn bounded_blocks(
    blocks: &[BlockPart],
    head: impl Fn(KeptBlocks) -> String,
    tail: impl Fn(usize) -> String,
    cut_line: impl Fn(CutPlace) -> String,
    call_id: &str,
) -> (ToolResultText, usize, Option<usize>) {
    let parts: Vec<String> = (blocks.iter())
        .map(|block| format!("{}{}{}", block.before, block.text, block.suggestion))
        .collect();
    let whole = |kept| head(KeptBlocks::Complete(kept));
    let (result, kept) = bounded_result(&parts, whole, &tail, call_id);
    let budget = item_budget(call_id);
    let first = match blocks {
        [first, ..] if text_cost(&result.text) > budget => first,
        _ => return (result, kept, None),
    };
    let start = format!("{}{}", head(KeptBlocks::PartOfFirst), first.before);
    let end = |place| match blocks.len() {
        1 => cut_line(place),
        _ => format!("{}{}", cut_line(place), tail(1)),
    };
    // The place of the cut is not known yet, so the longer line has its space.
    let end_cost = match first.suggestion.is_empty() {
        true => text_cost(&end(CutPlace::Text)),
        false => text_cost(&end(CutPlace::Text)).max(text_cost(&end(CutPlace::Suggestion))),
    };
    let mut cost = text_cost(&start) + end_cost;
    let kept: String = (first.text.chars().chain(first.suggestion.chars()))
        .take_while(|character| {
            cost += text_cost(character.encode_utf8(&mut [0; 4]));
            cost <= budget
        })
        .collect();
    let (chars, block_chars) = (kept.chars().count(), first.text.chars().count());
    let place = match chars < block_chars {
        true => CutPlace::Text,
        false => CutPlace::Suggestion,
    };
    let result = crate::host_tool_result(&format!("{start}{kept}{}", end(place)));
    (result, 1, Some(chars.min(block_chars)))
}

/// The counted tokens that the text of the `tool_result` item of the call `call_id` can have.
fn item_budget(call_id: &str) -> u64 {
    CONTEXT_ITEM_TOKEN_LIMIT.saturating_sub(count_context_item_tokens(
        &ToolResultProjection::Ok("").continuation_text(call_id),
    ))
}

/// The counted tokens of `text` in a `tool_result` item, after its escape. The token count is
/// additive, so the cost of a text is the sum of the costs of its parts.
pub(crate) fn text_cost(text: &str) -> u64 {
    count_context_item_tokens(&crate::tool_result::escape(text))
}

/// The count of the parts with the costs `costs` that a result keeps from its first part, for the
/// native call `call_id`. `frame` gives the cost of the other text of a result that keeps `kept`
/// parts. The result keeps each part while its `tool_result` item, with its boundary and its
/// escape, fits in the item limit. When the first part does not fit, the result keeps it, and the
/// bounded projection cuts the result with its mark.
pub(crate) fn kept_prefix(costs: &[u64], frame: impl Fn(usize) -> u64, call_id: &str) -> usize {
    let budget = item_budget(call_id);
    let count = costs.len();
    if frame(count) + costs.iter().sum::<u64>() <= budget {
        return count;
    }
    let mut kept = 0;
    let mut used = 0;
    while kept + 1 < count && frame(kept + 1) + used + costs[kept] <= budget {
        used += costs[kept];
        kept += 1;
    }
    kept.max(count.min(1))
}

#[cfg(test)]
#[path = "read_chapter_tests.rs"]
mod tests;
