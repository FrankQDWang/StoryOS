//! Pure Core classification for Update Chapter (rename, reorder, and move to another Volume).

use super::TransitionOutcome;
use crate::transition_outcome::reason_codes;

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ChapterJoin {
    ExactScope,
    Invalid,
}

/// The Volume that has the Chapter after the update.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ChapterVolume {
    Present {
        chapter_count: u64,
    },
    /// `chapter_count` does not count the Chapter that moves.
    Other {
        chapter_count: u64,
    },
    Invalid,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UpdateChapter {
    pub chapter_join: ChapterJoin,
    pub expected_tree_revision: u64,
    pub current_tree_revision: u64,
    pub title: String,
    pub current_title: String,
    pub order: u64,
    pub current_order: u64,
    pub volume: ChapterVolume,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UpdateChapterApplied {
    pub title: String,
    pub order: u64,
    pub tree_revision: u64,
}

pub type UpdateChapterResult = TransitionOutcome<
    UpdateChapterApplied,
    UpdateChapterNoEffect,
    UpdateChapterConflict,
    UpdateChapterRefusal,
>;

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum UpdateChapterNoEffect {
    Unchanged,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum UpdateChapterConflict {
    StaleTreeRevision,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum UpdateChapterRefusal {
    InvalidChapterJoin,
    InvalidTitle,
    InvalidVolumeJoin,
    InvalidOrder,
}

reason_codes!(UpdateChapterNoEffect {
    Unchanged => "unchanged",
});

reason_codes!(UpdateChapterConflict {
    StaleTreeRevision => "stale_tree_revision",
});

reason_codes!(UpdateChapterRefusal {
    InvalidChapterJoin => "invalid_chapter_join",
    InvalidTitle => "invalid_title",
    InvalidVolumeJoin => "invalid_volume_join",
    InvalidOrder => "invalid_order",
});

/// Classify one Update Chapter against exact Scope, Chapter join, title, Volume, order,
/// and expected revision.
pub fn update_chapter(command: &UpdateChapter) -> UpdateChapterResult {
    if command.chapter_join == ChapterJoin::Invalid {
        return UpdateChapterResult::Refused(UpdateChapterRefusal::InvalidChapterJoin);
    }
    if command.title.is_empty() || command.title.len() > 1024 {
        return UpdateChapterResult::Refused(UpdateChapterRefusal::InvalidTitle);
    }
    let (moves, places) = match command.volume {
        ChapterVolume::Present { chapter_count } => (false, chapter_count),
        ChapterVolume::Other { chapter_count } => (true, chapter_count + 1),
        ChapterVolume::Invalid => {
            return UpdateChapterResult::Refused(UpdateChapterRefusal::InvalidVolumeJoin);
        }
    };
    if !(1..=places).contains(&command.order) {
        return UpdateChapterResult::Refused(UpdateChapterRefusal::InvalidOrder);
    }
    if command.expected_tree_revision != command.current_tree_revision {
        return UpdateChapterResult::Conflicted(UpdateChapterConflict::StaleTreeRevision);
    }
    if !moves && command.title == command.current_title && command.order == command.current_order {
        return UpdateChapterResult::NoEffect(UpdateChapterNoEffect::Unchanged);
    }
    UpdateChapterResult::Applied(UpdateChapterApplied {
        title: command.title.clone(),
        order: command.order,
        tree_revision: command.current_tree_revision + 1,
    })
}

#[cfg(test)]
#[path = "update_chapter_tests.rs"]
mod tests;
