//! The result of a `propose_edit` call that opened a Proposal (ADR 0091): it names each change of
//! the call that StoryOS did not open, and why (issue 2527).

use crate::PROPOSAL_WAITS_RESULT;

/// Why StoryOS did not open one change of a `propose_edit` call whose other changes opened.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub enum LocationRefusal {
    /// An open candidate of an earlier Run holds the block.
    ConflictingReservation,
    /// The head of the Chapter changed after the request read it.
    ChangedHead,
    /// The block is not in its Chapter now.
    UnavailableTarget,
    /// The pending candidate of the block changed after the request read it.
    StaleCandidate,
    /// A reason of the opening that the other values do not name.
    Other,
}

impl LocationRefusal {
    /// The refusal of the stored reason `reason` of one location of an opening.
    pub fn of_reason(reason: &str) -> Self {
        match reason {
            "conflicting_reservation" => Self::ConflictingReservation,
            "changed_head" => Self::ChangedHead,
            "unavailable_target" => Self::UnavailableTarget,
            "stale_candidate" => Self::StaleCandidate,
            _ => Self::Other,
        }
    }

    fn reason(self) -> &'static str {
        match self {
            Self::ConflictingReservation => {
                "the paragraph has an open change that waits for the decision of the author"
            }
            Self::ChangedHead => "the Chapter changed after this request read it",
            Self::UnavailableTarget => "the block is not in its Chapter now",
            Self::StaleCandidate => "the candidate changed after this request read it",
            Self::Other => "StoryOS could not open it",
        }
    }
}

/// The result of a `propose_edit` call that opened a Proposal. `places` gives each change of the
/// call by its 1-based place in `changes`, with the refusal of a change that did not open. With no
/// refusal, the result is `PROPOSAL_WAITS_RESULT`. The refused places are grouped by their reason,
/// so the result grows only by their numbers.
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
    let mut text = format!(
        "StoryOS opened the Proposal of {} of this call, and the Proposal waits for the decision \
         of the author.",
        changes(&opened)
    );
    for group in refused.chunk_by(|left, right| left.0 == right.0) {
        let numbers: Vec<usize> = group.iter().map(|(_, place)| *place).collect();
        text.push_str(&format!(
            " StoryOS did not open {}, because {}.",
            changes(&numbers),
            group[0].0.reason()
        ));
    }
    text.push_str(
        " Do not say that these changes were made. In your answer, tell the author in plain words \
         which changes StoryOS did not make and why. This Run cannot open another Proposal, so do \
         not call propose_edit again.",
    );
    text
}

/// `change 2`, `changes 1 and 3`, or `changes 1, 2, and 4`.
fn changes(places: &[usize]) -> String {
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
