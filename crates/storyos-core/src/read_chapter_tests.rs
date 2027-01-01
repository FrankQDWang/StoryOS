use serde_json::json;

use super::{
    BlockRange, ChapterReadRefusal, READ_CHAPTER_TOOL_SPEC, ReadableBlock, ReadableChapter,
    ShownChapter, admit_chapter_read,
};
use crate::assemble_context::count_context_item_tokens;
use crate::shared_tests::exposure_facts;
use crate::{
    AGENT_PLAN_REGISTRATION, CONTEXT_ITEM_TOKEN_LIMIT, ContextSourceClass,
    HOST_FAKE_TOOL_LOOP_REGISTRATION, IntakeRefusal, ReadableManuscript, ToolExposure, ToolIntake,
    ToolResultProjection, ToolResultText, host_tool_result,
};

fn chapter(address: i64, title: &str, blocks: &[&str]) -> ReadableChapter {
    ReadableChapter {
        chapter_id: format!("chapter-{title}"),
        address,
        title: title.to_owned(),
        revision_id: format!("revision-{title}"),
        blocks: (blocks.iter().enumerate())
            .map(|(index, text)| ReadableBlock {
                block_id: format!("b{}", index + 1),
                text: (*text).to_owned(),
            })
            .collect(),
    }
}

/// The range from the Block `first` to the Block `last`.
fn range(first: Option<i64>, last: Option<i64>) -> BlockRange {
    BlockRange { first, last }
}

/// The token count of the `tool_result` item of the result `text` of the call `call-1`.
fn item_tokens(text: &str) -> u64 {
    count_context_item_tokens(&ToolResultProjection::Ok(text).continuation_text("call-1"))
}

/// The current mapping and the fake tool loop mapping declare `read_chapter`
/// in each Run, before `finish`, with a strict schema of one integer and a range of Blocks.
#[test]
fn each_current_mapping_declares_read_chapter_with_a_strict_schema() {
    let declared = |revision| {
        ToolExposure::compute(&exposure_facts(revision))
            .tools
            .into_iter()
            .map(|tool| tool.declaration())
            .collect::<Vec<_>>()
    };
    for revision in [
        AGENT_PLAN_REGISTRATION.revision,
        HOST_FAKE_TOOL_LOOP_REGISTRATION.revision,
    ] {
        let tools = declared(revision);
        let names: Vec<&str> = tools.iter().map(|tool| tool.name).collect();
        assert_eq!(
            names,
            [
                "propose_edit",
                "submit_research",
                "read_tool_result",
                "read_chapter",
                "search_manuscript",
                "write_memory",
                "update_plan",
                "start_subrun",
                "propose_replacement",
                "finish"
            ]
        );
        assert_eq!(
            (tools[3].description, &tools[3].parameters),
            (
                "Reads the text of one Chapter of the manuscript. Call it when the author request \
                 needs the text of a Chapter that is not the Working text. Give a range of Blocks \
                 to continue a Chapter after an earlier result or to read the Blocks near a match \
                 of search_manuscript.",
                &json!({
                    "type": "object",
                    "properties": {
                        "chapter": {
                            "type": "integer",
                            "description": "The number of a Chapter in the section Chapter list."
                        },
                        "first_block": {
                            "type": ["integer", "null"],
                            "description": "The number of the first Block to read, from 1. Null \
                                            reads from the first Block of the Chapter."
                        },
                        "last_block": {
                            "type": ["integer", "null"],
                            "description": "The number of the last Block to read. Null reads to \
                                            the last Block of the Chapter."
                        }
                    },
                    "required": ["chapter", "first_block", "last_block"],
                    "additionalProperties": false
                })
            )
        );
    }
}

#[test]
fn the_intake_takes_one_integer_and_a_range_of_integers_or_null() {
    let intake = |arguments| READ_CHAPTER_TOOL_SPEC.intake(&arguments);
    let read = |chapter, first_block, last_block| {
        Ok(ToolIntake::ReadChapter {
            chapter,
            first_block,
            last_block,
        })
    };
    assert_eq!(
        [
            intake(json!({"chapter": 2})),
            intake(json!({"chapter": -1, "first_block": null, "last_block": null})),
            intake(json!({"chapter": 2, "first_block": 3, "last_block": 0})),
            intake(json!({"chapter": "2"})),
            intake(json!({"chapter": 1.5})),
            intake(json!({"chapter": 2, "first_block": "3"})),
            intake(json!({})),
            intake(json!({"chapter": 2, "range": 1})),
        ],
        [
            read(2, None, None),
            read(-1, None, None),
            read(2, Some(3), Some(0)),
            Err(IntakeRefusal::Malformed),
            Err(IntakeRefusal::Malformed),
            Err(IntakeRefusal::Malformed),
            Err(IntakeRefusal::Malformed),
            Err(IntakeRefusal::Malformed),
        ]
    );
}

/// The result `text` of a read of the Chapter `title`, which names that Chapter at its revision as
/// the Chapter that it shows (ADR 0117).
fn read_result(text: &str, title: &str) -> ToolResultText {
    ToolResultText {
        shown_chapters: vec![ShownChapter {
            chapter_id: format!("chapter-{title}"),
            revision_id: format!("revision-{title}"),
            open_candidates: Some(Vec::new()),
            read_blocks: None,
        }],
        ..host_tool_result(text)
    }
}

/// The result is one canonical JSON header line and then each Block with its position. A Chapter
/// with no Block gives the header only. The result names the Chapter and its revision.
#[test]
fn a_read_gives_the_header_and_each_block_in_order() {
    let chapters = [
        chapter(1, "Harbor", &["Rain <fell>.", "", "The \"end\" & after."]),
        chapter(2, "Empty", &[]),
    ];
    let whole = range(None, None);
    assert_eq!(
        [
            admit_chapter_read(
                &ReadableManuscript::whole(chapters.to_vec()),
                1,
                whole,
                Vec::new(),
                "call-1"
            ),
            admit_chapter_read(
                &ReadableManuscript::whole(chapters.to_vec()),
                2,
                whole,
                Vec::new(),
                "call-1"
            ),
        ],
        [
            Ok(read_result(
                "{\"blocks\":3,\"chapter\":1,\"chapter_id\":\"chapter-Harbor\",\"first_block\":1,\
                 \"last_block\":3,\"revision_id\":\"revision-Harbor\",\"title\":\"Harbor\"}\n\
                 [block 1] [block_id: b1]\nRain <fell>.\n[block 2] [block_id: b2]\n\n[block 3] [block_id: b3]\nThe \"end\" & after.",
                "Harbor"
            )),
            Ok(read_result(
                "{\"blocks\":0,\"chapter\":2,\"chapter_id\":\"chapter-Empty\",\"first_block\":1,\
                 \"last_block\":0,\"revision_id\":\"revision-Empty\",\"title\":\"Empty\"}",
                "Empty"
            )),
        ]
    );
}

/// A Block with an open suggestion has the mark and the text of the suggestion after its text, and the
/// result keeps the suggestions of the Chapter for the base of a later change.
#[test]
fn a_block_with_an_open_suggestion_has_its_text_after_the_text_of_the_block() {
    let suggestion = |block_id: &str, text: &str| crate::OpenCandidate {
        chapter_id: "chapter-Harbor".to_owned(),
        manuscript_block_id: block_id.to_owned(),
        base_authoritative_revision_id: "revision-earlier".to_owned(),
        proposal_id: "proposal".to_owned(),
        operation_id: format!("operation-{block_id}"),
        revision_id: "proposal-revision".to_owned(),
        candidate_text: text.to_owned(),
    };
    let candidates = vec![suggestion("b1", "Fog fell."), suggestion("b2", "")];
    let result = admit_chapter_read(
        &ReadableManuscript::whole(vec![chapter(1, "Harbor", &["Rain fell.", "Wind.", "End."])]),
        1,
        range(None, None),
        candidates.clone(),
        "call-1",
    )
    .unwrap();

    assert_eq!(
        (
            result.text.split_once('\n').unwrap().1,
            result.shown_chapters[0].open_candidates.clone()
        ),
        (
            "[block 1] [block_id: b1]\nRain fell.\n(open suggestion)\nFog fell.\n\
             [block 2] [block_id: b2]\nWind.\n(open suggestion: remove the text)\n\n\
             [block 3] [block_id: b3]\nEnd.",
            Some(candidates)
        )
    );
}

/// A read of a range, or a read that the limit cuts, keeps only the suggestions of the Blocks that
/// its text has, with those Blocks.
#[test]
fn a_read_of_a_part_keeps_only_the_suggestions_of_its_blocks() {
    let suggestion = |block_id: &str| crate::OpenCandidate {
        chapter_id: "chapter-Harbor".to_owned(),
        manuscript_block_id: block_id.to_owned(),
        base_authoritative_revision_id: "revision-earlier".to_owned(),
        proposal_id: "proposal".to_owned(),
        operation_id: format!("operation-{block_id}"),
        revision_id: "proposal-revision".to_owned(),
        candidate_text: "Fog fell.".to_owned(),
    };
    let long = "word ".repeat(5_000);
    let kept = |texts: &[&str], first, last| {
        let candidates = ["b1", "b2", "b3"].map(suggestion).to_vec();
        let chapters = [chapter(1, "Harbor", texts)];
        let read = admit_chapter_read(
            &ReadableManuscript::whole(chapters.to_vec()),
            1,
            range(first, last),
            candidates,
            "call-1",
        );
        let shown = read.unwrap().shown_chapters.remove(0);
        let blocks = |candidates: Vec<crate::OpenCandidate>| -> Vec<String> {
            (candidates.into_iter())
                .map(|candidate| candidate.manuscript_block_id)
                .collect()
        };
        (blocks(shown.open_candidates.unwrap()), shown.read_blocks)
    };
    let short = ["One.", "Two.", "Three."];
    let owned = |blocks: &[&str]| -> Vec<String> {
        blocks.iter().map(|block| (*block).to_owned()).collect()
    };

    assert_eq!(
        [
            kept(&short, None, None),
            kept(&short, Some(2), Some(2)),
            kept(&[&long, &long, "Three."], None, None),
            kept(&[&long.repeat(2)], None, None),
        ],
        [
            (owned(&["b1", "b2", "b3"]), None),
            (owned(&["b2"]), Some(owned(&["b2"]))),
            (owned(&["b1"]), Some(owned(&["b1"]))),
            (owned(&[]), Some(owned(&[]))),
        ]
    );
}

/// A range gives its Blocks from `first_block` to `last_block`, and the
/// header names its first and last Block. A null value is the first or the last Block, and a
/// `last_block` above the count reads to the last Block.
#[test]
fn a_range_gives_its_blocks_and_the_header_names_them() {
    let chapters = [chapter(1, "Harbor", &["One.", "Two.", "Three.", "Four."])];
    let read = |first, last| {
        admit_chapter_read(
            &ReadableManuscript::whole(chapters.to_vec()),
            1,
            range(first, last),
            Vec::new(),
            "call-1",
        )
        .map(|result| result.text)
        .unwrap()
    };
    let header = |first: usize, last: usize| {
        format!(
            "{{\"blocks\":4,\"chapter\":1,\"chapter_id\":\"chapter-Harbor\",\"first_block\":\
             {first},\"last_block\":{last},\"revision_id\":\"revision-Harbor\",\"title\":\
             \"Harbor\"}}"
        )
    };
    assert_eq!(
        [
            read(Some(2), Some(3)),
            read(Some(3), None),
            read(None, Some(1)),
            read(Some(4), Some(9)),
            read(Some(2), Some(2)),
        ],
        [
            format!(
                "{}\n[block 2] [block_id: b2]\nTwo.\n[block 3] [block_id: b3]\nThree.",
                header(2, 3)
            ),
            format!(
                "{}\n[block 3] [block_id: b3]\nThree.\n[block 4] [block_id: b4]\nFour.",
                header(3, 4)
            ),
            format!("{}\n[block 1] [block_id: b1]\nOne.", header(1, 1)),
            format!("{}\n[block 4] [block_id: b4]\nFour.", header(4, 4)),
            format!("{}\n[block 2] [block_id: b2]\nTwo.", header(2, 2)),
        ]
    );
}

/// The first refusal is `chapter_not_found`, for a number that no live Chapter has.
/// The store gives only the live Chapters, so after the author removes the last Chapter, its
/// number is above the count, as in the third case.
#[test]
fn a_number_of_no_live_chapter_is_refused() {
    let chapters = [chapter(1, "Harbor", &["Rain."])];
    let refused = ChapterReadRefusal::NotFound;
    let read = |chapters: &[ReadableChapter], number| {
        admit_chapter_read(
            &ReadableManuscript::whole(chapters.to_vec()),
            number,
            range(None, None),
            Vec::new(),
            "call-1",
        )
    };
    assert_eq!(
        [
            read(&chapters, 0),
            read(&chapters, -3),
            read(&chapters, 2),
            read(&[], 1),
            // The Chapter decides before the range.
            admit_chapter_read(
                &ReadableManuscript::whole(chapters.to_vec()),
                2,
                range(Some(0), None),
                Vec::new(),
                "call-1"
            ),
        ],
        [
            Err(refused),
            Err(refused),
            Err(refused),
            Err(refused),
            Err(refused)
        ]
    );
    assert_eq!(
        (refused.label(), refused.result()),
        (
            "chapter_not_found",
            host_tool_result(
                "The Host refused this call because no Chapter that you can read has this \
                 number: use a number of the section Chapter list, so no result is available, and \
                 this is not an empty result."
            )
        )
    );
}

/// A call names a Chapter with no number in the book by its address below 0.
#[test]
fn a_chapter_with_no_number_has_its_own_address() {
    let chapters = [
        chapter(-1, "楔子", &["雪。"]),
        chapter(1, "第1章", &["雨。"]),
    ];
    let read = |address| {
        admit_chapter_read(
            &ReadableManuscript::whole(chapters.to_vec()),
            address,
            range(None, None),
            vec![],
            "call-1",
        )
    };

    for (address, text) in [(-1, "雪。"), (1, "雨。")] {
        let result = read(address).unwrap().text;
        assert!(result.contains(&format!("\"chapter\":{address}")) && result.contains(text));
    }
    for address in [0, 2, -2] {
        assert_eq!(read(address), Err(ChapterReadRefusal::NotFound));
    }
}

/// The second refusal is `block_range_invalid`: `first_block`
/// is below 1 or above the count of the Blocks, or `last_block` is below `first_block`. The
/// result gives the count of the Blocks.
#[test]
fn a_range_outside_the_chapter_is_refused_with_the_count_of_its_blocks() {
    let chapters = [
        chapter(1, "Harbor", &["One.", "Two.", "Three."]),
        chapter(2, "Empty", &[]),
    ];
    let read = |number, first, last| {
        admit_chapter_read(
            &ReadableManuscript::whole(chapters.to_vec()),
            number,
            range(first, last),
            Vec::new(),
            "call-1",
        )
    };
    let three = ChapterReadRefusal::BlockRangeInvalid { blocks: 3 };
    assert_eq!(
        [
            read(1, Some(0), None),
            read(1, Some(-2), Some(1)),
            read(1, Some(4), None),
            read(1, Some(3), Some(2)),
            read(1, None, Some(0)),
            read(2, Some(1), None),
        ],
        [
            Err(three),
            Err(three),
            Err(three),
            Err(three),
            Err(three),
            Err(ChapterReadRefusal::BlockRangeInvalid { blocks: 0 }),
        ]
    );
    assert_eq!(
        (three.label(), three.result()),
        (
            "block_range_invalid",
            host_tool_result(
                "The Host refused this call because the range of Blocks is not in the text that \
                 you can read of this Chapter, which has 3 Blocks now: give a first_block from 1 \
                 to 3, or null, and a last_block that is not below it, so no result is available, \
                 and this is not an empty result."
            )
        )
    );
}

/// ADR 0052: the item of a result, with its boundary and its escape, is at
/// or below the item limit. Whole Blocks fit from the first Block of the range, and the first
/// Block that does not fit ends the result with one line. A first Block alone above the limit is
/// the whole result, and the bounded projection cuts it.
#[test]
fn the_result_keeps_whole_blocks_while_its_item_fits_the_limit() {
    let header = |blocks: usize, first: usize, last: usize| {
        format!(
            "{{\"blocks\":{blocks},\"chapter\":1,\"chapter_id\":\"chapter-Long\",\"first_block\":\
             {first},\"last_block\":{last},\"revision_id\":\"revision-Long\",\"title\":\"Long\"}}"
        )
    };
    // Each `<` costs four counted tokens after the escape.
    let filler = |tokens: u64| "<".repeat(usize::try_from(tokens / 4).unwrap());
    let read = |blocks: &[&str], first| {
        admit_chapter_read(
            &ReadableManuscript::whole(vec![chapter(1, "Long", blocks)]),
            1,
            range(first, None),
            Vec::new(),
            "call-1",
        )
        .map(|result| result.text)
        .unwrap()
    };
    // Two Blocks that fill the item exactly: the second Block is 4 tokens shorter than the space.
    let two = item_tokens(&format!(
        "{}\n[block 1] [block_id: b1]\n\n[block 2] [block_id: b2]\n",
        header(2, 1, 2)
    ));
    let first = filler(16_000);
    let room = CONTEXT_ITEM_TOKEN_LIMIT - two - 16_000;
    let at_limit = filler(room - room % 4);
    let exact = read(&[&first, &at_limit], None);
    // One more `<` puts the whole Chapter above the limit, so the result stops at block 2.
    let above = format!("{at_limit}<<<<");
    let cut = read(&[&first, &above], None);
    // A first Block that fits alone but not with the line after it: the result has the first
    // Block and the line, and the bounded projection cuts it (#1605 round 1).
    let one = item_tokens(&format!("{}\n[block 1] [block_id: b1]\n", header(2, 1, 1)));
    let fills = filler(CONTEXT_ITEM_TOKEN_LIMIT - one);
    let alone = read(&[&fills, "Rain."], None);
    let notice = |next: usize| {
        format!(
            "\n[The Chapter continues at block {next}. This result does not have block {next} or \
             the blocks after it. Read them with first_block {next}.]"
        )
    };
    let projected =
        ToolResultProjection::Ok(&alone).bounded_text("call-1", CONTEXT_ITEM_TOKEN_LIMIT);
    // The bound applies from the first Block of the range: the second read gives block 2, and a
    // range that starts at block 1 of three Blocks stops after block 1.
    let rest = read(&[&first, &above], Some(2));
    let from_one = read(&[&first, &above, "Rain."], Some(1));

    assert_eq!(
        (
            exact
                == format!(
                    "{}\n[block 1] [block_id: b1]\n{first}\n[block 2] [block_id: b2]\n{at_limit}",
                    header(2, 1, 2)
                ),
            item_tokens(&exact) <= CONTEXT_ITEM_TOKEN_LIMIT,
            item_tokens(&exact) + 4 > CONTEXT_ITEM_TOKEN_LIMIT,
            cut == format!(
                "{}\n[block 1] [block_id: b1]\n{first}{}",
                header(2, 1, 1),
                notice(2)
            ),
            alone
                == format!(
                    "{}\n[block 1] [block_id: b1]\n{fills}{}",
                    header(2, 1, 1),
                    notice(2)
                ),
            item_tokens(&format!(
                "{}\n[block 1] [block_id: b1]\n{fills}",
                header(2, 1, 1)
            )) <= CONTEXT_ITEM_TOKEN_LIMIT,
            projected.kept_result_tokens.is_some(),
            count_context_item_tokens(&projected.text) <= CONTEXT_ITEM_TOKEN_LIMIT,
            rest == format!("{}\n[block 2] [block_id: b2]\n{above}", header(2, 2, 2)),
            from_one
                == format!(
                    "{}\n[block 1] [block_id: b1]\n{first}{}",
                    header(3, 1, 1),
                    notice(2)
                ),
        ),
        (true, true, true, true, true, true, true, true, true, true)
    );
}

/// One Core rule gives the source class of the settled result of a Host
/// Tool from its ToolSpec. The result of `read_chapter` is a `manuscript_read_result` item.
#[test]
fn the_result_of_read_chapter_has_the_manuscript_read_class() {
    assert_eq!(
        [
            crate::host_tool_result_class(&READ_CHAPTER_TOOL_SPEC),
            crate::host_tool_result_class(&crate::FINISH_TOOL_SPEC),
        ],
        [
            ContextSourceClass::ManuscriptReadResult,
            ContextSourceClass::ToolResult,
        ]
    );
    assert_eq!(
        [
            crate::ToolResultOutput::of_spec(Some(READ_CHAPTER_TOOL_SPEC.revision)),
            crate::ToolResultOutput::of_spec(Some(crate::READ_TOOL_RESULT_TOOL_SPEC.revision)),
            crate::ToolResultOutput::of_spec(Some(crate::WEB_SEARCH_TOOL_SPEC.revision)),
            crate::ToolResultOutput::of_spec(None),
        ],
        [
            crate::ToolResultOutput::HostTool(ContextSourceClass::ManuscriptReadResult),
            crate::ToolResultOutput::StoredRead,
            crate::ToolResultOutput::Research,
            crate::ToolResultOutput::HostTool(ContextSourceClass::ToolResult),
        ]
    );
}

/// The record of a read has the Blocks of the range that do not fit, and the part of a Block that the
/// projection cuts.
#[test]
fn a_read_records_the_blocks_that_it_leaves_out_and_the_part_that_it_cuts() {
    let long = "word ".repeat(5_000);
    let unshown = |texts: &[&str], last| {
        let chapters = [chapter(1, "Harbor", texts)];
        admit_chapter_read(
            &ReadableManuscript::whole(chapters.to_vec()),
            1,
            range(None, last),
            Vec::new(),
            "call-1",
        )
        .unwrap()
        .unshown_blocks
    };
    let omitted = |blocks: &[usize]| crate::OmittedBlocks {
        chapter_id: "chapter-Harbor".to_owned(),
        revision_id: "revision-Harbor".to_owned(),
        reason: crate::OmissionReason::ResultLimit,
        blocks: blocks.to_vec(),
    };
    let left_out = unshown(&[&long, &long, "Three."], None);
    assert_eq!(
        (left_out.partial, left_out.omitted),
        (vec![], vec![omitted(&[2, 3])])
    );
    // The range ends before Block 3, so the call did not ask for it.
    assert_eq!(
        unshown(&[&long, &long, "Three."], Some(2)).omitted,
        [omitted(&[2])]
    );
    let cut = unshown(&[&long.repeat(2)], None);
    assert!(cut.omitted.is_empty());
    assert!((25_000..32_000).contains(&cut.partial[0].chars));
}
