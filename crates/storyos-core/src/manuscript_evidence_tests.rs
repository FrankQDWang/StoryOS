use super::*;
use crate::{OmissionReason, OmittedBlocks, PartialBlock};

fn text(chapter: &str, revision: &str, blocks: &[&str]) -> GotChapterBlocks {
    GotChapterBlocks {
        chapter_id: chapter.to_owned(),
        revision_id: revision.to_owned(),
        blocks: (blocks.iter().enumerate())
            .map(|(index, text)| (format!("{chapter}-{}", index + 1), (*text).to_owned()))
            .collect(),
    }
}

/// The Blocks `blocks` of a Revision of the Chapter, or the whole Chapter.
fn shown(chapter: &str, revision: &str, blocks: Option<&[usize]>) -> ShownChapter {
    ShownChapter {
        chapter_id: chapter.to_owned(),
        revision_id: revision.to_owned(),
        open_candidates: None,
        read_blocks: blocks.map(|blocks| {
            (blocks.iter())
                .map(|block| format!("{chapter}-{block}"))
                .collect()
        }),
    }
}

fn call(
    id: &str,
    place: (u64, i32),
    tool: ToolOperation,
    shown: ShownChapter,
) -> ManuscriptCallFacts {
    ManuscriptCallFacts {
        tool_call_id: id.to_owned(),
        decision_position: place.0,
        call_position: place.1,
        operation: tool,
        shown: vec![shown],
        unshown: UnshownBlocks::default(),
    }
}

fn part(chapter: &str, revision: &str, block: usize, chars: Range<usize>) -> PartialBlock {
    PartialBlock {
        chapter_id: chapter.to_owned(),
        revision_id: revision.to_owned(),
        block,
        first_char: chars.start,
        chars: chars.len(),
    }
}

fn omitted(chapter: &str, revision: &str, blocks: &[usize]) -> OmittedBlocks {
    OmittedBlocks {
        chapter_id: chapter.to_owned(),
        revision_id: revision.to_owned(),
        reason: OmissionReason::ResultLimit,
        blocks: blocks.to_vec(),
    }
}

const READ: ToolOperation = ToolOperation::ReadChapter;
const SEARCH: ToolOperation = ToolOperation::SearchManuscript;

/// Each character has one count. The first source of its text decides it, and a text that the author
/// changed is new.
#[test]
fn each_batch_separates_new_text_from_an_overlap_and_from_each_kind_of_repeat() {
    let texts = [
        text("now", "now-1", &["aaaa"]),
        text("old", "old-1", &["bbbbb", "cccccc"]),
        text("old", "old-2", &["bbbbb", "CCCCCCC"]),
        text("past", "past-1", &["ddd"]),
    ];
    let opening = [OpeningFacts {
        decision_position: 0,
        chapters: vec![shown("now", "now-1", None)],
        limited_blocks: Vec::new(),
    }];
    let calls = [
        call("search", (0, 0), SEARCH, shown("old", "old-1", Some(&[1]))),
        call("read", (0, 1), READ, shown("old", "old-1", None)),
        call("again", (1, 0), READ, shown("old", "old-2", None)),
        call("opening", (1, 1), READ, shown("now", "now-1", None)),
        call("hit", (1, 2), SEARCH, shown("past", "past-1", None)),
    ];
    let earlier = [EarlierText {
        shown: vec![shown("past", "past-1", None)],
        unshown: UnshownBlocks::default(),
        limited_blocks: Vec::new(),
        by_place: true,
    }];

    let report = manuscript_evidence(&opening, &calls, &earlier, &texts);

    assert_eq!(
        report.batches,
        [
            BatchEvidence {
                decision_position: 0,
                calls: 2,
                given: GivenText {
                    new: 11,
                    overlap_in_batch: 5,
                    ..GivenText::default()
                },
            },
            BatchEvidence {
                decision_position: 1,
                calls: 3,
                given: GivenText {
                    new: 7,
                    repeat_of_opening: 4,
                    repeat_of_earlier_call: 5,
                    repeat_of_earlier_run: 3,
                    // The search hit of the earlier Run is no reread.
                    reread: 9,
                    ..GivenText::default()
                },
            },
        ]
    );
    assert_eq!(
        report.opening,
        [OpeningText {
            decision_position: 0,
            chapter_id: "now".to_owned(),
            revision_id: "now-1".to_owned(),
            blocks: 1,
            chars: 4,
        }]
    );
}

/// A reviewer follows a Block from the search that left it out, and one that it cut, to the call that
/// gives more of it. Only the characters after the cut are new. A call that cuts the Block at the same
/// place, or that gives a whole Block again, is a repeat.
#[test]
fn a_later_call_expands_the_call_that_left_out_or_cut_its_block() {
    let texts = [
        text("a", "a-1", &["0123456789", "xx", "yy"]),
        text("a", "a-2", &["0123456789", "xxxx", "yy"]),
    ];
    let first = ManuscriptCallFacts {
        unshown: UnshownBlocks {
            partial: vec![part("a", "a-1", 1, 0..4)],
            omitted: vec![omitted("a", "a-1", &[2])],
            omitted_unnamed: 3,
        },
        ..call("first", (0, 0), SEARCH, shown("a", "a-1", Some(&[])))
    };
    let calls = [
        first,
        // The calls of one response do not see the results of each other.
        call("beside", (0, 1), READ, shown("a", "a-1", Some(&[2]))),
        call("next", (1, 0), SEARCH, shown("a", "a-1", Some(&[2]))),
        call("other", (1, 1), READ, shown("a", "a-1", Some(&[3]))),
        ManuscriptCallFacts {
            unshown: UnshownBlocks {
                partial: vec![part("a", "a-1", 1, 0..4)],
                ..UnshownBlocks::default()
            },
            ..call("same_cut", (1, 2), SEARCH, shown("a", "a-1", Some(&[])))
        },
        call("read", (2, 0), READ, shown("a", "a-1", None)),
        // The author made the whole Block longer after the read.
        call("longer", (3, 0), READ, shown("a", "a-2", Some(&[2]))),
    ];

    let report = manuscript_evidence(&[], &calls, &[], &texts);

    let expands: Vec<_> = (report.calls.iter())
        .map(|call| {
            let expands: Vec<_> = (call.expands.iter())
                .map(|expansion| (expansion.tool_call_id.as_str(), &expansion.blocks[..]))
                .collect();
            (call.tool_call_id.as_str(), expands)
        })
        .collect();
    assert_eq!(
        expands,
        [
            ("first", vec![]),
            ("beside", vec![]),
            ("next", vec![("first", &[2][..])]),
            ("other", vec![]),
            ("same_cut", vec![]),
            ("read", vec![("first", &[1, 2]), ("same_cut", &[1])]),
            // The first call left the Block out, and each other one gave it whole.
            ("longer", vec![("first", &[2])]),
        ]
    );
    assert_eq!(report.calls[0].omitted, [omitted("a", "a-1", &[2])]);
    assert_eq!(report.calls[0].omitted_unnamed, 3);
    assert_eq!(
        report.calls[0].returned,
        [ReturnedSpan {
            chapter_id: "a".to_owned(),
            revision_id: "a-1".to_owned(),
            block: 1,
            block_id: "a-1".to_owned(),
            first_char: 0,
            chars: 4,
            block_chars: 10,
            given: GivenText {
                new: 4,
                ..GivenText::default()
            },
        }]
    );
    assert_eq!(
        report.calls[5].given,
        GivenText {
            new: 6,
            repeat_of_earlier_call: 8,
            reread: 4,
            ..GivenText::default()
        }
    );
}

/// A Revision that the store does not have is a gap of the report, and not an empty text.
#[test]
fn a_revision_with_no_text_is_named_as_missing() {
    let calls = [call("read", (0, 0), READ, shown("a", "a-1", None))];
    let report = manuscript_evidence(&[], &calls, &[], &[]);
    assert_eq!(report.calls[0].given, GivenText::default());
    assert_eq!(report.missing_revisions, BTreeSet::from(["a-1".to_owned()]));
}
