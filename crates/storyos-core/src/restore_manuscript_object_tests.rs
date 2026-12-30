use super::{
    RestoreCurrent, RestoreManuscriptObject, RestoreManuscriptObjectApplied,
    RestoreManuscriptObjectConflict, RestoreManuscriptObjectNoEffect,
    RestoreManuscriptObjectRefusal, RestoreManuscriptObjectResult, RestoreTarget,
    restore_manuscript_object,
};

fn restore(target: RestoreTarget, has_current_chapter: bool) -> RestoreManuscriptObjectResult {
    restore_manuscript_object(&RestoreManuscriptObject {
        target,
        expected_tree_revision: 4,
        current_tree_revision: 4,
        has_current_chapter,
    })
}

#[test]
fn a_restore_opens_its_chapter_only_in_a_project_with_no_current_chapter() {
    let applied = |current| {
        RestoreManuscriptObjectResult::Applied(RestoreManuscriptObjectApplied {
            tree_revision: 5,
            current,
        })
    };
    let observed = [
        (RestoreTarget::RemovedChapter, true),
        (RestoreTarget::RemovedChapter, false),
        (RestoreTarget::RemovedVolume, true),
        (RestoreTarget::RemovedVolume, false),
    ]
    .map(|(target, has_current)| restore(target, has_current));
    assert_eq!(
        observed,
        [
            applied(RestoreCurrent::PreserveExisting),
            applied(RestoreCurrent::SelectRestored),
            applied(RestoreCurrent::PreserveExisting),
            applied(RestoreCurrent::PreserveExisting),
        ],
    );
}

#[test]
fn an_unknown_target_is_refused_also_with_a_stale_tree_revision() {
    let unknown = RestoreManuscriptObject {
        target: RestoreTarget::Invalid,
        expected_tree_revision: 3,
        current_tree_revision: 4,
        has_current_chapter: true,
    };
    assert_eq!(
        restore_manuscript_object(&unknown),
        RestoreManuscriptObjectResult::Refused(RestoreManuscriptObjectRefusal::InvalidObjectJoin),
    );
}

#[test]
fn a_stale_tree_revision_is_conflicted_for_a_removed_target_and_no_effect_for_a_live_one() {
    let observed = [
        (RestoreTarget::RemovedChapter, 3),
        (RestoreTarget::RemovedVolume, 3),
        (RestoreTarget::Live, 3),
        (RestoreTarget::Live, 4),
    ]
    .map(|(target, expected_tree_revision)| {
        restore_manuscript_object(&RestoreManuscriptObject {
            target,
            expected_tree_revision,
            current_tree_revision: 4,
            has_current_chapter: true,
        })
    });
    let conflicted = || {
        RestoreManuscriptObjectResult::Conflicted(
            RestoreManuscriptObjectConflict::StaleTreeRevision,
        )
    };
    let not_removed =
        || RestoreManuscriptObjectResult::NoEffect(RestoreManuscriptObjectNoEffect::NotRemoved);
    assert_eq!(
        observed,
        [conflicted(), conflicted(), not_removed(), not_removed()],
    );
}
