//! Pure Core classification for Update Project: a rename, an archive, or a restore (ADR 0120).

use super::TransitionOutcome;
use crate::transition_outcome::reason_codes;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UpdateProject {
    pub expected_revision: u64,
    pub current_revision: u64,
    pub title: String,
    pub current_title: String,
    /// The list placement that the request sets, or `None` when it keeps the current one.
    pub listing: Option<ProjectListing>,
    pub current_listing: ProjectListing,
}

/// Where the Project list of the home page shows a Project.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ProjectListing {
    Listed,
    Archived,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UpdateProjectApplied {
    pub title: String,
    pub revision: u64,
}

pub type UpdateProjectResult = TransitionOutcome<
    UpdateProjectApplied,
    UpdateProjectNoEffect,
    UpdateProjectConflict,
    UpdateProjectRefusal,
>;

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum UpdateProjectNoEffect {
    /// The request changes neither the title nor the list placement.
    TitleUnchanged,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum UpdateProjectConflict {
    StaleProjectRevision,
}

/// A refusal that the adapter returns before Admission. No Receipt records it.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum UpdateProjectRefusal {
    InvalidTitle,
}

reason_codes!(UpdateProjectNoEffect { TitleUnchanged => "title_unchanged" });
reason_codes!(UpdateProjectConflict { StaleProjectRevision => "stale_project_revision" });

/// Classify one Update Project against expected revision, title, and list placement.
pub fn update_project(command: &UpdateProject) -> UpdateProjectResult {
    if command.title.is_empty() || command.title.len() > 1024 {
        return UpdateProjectResult::Refused(UpdateProjectRefusal::InvalidTitle);
    }
    if command.expected_revision != command.current_revision {
        return UpdateProjectResult::Conflicted(UpdateProjectConflict::StaleProjectRevision);
    }
    let listing = command.listing.unwrap_or(command.current_listing);
    if command.title == command.current_title && listing == command.current_listing {
        return UpdateProjectResult::NoEffect(UpdateProjectNoEffect::TitleUnchanged);
    }
    UpdateProjectResult::Applied(UpdateProjectApplied {
        title: command.title.clone(),
        revision: command.current_revision + 1,
    })
}
