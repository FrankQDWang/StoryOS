use serde_json::{Value, json};

use super::*;
use crate::{
    BlockRange, ChapterPassages, CurrentMemoryEntry, FINISH_TOOL_SPEC, LocatedPassage,
    MemoryEntryRead, MemoryEntryType, PassageTerms, READ_SKILL_RESOURCE_TOOL_SPEC,
    READ_TOOL_RESULT_TOOL_SPEC, ReadableBlock, ReadableChapter,
};

/// The stored results of real calls: a read of Chapter 1, a search of 林舟, a search by meaning
/// with a notice line before its header, a read of a Memory entry, and a Memory search.
struct Results {
    read: String,
    keyword: String,
    hybrid: String,
    memory: String,
    searched: String,
}

fn results() -> Results {
    let block = |index: usize, text: &str| ReadableBlock {
        block_id: format!("b{index}"),
        text: text.to_owned(),
    };
    let chapter = ReadableChapter {
        chapter_id: "chapter-1".to_owned(),
        title: "渡口".to_owned(),
        revision_id: "revision-1".to_owned(),
        blocks: vec![block(1, "林舟在渡口。林舟不上船。"), block(2, "林舟走了。")],
    };
    let chapters = std::slice::from_ref(&chapter);
    let passages = ChapterPassages {
        chapter_id: "chapter-1".to_owned(),
        title: "渡口".to_owned(),
        revision_id: "revision-1".to_owned(),
        passages: vec![LocatedPassage {
            first_block: 2,
            last_block: 2,
            blocks: vec![block(2, "林雪在渡口等船。")],
            part: false,
            text: "林雪在渡口等船。".to_owned(),
            digest: "sha256:0".to_owned(),
        }],
    };
    let terms = PassageTerms::new(&["林雪".to_owned()]).unwrap();
    let entry = |number, title: &str, text: &str| CurrentMemoryEntry {
        memory_entry_id: format!("entry-{number}"),
        number,
        version: 1,
        entry_type: MemoryEntryType::Character,
        title: title.to_owned(),
        description: "渡口的人。".to_owned(),
        text: text.to_owned(),
        flagged: false,
        author_part: false,
    };
    let memory = MemoryEntryRead {
        memory_entry_id: "entry-1".to_owned(),
        version: 1,
        entry_type: MemoryEntryType::Character,
        title: "林舟".to_owned(),
        description: "沉默的船夫。".to_owned(),
        origin: "author_request".to_owned(),
        changed_at: "2026-11-23T08:00:00.000Z".to_owned(),
        text: "- 十年前落水\n- 从此不上船".to_owned(),
        flag: None,
        intent: None,
    };
    Results {
        read: crate::admit_chapter_read(chapters, 1, BlockRange::default(), "call-1")
            .unwrap()
            .text,
        keyword: crate::admit_manuscript_search(chapters, "林舟", "call-2").text,
        hybrid: crate::hybrid_search_result(&[passages], None, &terms, "call-3").text,
        memory: memory.result().text,
        searched: crate::search_memory(
            &[entry(1, "林舟", "住在渡口。"), entry(2, "沈月", "城里。")],
            "林舟",
            "call-5",
        )
        .text,
    }
}

/// One stored call: its ToolSpec revision, its state, its arguments, and its result text.
type Call = (&'static str, ToolCallState, Value, Option<String>);

fn uses(calls: &[Call]) -> Vec<ToolUse> {
    let stored: Vec<StoredManuscriptCall<'_>> = (calls.iter())
        .map(
            |(revision, state, arguments, result)| StoredManuscriptCall {
                tool_spec_revision: revision,
                state: *state,
                arguments,
                result_text: result.as_deref(),
                memory_entry_id: None,
                web_sources: &[],
            },
        )
        .collect();
    stored.iter().filter_map(tool_use).collect()
}

/// The calls of each Tool of a Tool Use, first dispatched and then settled with the result of a
/// real call. A dispatched call has no result yet.
fn each_tool(results: &Results) -> Vec<Call> {
    let tools: [(&str, Value, Option<&String>); 8] = [
        (
            READ_CHAPTER_TOOL_SPEC.revision,
            json!({"chapter": 1, "first_block": null, "last_block": null}),
            Some(&results.read),
        ),
        (
            SEARCH_MANUSCRIPT_TOOL_SPEC.revision,
            json!({"query": "林舟"}),
            Some(&results.keyword),
        ),
        (
            HYBRID_SEARCH_MANUSCRIPT_TOOL_SPEC.revision,
            json!({"question": "谁在等船？", "terms": ["林雪"]}),
            Some(&results.hybrid),
        ),
        (
            READ_MEMORY_ENTRY_TOOL_SPEC.revision,
            json!({"entry": 1}),
            Some(&results.memory),
        ),
        (
            SEARCH_MEMORY_TOOL_SPEC.revision,
            json!({"query": "林舟"}),
            Some(&results.searched),
        ),
        (
            LOAD_SKILL_TOOL_SPEC.revision,
            json!({"skill": "noir-voice", "reason": "作者要冷峻的语气。"}),
            None,
        ),
        (
            WEB_SEARCH_TOOL_SPEC.revision,
            json!({"query": "明代渡船", "result_count": null}),
            None,
        ),
        (
            WEB_FETCH_TOOL_SPEC.revision,
            json!({"urls": ["https://example.org/a"]}),
            None,
        ),
    ];
    let mut calls = Vec::new();
    for (revision, arguments, result) in tools {
        calls.push((revision, ToolCallState::Dispatched, arguments.clone(), None));
        let result = Some(result.cloned().unwrap_or_default());
        calls.push((revision, ToolCallState::Settled, arguments, result));
    }
    calls
}

/// A dispatched call is working and has only the facts of its arguments. A settled call is done
/// and has the facts of its result too. Each call is one Tool Use in call order, also a second
/// read of the same Chapter. No Tool Use has a Chapter text, a passage text, or a Memory text.
#[test]
fn each_dispatched_call_works_and_each_settled_call_is_done_in_call_order() {
    let results = results();
    let mut calls = each_tool(&results);
    calls.push(calls[1].clone());
    let shown = uses(&calls);
    let read_texts = ["不上船", "林舟走了", "等船。", "十年前落水", "住在渡口"];
    let (working, done) = (ToolUseState::Working, ToolUseState::Done);
    let read = Some(("chapter-1".to_owned(), "渡口".to_owned()));

    assert_eq!(
        (
            shown.clone(),
            read_texts.map(|text| format!("{shown:?}").contains(text))
        ),
        (
            vec![
                ToolUse::ChapterRead {
                    state: working,
                    number: 1,
                    read: None
                },
                ToolUse::ChapterRead {
                    state: done,
                    number: 1,
                    read: read.clone()
                },
                ToolUse::KeywordSearch {
                    state: working,
                    query: "林舟".to_owned(),
                    matches: None
                },
                ToolUse::KeywordSearch {
                    state: done,
                    query: "林舟".to_owned(),
                    matches: Some(3)
                },
                ToolUse::HybridSearch {
                    state: working,
                    question: "谁在等船？".to_owned(),
                    passages: None,
                },
                ToolUse::HybridSearch {
                    state: done,
                    question: "谁在等船？".to_owned(),
                    passages: Some(1),
                },
                ToolUse::MemoryRead {
                    state: working,
                    title: None,
                    memory_entry_id: None
                },
                ToolUse::MemoryRead {
                    state: done,
                    title: Some("林舟".to_owned()),
                    memory_entry_id: None
                },
                ToolUse::MemorySearch {
                    state: working,
                    query: "林舟".to_owned(),
                    entries: None
                },
                ToolUse::MemorySearch {
                    state: done,
                    query: "林舟".to_owned(),
                    entries: Some(1)
                },
                ToolUse::SkillLoad {
                    state: working,
                    skill: "noir-voice".to_owned()
                },
                ToolUse::SkillLoad {
                    state: done,
                    skill: "noir-voice".to_owned()
                },
                ToolUse::WebSearch {
                    state: working,
                    query: "明代渡船".to_owned(),
                    sources: None
                },
                ToolUse::WebSearch {
                    state: done,
                    query: "明代渡船".to_owned(),
                    sources: Some(Vec::new())
                },
                ToolUse::WebFetch {
                    state: working,
                    urls: vec!["https://example.org/a".to_owned()]
                },
                ToolUse::WebFetch {
                    state: done,
                    urls: vec!["https://example.org/a".to_owned()]
                },
                ToolUse::ChapterRead {
                    state: done,
                    number: 1,
                    read
                },
            ],
            [false; 5],
        )
    );
}

/// A done web search gives the sources of its stored call with no change. A working web search
/// has no sources, also when the read gives some.
#[test]
fn a_done_web_search_gives_the_sources_of_its_stored_call() {
    let sources = [
        WebSource {
            url: "https://zh.wikipedia.org/wiki/渡口".to_owned(),
            title: Some("渡口".to_owned()),
        },
        WebSource {
            url: "https://example.org/".to_owned(),
            title: None,
        },
    ];
    let arguments = json!({"query": "明代渡船", "result_count": null});
    let call = |state| StoredManuscriptCall {
        tool_spec_revision: WEB_SEARCH_TOOL_SPEC.revision,
        state,
        arguments: &arguments,
        result_text: None,
        memory_entry_id: None,
        web_sources: &sources,
    };

    assert_eq!(
        [
            call(ToolCallState::Dispatched),
            call(ToolCallState::Settled)
        ]
        .iter()
        .filter_map(tool_use)
        .collect::<Vec<_>>(),
        [
            ToolUse::WebSearch {
                state: ToolUseState::Working,
                query: "明代渡船".to_owned(),
                sources: None
            },
            ToolUse::WebSearch {
                state: ToolUseState::Done,
                query: "明代渡船".to_owned(),
                sources: Some(sources.to_vec())
            },
        ]
    );
}

/// A call that is not pending, dispatched, or settled gives no Tool Use, and a call of a Tool of
/// no Tool Use gives none in each state. A settled call whose result does not give the facts of its
/// Tool Use gives none.
#[test]
fn a_call_in_another_state_or_of_another_tool_or_with_no_facts_gives_no_tool_use() {
    let results = results();
    let read = each_tool(&results).swap_remove(1);
    let others = [
        ToolCallState::Refused,
        ToolCallState::Failed,
        ToolCallState::Unknown,
        ToolCallState::AwaitingApproval,
    ];
    let mut calls: Vec<Call> = (others.iter())
        .map(|state| (read.0, *state, read.2.clone(), read.3.clone()))
        .collect();
    let tools = [
        (FINISH_TOOL_SPEC.revision, json!({"answer": "好。"})),
        (
            READ_TOOL_RESULT_TOOL_SPEC.revision,
            json!({"call_id": "call-1"}),
        ),
        (
            READ_SKILL_RESOURCE_TOOL_SPEC.revision,
            json!({"skill": "noir-voice", "path": "a.md"}),
        ),
    ];
    for (revision, arguments) in tools {
        for state in [ToolCallState::Dispatched, ToolCallState::Settled] {
            calls.push((revision, state, arguments.clone(), Some(String::new())));
        }
    }
    let tools = each_tool(&results);
    for tool in [&tools[1], &tools[3], &tools[5], &tools[7]] {
        calls.push((tool.0, tool.1, tool.2.clone(), Some("没有头。".to_owned())));
    }

    assert_eq!(uses(&calls), []);
}

/// The part of each stored result that the statement selects gives the same Tool Uses as the
/// whole result: the first two lines for the Tools of `ResultPart::Head`, and no text for the
/// Tools of `ResultPart::None`.
#[test]
fn the_part_of_each_result_gives_the_same_tool_uses_as_the_whole_result() {
    let calls = each_tool(&results());
    let parts: Vec<Call> = (calls.iter())
        .map(|(revision, state, arguments, result)| {
            let part = result
                .as_deref()
                .and_then(|text| match result_part(revision) {
                    ResultPart::Head => Some(text.lines().take(2).collect::<Vec<_>>().join("\n")),
                    ResultPart::Whole => Some(text.to_owned()),
                    ResultPart::None => None,
                });
            (*revision, *state, arguments.clone(), part)
        })
        .collect();

    assert_eq!(uses(&parts), uses(&calls));
}

/// Issue 2524: a pending call (stored, not yet dispatched) of each Tool of a Tool Use gives the
/// same working Tool Use as a dispatched call, so its line shows from the store of the call.
#[test]
fn a_pending_call_of_each_tool_gives_the_working_tool_use_of_a_dispatched_call() {
    let results = results();
    let dispatched: Vec<Call> = (each_tool(&results).into_iter())
        .filter(|call| call.1 == ToolCallState::Dispatched)
        .collect();
    let pending: Vec<Call> = (dispatched.iter())
        .map(|(revision, _, arguments, result)| {
            (
                *revision,
                ToolCallState::Pending,
                arguments.clone(),
                result.clone(),
            )
        })
        .collect();

    assert_eq!(
        (uses(&pending), dispatched.len()),
        (uses(&dispatched), TOOL_USE_REVISIONS.len())
    );
}
