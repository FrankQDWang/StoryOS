use super::{CreateProjectResult, ProjectPresence, create_project};

#[test]
fn an_absent_project_is_empty_or_opens_on_its_first_chapter() {
    assert_eq!(
        create_project::<&str>(ProjectPresence::Absent, None),
        CreateProjectResult::Empty
    );
    assert_eq!(
        create_project(ProjectPresence::Absent, Some("titles")),
        CreateProjectResult::FirstChapter("titles")
    );
}

#[test]
fn an_existing_project_classifies_as_a_closed_refusal() {
    for first_titles in [None, Some("titles")] {
        assert_eq!(
            create_project(ProjectPresence::Present, first_titles),
            CreateProjectResult::ExistingProject
        );
    }
}
