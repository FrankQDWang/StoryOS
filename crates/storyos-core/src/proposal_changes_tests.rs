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

/// A step of the author, or of another turn, keeps the state that it made.
#[test]
fn a_version_takes_back_only_the_changes_after_the_newest_other_step() {
    use SuggestionStep::{Answer, Other};

    assert_eq!(
        [
            changes_to_take_back(&[Answer(2), Answer(1)]),
            changes_to_take_back(&[Answer(2), Other, Answer(1)]),
            changes_to_take_back(&[Other, Answer(2), Answer(1)]),
            changes_to_take_back(&[Answer(2), Answer(1), Other]),
        ],
        [vec![&2, &1], vec![&2], vec![], vec![&2, &1]]
    );
}
