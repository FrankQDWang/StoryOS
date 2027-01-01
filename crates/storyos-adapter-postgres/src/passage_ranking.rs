//! The read of the nearest vector rows of the passages that a call can read (ADR 0095). It is an exact scan
//! in the Project Scope, with no vector index (the record of S7-C1). The Core cut decides which passages
//! are current, and only these passages take a place of the list.

use std::collections::BTreeSet;

use crate::statement_cache::GenericClient;
use storyos_application::{ProjectScope, QuestionVector};
use storyos_core::{ChapterPassages, NearestPassage, PASSAGE_CUT_REVISION, PASSAGE_LIST_LIMIT};

use crate::passage_vectors::vector_text;

/// The nearest vector rows of the current passages `$3`/`$4` (Chapter, digest) of the Project, for
/// the Registration `$5` and the cut revision `$6`, by the cosine distance to `$7`, at most `$8`.
/// Equal distances go in the order of the Chapter and of the digest.
pub(crate) const NEAREST_PASSAGES_SQL: &str =
    "SELECT vector.chapter_id::text, vector.passage_digest
       FROM storyos.passage_vectors AS vector
       JOIN unnest($3::text[], $4::text[]) AS current(chapter_id, passage_digest)
         ON vector.chapter_id = current.chapter_id::uuid
        AND vector.passage_digest = current.passage_digest
      WHERE vector.owner_user_id = $1::text::uuid AND vector.project_id = $2::text::uuid
        AND vector.embedding_registration_revision = $5::text::uuid
        AND vector.cut_revision = $6
      ORDER BY vector.embedding OPERATOR(extensions.<=>) $7::text::extensions.vector,
               vector.chapter_id, vector.passage_digest
      LIMIT $8";

/// The nearest vector rows of `chapters` for `question`, in distance order.
pub(crate) async fn nearest_passages(
    client: &impl GenericClient,
    scope: &ProjectScope,
    chapters: &[ChapterPassages],
    question: QuestionVector<'_>,
) -> Result<Vec<NearestPassage>, tokio_postgres::Error> {
    let available = client
        .query_one(
            "SELECT to_regclass('storyos.passage_vectors') IS NOT NULL",
            &[],
        )
        .await?;
    if !available.get::<_, bool>(/*idx*/ 0) {
        return Ok(Vec::new());
    }
    let current: BTreeSet<(&str, &str)> = (chapters.iter())
        .flat_map(|chapter| {
            (chapter.with_vector())
                .map(|(_, passage)| (chapter.chapter_id.as_str(), passage.digest.as_str()))
        })
        .collect();
    let (chapter_ids, digests): (Vec<&str>, Vec<&str>) = current.into_iter().unzip();
    let limit = i64::try_from(PASSAGE_LIST_LIMIT).unwrap_or(i64::MAX);
    let rows = client
        .query(
            NEAREST_PASSAGES_SQL,
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &chapter_ids,
                &digests,
                &question.registration_revision,
                &PASSAGE_CUT_REVISION,
                &vector_text(question.values),
                &limit,
            ],
        )
        .await?;
    Ok((rows.iter())
        .map(|row| NearestPassage {
            chapter_id: row.get(/*idx*/ 0),
            passage_digest: row.get(/*idx*/ 1),
        })
        .collect())
}

#[cfg(test)]
#[path = "passage_ranking_tests.rs"]
pub(crate) mod tests;

#[cfg(test)]
#[path = "hidden_text_ranking_tests.rs"]
mod hidden_text_tests;
