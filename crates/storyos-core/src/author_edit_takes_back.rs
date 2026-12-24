//! The rule that makes the save of an undo step a Compensation (ADR 0150).

/// One open Author Action of a Project.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct OpenAuthorAction {
    pub sequence: u64,
    /// The action is an applied Author Edit of the text that the save changes: the Chapter, or the
    /// candidate of one Operation of one Proposal.
    pub edits_target: bool,
}

/// Whether a save takes back each open action from `named` on. `open` has the open actions from
/// the latest one to `named`. `restores_text` tells if the save gives the text from before
/// `named`. When one fact is false, the save is an ordinary edit, and it is not refused.
pub fn author_edit_takes_back(named: u64, open: &[OpenAuthorAction], restores_text: bool) -> bool {
    restores_text
        && open
            .last()
            .is_some_and(|earliest| earliest.sequence == named)
        && open.iter().all(|action| action.edits_target)
}

#[cfg(test)]
#[path = "author_edit_takes_back_tests.rs"]
mod tests;
