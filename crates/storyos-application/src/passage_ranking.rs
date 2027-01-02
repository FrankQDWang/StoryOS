//! The facts of a ranking of the passages of the whole manuscript for a question (ADR 0095).

use storyos_core::{ChapterPassages, IndexedQuestion};

/// The vector of the question and the Embedding Registration that made it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct QuestionVector<'a> {
    pub registration_revision: &'a str,
    pub values: &'a [f32],
}

/// What the store reads in one transaction: the current passages of each live Chapter in
/// manuscript order, and what the index gives for the question. `None`: the read has no question
/// vector, or the database has no vector store.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PassageRankingFacts {
    pub chapters: Vec<ChapterPassages>,
    pub indexed: Option<IndexedQuestion>,
}
