use crate::{CanonicalSnapshot, Chapter};

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChapterQueryFacts {
    pub snapshot: CanonicalSnapshot,
    pub chapter: Chapter,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum OpenChapter {
    Found(Box<ChapterQueryFacts>),
    Missing,
    SnapshotExpired,
}
