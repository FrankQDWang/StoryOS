use crate::{CanonicalSnapshot, Chapter, ChapterId, ProjectScope};

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChapterQueryFacts {
    pub project_scope: ProjectScope,
    pub snapshot: CanonicalSnapshot,
    pub chapter: Chapter,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum OpenChapter {
    Found(Box<ChapterQueryFacts>),
    Missing,
    SnapshotExpired,
}

impl OpenChapter {
    /// The outcome for a read of `chapter_id` in `scope`: another Chapter is missing.
    pub fn of(self, scope: &ProjectScope, chapter_id: &ChapterId) -> Self {
        match self {
            Self::Found(facts)
                if &facts.project_scope == scope && facts.chapter.chapter_id == *chapter_id =>
            {
                Self::Found(facts)
            }
            Self::SnapshotExpired => Self::SnapshotExpired,
            Self::Found(_) | Self::Missing => Self::Missing,
        }
    }
}
