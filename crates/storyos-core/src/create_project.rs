//! Pure Core classification for Create Project.

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ProjectPresence {
    Absent,
    Present,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CreateProjectResult<FirstTitles> {
    Empty,
    /// The Project opens on its first Chapter, which comes with it and is no act of the author (ADR 0156).
    FirstChapter(FirstTitles),
    ExistingProject,
}

/// Classify one Create Project against the expected-absent Project precondition.
pub fn create_project<FirstTitles>(
    presence: ProjectPresence,
    first_titles: Option<FirstTitles>,
) -> CreateProjectResult<FirstTitles> {
    match (presence, first_titles) {
        (ProjectPresence::Present, _) => CreateProjectResult::ExistingProject,
        (ProjectPresence::Absent, Some(titles)) => CreateProjectResult::FirstChapter(titles),
        (ProjectPresence::Absent, None) => CreateProjectResult::Empty,
    }
}
