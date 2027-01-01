//! The manuscript text that each Tool gives at a Writing Boundary, with real PostgreSQL. Test prefix leads
//! `7fb`, `7fc`, `7fd`, `7fe`, `7ff`, `821`, `822`, `823`, `824`, `90b`, `90c`, `90d`, `90e`, `90f`, `97b`,
//! `97c`, `97d`, `bac`, `bae`, `c67`, `c68`, `c69`, `c6a`, `c6b`, `d0b`, `d0d`, `d0e`, `d0f`, `d1b`, `d1c`,
//! `d1d`, `d9b`, `d9c`, `d9d`, `d9e`, `d9f`, `e14`, `e15`, `e16`, `e17`, `e33`, `e34`, `e35`, `e36`, `e37`,
//! `ecf`.

use serde_json::{Value, json};
use storyos_adapter_fake_destination::START_SUBRUN_SCRIPT;
use storyos_application::{ChapterId, DeleteChapterInput, UpdateChapterInput};
use storyos_core::{AuthorEditPrimitive, NO_WRITING_PLACE, REPLACEMENT_WAITS_RESULT, WritingScope};

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_finish_rule::{complete, conversation_of};
use crate::shared_tests::agent_run_propose_replacement::script;
use crate::shared_tests::agent_run_steering::{AuthorAction, AuthorAt, Moment};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_structure::{DELETE_CHAPTER, UPDATE_CHAPTER, named_call};
use crate::shared_tests::command_sequence_support::{applied, stores};
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::model_gateway::Admission;
use crate::shared_tests::passage_vectors::{Chapter, chapter, edit, head};
use crate::shared_tests::project_embedding_binding::FAKE;
use crate::shared_tests::update_structure::{settle_update_chapter, tree};
use crate::shared_tests::writing_boundary::{
    PART, WITHHELD, caret, complete_with, proposed, results, run, subruns, written_chapter,
};
use crate::statement_cache::Client;

const MARKS: [&str; 4] = ["HIDE-REST", "HIDE-NEXT", "HIDE-LATER", "HIDE-TITLE"];

/// A Project at a Writing Boundary, in manuscript order: a prologue that the author moved there, the open
/// Chapter with the caret in its second paragraph, and a later Chapter.
struct Boundary {
    chapter: Chapter,
    later: Chapter,
    moved: Chapter,
}

impl Boundary {
    /// The commands use the suffixes `base` to `base + 8`.
    async fn prepare(
        (store, admin): (&PostgresProjectReader, &Client),
        [first, second, session]: [&str; 3],
        base: u16,
    ) -> Self {
        let texts = [
            "灯塔 KEEP-ONE",
            "灯塔 KEEP-PART暗号，HIDE-REST",
            "灯塔 HIDE-NEXT",
        ]
        .map(str::to_owned);
        let chapter = chapter(store, admin, [first, second], session, &texts).await;
        let both = (store, admin);
        let text = ("HIDE-TITLE", &["灯塔 HIDE-LATER 远方"][..]);
        let later = written_chapter(both, &chapter, base, 2, text).await;
        let text = ("楔子", &["灯塔 KEEP-MOVED"][..]);
        let moved = written_chapter(both, &chapter, base + 4, 3, text).await;
        let (scope, suffix) = (&chapter.scope, format!("{:04x}", base + 8));
        let revision = tree(store, scope).await.tree_revision;
        let id = &moved.chapter_id;
        let first = settle_update_chapter(store, scope, &suffix, id, "楔子", 1, revision).await;
        applied(&first);
        Self {
            chapter,
            later,
            moved,
        }
    }

    /// The names of the identities in a result.
    fn names(&self) -> [(&str, &str); 7] {
        [
            (&self.chapter.chapter_id, "OPEN"),
            (&self.chapter.head, "OPEN-HEAD"),
            (&self.chapter.blocks[0], "b1"),
            (&self.chapter.blocks[1], "b2"),
            (&self.moved.chapter_id, "MOVED"),
            (&self.moved.head, "MOVED-HEAD"),
            (&self.moved.blocks[0], "m1"),
        ]
    }

    fn caret(&self) -> Option<storyos_core::InsertionPoint> {
        caret(&self.chapter, 1, "灯塔 KEEP-PART")
    }
}

/// The Host text of a call that found nothing, and of a refused call.
fn none(query: &str) -> (Value, String) {
    let text = format!(
        "{{\"blocks\":0,\"blocks_returned\":0,\"complete\":true,\"matches\":0,\"query\":\"{query}\"}}\n\
         No Block of the manuscript text that you can read has this exact text, and this is not a failure."
    );
    (Value::Null, text)
}

fn refused(label: &str, reason: &str) -> (Value, String) {
    let text = format!(
        "The Host refused this call because {reason}, so no result is available, and this is not an empty result."
    );
    (json!(label), text)
}

/// The message has terms and numbers of the hidden text, and no mark of it. A Subrun of the author's Run has
/// the same limit. A review of the whole book has no limit, and its answer stays out of the parent Run, whose
/// Conversation keeps its own limit.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_manuscript_tool_gives_only_the_text_of_the_writing_scope() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let both = (&store, &admin);
    let boundary = Boundary::prepare(both, ["c67", "c68", "c69"], 0xd0b0).await;
    let (chapter, later) = (&boundary.chapter, &boundary.later);
    let reads = [
        "SCRIPT:search_manuscript 灯塔",
        "SCRIPT:search_manuscript 远方",
        "SCRIPT:search_manuscript 暗号",
        "SCRIPT:search_manuscript PART暗",
        &format!("SCRIPT:search_manuscript 灯塔|{}", chapter.blocks[1]),
        &format!("SCRIPT:search_manuscript 灯塔|{}", chapter.blocks[2]),
        &format!("SCRIPT:search_manuscript 灯塔|{}", later.blocks[0]),
        "SCRIPT:read_chapter -1",
        "SCRIPT:read_chapter 1",
        "SCRIPT:read_chapter 1:2-9",
        "SCRIPT:read_chapter 1:3-3",
        "SCRIPT:read_chapter 2",
        "SCRIPT:read_chapter 7",
    ]
    .join("\n");

    let moved = "{\"chapter\":-1,\"chapter_id\":\"MOVED\",\"revision_id\":\"MOVED-HEAD\",\"title\":\"楔子\"}";
    let open = "{\"chapter\":1,\"chapter_id\":\"OPEN\",\"revision_id\":\"OPEN-HEAD\",\"title\":\"第1章 Chapter A\"}";
    let read = |chapter: &str, blocks: u32, range: [u32; 2], title: &str, text: &str| {
        let (number, [first, last]) = (if chapter == "OPEN" { 1 } else { -1 }, range);
        let header = format!(
            "{{\"blocks\":{blocks},\"chapter\":{number},\"chapter_id\":\"{chapter}\",\"first_block\":{first},\
             \"last_block\":{last},\"revision_id\":\"{chapter}-HEAD\",\"title\":\"{title}\"}}"
        );
        (Value::Null, format!("{header}\n{text}"))
    };
    let part = format!("[block 2: {PART}] [block_id: b2]\n灯塔 KEEP-PART");
    let no_block = refused(
        "block_not_found",
        "no Block of the manuscript text that you can read has this after_block_id now: search again with \
         after_block_id null",
    );
    let no_chapter = refused(
        "chapter_not_found",
        "no Chapter that you can read has this number: use a number of the section Chapter list",
    );
    let expected = [
        (
            Value::Null,
            format!(
                "{{\"blocks\":3,\"blocks_returned\":3,\"complete\":true,\"matches\":3,\"query\":\"灯塔\"}}\n\
                 {moved}\n[block 1: 1 match] [block_id: m1]\n灯塔 KEEP-MOVED\n\
                 {open}\n[block 1: 1 match] [block_id: b1]\n灯塔 KEEP-ONE\n\
                 [block 2: 1 match, {PART}] [block_id: b2]\n灯塔 KEEP-PART"
            ),
        ),
        none("远方"),
        none("暗号"),
        none("PART暗"),
        (
            Value::Null,
            "{\"blocks\":3,\"blocks_returned\":0,\"complete\":true,\"matches\":3,\"query\":\"灯塔\"}\n\
             No Block after this Block in the text that you can read has this exact text, and this is not a \
             failure."
                .to_owned(),
        ),
        no_block.clone(),
        no_block,
        read("MOVED", 1, [1, 1], "楔子", "[block 1] [block_id: m1]\n灯塔 KEEP-MOVED"),
        read(
            "OPEN",
            2,
            [1, 2],
            "第1章 Chapter A",
            &format!("[block 1] [block_id: b1]\n灯塔 KEEP-ONE\n{part}"),
        ),
        read("OPEN", 2, [2, 2], "第1章 Chapter A", &part),
        refused(
            "block_range_invalid",
            "the range of Blocks is not in the text that you can read of this Chapter, which has 2 Blocks now: \
             give a first_block from 1 to 2, or null, and a last_block that is not below it",
        ),
        no_chapter.clone(),
        no_chapter.clone(),
    ];
    let names = boundary.names();
    let (sent, run_id) = run(both, chapter, "c6a", &reads, boundary.caret(), None).await;
    assert_eq!(results(&admin, &run_id, &names).await, expected);

    let task = format!("{START_SUBRUN_SCRIPT} task\n{reads}");
    let (delegated, parent) = run(both, chapter, "c6b", &task, boundary.caret(), None).await;
    let subrun = subruns(&admin, &parent).await.remove(0);
    assert_eq!(results(&admin, &subrun, &names).await, expected);

    let review = format!("{START_SUBRUN_SCRIPT} whole_book\n{reads}");
    let (sent_review, reviewing) = run(both, chapter, "821", &review, boundary.caret(), None).await;
    let answer = results(&admin, &reviewing, &[]).await;
    assert_eq!(answer, [(Value::Null, WITHHELD.to_owned())]);
    let (parent, sent_review) = sent_review.of_parent_and_subrun();
    for mark in MARKS {
        let found = [&sent, &delegated, &parent, &sent_review].map(|sent| sent.have(mark));
        assert_eq!(found, [false, false, false, true], "{mark}");
    }
    let subrun = subruns(&admin, &reviewing).await.remove(0);
    let counts = results(&admin, &subrun, &[]).await;
    let all =
        "{\"blocks\":5,\"blocks_returned\":5,\"complete\":true,\"matches\":5,\"query\":\"灯塔\"}\n";
    assert!(counts[0].1.starts_with(all), "{}", counts[0].1);

    let next = Admission {
        message: "SCRIPT:read_chapter 2",
        conversation: conversation_of("821"),
        insertion_point: boundary.caret(),
        ..Default::default()
    };
    let next = (next.admit(&store, &chapter.scope, &chapter.chapter_id, "822")).await;
    complete(&store, &admin, &chapter.scope, &next).await;
    assert_eq!(results(&admin, &next, &[]).await, [no_chapter]);
}

/// The Block of the caret that a read gives in part is a target for that part, and the next Block is no target.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_read_gives_no_target_after_the_caret() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let both = (&store, &admin);
    let boundary = Boundary::prepare(both, ["823", "824", "7fb"], 0x7fc0).await;
    let (chapter, moved) = (&boundary.chapter, &boundary.moved);
    for (prefix, read, block, expected) in [
        (
            "7fd",
            "1",
            &chapter.blocks[2],
            json!([[], ["unread_block"]]),
        ),
        (
            "7fe",
            "1",
            &chapter.blocks[1],
            json!([["NEW暗号，HIDE-REST"], []]),
        ),
        ("7ff", "-1", &moved.blocks[0], json!([["NEW"], []])),
    ] {
        let message = format!("SCRIPT:read_chapter {read}\nSCRIPT:propose_text {block} NEW");
        let (_, run_id) = run(both, chapter, prefix, &message, boundary.caret(), None).await;
        assert_eq!(proposed(&admin, &run_id).await, expected, "{prefix}");
    }
}

/// The call gives a result for each match that it can read, and the refusal tells no other match. The
/// suggestion has each later match, and it waits for the author.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_replacement_leaves_each_match_after_the_caret_to_the_author() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let both = (&store, &admin);
    let boundary = Boundary::prepare(both, ["90b", "90c", "90d"], 0x90e0).await;
    let (chapter, moved) = (&boundary.chapter, &boundary.moved);
    let place = |block: &str| json!({"block_id": block, "match": 1});
    let pair = |change: Vec<Value>| {
        script(&json!([{"text": "灯塔", "replacement": "钟楼",
                        "places": {"change": change, "keep": [], "unsure": []}}]))
    };
    let [first, second, last] =
        [&moved.blocks[0], &chapter.blocks[0], &chapter.blocks[1]].map(|id| place(id));
    let message = [
        pair(vec![first.clone(), second.clone()]),
        pair(vec![first, second, last]),
    ]
    .join("\n");
    let (sent, run_id) = run(both, chapter, "90f", &message, boundary.caret(), None).await;
    let results = results(&admin, &run_id, &boundary.names()).await;

    assert_eq!(results[0].0, "places");
    assert!(
        results[0].1.contains("1 matches have no result"),
        "{}",
        results[0].1
    );
    assert_eq!(
        results[1],
        (Value::Null, REPLACEMENT_WAITS_RESULT.to_owned())
    );
    for mark in MARKS {
        assert!(!sent.have(mark), "{mark}");
    }
    let judged = json_of(
        &admin,
        "SELECT jsonb_agg(jsonb_build_array(block ->> 'block_id', block #> '{results,0,side}',
                                            block #> '{results,0,after_caret}') ORDER BY position)::text
           FROM storyos.model_attempts,
                jsonb_array_elements(payload #> '{proposed_replacement,judged}')
                  WITH ORDINALITY AS judged(block, position)
          WHERE run_id = $1::text::uuid",
        &[&run_id],
    )
    .await;
    let blocks = [&moved.blocks[0], &chapter.blocks[0], &chapter.blocks[1]];
    let given = blocks.map(|block| json!([block, "change", null]));
    let waits =
        [&chapter.blocks[2], &boundary.later.blocks[0]].map(|block| json!([block, "unsure", true]));
    assert_eq!(judged, json!([&given[..], &waits[..]].concat()));
}

/// Between two calls of one Run, the author writes in the Block of the caret and moves the later Chapter to the
/// start.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_call_uses_the_manuscript_of_its_time() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let both = (&store, &admin);
    let boundary = Boundary::prepare(both, ["97b", "97c", "97d"], 0xbac0).await;
    let (chapter, later) = (&boundary.chapter, &boundary.later);
    let run_id = Admission {
        message: "SCRIPT:read_chapter 1;1,2",
        insertion_point: boundary.caret(),
        ..Default::default()
    };
    let scope = &chapter.scope;
    let run_id = run_id
        .admit(&store, scope, &chapter.chapter_id, "bae")
        .await;
    let writing = AuthorEditPrimitive::ReplaceBlockSelection {
        manuscript_block_id: chapter.blocks[1].clone(),
        from: 0,
        to: 0,
        text: "灯塔 ".to_owned(),
    };
    let edit = edit(&store, chapter, ("bae1", 4), vec![writing]).await;
    let input = UpdateChapterInput {
        volume_id: None,
        chapter_id: ChapterId::new(later.chapter_id.as_str()),
        title: "HIDE-TITLE".to_owned(),
        order: 1,
        expected_tree_revision: tree(&store, scope).await.tree_revision,
    };
    let moved = named_call(&store, scope, "bae2", &UPDATE_CHAPTER, input).await;
    let actions = AuthorAction::Sequence(vec![
        AuthorAction::Edit(Box::new(edit)),
        AuthorAction::UpdateChapter(Box::new(moved)),
    ]);
    let author = AuthorAt::new(&store, Moment::DuringRequest(2), actions);
    complete_with(both, scope, &run_id, &author).await;
    let results = results(&admin, &run_id, &[]).await;

    for (text, expected) in [
        ("\n灯塔 KEEP-PART", [true, false, false]),
        ("\n灯塔 灯塔 KEEP-PART", [false, false, true]),
        ("HIDE-LATER", [false, true, false]),
        ("HIDE-TITLE", [false, true, false]),
        ("HIDE-REST", [false; 3]),
        ("HIDE-NEXT", [false; 3]),
    ] {
        let found: Vec<bool> = (results.iter())
            .map(|(_, result)| result.contains(text))
            .collect();
        assert_eq!(found, expected, "{text}");
    }
    // The trace has the scope of the first request, and the one of the request after the changes.
    let trace = (store.agent_trace_manuscript(scope, &run_id).await).unwrap();
    let at = |chapter: &Chapter, before: &str| {
        let insertion_point = caret(chapter, 1, before).unwrap();
        Some(WritingScope::PermittedPrefix { insertion_point })
    };
    let after = Chapter {
        head: head(&admin, &chapter.chapter_id).await,
        scope: scope.clone(),
        chapter_id: chapter.chapter_id.clone(),
        editor_session_id: chapter.editor_session_id.clone(),
        blocks: chapter.blocks.clone(),
    };
    assert_eq!(
        trace.unwrap().scope.writing,
        [
            (0, at(chapter, "灯塔 KEEP-PART")),
            (2, at(&after, "灯塔 灯塔 KEEP-PART")),
        ]
    );
}

/// The author deletes the open Chapter while the request of the calls is out.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_run_with_no_writing_place_gets_no_manuscript_text() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let store = store.with_embedding_registration(FAKE);
    let expected = (
        json!(NO_WRITING_PLACE),
        "The Host refused this call because the Chapter where the author works is not in the manuscript now, so \
         no manuscript text is available, and this is not an empty result."
            .to_owned(),
    );
    let pairs = json!([{"text": "灯塔", "replacement": "钟楼", "places": null}]);
    let reads = "SCRIPT:search_manuscript 灯塔\nSCRIPT:hybrid_search_manuscript 灯塔在哪？\nSCRIPT:read_chapter -1";
    for (leads, base, prefix, suffix, message, count) in [
        (["d0d", "d0e", "d0f"], 0xd1b0, "d1c", "d1d0", reads, 3),
        (
            ["d9b", "d9c", "d9d"],
            0xecf0,
            "d1d",
            "d1d8",
            &script(&pairs),
            1,
        ),
    ] {
        let Boundary { chapter, .. } = Boundary::prepare((&store, &admin), leads, base).await;
        let (scope, place) = (&chapter.scope, caret(&chapter, 1, "灯塔 KEEP-PART"));
        let admission = Admission {
            message,
            insertion_point: place,
            ..Default::default()
        };
        let run_id = (admission.admit(&store, scope, &chapter.chapter_id, prefix)).await;
        let input = DeleteChapterInput {
            chapter_id: ChapterId::new(chapter.chapter_id.as_str()),
            expected_tree_revision: tree(&store, scope).await.tree_revision,
        };
        let deletion = named_call(&store, scope, suffix, &DELETE_CHAPTER, input).await;
        let action = AuthorAction::DeleteChapter(Box::new(deletion));
        let author = AuthorAt::new(&store, Moment::DuringRequest(1), action);
        complete_with((&store, &admin), scope, &run_id, &author).await;
        let found = results(&admin, &run_id, &[]).await;
        assert_eq!(found, vec![expected.clone(); count], "{message}");
    }
}
