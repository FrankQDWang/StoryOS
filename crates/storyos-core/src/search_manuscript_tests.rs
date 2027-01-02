use serde_json::json;

use super::{
    MANUSCRIPT_SEARCH_MATCH_LIMIT, SEARCH_MANUSCRIPT_TOOL_SPEC, SearchStartNotFound,
    admit_manuscript_search, exact_matches,
};
use crate::assemble_context::count_context_item_tokens;
use crate::shared_tests::exposure_facts;
use crate::{
    AGENT_PLAN_REGISTRATION, CONTEXT_ITEM_TOKEN_LIMIT, ContextSourceClass,
    HOST_FAKE_TOOL_LOOP_REGISTRATION, IntakeRefusal, ReadableBlock, ReadableChapter, ShownChapter,
    ToolExposure, ToolIntake, ToolResultProjection,
};

fn chapter(address: i64, title: &str, blocks: &[&str]) -> ReadableChapter {
    ReadableChapter {
        chapter_id: format!("chapter-{title}"),
        address,
        title: title.to_owned(),
        revision_id: format!("revision-{title}"),
        blocks: (blocks.iter().enumerate())
            .map(|(index, text)| ReadableBlock {
                block_id: format!("{title}-{}", index + 1),
                text: (*text).to_owned(),
            })
            .collect(),
    }
}

fn search(chapters: &[ReadableChapter], query: &str) -> String {
    admit_manuscript_search(chapters, query, None, "call-1")
        .unwrap()
        .text
}

/// The text of the search that goes on after the Block `block_id`.
fn search_after(chapters: &[ReadableChapter], query: &str, block_id: &str) -> String {
    admit_manuscript_search(chapters, query, Some(block_id), "call-1")
        .unwrap()
        .text
}

/// The token count of the `tool_result` item of the result `text` of the call `call-1`.
fn item_tokens(text: &str) -> u64 {
    count_context_item_tokens(&ToolResultProjection::Ok(text).continuation_text("call-1"))
}

/// The current mapping and the fake tool loop mapping declare
/// `search_manuscript` in each Run, before `finish`, with a strict schema of the query and the Block to go on after.
#[test]
fn each_current_mapping_declares_search_manuscript_with_a_strict_schema() {
    for revision in [
        AGENT_PLAN_REGISTRATION.revision,
        HOST_FAKE_TOOL_LOOP_REGISTRATION.revision,
    ] {
        let tools: Vec<_> = ToolExposure::compute(&exposure_facts(revision))
            .tools
            .into_iter()
            .map(|tool| tool.declaration())
            .collect();
        assert_eq!(
            (
                tools.iter().map(|tool| tool.name).collect::<Vec<_>>(),
                tools[4].description,
                &tools[4].parameters
            ),
            (
                vec![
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
                ],
                "Finds each place where an exact word or phrase occurs in the manuscript, for \
                 example a name. The result gives each Block that has the text. Then read the \
                 Blocks near a match with read_chapter.",
                &json!({
                    "type": "object",
                    "properties": {
                        "query": {
                            "type": "string",
                            "description": "The exact text to find, with the same letter case. \
                                            It is not a question."
                        },
                        "after_block_id": {
                            "type": ["string", "null"],
                            "description": "Null starts at the first Block of the manuscript. \
                                            When a result is not complete, give the block_id that \
                                            its last line names, and the search goes on after \
                                            that Block."
                        }
                    },
                    "required": ["query", "after_block_id"],
                    "additionalProperties": false
                })
            )
        );
    }
}

/// The intake is the query rule of `web_search`: 1 to 512 characters, not only white space, and
/// no control character. A stored call from before `after_block_id` has only the query, and it
/// keeps its stored form.
#[test]
fn the_intake_takes_one_query_with_the_query_rule_of_web_search() {
    let intake = |arguments| SEARCH_MANUSCRIPT_TOOL_SPEC.intake(&arguments);
    let longest = "雾".repeat(512);
    let after = |text: &str, block_id: Option<&str>| {
        Ok(ToolIntake::SearchManuscript {
            query: text.to_owned(),
            after_block_id: block_id.map(str::to_owned),
        })
    };
    let query = |text: &str| after(text, None);
    assert_eq!(
        [
            intake(json!({"query": "Lin Wei"})),
            intake(json!({"query": longest})),
            intake(json!({"query": format!("{longest}雾")})),
            intake(json!({"query": ""})),
            intake(json!({"query": " \n "})),
            intake(json!({"query": "Lin\tWei"})),
            intake(json!({"query": 2})),
            intake(json!({"query": "Lin", "chapter": 1})),
            intake(json!({"query": "Lin", "after_block_id": null})),
            intake(json!({"query": "Lin", "after_block_id": "b2"})),
            intake(json!({"query": "Lin", "after_block_id": 2})),
            intake(json!({"query": "Lin", "after_block_id": "b\u{0}"})),
        ],
        [
            query("Lin Wei"),
            query(&longest),
            Err(IntakeRefusal::Query),
            Err(IntakeRefusal::Query),
            Err(IntakeRefusal::Query),
            Err(IntakeRefusal::Query),
            Err(IntakeRefusal::Malformed),
            Err(IntakeRefusal::Malformed),
            query("Lin"),
            after("Lin", Some("b2")),
            Err(IntakeRefusal::Malformed),
            Err(IntakeRefusal::UnstorableText),
        ]
    );
    let stored = |arguments: serde_json::Value| intake(arguments).unwrap().arguments();
    assert_eq!(
        [
            stored(json!({"query": "Lin"})),
            stored(json!({"query": "Lin", "after_block_id": "b2"})),
        ],
        [
            json!({"query": "Lin"}),
            json!({"query": "Lin", "after_block_id": "b2"}),
        ]
    );
}

/// The one exact match of the author search and the Tool: the same text with the same letter
/// case, from the start of the Block, with no overlap. An empty query has no match.
#[test]
fn the_exact_match_finds_each_match_of_one_block_from_its_start_with_no_overlap() {
    let starts = |text, query| exact_matches(text, query).collect::<Vec<_>>();
    assert_eq!(
        [
            starts("Lin met lin and Lin.", "Lin"),
            starts("aaaaa", "aa"),
            starts("雾中雾", "雾"),
            starts("Rain.", ""),
            starts("Rain.", "rain"),
            starts("Reed OR reed (AND).", "Reed"),
            starts("Reed OR reed (AND).", "reed"),
            starts("Reed OR reed (AND).", "OR"),
            starts("Reed OR reed (AND).", "(AND)."),
            starts("Reed met reed.", "Reed OR reed"),
        ],
        [
            vec![0, 16],
            vec![0, 2],
            vec![0, 6],
            vec![],
            vec![],
            vec![0],
            vec![8],
            vec![5],
            vec![13],
            vec![],
        ]
    );
}

/// The result is one header line, the line of each Chapter that has a returned Block, and each
/// returned Block with its position and its count of matches. A match does not go across two
/// Blocks. A Chapter with no number has its own address and stays at its place in the manuscript.
#[test]
fn a_search_gives_each_block_with_a_match_below_the_line_of_its_chapter() {
    let chapters = [
        chapter(
            1,
            "Harbor",
            &["Lin <ran>. Lin & \"Mei\".", "No one.", "Lin"],
        ),
        chapter(2, "Empty", &[]),
        chapter(-1, "Interlude", &["Lin."]),
        chapter(3, "Fog", &["Li", "n came.", "Then Lin."]),
    ];
    assert_eq!(
        search(&chapters, "Lin"),
        "{\"blocks\":4,\"blocks_returned\":4,\"complete\":true,\"matches\":5,\"query\":\"Lin\"}\n\
         {\"chapter\":1,\"chapter_id\":\"chapter-Harbor\",\"revision_id\":\"revision-Harbor\",\"title\":\"Harbor\"}\n\
         [block 1: 2 matches] [block_id: Harbor-1]\nLin <ran>. Lin & \"Mei\".\n\
         [block 3: 1 match] [block_id: Harbor-3]\nLin\n\
         {\"chapter\":-1,\"chapter_id\":\"chapter-Interlude\",\"revision_id\":\"revision-Interlude\",\"title\":\"Interlude\"}\n\
         [block 1: 1 match] [block_id: Interlude-1]\nLin.\n\
         {\"chapter\":3,\"chapter_id\":\"chapter-Fog\",\"revision_id\":\"revision-Fog\",\"title\":\"Fog\"}\n\
         [block 3: 1 match] [block_id: Fog-3]\nThen Lin."
    );
}

/// A search with no match settles with the header and one sentence. A title is no text of a Block.
#[test]
fn a_search_with_no_match_says_that_it_is_not_a_failure() {
    assert_eq!(
        [
            search(&[chapter(1, "Harbor", &["Rain."])], "lin"),
            search(&[], "Lin"),
            search(&[chapter(1, "Harbor", &["Rain."])], "Harbor"),
        ],
        [
            "{\"blocks\":0,\"blocks_returned\":0,\"complete\":true,\"matches\":0,\"query\":\"lin\"}\n\
             No Block of the manuscript has this exact text, and this is not a failure.",
            "{\"blocks\":0,\"blocks_returned\":0,\"complete\":true,\"matches\":0,\"query\":\"Lin\"}\n\
             No Block of the manuscript has this exact text, and this is not a failure.",
            "{\"blocks\":0,\"blocks_returned\":0,\"complete\":true,\"matches\":0,\"query\":\"Harbor\"}\n\
             No Block of the manuscript has this exact text, and this is not a failure."
        ]
    );
}

/// The Tool has no match limit: `matches` and `blocks` count the whole manuscript, also above the
/// limit of the author search.
#[test]
fn the_search_counts_each_match_above_the_limit_of_the_author_search() {
    let full = "x".repeat(MANUSCRIPT_SEARCH_MATCH_LIMIT);
    let chapters = [
        chapter(1, "Harbor", &[&full, "xx", "y"]),
        chapter(2, "Fog", &["x"]),
    ];
    assert_eq!(
        search(&chapters, "x").lines().next(),
        Some(
            "{\"blocks\":3,\"blocks_returned\":3,\"complete\":true,\"matches\":503,\"query\":\"x\"}"
        )
    );
}

/// The Block that the last line of an incomplete result names.
fn next_start(text: &str) -> Option<&str> {
    let (_, line) = text.rsplit_once("after_block_id \"")?;
    line.strip_suffix("\".]")
}

/// Each result goes on after the last Block of the result before it, so the results together have
/// each Block with a match one time, in manuscript order. Each header has the counts of the whole
/// manuscript, and only the last one is complete.
#[test]
fn the_searches_after_an_incomplete_result_give_each_other_block_one_time() {
    // Two Blocks do not fit in one item.
    let long = format!(
        "Lin{}",
        "<".repeat(usize::try_from(CONTEXT_ITEM_TOKEN_LIMIT / 8).unwrap())
    );
    let chapters = [
        chapter(1, "Harbor", &[&long, "No one.", &long]),
        chapter(2, "Quay", &["No one."]),
        chapter(3, "Fog", &[&long, "Lin and Lin."]),
    ];
    let mut results = vec![search(&chapters, "Lin")];
    while let Some(block_id) = next_start(results.last().unwrap()) {
        assert!(results.len() < 4);
        results.push(search_after(&chapters, "Lin", block_id));
    }
    let blocks = |text: &str| -> Vec<String> {
        text.lines()
            .filter_map(|line| line.split_once("[block_id: "))
            .map(|(_, id)| id.trim_end_matches(']').to_owned())
            .collect()
    };
    let read: Vec<_> = (results.iter())
        .map(|text| (text.lines().next().unwrap(), blocks(text)))
        .collect();
    let header = |returned: usize, complete: bool| {
        format!(
            "{{\"blocks\":4,\"blocks_returned\":{returned},\"complete\":{complete},\"matches\":5,\
             \"query\":\"Lin\"}}"
        )
    };
    let ids = |ids: &[&str]| ids.iter().map(|id| (*id).to_owned()).collect::<Vec<_>>();
    assert_eq!(
        read,
        [
            (header(1, false).as_str(), ids(&["Harbor-1"])),
            (header(1, false).as_str(), ids(&["Harbor-3"])),
            (header(2, true).as_str(), ids(&["Fog-1", "Fog-2"])),
        ]
    );
    assert!(
        results[1].contains("\"title\":\"Harbor\"") && results[2].contains("\"title\":\"Fog\"")
    );
}

/// The start can be a Block with no match. After the last match there is no other Block, and a Block
/// that is not in the manuscript gives a refusal with the way out.
#[test]
fn the_start_of_a_search_is_a_block_of_the_manuscript() {
    let chapters = [
        chapter(1, "Harbor", &["Lin ran.", "No one."]),
        chapter(2, "Fog", &["Then Lin.", "Fog."]),
    ];
    assert_eq!(
        [
            search_after(&chapters, "Lin", "Harbor-2"),
            search_after(&chapters, "Lin", "Fog-1"),
        ],
        [
            "{\"blocks\":2,\"blocks_returned\":1,\"complete\":true,\"matches\":2,\"query\":\"Lin\"}\n\
             {\"chapter\":2,\"chapter_id\":\"chapter-Fog\",\"revision_id\":\"revision-Fog\",\"title\":\"Fog\"}\n\
             [block 1: 1 match] [block_id: Fog-1]\nThen Lin.",
            "{\"blocks\":2,\"blocks_returned\":0,\"complete\":true,\"matches\":2,\"query\":\"Lin\"}\n\
             No Block after this Block has this exact text, and this is not a failure.",
        ]
    );
    assert_eq!(
        (
            admit_manuscript_search(&chapters, "Lin", Some("Quay-1"), "call-1"),
            SearchStartNotFound.label(),
            SearchStartNotFound.result().text.as_str(),
        ),
        (
            Err(SearchStartNotFound),
            "block_not_found",
            "The Host refused this call because no Block of the manuscript has this \
             after_block_id now: search again with after_block_id null, so no result is available, \
             and this is not an empty result.",
        )
    );
}

/// ADR 0052: the item of a result, with its boundary and its escape, is at
/// or below the item limit. Whole Blocks fit in manuscript order, and the first Block that does
/// not fit ends the result with one line. A first Block that does not fit with that line is the
/// only Block, and its text fills the item to the limit.
#[test]
fn the_result_keeps_whole_blocks_while_its_item_fits_the_limit() {
    let header = |returned: usize| {
        format!(
            "{{\"blocks\":2,\"blocks_returned\":{returned},\"complete\":{},\"matches\":2,\
             \"query\":\"Lin\"}}\n{{\"chapter\":1,\"chapter_id\":\"chapter-Long\",\"revision_id\":\
             \"revision-Long\",\"title\":\"Long\"}}",
            returned == 2
        )
    };
    // Each `<` costs four counted tokens after the escape.
    let filler = |tokens: u64| "<".repeat(usize::try_from(tokens / 4).unwrap());
    let result = |first: &str, second: &str| search(&[chapter(1, "Long", &[first, second])], "Lin");
    let two = item_tokens(&format!(
        "{}\n[block 1: 1 match] [block_id: Long-1]\nLin\n[block 2: 1 match] [block_id: Long-2]\nLin",
        header(2)
    ));
    let first = format!("Lin{}", filler(16_000));
    let room = CONTEXT_ITEM_TOKEN_LIMIT - two - 16_000;
    let at_limit = format!("Lin{}", filler(room - room % 4));
    let exact = result(&first, &at_limit);
    let above = format!("{at_limit}<<<<");
    let cut = result(&first, &above);
    let more = "\n[This result does not have the other 1 Blocks with a match. To go on, search \
                the same text with after_block_id \"Long-1\".]";
    let one = item_tokens(&format!(
        "{}\n[block 1: 1 match] [block_id: Long-1]\nLin",
        header(1)
    ));
    let fills = format!("Lin{}", filler(CONTEXT_ITEM_TOKEN_LIMIT - one));
    let alone = result(&fills, "Lin");
    let cut_line = "\n[The text of block 1 is cut here because of the length limit of one result. \
                    This result does not have the matches after the cut. read_chapter has the \
                    same limit.]";
    let start = format!("{}\n[block 1: 1 match] [block_id: Long-1]\n", header(1));
    let rest = item_tokens(&format!("{start}Lin{cut_line}{more}"));
    let kept = filler(CONTEXT_ITEM_TOKEN_LIMIT - rest);

    assert_eq!(
        (
            exact
                == format!(
                    "{}\n[block 1: 1 match] [block_id: Long-1]\n{first}\n[block 2: 1 match] [block_id: Long-2]\n{at_limit}",
                    header(2)
                ),
            item_tokens(&exact) <= CONTEXT_ITEM_TOKEN_LIMIT,
            item_tokens(&exact) + 4 > CONTEXT_ITEM_TOKEN_LIMIT,
            cut == format!(
                "{}\n[block 1: 1 match] [block_id: Long-1]\n{first}{more}",
                header(1)
            ),
            item_tokens(&cut) <= CONTEXT_ITEM_TOKEN_LIMIT,
            alone == format!("{start}Lin{kept}{cut_line}{more}"),
            item_tokens(&alone) <= CONTEXT_ITEM_TOKEN_LIMIT,
        ),
        (true, true, true, true, true, true, true)
    );
}

/// The settled result of `search_manuscript` is a `manuscript_search_result`
/// item.
#[test]
fn the_result_of_search_manuscript_has_the_manuscript_search_class() {
    assert_eq!(
        (
            crate::host_tool_result_class(&SEARCH_MANUSCRIPT_TOOL_SPEC),
            crate::ToolResultOutput::of_spec(Some(SEARCH_MANUSCRIPT_TOOL_SPEC.revision)),
        ),
        (
            ContextSourceClass::ManuscriptSearchResult,
            crate::ToolResultOutput::HostTool(ContextSourceClass::ManuscriptSearchResult),
        )
    );
}

fn shown(title: &str, blocks: &[&str]) -> ShownChapter {
    ShownChapter {
        chapter_id: format!("chapter-{title}"),
        revision_id: format!("revision-{title}"),
        open_candidates: None,
        read_blocks: Some(blocks.iter().map(|block| (*block).to_owned()).collect()),
    }
}

/// ADR 0117: the result names, once each and in result order, the Chapters of the Blocks that
/// it shows, with these Blocks. A Chapter whose Blocks the item limit cuts off is not in the list, and
/// a cut Block is no read of the Block.
#[test]
fn the_result_names_the_chapter_revision_of_each_block_that_it_shows() {
    let chapters = [
        chapter(1, "Harbor", &["Lin ran.", "Lin met Mei."]),
        chapter(2, "Quay", &["No one."]),
        chapter(3, "Fog", &["Then Lin."]),
    ];
    let shown_by = |chapters: &[ReadableChapter], query, after| {
        admit_manuscript_search(chapters, query, after, "call-1")
            .unwrap()
            .shown_chapters
    };
    // Each `<` costs four counted tokens after the escape, so the first Block fills the item.
    let fills = format!(
        "Lin{}",
        "<".repeat(usize::try_from(CONTEXT_ITEM_TOKEN_LIMIT).unwrap())
    );
    let cut = [
        chapter(1, "Harbor", &[&fills]),
        chapter(2, "Fog", &["Then Lin."]),
    ];

    assert_eq!(
        (
            shown_by(&chapters, "Lin", None),
            shown_by(&cut, "Lin", None),
            shown_by(&cut, "Lin", Some("Harbor-1")),
            shown_by(&chapters, "Wei", None),
        ),
        (
            vec![
                shown("Harbor", &["Harbor-1", "Harbor-2"]),
                shown("Fog", &["Fog-1"])
            ],
            vec![shown("Harbor", &[])],
            vec![shown("Fog", &["Fog-1"])],
            vec![]
        )
    );
}

/// The record of a result names each found Block that the result does not show as a whole: the later
/// hits by their numbers, and the part of the one Block that the result cuts.
#[test]
fn a_search_records_the_hits_that_it_leaves_out_and_the_part_that_it_cuts() {
    let limit = usize::try_from(CONTEXT_ITEM_TOKEN_LIMIT).unwrap();
    let long = format!("Lin{}", "x".repeat(limit));
    let chapters = [
        chapter(1, "Harbor", &[&long, "No one.", "Lin"]),
        chapter(2, "Fog", &["Lin", "Lin"]),
    ];
    let first = admit_manuscript_search(&chapters, "Lin", None, "call-1").unwrap();
    let omitted = |title: &str, blocks: &[usize]| crate::OmittedBlocks {
        chapter_id: format!("chapter-{title}"),
        revision_id: format!("revision-{title}"),
        reason: crate::OmissionReason::ResultLimit,
        blocks: blocks.to_vec(),
    };
    assert_eq!(
        first.unshown_blocks.omitted,
        [omitted("Harbor", &[3]), omitted("Fog", &[1, 2])]
    );
    // The model gets exactly the recorded characters of the Block.
    let [cut] = &first.unshown_blocks.partial[..] else {
        panic!("expected one cut Block")
    };
    let sent =
        ToolResultProjection::Ok(&first.text).bounded_text("call-1", CONTEXT_ITEM_TOKEN_LIMIT);
    let kept = long.chars().take(cut.chars).collect::<String>();
    assert!(sent.text.contains(&kept) && !sent.text.contains(&format!("{kept}x")));
    assert_eq!((cut.block, cut.first_char), (1, 0));
    // A part is no read of the Block.
    assert_eq!(first.shown_chapters, [shown("Harbor", &[])]);

    let rest = admit_manuscript_search(&chapters, "Lin", Some("Harbor-1"), "call-1").unwrap();
    assert_eq!(rest.unshown_blocks, crate::UnshownBlocks::default());
}

/// A Block that has more text than one result holds is cut in the result, and the result says it: it
/// is not complete, and a line gives the cut. The line of the later Blocks with a match follows, so
/// the next search goes on after the cut Block.
#[test]
fn a_cut_block_is_not_complete_and_the_later_blocks_stay_in_reach() {
    let limit = usize::try_from(CONTEXT_ITEM_TOKEN_LIMIT).unwrap();
    let long = format!("Lin{}Lin", "x".repeat(limit));
    let cut = "\n[The text of block 1 is cut here because of the length limit of one result. This \
               result does not have the matches after the cut. read_chapter has the same limit.]";
    let alone = search(&[chapter(1, "Harbor", &[&long])], "Lin");
    let chapters = [chapter(1, "Harbor", &[&long, "Then Lin."])];
    let first = search(&chapters, "Lin");
    let rest = search_after(&chapters, "Lin", next_start(&first).unwrap());

    assert_eq!(
        (
            alone.lines().next().unwrap(),
            alone.ends_with(&format!("x{cut}")),
            first.lines().next().unwrap(),
            first.ends_with(&format!(
                "x{cut}\n[This result does not have the other 1 Blocks with a match. To go on, \
                 search the same text with after_block_id \"Harbor-1\".]"
            )),
            rest.lines().next().unwrap(),
        ),
        (
            "{\"blocks\":1,\"blocks_returned\":1,\"complete\":false,\"matches\":2,\"query\":\"Lin\"}",
            true,
            "{\"blocks\":2,\"blocks_returned\":1,\"complete\":false,\"matches\":3,\"query\":\"Lin\"}",
            true,
            "{\"blocks\":2,\"blocks_returned\":1,\"complete\":true,\"matches\":3,\"query\":\"Lin\"}",
        )
    );
    // The model gets the lines at the end: the item is in the limit, and no projection cuts it.
    for text in [&alone, &first] {
        assert!((limit - 6..=limit).contains(&usize::try_from(item_tokens(text)).unwrap()));
    }
}
