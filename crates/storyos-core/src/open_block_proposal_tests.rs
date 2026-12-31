use super::{
    OpenBlockProposal, OpenBlockProposalConflict, OpenBlockProposalRefusal,
    OpenBlockProposalResult, edit_candidate, open_block_proposal,
};

fn unchanged_block() -> OpenBlockProposal<'static> {
    OpenBlockProposal {
        scope_matches: true,
        read_text: "Rain fell.",
        current_text: Some("Rain fell."),
        conflicting_reservation: false,
    }
}

#[test]
fn opens_one_block_proposal_for_the_text_that_the_model_read() {
    let opened = open_block_proposal(&unchanged_block());
    assert_eq!(opened, OpenBlockProposalResult::Applied);
    assert_eq!(opened.validation_receipt_result(), Some("valid"));
}

#[test]
fn refuses_wrong_scope_and_unavailable_targets() {
    let mut wrong_scope = unchanged_block();
    wrong_scope.scope_matches = false;
    assert_eq!(
        open_block_proposal(&wrong_scope),
        OpenBlockProposalResult::Refused {
            reason: OpenBlockProposalRefusal::WrongScope,
        }
    );
    let mut missing = unchanged_block();
    missing.current_text = None;
    assert_eq!(
        open_block_proposal(&missing),
        OpenBlockProposalResult::Refused {
            reason: OpenBlockProposalRefusal::UnavailableTarget,
        }
    );
}

#[test]
fn conflicts_changed_texts_and_overlapping_reservations() {
    let mut changed = unchanged_block();
    changed.current_text = Some("Rain fell. ");
    assert_eq!(
        open_block_proposal(&changed),
        OpenBlockProposalResult::Conflicted {
            reason: OpenBlockProposalConflict::ChangedBlock,
        }
    );
    let mut reserved = unchanged_block();
    reserved.conflicting_reservation = true;
    assert_eq!(
        open_block_proposal(&reserved),
        OpenBlockProposalResult::Conflicted {
            reason: OpenBlockProposalConflict::ConflictingReservation,
        }
    );
}

#[test]
fn an_edit_of_a_candidate_needs_its_block_in_the_base_and_no_other_reservation() {
    let missing = OpenBlockProposalResult::Refused {
        reason: OpenBlockProposalRefusal::UnavailableTarget,
    };
    let reserved = OpenBlockProposalResult::Conflicted {
        reason: OpenBlockProposalConflict::ConflictingReservation,
    };

    assert_eq!(
        [
            edit_candidate(true, false),
            edit_candidate(true, true),
            edit_candidate(false, false),
            edit_candidate(false, true),
        ],
        [
            OpenBlockProposalResult::Applied,
            reserved,
            missing.clone(),
            missing
        ]
    );
}
