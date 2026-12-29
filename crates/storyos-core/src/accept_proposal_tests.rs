use super::{
    AcceptProposal, AcceptProposalConflict, AcceptProposalInvalid, AcceptProposalOutcome,
    AcceptProposalRefusal, AcceptanceBase, AcceptanceCondition, AcceptanceTargetResolution,
    AcceptanceValidation, ProposalBundlePolicy, ProposalOperationSelection,
    ProposalSelectionIntent, accept_proposal, classify_proposal_selection, without_empty_lines,
};
use crate::TransitionOutcome;

fn exact_eligible() -> AcceptProposal {
    AcceptProposal {
        scope_matches: true,
        admission_valid: true,
        proposal_revision_current: true,
        retention_retained: true,
        generation_ready: true,
        closure_open: true,
        validation: AcceptanceValidation::Valid,
        condition: AcceptanceCondition::Absent,
        validation_receipt: AcceptanceValidation::Valid,
        validation_receipt_matches_revision: true,
        selected_operation_pending: true,
        selection_duplicate_free: true,
        required_dependencies_met: true,
        bundle_closure_complete: true,
        base: AcceptanceBase::ExactHead,
        candidate_unaltered: true,
        accepted_chapter_fits_store: true,
    }
}

fn earlier_base() -> AcceptProposal {
    AcceptProposal {
        base: AcceptanceBase::EarlierHead {
            target_blocks_present: true,
        },
        ..exact_eligible()
    }
}

#[test]
fn applies_one_pending_operation_for_an_exact_eligible_revision() {
    assert_eq!(
        accept_proposal(&exact_eligible()),
        TransitionOutcome::Applied(AcceptanceTargetResolution::ExactBase)
    );
}

#[test]
fn refuses_wrong_scope_admission_stale_revision_and_ineligible_state() {
    let mut wrong_scope = exact_eligible();
    wrong_scope.scope_matches = false;
    assert_eq!(
        accept_proposal(&wrong_scope),
        TransitionOutcome::Refused(AcceptProposalRefusal::WrongScope)
    );
    let mut wrong_admission = exact_eligible();
    wrong_admission.admission_valid = false;
    assert_eq!(
        accept_proposal(&wrong_admission),
        TransitionOutcome::Refused(AcceptProposalRefusal::WrongAdmission)
    );
    let mut stale = exact_eligible();
    stale.proposal_revision_current = false;
    assert_eq!(
        accept_proposal(&stale),
        TransitionOutcome::Refused(AcceptProposalRefusal::StaleProposalRevision)
    );
    let mut not_ready = exact_eligible();
    not_ready.generation_ready = false;
    assert_eq!(
        accept_proposal(&not_ready),
        TransitionOutcome::Refused(AcceptProposalRefusal::NotEligible)
    );
    let mut not_pending = exact_eligible();
    not_pending.selected_operation_pending = false;
    assert_eq!(
        accept_proposal(&not_pending),
        TransitionOutcome::Refused(AcceptProposalRefusal::OperationNotPending)
    );
}

#[test]
fn refuses_duplicate_identities_missing_dependencies_and_incomplete_bundle_closure() {
    let mut duplicates = exact_eligible();
    duplicates.selection_duplicate_free = false;
    assert_eq!(
        accept_proposal(&duplicates),
        TransitionOutcome::Refused(AcceptProposalRefusal::DuplicateIdentities)
    );
    let mut missing = exact_eligible();
    missing.required_dependencies_met = false;
    assert_eq!(
        accept_proposal(&missing),
        TransitionOutcome::Refused(AcceptProposalRefusal::MissingRequiredDependencies)
    );
    let mut incomplete = exact_eligible();
    incomplete.bundle_closure_complete = false;
    assert_eq!(
        accept_proposal(&incomplete),
        TransitionOutcome::Refused(AcceptProposalRefusal::IncompleteBundleClosure)
    );
}

#[test]
fn invalidates_bad_validation_and_altered_candidates() {
    let mut invalid = exact_eligible();
    invalid.validation_receipt = AcceptanceValidation::Other;
    assert_eq!(
        accept_proposal(&invalid),
        TransitionOutcome::NoEffect(AcceptProposalInvalid::InvalidValidation)
    );
    let mut mismatched = exact_eligible();
    mismatched.validation_receipt_matches_revision = false;
    assert_eq!(
        accept_proposal(&mismatched),
        TransitionOutcome::NoEffect(AcceptProposalInvalid::InvalidValidation)
    );
    let mut altered = exact_eligible();
    altered.candidate_unaltered = false;
    assert_eq!(
        accept_proposal(&altered),
        TransitionOutcome::NoEffect(AcceptProposalInvalid::AlteredCandidate)
    );
}

#[test]
fn classifies_duplicate_dependency_and_bundle_selection_sets() {
    let first = ProposalOperationSelection {
        operation_id: "op-1".to_owned(),
        resolution: "pending".to_owned(),
        predecessor_operation_ids: Vec::new(),
    };
    let second = ProposalOperationSelection {
        operation_id: "op-2".to_owned(),
        resolution: "pending".to_owned(),
        predecessor_operation_ids: vec!["op-1".to_owned()],
    };
    let operations = [first.clone(), second.clone()];
    let duplicates = classify_proposal_selection(
        &["op-1".to_owned(), "op-1".to_owned()],
        &operations,
        ProposalBundlePolicy::None,
        ProposalSelectionIntent::Accept,
    );
    assert!(!duplicates.duplicate_free);
    let missing = classify_proposal_selection(
        &["op-2".to_owned()],
        &operations,
        ProposalBundlePolicy::None,
        ProposalSelectionIntent::Accept,
    );
    assert!(missing.duplicate_free);
    assert!(missing.all_selected_pending);
    assert!(!missing.required_dependencies_met);
    let incomplete = classify_proposal_selection(
        &["op-1".to_owned()],
        &operations,
        ProposalBundlePolicy::Atomic,
        ProposalSelectionIntent::Accept,
    );
    assert!(incomplete.required_dependencies_met);
    assert!(!incomplete.bundle_closure_complete);
    let closed = classify_proposal_selection(
        &["op-2".to_owned(), "op-1".to_owned()],
        &operations,
        ProposalBundlePolicy::Atomic,
        ProposalSelectionIntent::Accept,
    );
    assert!(closed.required_dependencies_met);
    assert!(closed.bundle_closure_complete);
    let applied_first = ProposalOperationSelection {
        resolution: "applied".to_owned(),
        ..first.clone()
    };
    let after_apply = classify_proposal_selection(
        &["op-2".to_owned()],
        &[applied_first, second.clone()],
        ProposalBundlePolicy::None,
        ProposalSelectionIntent::Accept,
    );
    assert!(after_apply.required_dependencies_met);
    assert!(after_apply.bundle_closure_complete);
    let rejected_first = ProposalOperationSelection {
        resolution: "rejected".to_owned(),
        ..first
    };
    let after_reject = classify_proposal_selection(
        &["op-2".to_owned()],
        &[rejected_first.clone(), second.clone()],
        ProposalBundlePolicy::None,
        ProposalSelectionIntent::Accept,
    );
    assert!(!after_reject.required_dependencies_met);
    let reject_remaining = classify_proposal_selection(
        &["op-2".to_owned()],
        &[rejected_first, second],
        ProposalBundlePolicy::None,
        ProposalSelectionIntent::Reject,
    );
    assert!(reject_remaining.required_dependencies_met);
}

#[test]
fn replaces_the_block_text_of_a_block_proposal_on_an_earlier_base() {
    assert_eq!(
        accept_proposal(&earlier_base()),
        TransitionOutcome::Applied(AcceptanceTargetResolution::BlockReplacement)
    );
}

#[test]
fn refuses_a_block_proposal_whose_target_block_is_missing() {
    let missing = AcceptProposal {
        base: AcceptanceBase::EarlierHead {
            target_blocks_present: false,
        },
        ..earlier_base()
    };
    assert_eq!(
        accept_proposal(&missing),
        TransitionOutcome::Refused(AcceptProposalRefusal::MissingTarget)
    );
}

// ADR 0136: the Acceptance and the Author Edit refuse a Chapter that the store cannot hold.
#[test]
fn refuses_an_acceptance_whose_chapter_is_larger_than_the_store_holds() {
    for command in [exact_eligible(), earlier_base()] {
        let too_large = AcceptProposal {
            accepted_chapter_fits_store: false,
            ..command
        };
        assert_eq!(
            accept_proposal(&too_large),
            TransitionOutcome::Refused(AcceptProposalRefusal::ChapterTooLarge)
        );
    }
}

#[test]
fn accepts_a_conflicted_block_revision_and_a_proposal_conflict_condition() {
    let conflicted = AcceptProposal {
        validation: AcceptanceValidation::Conflicted,
        validation_receipt: AcceptanceValidation::Conflicted,
        ..earlier_base()
    };
    assert_eq!(
        accept_proposal(&conflicted),
        TransitionOutcome::Applied(AcceptanceTargetResolution::BlockReplacement)
    );
    let with_condition = AcceptProposal {
        condition: AcceptanceCondition::ProposalConflict,
        ..earlier_base()
    };
    assert_eq!(
        accept_proposal(&with_condition),
        TransitionOutcome::Applied(AcceptanceTargetResolution::BlockReplacement)
    );
}

#[test]
fn a_recovery_conflict_or_an_invalid_condition_keeps_acceptance_unavailable() {
    for condition in [
        AcceptanceCondition::RecoveryConflict,
        AcceptanceCondition::Invalid,
    ] {
        let blocked = AcceptProposal {
            condition,
            ..earlier_base()
        };
        assert_eq!(
            accept_proposal(&blocked),
            TransitionOutcome::Refused(AcceptProposalRefusal::NotEligible)
        );
    }
}

#[test]
fn every_acceptance_outcome_round_trips_through_its_receipt_codes() {
    let outcomes = [
        TransitionOutcome::NoEffect(AcceptProposalInvalid::InvalidValidation),
        TransitionOutcome::NoEffect(AcceptProposalInvalid::AlteredCandidate),
        TransitionOutcome::Conflicted(AcceptProposalConflict::ChangedHead),
        TransitionOutcome::Refused(AcceptProposalRefusal::WrongScope),
        TransitionOutcome::Refused(AcceptProposalRefusal::WrongAdmission),
        TransitionOutcome::Refused(AcceptProposalRefusal::StaleProposalRevision),
        TransitionOutcome::Refused(AcceptProposalRefusal::NotEligible),
        TransitionOutcome::Refused(AcceptProposalRefusal::OperationNotPending),
        TransitionOutcome::Refused(AcceptProposalRefusal::DuplicateIdentities),
        TransitionOutcome::Refused(AcceptProposalRefusal::MissingRequiredDependencies),
        TransitionOutcome::Refused(AcceptProposalRefusal::IncompleteBundleClosure),
        TransitionOutcome::Refused(AcceptProposalRefusal::MissingTarget),
        TransitionOutcome::Refused(AcceptProposalRefusal::ChapterTooLarge),
    ];
    for outcome in outcomes {
        let reason = outcome.reason_code();
        assert_eq!(
            AcceptProposalOutcome::from_zero_authority_codes(outcome.receipt_result_kind(), reason),
            Some(outcome)
        );
    }
    assert_eq!(
        TransitionOutcome::<
            AcceptanceTargetResolution,
            _,
            AcceptProposalConflict,
            AcceptProposalRefusal,
        >::NoEffect(AcceptProposalInvalid::InvalidValidation)
        .receipt_result_kind(),
        "invalid"
    );
}

#[test]
fn a_candidate_of_the_model_has_only_the_lines_that_an_acceptance_makes_blocks_of() {
    let cases = [
        ("Rain.", "Rain."),
        ("\n\nRain.\nWind.", "Rain.\nWind."),
        ("Rain.\n\n\nWind.", "Rain.\nWind."),
        ("Rain.\nWind.\n\n", "Rain.\nWind."),
        ("Rain.\n  \nWind.", "Rain.\n  \nWind."),
        // The empty text removes the Block, and a text of only line feeds does not.
        ("", ""),
        ("\n", "\n"),
        ("\n\n", "\n\n"),
    ];

    for (text, candidate) in cases {
        assert_eq!(without_empty_lines(text), candidate, "{text:?}");
    }
}
