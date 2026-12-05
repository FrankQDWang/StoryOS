//! The Wake Notification on `storyos_work` (ADR 0112 section 2) for the writes of the Memory work
//! schedule, the Chapter capture schedule, and the passage index that make a row claimable at
//! once. Test prefix leads `415` to `41d`, and the challenges `41e0` to `41e3`.

use serde_json::json;
use storyos_application::{
    ConversationSelection, DiagnosticField as _, MemoryCaptureSource, MemoryWorkOutcome,
    MemoryWorkScheduleStore as _, MemoryWorkSource, PassageIndexWorkStore as _,
};
use storyos_core::PASSAGE_CUT_REVISION;

use crate::listener_connection::WORK_CHANNEL;
use crate::passage_index_work::MarkedChapters;
use crate::shared_tests::agent_run_finish_rule::complete;
use crate::shared_tests::agent_run_steering::queued;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::chapter_capture_schedule::{fixture, make_chapter_due};
use crate::shared_tests::chapter_list_context::admitted;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::memory_capture::{park_queued_author_runs, project, run_capture, start};
use crate::shared_tests::memory_capture_loop::{record, script};
use crate::shared_tests::memory_work_schedule::claim_due;
use crate::shared_tests::passage_index_work::{FAKE_ONLY, claim, configured, park_other_work};
use crate::shared_tests::project_embedding_binding::{FAKE, embedding_project};
use crate::shared_tests::wake_probe::{WakeProbe, park_work_of};
use crate::work_wake_notification_tests::index_marks;

/// A Conversation capture that settles after a later completed Run of the author makes the
/// Conversation row due at the settlement.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_conversation_capture_that_settles_after_a_later_run_sends_a_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id, source) = project(&store, &admin, "415").await;
    let MemoryCaptureSource::Conversation {
        conversation_id, ..
    } = source
    else {
        panic!("the source is a Conversation");
    };
    let MemoryWorkOutcome::Started(capture) =
        claim_due(&store, &admin, &scope, &conversation_id).await
    else {
        panic!("the claim starts a capture");
    };
    let conversation = ConversationSelection::Existing { conversation_id };
    let message = "Help with the next passage.";
    let later = admitted(&store, &scope, &chapter_id, "416", message, conversation).await;
    complete(&store, &admin, &scope, &later).await;
    park_queued_author_runs(&admin).await;
    let mut probe = WakeProbe::listen().await;

    run_capture(&store, &admin, &scope, &capture.run_id).await;

    let arrived = probe.arrived().await;
    park_work_of(&admin, &[&scope]).await;
    assert_eq!(arrived, [WORK_CHANNEL]);
}

/// A capture that stores an observation makes the consolidation row of the Project due now when
/// the Project has no earlier pass.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_capture_with_an_observation_makes_the_consolidation_due_and_sends_a_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, _, source) = project(&store, &admin, "417").await;
    let observation = json!([{ "type": "other", "title": "渡口", "text": "渡口在河边。" }]);
    let input = script(&[record(observation)]);
    let started = start(&store, &scope, &source, &input).await.unwrap();
    park_queued_author_runs(&admin).await;
    let mut probe = WakeProbe::listen().await;

    run_capture(&store, &admin, &scope, &started.run_id).await;

    let arrived = probe.arrived().await;
    park_work_of(&admin, &[&scope]).await;
    assert_eq!(arrived, [WORK_CHANNEL]);
}

/// The completion of a Run of the author releases the held row of a Chapter. The commit and the
/// quiet time of 1 hour are before the completion, so the row is due at once.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_release_of_a_held_chapter_row_sends_a_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id, first) = queued(&store, "418").await;
    make_chapter_due(&admin, &scope, &chapter_id, /*seconds*/ 1).await;
    let project_id = scope.project_id.as_ref();
    let held = "UPDATE storyos.memory_work_schedules SET held = true, due_at = NULL
                 WHERE project_id = $1::text::uuid AND work_kind = 'chapter_capture';
                UPDATE storyos.authoritative_commits
                   SET committed_at = committed_at - interval '2 hours'
                 WHERE project_id = $1::text::uuid";
    for statement in held.split_inclusive(';') {
        admin.execute(statement, &[&project_id]).await.unwrap();
    }
    let mut probe = WakeProbe::listen().await;

    complete(&store, &admin, &scope, &first).await;

    let arrived = probe.arrived().await;
    park_work_of(&admin, &[&scope]).await;
    assert_eq!(arrived, [WORK_CHANNEL]);
}

/// The claim of a due Chapter row decides for an earlier Chapter in Chapter order. That Chapter
/// has no new Revision, so the claim starts nothing, and the claimed row gets its due time back.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_claimed_chapter_row_that_gets_its_due_time_back_sends_a_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (f, chapter_a, fog) = fixture("419", 0x41e0, &["潮水。"]).await;
    let capture = f.start_capture(&chapter_a).await;
    f.run_capture(&capture).await;
    make_chapter_due(&f.admin, &f.scope, &fog, /*seconds*/ 2).await;
    make_chapter_due(&f.admin, &f.scope, &chapter_a, /*seconds*/ 1).await;
    let mut probe = WakeProbe::listen().await;

    let claimed = f.store.claim_due_memory_work().await.unwrap().unwrap();

    let arrived = probe.arrived().await;
    park_work_of(&f.admin, &[&f.scope]).await;
    assert_eq!(
        (claimed.source, claimed.outcome.diagnostic(), arrived),
        (
            MemoryWorkSource::Chapter(chapter_a),
            "revision_read",
            vec![WORK_CHANNEL.to_owned()]
        )
    );
}

/// A Live mark came during an index claim. The completion of the claim clears the lease, and the
/// row stays claimable for the new mark. The claims, the mark during a claim, and a completion
/// with no new mark send none.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_completion_of_an_index_claim_after_a_live_mark_sends_a_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = configured().await;
    let (scope, _, _) = embedding_project(&store, &admin, ["41a", "41b"], FAKE).await;
    index_marks(&admin, &scope, MarkedChapters::Live).await;
    park_other_work(&admin, &scope).await;
    let mut probe = WakeProbe::listen().await;
    let claimed = claim(&store, FAKE_ONLY).await.unwrap();
    index_marks(&admin, &scope, MarkedChapters::Live).await;
    let claim_and_mark = probe.arrived().await;

    let complete = |claimed| store.complete_passage_index_work(claimed, PASSAGE_CUT_REVISION);
    let completed = complete(&claimed).await.unwrap();
    let after_mark = probe.arrived().await;
    let claimed = claim(&store, FAKE_ONLY).await.unwrap();
    let completed_again = complete(&claimed).await.unwrap();

    assert_eq!(
        (claim_and_mark, completed, after_mark),
        (vec![], true, vec![WORK_CHANNEL.to_owned()])
    );
    let arrived = probe.arrived().await;
    park_work_of(&admin, &[&scope]).await;
    assert_eq!((completed_again, arrived), (true, vec![]));
}

/// A Live mark on a row with an expired lease and a quiet time makes the row claimable at once.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_live_mark_on_a_row_with_an_expired_lease_sends_a_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = configured().await;
    let (scope, chapter_id, _) = embedding_project(&store, &admin, ["41c", "41d"], FAKE).await;
    index_marks(&admin, &scope, MarkedChapters::Changed(&[&chapter_id])).await;
    let expired = "UPDATE storyos.passage_index_work
                      SET claim_generation = claim_generation + 1,
                          fence_token = claim_generation + 1,
                          lease_expires_at = clock_timestamp() - interval '1 second'
                    WHERE project_id = $1::text::uuid";
    let project_id = scope.project_id.as_ref();
    admin.execute(expired, &[&project_id]).await.unwrap();
    let mut probe = WakeProbe::listen().await;

    index_marks(&admin, &scope, MarkedChapters::Live).await;

    let arrived = probe.arrived().await;
    park_work_of(&admin, &[&scope]).await;
    assert_eq!(arrived, [WORK_CHANNEL]);
}
