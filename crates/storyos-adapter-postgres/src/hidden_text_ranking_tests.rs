//! The hybrid search at a Writing Boundary, with real vectors. Test prefix leads `d9e`, `d9f`, `e14`, `e15`,
//! `e16`, `e17`, `e33`, `e34`, `e35`, `e36`, `e37`.

use storyos_adapter_fake_destination::fake_vector;
use storyos_application::QuestionVector;
use storyos_core::{AuthorEditPrimitive, PassageTerms};

use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::passage_ranking::rank_passages;
use crate::shared_tests::passage_vectors::{
    BOATS, Chapter, SHORE, TIDE, WIND, chapter, edit, head, index,
};
use crate::shared_tests::project_embedding_binding::FAKE;
use crate::shared_tests::writing_boundary::{PART, caret, results, run, written_chapter};

/// The question of each hybrid search, and the term that only hidden text has.
const QUESTION: &str = "谁在早上回到了港口？";

/// The author changes only the text after the caret, and the vectors of the Chapters are current. The result is
/// the same. Its last passage ends at the caret, so the search finds it by its words only.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_change_of_only_the_hidden_text_leaves_the_ranking() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let store = store.with_embedding_registration(FAKE);
    let both = (&store, &admin);
    let texts = [
        TIDE.repeat(30),
        SHORE.repeat(30),
        "＊＊＊".to_owned(),
        WIND.repeat(20),
        BOATS.repeat(20),
    ];
    let mut chapter = chapter(&store, &admin, ["d9e", "d9f"], "e14", &texts).await;
    let kept = BOATS.repeat(10);
    let from = kept.encode_utf16().count() as u32;
    let search = async |chapter: &Chapter, prefix: &str, term: &str, before: &str| {
        let message = format!("SCRIPT:hybrid_search_manuscript {QUESTION}|{term}");
        let place = caret(chapter, 4, before);
        let (_, run_id) = run(both, chapter, prefix, &message, place, None).await;
        results(&admin, &run_id, &[(&chapter.head, "HEAD")])
            .await
            .remove(0)
            .1
    };
    index(&store, &admin, &chapter).await;

    // With the caret at the end of the manuscript, the ranking is the one of the whole manuscript.
    let whole = search(&chapter, "e15", "渔船", &texts[4]).await;
    let terms = PassageTerms::new(&["渔船".to_owned()]).unwrap();
    let values = fake_vector(QUESTION);
    let question = QuestionVector {
        registration_revision: FAKE.unwrap().revision,
        values: &values,
    };
    let call = "call_hybrid_search_manuscript_0";
    let ranked = rank_passages(&store, &chapter.scope, &terms, Some(question), call).await;
    assert_eq!(whole, ranked.text.replace(&chapter.head, "HEAD"));

    // The heads of the Blocks of a result.
    let shown = |result: &str| -> Vec<String> {
        (result.lines())
            .filter(|line| line.starts_with("[block "))
            .map(|line| line.split("] ").next().unwrap().to_owned())
            .collect()
    };
    let mut first = None;
    let mut to = texts[4].encode_utf16().count() as u32;
    for (prefix, lead, sequence, hidden) in [
        ("e16", "e330", 2, "。".to_owned()),
        ("e17", "e331", 3, WIND.repeat(200)),
        ("e34", "e332", 4, QUESTION.repeat(20)),
    ] {
        let change = AuthorEditPrimitive::ReplaceBlockSelection {
            manuscript_block_id: chapter.blocks[4].clone(),
            from,
            to,
            text: hidden.clone(),
        };
        let change = edit(&store, &chapter, (lead, sequence), vec![change]).await;
        store.apply_author_edit(&change).await.unwrap();
        to = from + hidden.encode_utf16().count() as u32;
        chapter.head = head(&admin, &chapter.chapter_id).await;
        index(&store, &admin, &chapter).await;
        let found = search(&chapter, prefix, "港口", &kept).await;
        assert_eq!(
            first.get_or_insert_with(|| found.clone()),
            &found,
            "{prefix}"
        );
    }
    let text = QUESTION.repeat(20);
    let later = written_chapter(both, &chapter, 0xe350, 5, ("第2章", &[text.as_str()])).await;
    index(&store, &admin, &later).await;
    let found = search(&chapter, "e36", "港口", &kept).await;
    assert_eq!(first.as_ref(), Some(&found));
    let by_words = search(&chapter, "e37", "渔船", &kept).await;
    assert_eq!(shown(&first.unwrap()), ["[block 1", "[block 2"]);
    let part = format!("[block 5: {PART}");
    assert_eq!(
        shown(&by_words),
        ["[block 1", "[block 2", "[block 4", part.as_str()]
    );
}
