use crate::{ChapterId, ProjectScope};

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProjectListItem {
    pub project_scope: ProjectScope,
    pub title: String,
    pub revision: u64,
    pub current_chapter_id: Option<ChapterId>,
    pub archived: bool,
}
