//! The result of a `propose_edit` call that opened a Proposal (ADR 0091): it names each change of
//! the call that StoryOS did not open, and why (issue 2527). It gives facts only, because the model
//! reads a function result as data.

use crate::{PROPOSAL_WAITS_RESULT, PROPOSE_EDIT_TOOL_SPEC};

/// Why StoryOS did not open one change of a `propose_edit` call whose other changes opened.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub enum LocationRefusal {
    /// An open candidate of an earlier Run holds the paragraph.
    ConflictingReservation,
    /// The text of the paragraph changed after the model read it, in the Run or in an earlier Run whose
    /// response the Run continues.
    ChangedBlock,
    /// The paragraph is not in its Chapter now.
    UnavailableTarget,
    /// The pending candidate of the paragraph changed after the request read it.
    StaleCandidate,
    /// The summary groups the changes of the Chapter, and another change of it did not open.
    GroupPreconditionFailed,
    /// The change gives the paragraph the text that it has.
    SameText,
    /// A reason of the opening that the other values do not name.
    Other,
}

impl LocationRefusal {
    /// The refusal of the stored reason `reason` of one location of an opening.
    pub fn of_reason(reason: &str) -> Self {
        match reason {
            "conflicting_reservation" => Self::ConflictingReservation,
            "changed_head" => Self::ChangedBlock,
            "unavailable_target" => Self::UnavailableTarget,
            "stale_candidate" => Self::StaleCandidate,
            "group_precondition_failed" => Self::GroupPreconditionFailed,
            _ => Self::Other,
        }
    }

    fn reason(self) -> &'static str {
        match self {
            Self::ConflictingReservation => "the paragraph has an open change",
            Self::ChangedBlock => "the paragraph changed",
            Self::UnavailableTarget => "the paragraph is not in its Chapter",
            Self::StaleCandidate => "the open change of the paragraph changed",
            Self::GroupPreconditionFailed => "a paragraph of its group did not open",
            Self::SameText => "it is the same text",
            Self::Other => "StoryOS refused it",
        }
    }
}

/// The result of a `propose_edit` call that opened a Proposal. `places` gives each change of the
/// call by its 1-based place in `changes`, with the refusal of a change that did not open. With no
/// refusal, the result is `PROPOSAL_WAITS_RESULT`. The refused changes are grouped by their
/// reason. The result names the place of each change when that fits in the result limit of the
/// ToolSpec, and else it gives the count of the changes of each reason.
pub fn opened_proposal_result(places: &[(usize, Option<LocationRefusal>)]) -> String {
    let mut refused: Vec<(LocationRefusal, usize)> = (places.iter())
        .filter_map(|(place, refusal)| refusal.map(|refusal| (refusal, *place)))
        .collect();
    if refused.is_empty() {
        return PROPOSAL_WAITS_RESULT.to_owned();
    }
    refused.sort_unstable();
    let opened: Vec<usize> = (places.iter())
        .filter(|(_, refusal)| refusal.is_none())
        .map(|(place, _)| *place)
        .collect();
    let by_place = result(&by_places(&opened), &refused, by_places);
    if by_place.len() <= PROPOSE_EDIT_TOOL_SPEC.result_text_max_bytes {
        return by_place;
    }
    let count = match opened.len() {
        1 => "1 change".to_owned(),
        count => format!("{count} changes"),
    };
    result(&count, &refused, |places| places.len().to_string())
}

/// The result with the opened changes `opened`, and the refused changes of each reason as
/// `changes` gives them.
fn result(
    opened: &str,
    refused: &[(LocationRefusal, usize)],
    changes: fn(&[usize]) -> String,
) -> String {
    let groups: Vec<String> = (refused.chunk_by(|left, right| left.0 == right.0))
        .map(|group| {
            let numbers: Vec<usize> = group.iter().map(|(_, place)| *place).collect();
            format!("{} because {}", changes(&numbers), group[0].0.reason())
        })
        .collect();
    format!(
        "StoryOS opened the Proposal of {opened} of this call, and it waits for the decision of \
         the author. StoryOS did not open the other changes, and the author has no suggestion \
         for them: {}.",
        groups.join("; ")
    )
}

/// `change 2`, `changes 1 and 3`, or `changes 1, 2, and 4`.
fn by_places(places: &[usize]) -> String {
    let numbers: Vec<String> = places.iter().map(usize::to_string).collect();
    match numbers.as_slice() {
        [one] => format!("change {one}"),
        [first, second] => format!("changes {first} and {second}"),
        [rest @ .., last] => format!("changes {}, and {last}", rest.join(", ")),
        [] => "no change".to_owned(),
    }
}

#[cfg(test)]
#[path = "propose_edit_result_tests.rs"]
mod tests;
