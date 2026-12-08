//! The condition of a rejection that a model destination gives (`Observation::Rejected`).

/// The condition of a rejection. Only a Model Provider Adapter makes a condition from the
/// answer of its destination.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RejectionCondition {
    /// The destination no longer has the earlier response that the request continues.
    ContinuationExpired,
    /// The destination cannot continue from the earlier response that the request names.
    ContinuationUnusable,
    /// The input is above the model window.
    InputTooLong,
    /// The rejection has no condition.
    NoCondition,
}

impl RejectionCondition {
    /// The stored text of a rejection: the condition name, then `:` and the detail when the
    /// detail is not empty. A rejection with no condition stores only its detail.
    pub fn text(self, detail: &str) -> String {
        let name = match self {
            Self::ContinuationExpired => "continuation_expired",
            Self::ContinuationUnusable => "continuation_unusable",
            Self::InputTooLong => "input_too_long",
            Self::NoCondition => return detail.to_owned(),
        };
        if detail.is_empty() {
            name.to_owned()
        } else {
            format!("{name}:{detail}")
        }
    }
}
