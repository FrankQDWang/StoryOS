use crate::{CanonicalSnapshot, ChapterId};

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VolumeId(String);

impl VolumeId {
    pub fn new(value: impl Into<String>) -> Self {
        Self(value.into())
    }
}

impl AsRef<str> for VolumeId {
    fn as_ref(&self) -> &str {
        &self.0
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChapterNode {
    pub chapter_id: ChapterId,
    pub title: String,
    pub order: u64,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VolumeNode {
    pub volume_id: VolumeId,
    pub title: String,
    pub order: u64,
    pub chapters: Vec<ChapterNode>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CanonicalManuscriptTree {
    pub snapshot: CanonicalSnapshot,
    pub tree_revision: u64,
    pub volumes: Vec<VolumeNode>,
    /// The latest open Author Action, only of a Project with no Current Chapter (ADR 0155).
    pub author_undo_frontier_sequence: Option<u64>,
}

/// Canonical Manuscript Tree read: live structure with the latest Snapshot, or resync.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum GetManuscriptTree {
    Found(Box<CanonicalManuscriptTree>),
    Missing,
    SnapshotExpired,
}
