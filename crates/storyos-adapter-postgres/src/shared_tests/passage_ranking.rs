//! The shared test support from `passage_ranking_tests.rs`.

use crate::PostgresProjectReader;
use crate::manuscript_search::{
    LiveChapterReadExtent, read_live_chapter_blocks, readable_chapters,
};
use crate::passage_ranking::nearest_passages;
use storyos_application::{ProjectScope, QuestionVector};
use storyos_core::{PassageTerms, ReadableManuscript, ToolResultText};

/// The ranked passages of `terms` and `question` in the whole manuscript, in one read-only transaction of
/// `scope`, as the result text of the native call `call_id`. With no question vector, the result is the
/// exact-term list.
pub(crate) async fn rank_passages(
    store: &PostgresProjectReader,
    scope: &ProjectScope,
    terms: &PassageTerms,
    question: Option<QuestionVector<'_>>,
    call_id: &str,
) -> ToolResultText {
    let client = store.connect().await.unwrap();
    client
        .batch_execute("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .await
        .unwrap();
    crate::set_scope(&*client, scope).await.unwrap();
    let live = read_live_chapter_blocks(&*client, scope, LiveChapterReadExtent::AllChapters)
        .await
        .unwrap();
    let manuscript = ReadableManuscript::whole(readable_chapters(live));
    let passages = storyos_core::current_passages(&manuscript);
    let nearest = match question {
        Some(question) => nearest_passages(&*client, scope, &passages, question)
            .await
            .unwrap(),
        None => Vec::new(),
    };
    client.batch_execute("COMMIT").await.unwrap();
    storyos_core::hybrid_search_result(&passages, Some(&nearest), terms, call_id)
}
