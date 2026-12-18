use crate::FirstLine;

use super::{
    ProjectListing, UpdateProject, UpdateProjectApplied, UpdateProjectConflict,
    UpdateProjectNoEffect, UpdateProjectResult, update_project,
};

fn command() -> UpdateProject {
    UpdateProject {
        expected_revision: 1,
        current_revision: 1,
        title: "Renamed Novel".to_owned(),
        current_title: "Empty Novel".to_owned(),
        listing: None,
        current_listing: ProjectListing::Listed,
        paragraph_first_line: None,
        current_paragraph_first_line: FirstLine::Indented,
    }
}

#[test]
fn a_matching_revision_and_new_title_classifies_as_applied() {
    assert_eq!(
        update_project(&command()),
        UpdateProjectResult::Applied(UpdateProjectApplied {
            title: "Renamed Novel".to_owned(),
            revision: 2,
        })
    );
}

#[test]
fn a_stale_revision_classifies_as_conflicted_with_zero_title_effect() {
    let mut stale = command();
    stale.expected_revision = 1;
    stale.current_revision = 2;
    assert_eq!(
        update_project(&stale),
        UpdateProjectResult::Conflicted(UpdateProjectConflict::StaleProjectRevision)
    );
}

#[test]
fn an_unchanged_title_classifies_as_no_effect() {
    let mut unchanged = command();
    unchanged.title = unchanged.current_title.clone();
    assert_eq!(
        update_project(&unchanged),
        UpdateProjectResult::NoEffect(UpdateProjectNoEffect::TitleUnchanged)
    );
}

#[test]
fn an_archive_or_a_restore_with_the_same_title_classifies_as_applied() {
    for (listing, current_listing) in [
        (ProjectListing::Archived, ProjectListing::Listed),
        (ProjectListing::Listed, ProjectListing::Archived),
    ] {
        let mut change = command();
        change.title = change.current_title.clone();
        change.listing = Some(listing);
        change.current_listing = current_listing;
        assert_eq!(
            update_project(&change),
            UpdateProjectResult::Applied(UpdateProjectApplied {
                title: "Empty Novel".to_owned(),
                revision: 2,
            })
        );
    }
}

#[test]
fn an_archive_of_an_archived_project_with_the_same_title_classifies_as_no_effect() {
    let mut unchanged = command();
    unchanged.title = unchanged.current_title.clone();
    unchanged.listing = Some(ProjectListing::Archived);
    unchanged.current_listing = ProjectListing::Archived;
    assert_eq!(
        update_project(&unchanged),
        UpdateProjectResult::NoEffect(UpdateProjectNoEffect::TitleUnchanged)
    );
}

#[test]
fn a_change_of_the_default_first_line_applies_and_the_same_value_has_no_effect() {
    let mut change = command();
    change.title = change.current_title.clone();
    change.paragraph_first_line = Some(FirstLine::Flush);
    assert_eq!(
        update_project(&change),
        UpdateProjectResult::Applied(UpdateProjectApplied {
            title: "Empty Novel".to_owned(),
            revision: 2,
        })
    );
    change.current_paragraph_first_line = FirstLine::Flush;
    assert_eq!(
        update_project(&change),
        UpdateProjectResult::NoEffect(UpdateProjectNoEffect::TitleUnchanged)
    );
    change.expected_revision = 0;
    assert_eq!(
        update_project(&change),
        UpdateProjectResult::Conflicted(UpdateProjectConflict::StaleProjectRevision)
    );
}
