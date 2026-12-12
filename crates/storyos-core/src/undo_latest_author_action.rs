//! Pure Core classification for Undo Latest Author Action.

use std::convert::Infallible;

use crate::TransitionOutcome;
use crate::transition_outcome::reason_codes;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UndoLatestAuthorAction {
    pub expected_author_undo_frontier_sequence: u64,
    pub current_author_undo_frontier: Option<AuthorUndoFrontier>,
    pub expected_head_revision_id: String,
    pub current_head_revision_id: String,
    /// The Revision that the current Head restores. Go from the current Head through each
    /// Compensation to the prior Revision of its source. It is the current Head when no
    /// Compensation wrote the Head (ADR 0067).
    pub current_head_lineage_revision_id: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AuthorUndoFrontier {
    pub sequence: u64,
    pub kind: AuthorUndoFrontierKind,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum AuthorUndoFrontierKind {
    ReversibleDirectAuthorAction {
        resulting_revision_id: String,
    },
    ReversibleAcceptance {
        resulting_revision_id: String,
        prior_evidence_usable: bool,
        /// The Acceptance split its candidate into new Blocks (ADR 0106). A Reversal Proposal changes
        /// the text of Blocks and cannot remove them.
        split_added_blocks: bool,
        /// The Acceptance removed Blocks (ADR 0116). A Reversal Proposal cannot add them again.
        removed_blocks: bool,
        /// The Block that the Proposal is placed on is in the prior Revision of the Acceptance and
        /// in the current Head. A Reversal Proposal is placed on that Block (ADR 0116).
        placement_present: bool,
    },
    ReversibleStructureTransition,
    Barrier,
}

/// The applied variant of one Author Undo.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum UndoLatestAuthorActionApplied {
    Compensated { source_sequence: u64 },
    ReversalRequired { source_sequence: u64 },
}

/// The Core Transition Outcome of one Author Undo. An unavailable Undo records `refused`.
pub type UndoLatestAuthorActionOutcome = TransitionOutcome<
    UndoLatestAuthorActionApplied,
    Infallible,
    UndoLatestAuthorActionConflict,
    UndoLatestAuthorActionUnavailable,
>;

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum UndoLatestAuthorActionConflict {
    FrontierMismatch,
    WrongTargetHead,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum UndoLatestAuthorActionUnavailable {
    NoFrontier,
    Barrier,
    SourceUnavailable,
}

reason_codes!(UndoLatestAuthorActionConflict {
    FrontierMismatch => "frontier_mismatch",
    WrongTargetHead => "wrong_target_head",
});
reason_codes!(UndoLatestAuthorActionUnavailable {
    NoFrontier => "no_frontier",
    Barrier => "barrier",
    SourceUnavailable => "source_unavailable",
});

/// Classify one Undo Latest Author Action against the derived Author Undo Frontier.
pub fn undo_latest_author_action(
    command: &UndoLatestAuthorAction,
) -> UndoLatestAuthorActionOutcome {
    let Some(frontier) = command.current_author_undo_frontier.as_ref() else {
        return TransitionOutcome::Refused(UndoLatestAuthorActionUnavailable::NoFrontier);
    };
    if frontier.sequence != command.expected_author_undo_frontier_sequence {
        return TransitionOutcome::Conflicted(UndoLatestAuthorActionConflict::FrontierMismatch);
    }
    match &frontier.kind {
        AuthorUndoFrontierKind::Barrier => {
            TransitionOutcome::Refused(UndoLatestAuthorActionUnavailable::Barrier)
        }
        AuthorUndoFrontierKind::ReversibleStructureTransition => {
            TransitionOutcome::Applied(UndoLatestAuthorActionApplied::Compensated {
                source_sequence: frontier.sequence,
            })
        }
        AuthorUndoFrontierKind::ReversibleAcceptance {
            resulting_revision_id,
            prior_evidence_usable,
            split_added_blocks,
            removed_blocks,
            placement_present,
        } => {
            if command.current_head_revision_id != command.expected_head_revision_id {
                return TransitionOutcome::Conflicted(
                    UndoLatestAuthorActionConflict::WrongTargetHead,
                );
            }
            let restores_acceptance =
                command.current_head_lineage_revision_id == *resulting_revision_id;
            if restores_acceptance && *prior_evidence_usable {
                TransitionOutcome::Applied(UndoLatestAuthorActionApplied::Compensated {
                    source_sequence: frontier.sequence,
                })
            } else if !restores_acceptance
                && *prior_evidence_usable
                && !*split_added_blocks
                && !*removed_blocks
                && *placement_present
            {
                TransitionOutcome::Applied(UndoLatestAuthorActionApplied::ReversalRequired {
                    source_sequence: frontier.sequence,
                })
            } else {
                TransitionOutcome::Refused(UndoLatestAuthorActionUnavailable::SourceUnavailable)
            }
        }
        AuthorUndoFrontierKind::ReversibleDirectAuthorAction {
            resulting_revision_id,
        } => {
            if &command.current_head_lineage_revision_id != resulting_revision_id
                || command.current_head_revision_id != command.expected_head_revision_id
            {
                return TransitionOutcome::Conflicted(
                    UndoLatestAuthorActionConflict::WrongTargetHead,
                );
            }
            TransitionOutcome::Applied(UndoLatestAuthorActionApplied::Compensated {
                source_sequence: frontier.sequence,
            })
        }
    }
}
