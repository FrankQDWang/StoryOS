use super::{
    ChapterJoin, ChapterVolume, UpdateChapter, UpdateChapterApplied, UpdateChapterConflict,
    UpdateChapterNoEffect, UpdateChapterRefusal, UpdateChapterResult, update_chapter,
};

fn command() -> UpdateChapter {
    UpdateChapter {
        chapter_join: ChapterJoin::ExactScope,
        expected_tree_revision: 2,
        current_tree_revision: 2,
        title: "Chapter B".to_owned(),
        current_title: "Chapter A".to_owned(),
        order: 2,
        current_order: 1,
        volume: ChapterVolume::Present { chapter_count: 2 },
    }
}

#[test]
fn a_matching_revision_rename_and_reorder_classifies_as_applied() {
    assert_eq!(
        update_chapter(&command()),
        UpdateChapterResult::Applied(UpdateChapterApplied {
            title: "Chapter B".to_owned(),
            order: 2,
            tree_revision: 3,
        })
    );
}

#[test]
fn a_stale_tree_revision_classifies_as_conflicted_with_zero_authority_effect() {
    let mut stale = command();
    stale.current_tree_revision = 3;
    assert_eq!(
        update_chapter(&stale),
        UpdateChapterResult::Conflicted(UpdateChapterConflict::StaleTreeRevision)
    );
}

#[test]
fn an_unchanged_title_and_order_classifies_as_no_effect() {
    let mut unchanged = command();
    unchanged.title = unchanged.current_title.clone();
    unchanged.order = unchanged.current_order;
    assert_eq!(
        update_chapter(&unchanged),
        UpdateChapterResult::NoEffect(UpdateChapterNoEffect::Unchanged)
    );
}

#[test]
fn a_wrong_scope_chapter_classifies_as_refused_with_zero_authority_effect() {
    let mut wrong_scope = command();
    wrong_scope.chapter_join = ChapterJoin::Invalid;
    assert_eq!(
        update_chapter(&wrong_scope),
        UpdateChapterResult::Refused(UpdateChapterRefusal::InvalidChapterJoin)
    );
}

#[test]
fn an_invalid_order_classifies_as_refused_with_zero_authority_effect() {
    let mut zero = command();
    zero.order = 0;
    assert_eq!(
        update_chapter(&zero),
        UpdateChapterResult::Refused(UpdateChapterRefusal::InvalidOrder)
    );
    let mut past_end = command();
    past_end.order = 3;
    assert_eq!(
        update_chapter(&past_end),
        UpdateChapterResult::Refused(UpdateChapterRefusal::InvalidOrder)
    );
}

#[test]
fn a_move_to_another_volume_applies_also_with_the_same_title_and_order() {
    let mut moved = command();
    moved.title = moved.current_title.clone();
    moved.order = moved.current_order;
    moved.volume = ChapterVolume::Other { chapter_count: 0 };
    assert_eq!(
        update_chapter(&moved),
        UpdateChapterResult::Applied(UpdateChapterApplied {
            title: "Chapter A".to_owned(),
            order: 1,
            tree_revision: 3,
        })
    );
}

#[test]
fn a_move_takes_each_place_of_the_other_volume_and_the_one_after_its_last_chapter() {
    let results = [3, 4].map(|order| {
        let mut moved = command();
        moved.order = order;
        moved.volume = ChapterVolume::Other { chapter_count: 2 };
        update_chapter(&moved)
    });
    assert_eq!(
        results,
        [
            UpdateChapterResult::Applied(UpdateChapterApplied {
                title: "Chapter B".to_owned(),
                order: 3,
                tree_revision: 3,
            }),
            UpdateChapterResult::Refused(UpdateChapterRefusal::InvalidOrder),
        ]
    );
}

#[test]
fn a_volume_that_cannot_get_the_chapter_classifies_as_refused() {
    let mut refused = command();
    refused.volume = ChapterVolume::Invalid;
    assert_eq!(
        update_chapter(&refused),
        UpdateChapterResult::Refused(UpdateChapterRefusal::InvalidVolumeJoin)
    );
}
