use super::{
    AuthorUndoFrontier, AuthorUndoFrontierKind, UndoLatestAuthorAction,
    UndoLatestAuthorActionApplied, UndoLatestAuthorActionConflict,
    UndoLatestAuthorActionUnavailable, undo_latest_author_action,
};
use crate::TransitionOutcome;

const HEAD: &str = "018f0000-0000-7001-8000-000000000805";
const OTHER: &str = "018f0000-0000-7001-8000-000000000806";

fn acceptance(resulting: &str, prior_evidence_usable: bool) -> UndoLatestAuthorAction {
    let mut command = command();
    command.current_author_undo_frontier = Some(AuthorUndoFrontier {
        sequence: 1,
        kind: AuthorUndoFrontierKind::ReversibleAcceptance {
            resulting_revision_id: resulting.to_owned(),
            prior_evidence_usable,
            split_added_blocks: false,
            removed_blocks: false,
            prior_members_mismatch: false,
        },
    });
    command
}

fn command() -> UndoLatestAuthorAction {
    UndoLatestAuthorAction {
        expected_author_undo_frontier_sequence: 1,
        current_author_undo_frontier: Some(AuthorUndoFrontier {
            sequence: 1,
            kind: AuthorUndoFrontierKind::ReversibleDirectAuthorAction {
                resulting_revision_id: HEAD.to_owned(),
            },
        }),
        expected_head_revision_id: Some(HEAD.to_owned()),
        project_has_current_chapter: true,
        current_head_revision_id: HEAD.to_owned(),
        current_head_lineage_revision_id: HEAD.to_owned(),
    }
}

#[test]
fn a_matching_reversible_frontier_classifies_as_compensated() {
    assert_eq!(
        undo_latest_author_action(&command()),
        TransitionOutcome::Applied(UndoLatestAuthorActionApplied::Compensated {
            source_sequence: 1
        })
    );
}

#[test]
fn a_frontier_mismatch_classifies_as_conflicted_with_zero_authority_effect() {
    let mut stale = command();
    stale.expected_author_undo_frontier_sequence = 2;
    assert_eq!(
        undo_latest_author_action(&stale),
        TransitionOutcome::Conflicted(UndoLatestAuthorActionConflict::FrontierMismatch)
    );
}

#[test]
fn a_missing_frontier_classifies_as_unavailable() {
    let mut empty = command();
    empty.current_author_undo_frontier = None;
    assert_eq!(
        undo_latest_author_action(&empty),
        TransitionOutcome::Refused(UndoLatestAuthorActionUnavailable::NoFrontier)
    );
}

#[test]
fn a_barrier_frontier_classifies_as_unavailable_and_cannot_be_skipped() {
    let mut barrier = command();
    barrier.current_author_undo_frontier = Some(AuthorUndoFrontier {
        sequence: 1,
        kind: AuthorUndoFrontierKind::Barrier,
    });
    assert_eq!(
        undo_latest_author_action(&barrier),
        TransitionOutcome::Refused(UndoLatestAuthorActionUnavailable::Barrier)
    );
}

#[test]
fn a_wrong_target_head_classifies_as_conflicted_with_zero_authority_effect() {
    let mut wrong = command();
    wrong.current_head_revision_id = "018f0000-0000-7001-8000-000000000999".to_owned();
    assert_eq!(
        undo_latest_author_action(&wrong),
        TransitionOutcome::Conflicted(UndoLatestAuthorActionConflict::WrongTargetHead)
    );
}

/// A command whose current Head is a Compensation of a later action. The lineage of the Head is
/// `lineage`.
fn compensated_head(mut command: UndoLatestAuthorAction, lineage: &str) -> UndoLatestAuthorAction {
    command.expected_head_revision_id = Some(OTHER.to_owned());
    command.current_head_revision_id = OTHER.to_owned();
    command.current_head_lineage_revision_id = lineage.to_owned();
    command
}

#[test]
fn a_prose_head_whose_lineage_restores_the_frontier_classifies_as_compensated() {
    assert_eq!(
        undo_latest_author_action(&compensated_head(command(), HEAD)),
        TransitionOutcome::Applied(UndoLatestAuthorActionApplied::Compensated {
            source_sequence: 1
        })
    );
}

#[test]
fn a_prose_head_whose_lineage_does_not_restore_the_frontier_stays_conflicted() {
    assert_eq!(
        undo_latest_author_action(&compensated_head(command(), OTHER)),
        TransitionOutcome::Conflicted(UndoLatestAuthorActionConflict::WrongTargetHead)
    );
}

#[test]
fn a_stale_expected_head_stays_conflicted_when_the_lineage_restores_the_frontier() {
    let mut stale = compensated_head(command(), HEAD);
    stale.expected_head_revision_id = Some(HEAD.to_owned());
    assert_eq!(
        undo_latest_author_action(&stale),
        TransitionOutcome::Conflicted(UndoLatestAuthorActionConflict::WrongTargetHead)
    );
}

#[test]
fn an_acceptance_head_whose_lineage_restores_the_acceptance_classifies_as_compensated() {
    assert_eq!(
        undo_latest_author_action(&compensated_head(
            acceptance(HEAD, /*prior_evidence_usable*/ true),
            HEAD
        )),
        TransitionOutcome::Applied(UndoLatestAuthorActionApplied::Compensated {
            source_sequence: 1
        })
    );
}

#[test]
fn a_matching_acceptance_frontier_classifies_as_compensated() {
    assert_eq!(
        undo_latest_author_action(&acceptance(HEAD, /*prior_evidence_usable*/ true)),
        TransitionOutcome::Applied(UndoLatestAuthorActionApplied::Compensated {
            source_sequence: 1
        })
    );
}

#[test]
fn a_drifted_acceptance_head_with_usable_evidence_requires_reversal() {
    let mut drifted = acceptance(HEAD, /*prior_evidence_usable*/ true);
    drifted.current_head_revision_id = OTHER.to_owned();
    drifted.current_head_lineage_revision_id = OTHER.to_owned();
    drifted.expected_head_revision_id = Some(OTHER.to_owned());
    assert_eq!(
        undo_latest_author_action(&drifted),
        TransitionOutcome::Applied(UndoLatestAuthorActionApplied::ReversalRequired {
            source_sequence: 1
        })
    );
}

#[test]
fn a_drifted_acceptance_head_after_a_split_is_unavailable() {
    let mut drifted = acceptance(HEAD, /*prior_evidence_usable*/ true);
    if let Some(AuthorUndoFrontier {
        kind:
            AuthorUndoFrontierKind::ReversibleAcceptance {
                split_added_blocks, ..
            },
        ..
    }) = &mut drifted.current_author_undo_frontier
    {
        *split_added_blocks = true;
    }
    let restoring = drifted.clone();
    drifted.current_head_revision_id = OTHER.to_owned();
    drifted.current_head_lineage_revision_id = OTHER.to_owned();
    drifted.expected_head_revision_id = Some(OTHER.to_owned());
    assert_eq!(
        [&drifted, &restoring].map(undo_latest_author_action),
        [
            TransitionOutcome::Refused(UndoLatestAuthorActionUnavailable::SourceUnavailable),
            TransitionOutcome::Applied(UndoLatestAuthorActionApplied::Compensated {
                source_sequence: 1
            }),
        ]
    );
}

/// ADR 0116: an Acceptance that removed a Block compensates on the Revision of the
/// Acceptance when the members of the prior Revision agree with its payload, and a Reversal
/// Proposal is not available for it.
#[test]
fn a_removal_needs_the_revision_of_the_acceptance() {
    let mut outcomes = Vec::new();
    for (removed, missing) in [(true, false), (false, false), (true, true)] {
        let mut restoring = acceptance(HEAD, /*prior_evidence_usable*/ true);
        if let Some(AuthorUndoFrontier {
            kind:
                AuthorUndoFrontierKind::ReversibleAcceptance {
                    removed_blocks,
                    prior_members_mismatch,
                    ..
                },
            ..
        }) = &mut restoring.current_author_undo_frontier
        {
            (*removed_blocks, *prior_members_mismatch) = (removed, missing);
        }
        let mut drifted = restoring.clone();
        drifted.current_head_lineage_revision_id = OTHER.to_owned();
        outcomes.extend([&restoring, &drifted].map(undo_latest_author_action));
    }
    let compensated = TransitionOutcome::Applied(UndoLatestAuthorActionApplied::Compensated {
        source_sequence: 1,
    });
    let unavailable =
        TransitionOutcome::Refused(UndoLatestAuthorActionUnavailable::SourceUnavailable);
    let reversal = TransitionOutcome::Applied(UndoLatestAuthorActionApplied::ReversalRequired {
        source_sequence: 1,
    });
    assert_eq!(
        outcomes,
        [
            compensated.clone(),
            unavailable.clone(),
            compensated,
            reversal,
            unavailable.clone(),
            unavailable
        ]
    );
}

#[test]
fn unusable_acceptance_evidence_is_unavailable() {
    let mut drifted = acceptance(HEAD, /*prior_evidence_usable*/ false);
    drifted.current_head_revision_id = OTHER.to_owned();
    drifted.current_head_lineage_revision_id = OTHER.to_owned();
    drifted.expected_head_revision_id = Some(OTHER.to_owned());
    assert_eq!(
        undo_latest_author_action(&drifted),
        TransitionOutcome::Refused(UndoLatestAuthorActionUnavailable::SourceUnavailable)
    );
    assert_eq!(
        undo_latest_author_action(&acceptance(HEAD, /*prior_evidence_usable*/ false)),
        TransitionOutcome::Refused(UndoLatestAuthorActionUnavailable::SourceUnavailable)
    );
}

#[test]
fn a_stale_expected_acceptance_head_stays_conflicted() {
    let mut stale = acceptance(HEAD, /*prior_evidence_usable*/ true);
    stale.expected_head_revision_id = Some(OTHER.to_owned());
    assert_eq!(
        undo_latest_author_action(&stale),
        TransitionOutcome::Conflicted(UndoLatestAuthorActionConflict::WrongTargetHead)
    );
}

#[test]
fn an_acceptance_frontier_mismatch_stays_conflicted() {
    let mut stale = acceptance(HEAD, /*prior_evidence_usable*/ true);
    stale.expected_author_undo_frontier_sequence = 9;
    assert_eq!(
        undo_latest_author_action(&stale),
        TransitionOutcome::Conflicted(UndoLatestAuthorActionConflict::FrontierMismatch)
    );
}

#[test]
fn a_matching_structure_frontier_classifies_as_compensated_without_head_proof() {
    let mut structure = command();
    structure.current_author_undo_frontier = Some(AuthorUndoFrontier {
        sequence: 1,
        kind: AuthorUndoFrontierKind::ReversibleStructureTransition,
    });
    structure.expected_head_revision_id = Some(String::new());
    structure.current_head_revision_id = "018f0000-0000-7001-8000-000000000999".to_owned();
    assert_eq!(
        undo_latest_author_action(&structure),
        TransitionOutcome::Applied(UndoLatestAuthorActionApplied::Compensated {
            source_sequence: 1
        })
    );
}

#[test]
fn every_zero_authority_undo_outcome_round_trips_through_its_receipt_codes() {
    let outcomes = [
        TransitionOutcome::Conflicted(UndoLatestAuthorActionConflict::FrontierMismatch),
        TransitionOutcome::Conflicted(UndoLatestAuthorActionConflict::WrongTargetHead),
        TransitionOutcome::Refused(UndoLatestAuthorActionUnavailable::NoFrontier),
        TransitionOutcome::Refused(UndoLatestAuthorActionUnavailable::Barrier),
        TransitionOutcome::Refused(UndoLatestAuthorActionUnavailable::SourceUnavailable),
        TransitionOutcome::Refused(UndoLatestAuthorActionUnavailable::EditorSessionRequired),
    ];
    for outcome in outcomes {
        let reason = outcome.reason_code();
        assert_eq!(
            crate::UndoLatestAuthorActionOutcome::from_zero_authority_codes(
                outcome.receipt_result_kind(),
                reason
            ),
            Some(outcome)
        );
    }
}

/// ADR 0155: the frontier kind, whether the Project has a Chapter, and the outcome with no Editor Session.
#[test]
fn an_undo_with_no_editor_session_takes_back_only_a_command_of_the_tree_of_an_empty_project() {
    let applied = TransitionOutcome::Applied(UndoLatestAuthorActionApplied::Compensated {
        source_sequence: 1,
    });
    let wrong_head =
        || TransitionOutcome::Conflicted(UndoLatestAuthorActionConflict::WrongTargetHead);
    let refused = TransitionOutcome::Refused;
    let prose = command().current_author_undo_frontier.unwrap().kind;
    let accepted = acceptance(HEAD, /*prior_evidence_usable*/ true)
        .current_author_undo_frontier
        .unwrap()
        .kind;
    let rows = [
        (
            AuthorUndoFrontierKind::ReversibleStructureTransition,
            applied,
        ),
        (
            AuthorUndoFrontierKind::ReversibleProposalAction,
            wrong_head(),
        ),
        (prose, wrong_head()),
        (accepted, wrong_head()),
        (
            AuthorUndoFrontierKind::Barrier,
            refused(UndoLatestAuthorActionUnavailable::Barrier),
        ),
    ];
    for (kind, outcome) in rows {
        let mut request = command();
        request.expected_head_revision_id = None;
        request.current_author_undo_frontier = Some(AuthorUndoFrontier {
            sequence: 1,
            kind: kind.clone(),
        });
        request.project_has_current_chapter = false;
        assert_eq!(undo_latest_author_action(&request), outcome, "{kind:?}");
        // A Project with a Chapter refuses the request before it looks at the frontier.
        request.project_has_current_chapter = true;
        request.expected_author_undo_frontier_sequence = 9;
        assert_eq!(
            undo_latest_author_action(&request),
            refused(UndoLatestAuthorActionUnavailable::EditorSessionRequired),
            "{kind:?}"
        );
    }
}

#[test]
fn an_undo_of_a_proposal_action_needs_no_match_of_the_head() {
    let mut proposal = command();
    proposal.current_author_undo_frontier = Some(AuthorUndoFrontier {
        sequence: 1,
        kind: AuthorUndoFrontierKind::ReversibleProposalAction,
    });
    proposal.expected_head_revision_id = Some(OTHER.to_owned());
    assert_eq!(
        undo_latest_author_action(&proposal),
        TransitionOutcome::Applied(UndoLatestAuthorActionApplied::Compensated {
            source_sequence: 1
        })
    );
}

#[test]
fn a_replacement_goes_back_only_when_each_head_restores_it() {
    let undo = |each_head_restores, expected_head: Option<&str>| {
        let mut command = command();
        command.project_has_current_chapter = expected_head.is_some();
        // The Chapter of the Editor Session can be one that the replacement did not change.
        command.expected_head_revision_id = expected_head.map(str::to_owned);
        command.current_author_undo_frontier = Some(AuthorUndoFrontier {
            sequence: 1,
            kind: AuthorUndoFrontierKind::ReversibleReplacement { each_head_restores },
        });
        undo_latest_author_action(&command)
    };
    let wrong_head =
        || TransitionOutcome::Conflicted(UndoLatestAuthorActionConflict::WrongTargetHead);
    assert_eq!(
        [
            undo(true, Some(OTHER)),
            undo(false, Some(HEAD)),
            undo(true, None)
        ],
        [
            TransitionOutcome::Applied(UndoLatestAuthorActionApplied::Compensated {
                source_sequence: 1
            }),
            wrong_head(),
            wrong_head(),
        ]
    );
}
