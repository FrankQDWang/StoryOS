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
