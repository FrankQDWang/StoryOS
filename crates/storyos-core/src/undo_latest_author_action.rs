//! Pure Core classification for Undo Latest Author Action.

use std::convert::Infallible;

use crate::TransitionOutcome;
use crate::transition_outcome::reason_codes;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UndoLatestAuthorAction {
    pub expected_author_undo_frontier_sequence: u64,
    pub current_author_undo_frontier: Option<AuthorUndoFrontier>,
    /// The head that the Editor Session of the request saw. `None` for a request with no Editor
    /// Session (ADR 0155).
    pub expected_head_revision_id: Option<String>,
    pub project_has_current_chapter: bool,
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
        /// The Acceptance removed a Block, and the ordered member Blocks of the prior Revision are
        /// not the ordered Blocks of its payload, so the compensation cannot restore each Block
        /// with its Block ID and its place.
        prior_members_mismatch: bool,
    },
    /// A command of the manuscript tree, or the refusal of a replacement suggestion. Its Undo needs
    /// no Editor Session.
    ReversibleStructureTransition,
    /// A replacement of each match in the manuscript.
    ReversibleReplacement {
        /// The lineage of the Head of each changed Chapter goes to the Revision that the replacement
        /// gave. The Undo takes the complete replacement back, or nothing.
        each_head_restores: bool,
    },
    /// An edit of a candidate, a Withdrawal of the author, or a Rejection.
    ReversibleProposalAction,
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
    /// The Project has a Chapter, and the request has no Editor Session.
    EditorSessionRequired,
}

reason_codes!(UndoLatestAuthorActionConflict {
    FrontierMismatch => "frontier_mismatch",
    WrongTargetHead => "wrong_target_head",
});
reason_codes!(UndoLatestAuthorActionUnavailable {
    NoFrontier => "no_frontier",
    Barrier => "barrier",
    SourceUnavailable => "source_unavailable",
    EditorSessionRequired => "editor_session_required",
});

/// Classify one Undo Latest Author Action against the derived Author Undo Frontier. With no Editor
/// Session, it takes back only a command of the tree in a Project with no Chapter (ADR 0155).
pub fn undo_latest_author_action(
    command: &UndoLatestAuthorAction,
) -> UndoLatestAuthorActionOutcome {
    if command.expected_head_revision_id.is_none() && command.project_has_current_chapter {
        return TransitionOutcome::Refused(
            UndoLatestAuthorActionUnavailable::EditorSessionRequired,
        );
    }
    let expects_current_head =
        command.expected_head_revision_id.as_ref() == Some(&command.current_head_revision_id);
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
        AuthorUndoFrontierKind::ReversibleReplacement {
            each_head_restores: false,
        } => TransitionOutcome::Conflicted(UndoLatestAuthorActionConflict::WrongTargetHead),
        AuthorUndoFrontierKind::ReversibleReplacement {
            each_head_restores: true,
        }
        | AuthorUndoFrontierKind::ReversibleProposalAction => {
            if command.expected_head_revision_id.is_none() {
                return TransitionOutcome::Conflicted(
                    UndoLatestAuthorActionConflict::WrongTargetHead,
                );
            }
            TransitionOutcome::Applied(UndoLatestAuthorActionApplied::Compensated {
                source_sequence: frontier.sequence,
            })
        }
        AuthorUndoFrontierKind::ReversibleAcceptance {
            resulting_revision_id,
            prior_evidence_usable,
            split_added_blocks,
            removed_blocks,
            prior_members_mismatch,
        } => {
            if !expects_current_head {
                return TransitionOutcome::Conflicted(
                    UndoLatestAuthorActionConflict::WrongTargetHead,
                );
            }
            let restores_acceptance =
                command.current_head_lineage_revision_id == *resulting_revision_id;
            if restores_acceptance && *prior_evidence_usable && !*prior_members_mismatch {
                TransitionOutcome::Applied(UndoLatestAuthorActionApplied::Compensated {
                    source_sequence: frontier.sequence,
                })
            } else if !restores_acceptance
                && *prior_evidence_usable
                && !*split_added_blocks
                && !*removed_blocks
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
                || !expects_current_head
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
