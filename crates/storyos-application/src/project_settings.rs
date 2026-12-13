//! Inputs and settlements of the Project setting commands.

use std::convert::Infallible;

use storyos_core::{
    ProjectListing, UpdateProjectApplied, UpdateProjectConflict, UpdateProjectNoEffect,
};

use crate::{ActivityApplied, ProjectCommandSettlement};

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UpdateProjectInput {
    pub title: String,
    pub expected_revision: u64,
    /// The list placement that the request sets, or `None` when it keeps the current one.
    pub listing: Option<ProjectListing>,
}

pub type UpdateProjectSettlement = ProjectCommandSettlement<
    ActivityApplied<UpdateProjectApplied>,
    UpdateProjectNoEffect,
    UpdateProjectConflict,
    Infallible,
>;

/// The revision of the Project that the author saw before the delete (ADR 0120).
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DeleteProjectInput {
    pub expected_revision: u64,
}

/// The result of one Project delete. A delete writes no Receipt, because it removes the Receipt rows of the Project.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DeleteProjectOutcome {
    Deleted,
    /// The Project has a revision after the one that the author saw, and nothing changed.
    StaleProjectRevision,
}

/// Decides one Project delete from the stored revision of the Project: only the revision that the author saw deletes.
pub fn delete_project(input: &DeleteProjectInput, stored_revision: u64) -> DeleteProjectOutcome {
    if stored_revision == input.expected_revision {
        DeleteProjectOutcome::Deleted
    } else {
        DeleteProjectOutcome::StaleProjectRevision
    }
}

#[cfg(test)]
mod tests {
    use super::{DeleteProjectInput, DeleteProjectOutcome, delete_project};

    #[test]
    fn only_the_revision_that_the_author_saw_deletes_the_project() {
        let input = DeleteProjectInput {
            expected_revision: 3,
        };
        assert_eq!(
            [2, 3, 4].map(|stored| delete_project(&input, stored)),
            [
                DeleteProjectOutcome::StaleProjectRevision,
                DeleteProjectOutcome::Deleted,
                DeleteProjectOutcome::StaleProjectRevision,
            ]
        );
    }
}
