//! Pure Core classification for the restore of a removed Chapter or Volume.

use super::TransitionOutcome;
use crate::transition_outcome::reason_codes;

/// The state of the item that the author restores.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RestoreTarget {
    /// No Chapter and no Volume of the exact Scope has the identity.
    Invalid,
    Live,
    RemovedChapter,
    RemovedVolume,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RestoreCurrent {
    PreserveExisting,
    SelectRestored,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RestoreManuscriptObject {
    pub target: RestoreTarget,
    pub expected_tree_revision: u64,
    pub current_tree_revision: u64,
    pub has_current_chapter: bool,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RestoreManuscriptObjectApplied {
    pub tree_revision: u64,
    pub current: RestoreCurrent,
}

pub type RestoreManuscriptObjectResult = TransitionOutcome<
    RestoreManuscriptObjectApplied,
    RestoreManuscriptObjectNoEffect,
    RestoreManuscriptObjectConflict,
    RestoreManuscriptObjectRefusal,
>;

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum RestoreManuscriptObjectNoEffect {
    NotRemoved,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum RestoreManuscriptObjectConflict {
    StaleTreeRevision,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum RestoreManuscriptObjectRefusal {
    InvalidObjectJoin,
}

reason_codes!(RestoreManuscriptObjectNoEffect {
    NotRemoved => "not_removed",
});

reason_codes!(RestoreManuscriptObjectConflict {
    StaleTreeRevision => "stale_tree_revision",
});

reason_codes!(RestoreManuscriptObjectRefusal {
    InvalidObjectJoin => "invalid_object_join",
});

/// Classify one restore against the state of its target and the tree revision. A live target is the
/// goal of the command, so it has no effect at each tree revision. The Current Chapter changes only
/// in a Project with none.
pub fn restore_manuscript_object(
    command: &RestoreManuscriptObject,
) -> RestoreManuscriptObjectResult {
    if command.target == RestoreTarget::Invalid {
        return RestoreManuscriptObjectResult::Refused(
            RestoreManuscriptObjectRefusal::InvalidObjectJoin,
        );
    }
    if command.target == RestoreTarget::Live {
        return RestoreManuscriptObjectResult::NoEffect(
            RestoreManuscriptObjectNoEffect::NotRemoved,
        );
    }
    if command.expected_tree_revision != command.current_tree_revision {
        return RestoreManuscriptObjectResult::Conflicted(
            RestoreManuscriptObjectConflict::StaleTreeRevision,
        );
    }
    let opens = command.target == RestoreTarget::RemovedChapter && !command.has_current_chapter;
    RestoreManuscriptObjectResult::Applied(RestoreManuscriptObjectApplied {
        tree_revision: command.current_tree_revision + 1,
        current: if opens {
            RestoreCurrent::SelectRestored
        } else {
            RestoreCurrent::PreserveExisting
        },
    })
}

#[cfg(test)]
#[path = "restore_manuscript_object_tests.rs"]
mod tests;
