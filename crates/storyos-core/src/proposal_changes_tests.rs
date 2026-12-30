use super::*;
use crate::{OpenBlockProposalConflict, OpenBlockProposalRefusal};

const CURRENT: ProposalChange<'_> = ProposalChange::NewVersion {
    read: "Fog.",
    now: Some("Fog."),
};
const CHANGED: ProposalChange<'_> = ProposalChange::NewVersion {
    read: "Fog.",
    now: Some("Mist."),
};
const DECIDED: ProposalChange<'_> = ProposalChange::NewVersion {
    read: "Fog.",
    now: None,
};
const FREE: ProposalChange<'_> = ProposalChange::Joined(OpenBlockProposalResult::Applied);

/// With no Joinable Block, each suggestion stands alone. In a growth, one refused change refuses the
/// group, and each change keeps its own reason.
#[test]
fn each_change_of_a_proposal_gets_its_own_reason_and_a_growth_is_one_group() {
    let moved = ProposalChange::Joined(OpenBlockProposalResult::Conflicted {
        reason: OpenBlockProposalConflict::ChangedHead,
    });
    let held = ProposalChange::Joined(OpenBlockProposalResult::Conflicted {
        reason: OpenBlockProposalConflict::ConflictingReservation,
    });
    let gone = ProposalChange::Joined(OpenBlockProposalResult::Refused {
        reason: OpenBlockProposalRefusal::UnavailableTarget,
    });
    let stale = Some("stale_candidate");
    let group = Some("group_precondition_failed");

    assert_eq!(
        [
            proposal_change_refusals(&[CURRENT, CHANGED, DECIDED]),
            proposal_change_refusals(&[CURRENT, FREE]),
            proposal_change_refusals(&[CURRENT, CHANGED, FREE]),
            proposal_change_refusals(&[CURRENT, moved, FREE]),
            proposal_change_refusals(&[CURRENT, held]),
            proposal_change_refusals(&[CHANGED, gone]),
        ],
        [
            vec![None, stale, stale],
            vec![None, None],
            vec![group, stale, group],
            vec![group, Some("changed_head"), group],
            vec![group, Some("conflicting_reservation")],
            vec![stale, Some("unavailable_target")],
        ]
    );
}

/// The state before the first change comes back when each text is the one of its change. Another
/// text stays, and a Block that joined goes out.
#[test]
fn a_change_goes_back_only_from_the_state_that_it_gave() {
    let state = |text: &str| SuggestionState {
        candidate_text: text.to_owned(),
        operation_kind: if text.is_empty() {
            "removal"
        } else {
            "replacement"
        }
        .to_owned(),
    };
    let change = |before: Option<&str>, after: &str| ReplacedState {
        proposal_id: String::new(),
        operation_id: String::new(),
        bundle_policy: "none".to_owned(),
        before: before.map(state),
        after: state(after),
    };
    // The newest version changed the text one time. The version before it had two calls.
    let versions = [
        change(Some(""), "C"),
        change(Some("A"), "B"),
        change(Some(""), "A"),
    ];
    let joined = [change(Some("A"), "B"), change(None, "A")];

    assert_eq!(
        [
            state_before(&state("C"), &versions),
            state_before(&state("B"), &versions),
            state_before(&state("author"), &versions),
            state_before(&state("B"), &joined),
            state_before(&state("author"), &joined),
        ],
        [
            Some(&state("")),
            Some(&state("")),
            Some(&state("author")),
            None,
            Some(&state("author")),
        ]
    );
}
