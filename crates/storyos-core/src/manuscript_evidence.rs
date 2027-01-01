//! Which manuscript text StoryOS gave to the model in one Run, and how much of it was new. The report
//! has identities, Block numbers and character counts, and no text. It says what StoryOS gave, and
//! never that the model read or used it (ADR 0005).

use std::collections::{BTreeMap, BTreeSet};
use std::ops::Range;

use crate::{
    GotChapterBlocks, LimitedBlock, OmittedBlocks, ShownChapter, ToolOperation, UnshownBlocks,
};

/// The Host Tools whose settled results give manuscript text.
pub const MANUSCRIPT_OPERATIONS: [ToolOperation; 3] = [
    ToolOperation::ReadChapter,
    ToolOperation::SearchManuscript,
    ToolOperation::HybridSearchManuscript,
];

/// The Working text of the request of one decision position.
#[derive(Clone, Debug)]
pub struct OpeningFacts {
    pub decision_position: u64,
    pub chapters: Vec<ShownChapter>,
    /// The Blocks that the request shows in part.
    pub limited_blocks: Vec<LimitedBlock>,
}

/// A text that an earlier Run gave, from a Working text or from a manuscript call.
#[derive(Clone, Debug)]
pub struct EarlierText {
    pub shown: Vec<ShownChapter>,
    pub unshown: UnshownBlocks,
    pub limited_blocks: Vec<LimitedBlock>,
    /// A Working text or `read_chapter` gave it, and not a search.
    pub by_place: bool,
}

/// One manuscript ToolCall, with the stored record of its result.
#[derive(Clone, Debug)]
pub struct ManuscriptCallFacts {
    pub tool_call_id: String,
    pub decision_position: u64,
    pub call_position: i32,
    pub operation: ToolOperation,
    pub shown: Vec<ShownChapter>,
    pub unshown: UnshownBlocks,
}

/// Counts of characters by what the model already had from StoryOS. Each character is in one of the
/// first five counts.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct GivenText {
    pub new: usize,
    /// An earlier call of the same response gave it first.
    pub overlap_in_batch: usize,
    /// The Working text of a request of the Run gave it.
    pub repeat_of_opening: usize,
    /// A call of an earlier response of the Run gave it.
    pub repeat_of_earlier_call: usize,
    /// An earlier Run gave it, and the first request of this Run continues that Run.
    pub repeat_of_earlier_run: usize,
    /// The part of the repeats that `read_chapter` gave again after a Working text or an earlier
    /// `read_chapter`, so the model asked for it by its place.
    pub reread: usize,
}

impl GivenText {
    fn add(&mut self, other: Self) {
        self.new += other.new;
        self.overlap_in_batch += other.overlap_in_batch;
        self.repeat_of_opening += other.repeat_of_opening;
        self.repeat_of_earlier_call += other.repeat_of_earlier_call;
        self.repeat_of_earlier_run += other.repeat_of_earlier_run;
        self.reread += other.reread;
    }

    fn count(&mut self, source: Source) -> &mut usize {
        match source {
            Source::Opening => &mut self.repeat_of_opening,
            Source::EarlierCall => &mut self.repeat_of_earlier_call,
            Source::EarlierRun => &mut self.repeat_of_earlier_run,
            Source::SameBatch => &mut self.overlap_in_batch,
        }
    }
}

/// The Working text of one request that differs from the one before it.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OpeningText {
    pub decision_position: u64,
    pub chapter_id: String,
    pub revision_id: String,
    pub blocks: usize,
    pub chars: usize,
}

/// The text of one Block in one result. It is a part when `chars` is less than `block_chars`.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReturnedSpan {
    pub chapter_id: String,
    pub revision_id: String,
    pub block: usize,
    pub block_id: String,
    pub first_char: usize,
    pub chars: usize,
    pub block_chars: usize,
    pub given: GivenText,
}

/// The Blocks of one Revision of which a call gives more than the call `tool_call_id` of an earlier
/// response, which found them and cut them or left them out.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BlockExpansion {
    pub tool_call_id: String,
    pub chapter_id: String,
    pub revision_id: String,
    pub blocks: Vec<usize>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ManuscriptCallEvidence {
    pub tool_call_id: String,
    pub returned: Vec<ReturnedSpan>,
    pub omitted: Vec<OmittedBlocks>,
    pub omitted_unnamed: usize,
    pub expands: Vec<BlockExpansion>,
    pub given: GivenText,
}

/// The calls of one response.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BatchEvidence {
    pub decision_position: u64,
    pub calls: usize,
    pub given: GivenText,
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct ManuscriptEvidence {
    pub opening: Vec<OpeningText>,
    pub calls: Vec<ManuscriptCallEvidence>,
    pub batches: Vec<BatchEvidence>,
    /// Each shown Revision whose text the store does not have. The counts leave it out.
    pub missing_revisions: BTreeSet<String>,
}

/// The sources in the order in which one character gets its count.
const SOURCES: [Source; 4] = [
    Source::Opening,
    Source::EarlierCall,
    Source::EarlierRun,
    Source::SameBatch,
];

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Source {
    Opening,
    EarlierCall,
    EarlierRun,
    SameBatch,
}

/// A text that StoryOS gave: a range of characters of the Block text `text`.
struct Given<'a> {
    source: Source,
    by_place: bool,
    text: &'a str,
    chars: Range<usize>,
}

/// The text of a Chapter Revision by its identity.
struct Texts<'a> {
    revisions: BTreeMap<&'a str, &'a GotChapterBlocks>,
    missing: BTreeSet<String>,
}

struct Span<'a> {
    revision: &'a GotChapterBlocks,
    block: usize,
    chars: Range<usize>,
}

impl<'a> Span<'a> {
    fn block_id(&self) -> &'a str {
        &self.revision.blocks[self.block - 1].0
    }

    fn text(&self) -> &'a str {
        &self.revision.blocks[self.block - 1].1
    }
}

impl<'a> Texts<'a> {
    fn revision(&mut self, revision_id: &str) -> Option<&'a GotChapterBlocks> {
        let found = self.revisions.get(revision_id).copied();
        if found.is_none() {
            self.missing.insert(revision_id.to_owned());
        }
        found
    }

    /// The spans of a result or of a Working text, in the order of the record. A Block of `limited` has
    /// only its shown range. A range of an open suggestion is no manuscript text, so it gives no span.
    fn spans(
        &mut self,
        shown: &[ShownChapter],
        unshown: &UnshownBlocks,
        limited: &[LimitedBlock],
    ) -> Vec<Span<'a>> {
        let mut spans = Vec::new();
        for chapter in shown {
            let Some(revision) = self.revision(&chapter.revision_id) else {
                continue;
            };
            let read = chapter.read_blocks.as_ref();
            let whole = (revision.blocks.iter().enumerate())
                .filter(|(_, (id, _))| read.is_none_or(|read| read.contains(id)));
            spans.extend(whole.map(|(index, (_, text))| Span {
                revision,
                block: index + 1,
                chars: 0..text.chars().count(),
            }));
        }
        for part in &unshown.partial {
            let Some(revision) = self.revision(&part.revision_id) else {
                continue;
            };
            if (1..=revision.blocks.len()).contains(&part.block) {
                spans.push(Span {
                    revision,
                    block: part.block,
                    chars: part.first_char..part.first_char + part.chars,
                });
            }
        }
        spans.retain_mut(|span| {
            let block = (limited.iter()).find(|block| block.manuscript_block_id == span.block_id());
            let Some(block) = block else { return true };
            let Some(text) = block.shown(span.text()) else {
                return false;
            };
            let first = block.hidden_before.chars().count();
            span.chars = first..first + text.chars().count();
            true
        });
        spans
    }
}

/// The text that the model already has, by Block.
#[derive(Default)]
struct Ledger<'a>(BTreeMap<&'a str, Vec<Given<'a>>>);

impl<'a> Ledger<'a> {
    fn give(&mut self, span: &Span<'a>, source: Source, by_place: bool) {
        self.0.entry(span.block_id()).or_default().push(Given {
            source,
            by_place,
            text: span.text(),
            chars: span.chars.clone(),
        });
    }

    /// The count of each character of `span`. An earlier text counts only when its Block has the same
    /// text, so a Block that the author changed is new.
    fn count(&self, span: &Span<'a>, by_place: bool) -> GivenText {
        let earlier: Vec<&Given<'a>> = (self.0.get(span.block_id()).into_iter().flatten())
            .filter(|given| given.text == span.text())
            .collect();
        let mut counts = GivenText::default();
        let mut rest = vec![span.chars.clone()];
        for source in SOURCES {
            for given in earlier.iter().filter(|given| given.source == source) {
                let before: usize = rest.iter().map(ExactSizeIterator::len).sum();
                rest = (rest.into_iter())
                    .flat_map(|range| without(range, &given.chars))
                    .collect();
                *counts.count(source) +=
                    before - rest.iter().map(ExactSizeIterator::len).sum::<usize>();
            }
        }
        counts.new = rest.iter().map(ExactSizeIterator::len).sum();
        if by_place {
            let by_place = (earlier.iter()).filter(|given| given.by_place);
            let left = not_taken(&span.chars, by_place.map(|given| &given.chars));
            counts.reread =
                span.chars.len() - left.iter().map(ExactSizeIterator::len).sum::<usize>();
        }
        counts
    }

    /// The texts of one response are earlier calls for the next one.
    fn end_batch(&mut self) {
        for given in self.0.values_mut().flatten() {
            if given.source == Source::SameBatch {
                given.source = Source::EarlierCall;
            }
        }
    }
}

/// The parts of `range` that `taken` does not have.
fn without(range: Range<usize>, taken: &Range<usize>) -> Vec<Range<usize>> {
    let before = range.start..range.end.min(taken.start.max(range.start));
    let after = range.start.max(taken.end.min(range.end))..range.end;
    [before, after]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect()
}

/// The parts of `range` that no range of `taken` has.
fn not_taken<'a>(
    range: &Range<usize>,
    taken: impl IntoIterator<Item = &'a Range<usize>>,
) -> Vec<Range<usize>> {
    (taken.into_iter()).fold(vec![range.clone()], |rest, taken| {
        (rest.into_iter())
            .flat_map(|range| without(range, taken))
            .collect()
    })
}

/// The Blocks that one call found, each with its Chapter and the characters that the call gave of it. A
/// Block that the call left out has none, and a whole Block has each one.
struct Found<'a> {
    tool_call_id: &'a str,
    decision_position: u64,
    blocks: BTreeMap<(&'a str, &'a str), Vec<Range<usize>>>,
}

impl Found<'_> {
    fn is_expanded_by(&self, span: &Span<'_>) -> bool {
        let place = (span.revision.chapter_id.as_str(), span.block_id());
        (self.blocks.get(&place))
            .is_some_and(|given| given.is_empty() || !not_taken(&span.chars, given).is_empty())
    }
}

struct Report<'a> {
    texts: Texts<'a>,
    ledger: Ledger<'a>,
    found: Vec<Found<'a>>,
    evidence: ManuscriptEvidence,
}

impl<'a> Report<'a> {
    fn open(&mut self, decision_position: u64, chapter: &ShownChapter, limited: &[LimitedBlock]) {
        let sent = (self.evidence.opening.iter()).any(|sent| {
            (&sent.chapter_id, &sent.revision_id) == (&chapter.chapter_id, &chapter.revision_id)
        });
        if sent {
            return;
        }
        let whole = UnshownBlocks::default();
        let spans = (self.texts).spans(std::slice::from_ref(chapter), &whole, limited);
        self.evidence.opening.push(OpeningText {
            decision_position,
            chapter_id: chapter.chapter_id.clone(),
            revision_id: chapter.revision_id.clone(),
            blocks: spans.len(),
            chars: spans.iter().map(|span| span.chars.len()).sum(),
        });
        for span in &spans {
            self.ledger.give(span, Source::Opening, /*by_place*/ true);
        }
    }

    /// The earlier calls that the `spans` of a response at `position` expand. The calls of one response
    /// do not see the results of each other.
    fn expansions(&self, position: u64, spans: &[Span<'a>]) -> Vec<BlockExpansion> {
        let mut expansions: Vec<BlockExpansion> = Vec::new();
        for earlier in (self.found.iter()).filter(|earlier| earlier.decision_position < position) {
            for span in (spans.iter()).filter(|span| earlier.is_expanded_by(span)) {
                let known = (expansions.iter_mut()).find(|known| {
                    known.tool_call_id == earlier.tool_call_id
                        && known.revision_id == span.revision.revision_id
                });
                match known {
                    Some(known) if known.blocks.contains(&span.block) => {}
                    Some(known) => known.blocks.push(span.block),
                    None => expansions.push(BlockExpansion {
                        tool_call_id: earlier.tool_call_id.to_owned(),
                        chapter_id: span.revision.chapter_id.clone(),
                        revision_id: span.revision.revision_id.clone(),
                        blocks: vec![span.block],
                    }),
                }
            }
        }
        expansions
    }

    fn call(&mut self, call: &'a ManuscriptCallFacts) {
        let by_place = call.operation == ToolOperation::ReadChapter;
        let spans = self.texts.spans(&call.shown, &call.unshown, &[]);
        let expands = self.expansions(call.decision_position, &spans);
        let mut blocks: BTreeMap<(&str, &str), Vec<Range<usize>>> = BTreeMap::new();
        let mut total = GivenText::default();
        let mut returned = Vec::new();
        for span in spans {
            let given = self.ledger.count(&span, by_place);
            self.ledger.give(&span, Source::SameBatch, by_place);
            total.add(given);
            let block_chars = span.text().chars().count();
            let whole = span.chars.len() == block_chars;
            let place = (span.revision.chapter_id.as_str(), span.block_id());
            (blocks.entry(place).or_default()).push(match whole {
                true => 0..usize::MAX,
                false => span.chars.clone(),
            });
            returned.push(ReturnedSpan {
                chapter_id: span.revision.chapter_id.clone(),
                revision_id: span.revision.revision_id.clone(),
                block: span.block,
                block_id: span.block_id().to_owned(),
                first_char: span.chars.start,
                chars: span.chars.len(),
                block_chars,
                given,
            });
        }
        for omitted in &call.unshown.omitted {
            let Some(revision) = self.texts.revision(&omitted.revision_id) else {
                continue;
            };
            let omitted = (omitted.blocks.iter())
                .filter_map(|block| revision.blocks.get(block.checked_sub(1)?));
            for (block_id, _) in omitted {
                blocks
                    .entry((revision.chapter_id.as_str(), block_id.as_str()))
                    .or_default();
            }
        }
        self.found.push(Found {
            tool_call_id: &call.tool_call_id,
            decision_position: call.decision_position,
            blocks,
        });
        self.evidence.calls.push(ManuscriptCallEvidence {
            tool_call_id: call.tool_call_id.clone(),
            returned,
            omitted: call.unshown.omitted.clone(),
            omitted_unnamed: call.unshown.omitted_unnamed,
            expands,
            given: total,
        });
        let batches = &mut self.evidence.batches;
        match batches.last_mut() {
            Some(batch) if batch.decision_position == call.decision_position => {
                batch.calls += 1;
                batch.given.add(total);
            }
            _ => batches.push(BatchEvidence {
                decision_position: call.decision_position,
                calls: 1,
                given: total,
            }),
        }
    }
}

/// The report of one Run. `opening` has the Working text of each request, and `calls` each settled
/// manuscript call, both in the order of the Run. `earlier_runs` has the texts that the continued Runs
/// gave. `texts` has each Revision of these facts.
pub fn manuscript_evidence(
    opening: &[OpeningFacts],
    calls: &[ManuscriptCallFacts],
    earlier_runs: &[EarlierText],
    texts: &[GotChapterBlocks],
) -> ManuscriptEvidence {
    let mut report = Report {
        texts: Texts {
            revisions: (texts.iter())
                .map(|revision| (revision.revision_id.as_str(), revision))
                .collect(),
            missing: BTreeSet::new(),
        },
        ledger: Ledger::default(),
        found: Vec::new(),
        evidence: ManuscriptEvidence::default(),
    };
    for earlier in earlier_runs {
        let limited = &earlier.limited_blocks;
        for span in (report.texts).spans(&earlier.shown, &earlier.unshown, limited) {
            (report.ledger).give(&span, Source::EarlierRun, earlier.by_place);
        }
    }
    let positions: BTreeSet<u64> = (opening.iter().map(|request| request.decision_position))
        .chain(calls.iter().map(|call| call.decision_position))
        .collect();
    for position in positions {
        report.ledger.end_batch();
        for request in opening {
            if request.decision_position == position {
                for chapter in &request.chapters {
                    report.open(position, chapter, &request.limited_blocks);
                }
            }
        }
        for call in calls {
            if call.decision_position == position {
                report.call(call);
            }
        }
    }
    report.evidence.missing_revisions = report.texts.missing;
    report.evidence
}

#[cfg(test)]
#[path = "manuscript_evidence_tests.rs"]
mod tests;
