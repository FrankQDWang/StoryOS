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
