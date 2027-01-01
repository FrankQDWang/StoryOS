//! The question of a ranking of the passages of the manuscript (ADR 0095).

/// The vector of the question and the Embedding Registration that made it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct QuestionVector<'a> {
    pub registration_revision: &'a str,
    pub values: &'a [f32],
}
