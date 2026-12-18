//! Pure Core classification for Update Project: a rename, an archive, a restore (ADR 0120), or a
//! change of the first line of a paragraph with no value of its own (ADR 0126).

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
    /// The default first line that the request sets, or `None` when it keeps the current one.
    pub paragraph_first_line: Option<crate::FirstLine>,
    pub current_paragraph_first_line: crate::FirstLine,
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
    /// The request changes neither the title, the list placement, nor the default first line.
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
    let paragraph_first_line = command
        .paragraph_first_line
        .unwrap_or(command.current_paragraph_first_line);
    if command.title == command.current_title
        && listing == command.current_listing
        && paragraph_first_line == command.current_paragraph_first_line
    {
        return UpdateProjectResult::NoEffect(UpdateProjectNoEffect::TitleUnchanged);
    }
    UpdateProjectResult::Applied(UpdateProjectApplied {
        title: command.title.clone(),
        revision: command.current_revision + 1,
    })
}
