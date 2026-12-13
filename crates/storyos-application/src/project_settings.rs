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
