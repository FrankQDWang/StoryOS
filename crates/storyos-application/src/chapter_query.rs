use crate::Chapter;

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum OpenChapter {
    Found(Box<Chapter>),
    Missing,
    SnapshotExpired,
}
