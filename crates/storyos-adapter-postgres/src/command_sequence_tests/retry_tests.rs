use super::sequence_rows::sequence_rows;
use storyos_application::{DeleteVolumeInput, SetCurrentChapterInput, UpdateProjectInput};
use storyos_application::{EditorSessionId, VolumeId};
use storyos_core::ReceiptResult;

use crate::PostgresProjectReader;
use crate::shared_tests::set_current_chapter_authority::open_session;

use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_project_session::UPDATE_PROJECT;
use crate::shared_tests::command_sequence_retry::in_progress_retry;
use crate::shared_tests::command_sequence_structure::{
    DELETE_VOLUME, SET_CURRENT_CHAPTER, create_chapter, create_chapter_call, delete_volume,
    new_volume, set_current_chapter_call,
};
use crate::shared_tests::command_sequence_support::{
    CommandCall, issued, replayed_outcome, seed_project, stores, two_chapter_writer,
    with_new_request_ids,
};

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn every_in_progress_exact_retry_conflicts_and_writes_no_row() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let observed = sequence_rows!(in_progress_retry(&store, &admin), &store, &admin;
        create_volume: 0x5e00, update_volume: 0x5e10, delete_volume: 0x5e20,
        create_chapter: 0x5e30, update_chapter: 0x5e40, delete_chapter: 0x5e50,
        update_project: 0x5e60, set_current_chapter: 0x5e80,
        update_project_assistance: 0x5e90, update_project_instruction: 0xef20,
        delete_memory_entry: 0xad20, update_memory_entry: 0xae40, reject_proposal_operations: 0x7b20,
        withdraw_proposal: 0x7470, pause_agent_run: 0xb220, cancel_agent_run: 0xd520,
        create_agent_run: 0xb330, steer_agent_run: 0xc720, accept_proposal: 0xa820,
        restore_manuscript_object: 0x5ed0, replace_all_matches: 0x2c00,
        refuse_replacement: 0x5670, choose_replacement_place: 0x57a0,
    );
    assert_eq!(observed, vec![(true, [0; 5]); 23]);
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_exact_retry_ignores_a_later_canonical_snapshot_at_the_same_position() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, _admin) = stores().await;
    let switch = set_current_chapter_call(&store, /*base*/ 0x6ac0).await;
    let scope = switch.envelope.project_scope.clone();
    let switched = store
        .set_current_chapter(&switch.envelope, &switch.input)
        .await
        .unwrap();
    open_session(&store, &scope, "6acb").await;
    let rename_input = UpdateProjectInput {
        title: "Renamed".to_owned(),
        expected_revision: 1,
        listing: None,
        paragraph_first_line: None,
    };
    let rename = issued(
        &store,
        &scope,
        /*suffix*/ 0x6acc,
        &UPDATE_PROJECT,
        rename_input,
    )
    .await;
    let renamed = store
        .update_project(&rename.envelope, &rename.input)
        .await
        .unwrap();
    open_session(&store, &scope, "6acd").await;
    let switch_retry = with_new_request_ids(&switch);
    let rename_retry = with_new_request_ids(&rename);
    assert_eq!(
        (
            store
                .set_current_chapter(&switch_retry.envelope, &switch_retry.input)
                .await
                .unwrap(),
            store
                .update_project(&rename_retry.envelope, &rename_retry.input)
                .await
                .unwrap(),
        ),
        (switched, renamed)
    );
}

/// The first Editor Session of a Project writes a second canonical Snapshot at the Activity
/// position of the Create Chapter Receipt.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_create_chapter_exact_retry_after_the_first_editor_session_returns_the_first_settlement()
{
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, _admin) = stores().await;
    let call = create_chapter_call(&store, /*base*/ 0xe100).await;
    let first = create_chapter(&store, &call).await.unwrap();
    open_session(&store, &call.envelope.project_scope, "e10a").await;
    assert_eq!(
        create_chapter(&store, &with_new_request_ids(&call))
            .await
            .unwrap(),
        first
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_exact_retry_returns_the_uppercase_client_identities_of_the_first_use() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let scope = seed_project(&store, "a400").await;
    let volume_id = new_volume(
        &store, &scope, /*suffix*/ 0xa401, /*expected_tree_revision*/ 1,
    )
    .await;
    let deletion = DeleteVolumeInput {
        volume_id: VolumeId::new(volume_id.as_ref().to_uppercase()),
        expected_tree_revision: 2,
    };
    let deletion = issued(
        &store,
        &scope,
        /*suffix*/ 0xa409,
        &DELETE_VOLUME,
        deletion,
    )
    .await;
    let (scope, chapter_a, chapter_b, revision_b, editor_session_id) =
        two_chapter_writer(&store, /*base*/ 0xa410).await;
    let selection = SetCurrentChapterInput {
        editor_session_id: EditorSessionId::new(editor_session_id.to_uppercase()),
        chapter_id: chapter_b.to_uppercase(),
        expected_current_chapter_id: chapter_a,
        expected_target_revision_id: revision_b,
    };
    let selection = issued(
        &store,
        &scope,
        /*suffix*/ 0xa419,
        &SET_CURRENT_CHAPTER,
        selection,
    )
    .await;
    let observed = vec![
        replayed_outcome(&store, &admin, &deletion, delete_volume)
            .await
            .0,
        replayed_outcome(
            &store,
            &admin,
            &selection,
            async |store: &PostgresProjectReader, call: &CommandCall<SetCurrentChapterInput>| {
                store.set_current_chapter(&call.envelope, &call.input).await
            },
        )
        .await
        .0,
    ];
    assert_eq!(
        observed,
        vec![
            ReceiptResult::AuthoritativeApplied.code().to_owned(),
            ReceiptResult::AuthoritativeApplied.code().to_owned(),
        ]
    );
}
