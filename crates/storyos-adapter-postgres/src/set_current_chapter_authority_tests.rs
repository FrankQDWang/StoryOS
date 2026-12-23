use super::*;
use storyos_application::{
    ChapterId, ChapterNode, ChapterSelectionAuthority, EditorSessionId, GetManuscriptTree,
    OpenChapter, ProjectScope, SetCurrentChapterInput, SetCurrentChapterSettlement, VolumeId,
    VolumeNode, get_manuscript_tree, issue_project_command_challenge, open_chapter, open_project,
};
use storyos_core::{ReceiptResult, TransitionOutcome};
use tokio_postgres::NoTls;

use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_structure::{SET_CURRENT_CHAPTER, outcome_code};
use crate::shared_tests::command_sequence_support::{command_call, command_issue, undo_named};
use crate::shared_tests::set_current_chapter_authority::{open_session, seed_two_chapters};

const USER_A: &str = "018f0000-0000-7001-8000-000000000001";
const USER_B: &str = "018f0000-0000-7001-8000-000000000101";
const MISSING: &str = "018f0000-0000-7001-8000-00000000ffff";
const CURRENT_BYTES: &[u8] = b"{}";
const CURRENT_DIGEST: &str = "sha256:storyos.command.setCurrentChapter.jcs.v1:44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a";

async fn switch_current(
    store: &PostgresProjectReader,
    scope: &ProjectScope,
    suffix: &str,
    editor_session_id: &str,
    chapter_id: &str,
    expected_current_chapter_id: &str,
    expected_target_revision_id: &str,
) -> SetCurrentChapterSettlement {
    let issue = command_issue(scope, suffix, &SET_CURRENT_CHAPTER, CURRENT_DIGEST);
    issue_project_command_challenge(store, &issue)
        .await
        .unwrap();
    let call = command_call(
        issue.binding,
        &issue.nonce_digest,
        suffix,
        CURRENT_BYTES,
        SetCurrentChapterInput {
            editor_session_id: EditorSessionId::new(editor_session_id),
            chapter_id: chapter_id.to_owned(),
            expected_current_chapter_id: expected_current_chapter_id.to_owned(),
            expected_target_revision_id: expected_target_revision_id.to_owned(),
        },
    );
    store
        .set_current_chapter(&call.envelope, &call.input)
        .await
        .unwrap()
}

/// The Author Action and Snapshot of an applied switch. A zero-authority outcome gives `None`.
fn switch_authority(settlement: &SetCurrentChapterSettlement) -> Option<ChapterSelectionAuthority> {
    match &settlement.outcome {
        TransitionOutcome::Applied(applied) => applied.authority.clone().into_settled(),
        TransitionOutcome::NoEffect(_)
        | TransitionOutcome::Conflicted(_)
        | TransitionOutcome::Refused(_) => None,
    }
}

async fn open_admin() -> crate::statement_cache::Client {
    let admin_url = std::env::var("STORYOS_TEST_ADMIN_DATABASE_URL")
        .expect("run through scripts/verify-project-scope.sh");
    let (admin, admin_connection) = tokio_postgres::connect(&admin_url, NoTls).await.unwrap();
    let admin = crate::statement_cache::Client::new(admin);
    tokio::spawn(async move {
        admin_connection.await.unwrap();
    });
    admin
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn set_current_chapter_classifies_its_outcomes_and_keeps_each_project_sequence() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let runtime_url = std::env::var("STORYOS_TEST_DATABASE_URL")
        .expect("run through scripts/verify-project-scope.sh");
    let store = PostgresProjectReader::new(runtime_url);
    let (scope, volume_id, chapter_a, chapter_b) =
        seed_two_chapters(&store, USER_A, "f810", "f812", "f814", "f816").await;
    let other = seed_two_chapters(&store, USER_B, "f818", "f81a", "f81c", "f81e").await;
    let editor_session_id = open_session(&store, &scope, "f820").await;
    let OpenChapter::Found(opened_b) =
        open_chapter(&store, &scope, &ChapterId::new(chapter_b.clone()))
            .await
            .unwrap()
    else {
        panic!("Chapter B must open");
    };
    let revision_b = opened_b.chapter.revision_id.as_ref().to_owned();
    let first_issue = command_issue(&scope, "f822", &SET_CURRENT_CHAPTER, CURRENT_DIGEST);
    issue_project_command_challenge(&store, &first_issue)
        .await
        .unwrap();
    let first_call = command_call(
        first_issue.binding,
        &first_issue.nonce_digest,
        "f822",
        CURRENT_BYTES,
        SetCurrentChapterInput {
            editor_session_id: EditorSessionId::new(editor_session_id.clone()),
            chapter_id: chapter_b.clone(),
            expected_current_chapter_id: chapter_a.clone(),
            expected_target_revision_id: revision_b.clone(),
        },
    );
    let first = store
        .set_current_chapter(&first_call.envelope, &first_call.input)
        .await
        .unwrap();
    let TransitionOutcome::Applied(first_applied) = &first.outcome else {
        panic!("switching to Chapter B must apply");
    };
    assert_eq!(first_applied.effect.current_chapter_id, chapter_b);
    let authority = switch_authority(&first)
        .expect("Applied Set Current Chapter must write a Forward Author Action");
    assert_eq!(authority.author_action_sequence, 4);
    assert_eq!(authority.manuscript_tree_revision, 4);
    let GetManuscriptTree::Found(tree) = get_manuscript_tree(&store, &scope).await.unwrap() else {
        panic!("the Canonical Manuscript Tree remains");
    };
    assert_eq!(tree.tree_revision, 4);
    assert_eq!(tree.snapshot.snapshot_id, authority.snapshot_id);
    assert_eq!(
        tree.snapshot.project_activity_position,
        first_applied.project_activity_position
    );
    assert_eq!(
        tree.volumes,
        vec![VolumeNode {
            volume_id: VolumeId::new(volume_id),
            title: "Volume A".to_owned(),
            order: 1,
            chapters: vec![
                ChapterNode {
                    chapter_id: ChapterId::new(chapter_a.clone()),
                    title: "Chapter A".to_owned(),
                    order: 1,
                },
                ChapterNode {
                    chapter_id: ChapterId::new(chapter_b.clone()),
                    title: "Chapter B".to_owned(),
                    order: 2,
                },
            ],
        }]
    );
    let other_session = open_session(&store, &other.0, "f826").await;
    let OpenChapter::Found(other_opened) =
        open_chapter(&store, &other.0, &ChapterId::new(other.3.clone()))
            .await
            .unwrap()
    else {
        panic!("the second User Chapter must open");
    };
    let other_switch = switch_current(
        &store,
        &other.0,
        "f824",
        &other_session,
        &other.3,
        &other.2,
        other_opened.chapter.revision_id.as_ref(),
    )
    .await;
    assert_eq!(
        switch_authority(&other_switch)
            .expect("the second User switch must write its own Author Action")
            .author_action_sequence,
        4
    );
    let stale = switch_current(
        &store,
        &scope,
        "f828",
        &editor_session_id,
        &chapter_a,
        &chapter_a,
        &revision_b,
    )
    .await;
    let wrong_head = switch_current(
        &store,
        &scope,
        "f82a",
        &editor_session_id,
        &chapter_a,
        &chapter_b,
        MISSING,
    )
    .await;
    assert_eq!(
        [&stale, &wrong_head].map(|settlement| outcome_code(&settlement.outcome)),
        [
            (ReceiptResult::Conflicted, Some("stale_current_chapter")),
            (ReceiptResult::Conflicted, Some("wrong_target_head")),
        ]
    );
    assert_eq!(
        open_project(&store, &scope)
            .await
            .unwrap()
            .expect("the Project remains in exact Scope")
            .project
            .current_chapter_id,
        Some(ChapterId::new(chapter_b))
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn author_undo_does_not_take_a_switch_of_the_chapter_back() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let runtime_url = std::env::var("STORYOS_TEST_DATABASE_URL")
        .expect("run through scripts/verify-project-scope.sh");
    let store = PostgresProjectReader::new(runtime_url);
    let (scope, _volume_id, chapter_a, chapter_b) =
        seed_two_chapters(&store, USER_A, "f830", "f832", "f834", "f836").await;
    let editor_session_id = open_session(&store, &scope, "f838").await;
    let OpenChapter::Found(opened_b) =
        open_chapter(&store, &scope, &ChapterId::new(chapter_b.clone()))
            .await
            .unwrap()
    else {
        panic!("Chapter B must open");
    };
    let revision_b = opened_b.chapter.revision_id.as_ref().to_owned();
    let switched = switch_current(
        &store,
        &scope,
        "f83a",
        &editor_session_id,
        &chapter_b,
        &chapter_a,
        &revision_b,
    )
    .await;
    let authority =
        switch_authority(&switched).expect("the switch must write a Forward Author Action");
    let refused = undo_named(
        &store,
        &scope,
        &editor_session_id,
        authority.author_action_sequence,
        &revision_b,
        "f83c",
    )
    .await;
    assert!(matches!(
        refused.outcome,
        TransitionOutcome::Conflicted(
            storyos_core::UndoLatestAuthorActionConflict::FrontierMismatch
        )
    ));
    // The latest open action is the creation of Chapter B, directly before the switch.
    let admin = open_admin().await;
    assert_eq!(
        crate::open_author_action::latest_open_author_action(&admin, &scope)
            .await
            .unwrap()
            .map(|frontier| frontier.sequence),
        Some(authority.author_action_sequence - 1)
    );
    assert_eq!(
        open_project(&store, &scope)
            .await
            .unwrap()
            .expect("the Project remains in exact Scope")
            .project
            .current_chapter_id,
        Some(ChapterId::new(chapter_b))
    );
}
