//! The close of the idempotency key of an Author Edit, alone and with a save on the same key (ADR 0160).

use std::time::Duration;

use storyos_application::{
    ApplyAuthorEditCommand, ApplyAuthorEditOutcome, ApplyAuthorEditRejectionReason,
    AuthorEditError, AuthorEditSettlement, IssueProjectCommandChallenge,
    ResolveApplyAuthorEditOutcome, close_project_command_key, get_apply_author_edit_outcome,
    issue_project_command_challenge,
};
use tokio::task::JoinHandle;

use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::{stores, two_chapter_writer};
use crate::shared_tests::command_sequence_undo::session_chapter_head;
use crate::shared_tests::create_volume_authority::{NamedEdit, named_edit_command};
use crate::statement_cache::Client;
use crate::*;

const CLOSED: ApplyAuthorEditOutcome = ApplyAuthorEditOutcome::Rejected {
    reason: ApplyAuthorEditRejectionReason::ChallengeExpiredUnconsumed,
};

struct Tab {
    store: PostgresProjectReader,
    admin: Client,
    scope: ProjectScope,
    chapter_id: String,
    editor_session_id: String,
}

impl Tab {
    async fn open(base: u16) -> Self {
        let (store, admin) = stores().await;
        let (scope, chapter_id, _chapter_b, _revision_b, editor_session_id) =
            two_chapter_writer(&store, base).await;
        Self {
            store,
            admin,
            scope,
            chapter_id,
            editor_session_id,
        }
    }

    /// A save whose key has no row, and the issue that the Server makes for it.
    async fn save(&self, suffix: &str, key: &str) -> Save {
        let head = session_chapter_head(&self.admin, &self.editor_session_id).await;
        let edit = NamedEdit {
            editor_session_id: &self.editor_session_id,
            chapter_id: &self.chapter_id,
            expected_revision_id: &head,
            suffix,
            local_intent_sequence: 1,
            text: "x",
            proposal_target: None,
        };
        let mut command = named_edit_command(&self.store, &self.scope, edit).await;
        command.challenge_binding.idempotency_key =
            format!("018f0000-0000-7001-8000-00000000{key}");
        command.nonce_digest = format!("sha256:own-nonce-{key}");
        Save {
            issue: IssueProjectCommandChallenge {
                binding: command.challenge_binding.clone(),
                nonce: format!("own-nonce-{key}"),
                nonce_digest: command.nonce_digest.clone(),
                earlier_revision_nonces: Vec::new(),
            },
            command,
        }
    }

    /// The uses that the rate window counted, whether the Challenge is in time also on a clock that
    /// steps back 30 minutes, and the Admissions.
    async fn rows(&self, save: &Save) -> (i64, bool, i64) {
        let row = self
            .admin
            .query_one(
                "SELECT (SELECT sum(issued_count)::bigint
                           FROM storyos.project_command_challenge_rate_windows
                          WHERE project_id = $1::text::uuid),
                        (SELECT expires_at > clock_timestamp() - interval '30 minutes'
                           FROM storyos.project_command_challenges
                          WHERE project_id = $1::text::uuid AND idempotency_key = $2::text::uuid),
                        (SELECT count(*) FROM storyos.author_command_admissions
                          WHERE project_id = $1::text::uuid AND idempotency_key = $2::text::uuid)",
                &[
                    &self.scope.project_id.as_ref(),
                    &save.issue.binding.idempotency_key,
                ],
            )
            .await
            .unwrap();
        (row.get(/*idx*/ 0), row.get(/*idx*/ 1), row.get(/*idx*/ 2))
    }

    /// Issues the Challenge of `save`, and locks its row until the COMMIT of `admin`.
    async fn hold_challenge(&self, save: &Save) {
        issue_project_command_challenge(&self.store, &save.issue)
            .await
            .unwrap();
        self.admin
            .batch_execute(&format!(
                "BEGIN; SELECT 1 FROM storyos.project_command_challenges
                  WHERE idempotency_key = '{}' FOR UPDATE",
                save.issue.binding.idempotency_key
            ))
            .await
            .unwrap();
    }

    /// Waits until `count` sessions wait for the open transaction of `admin`, directly or behind
    /// another one of them, and gives their process IDs.
    async fn wait_for_blocked(&self, count: usize) -> Vec<i32> {
        tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                let blocked = self
                    .admin
                    .query(
                        "WITH RECURSIVE blocked (pid) AS (
                           SELECT pg_backend_pid()
                           UNION
                           SELECT waiting.pid FROM blocked
                             JOIN (SELECT DISTINCT pid FROM pg_catalog.pg_locks
                                    WHERE NOT granted) AS waiting
                               ON blocked.pid = ANY (pg_blocking_pids(waiting.pid)))
                         SELECT pid FROM blocked WHERE pid <> pg_backend_pid()",
                        &[],
                    )
                    .await
                    .unwrap();
                if blocked.len() == count {
                    return blocked.iter().map(|row| row.get(/*idx*/ 0)).collect();
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("each statement must wait for its lock")
    }
}

#[derive(Clone)]
struct Save {
    command: ApplyAuthorEditCommand,
    issue: IssueProjectCommandChallenge,
}

impl Save {
    /// A save with no header: the issue, then the Author Edit.
    fn send(
        &self,
        store: &PostgresProjectReader,
    ) -> JoinHandle<Result<AuthorEditSettlement, AuthorEditError>> {
        let (store, save) = (store.clone(), self.clone());
        tokio::spawn(async move {
            issue_project_command_challenge(&store, &save.issue)
                .await
                .unwrap();
            store.apply_author_edit(&save.command).await
        })
    }

    /// A close as the Server does it: the two steps, and then the outcome for the answer.
    fn close(
        &self,
        store: &PostgresProjectReader,
    ) -> JoinHandle<Result<Option<ApplyAuthorEditOutcome>, ProjectCommandChallengeError>> {
        let (store, save) = (store.clone(), self.clone());
        tokio::spawn(async move {
            close_project_command_key(&store, &save.issue).await?;
            Ok(save.resolve(&store).await)
        })
    }

    async fn outcome(&self, store: &PostgresProjectReader) -> ApplyAuthorEditOutcome {
        self.resolve(store).await.unwrap()
    }

    /// The outcome, or `None` when the store gives none: the 503 of the Server.
    async fn resolve(&self, store: &PostgresProjectReader) -> Option<ApplyAuthorEditOutcome> {
        let query = ResolveApplyAuthorEditOutcome {
            project_scope: self.command.project_scope.clone(),
            client_binding: self.command.client_binding.clone(),
            limit_profile_revision: self.issue.binding.limit_profile_revision.clone(),
            idempotency_key: self.issue.binding.idempotency_key.clone(),
            nonce_digest: None,
        };
        get_apply_author_edit_outcome(store, &query).await.ok()
    }

    /// The final outcome of a save that met a close. The answer of the close is this outcome, or it
    /// proves nothing, because the close and the save can complete one Admission at the same time.
    async fn final_outcome(
        &self,
        tab: &Tab,
        answer: Option<ApplyAuthorEditOutcome>,
    ) -> ApplyAuthorEditOutcome {
        let outcome = self.outcome(&tab.store).await;
        match answer {
            None | Some(ApplyAuthorEditOutcome::StillUnknown { .. }) => {}
            Some(answer) => assert_eq!(answer, outcome),
        }
        outcome
    }
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_close_ends_each_unused_key_and_a_later_save_with_it_is_refused() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let tab = Tab::open(/*base*/ 0x2bb0).await;
    let lost = tab.save("2bc0", "2bc1").await;
    let mut issued = lost.clone();
    issued.issue.binding.idempotency_key = "018f0000-0000-7001-8000-000000002bc2".to_owned();
    issued.issue.nonce_digest = "sha256:own-nonce-2bc2".to_owned();
    issue_project_command_challenge(&tab.store, &issued.issue)
        .await
        .unwrap();
    let before = tab.rows(&issued).await;

    // Another text and another session name the key, but they do not close it.
    let mut other_text = issued.clone();
    other_text.issue.binding.canonical_command_digest.push('0');
    let mut other_session = issued.clone();
    other_session.issue.binding.client_session_binding_digest = "sha256:session-b".to_owned();
    for other in [other_text, other_session] {
        assert!(matches!(
            other.close(&tab.store).await.unwrap(),
            Err(ProjectCommandChallengeError::BindingConflict)
        ));
    }
    assert_eq!(tab.rows(&issued).await, before);

    // Only the close of a new key counts, and a second close does not.
    for (save, counted) in [(&issued, 0), (&issued, 0), (&lost, 1), (&lost, 1)] {
        let answer = save.close(&tab.store).await.unwrap().unwrap();
        assert_eq!(answer, Some(CLOSED));
        assert_eq!(tab.rows(save).await, (before.0 + counted, false, 0));
    }
    let late = lost.send(&tab.store).await.unwrap();
    assert!(matches!(late, Err(AuthorEditError::InvalidChallenge)));
    assert_eq!(tab.rows(&lost).await, (before.0 + 1, false, 0));
}

/// The lock on the Editor Session holds the save after its use of the Challenge and before its
/// Admission. The issue of another tab and the close arrive in that time.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_close_waits_for_the_save_that_uses_the_key_and_another_tab_does_not_wait() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let tab = Tab::open(/*base*/ 0x2bd0).await;
    let save = tab.save("2be0", "2be1").await;
    let other_tab = tab.save("2be2", "2be3").await;
    tab.admin
        .batch_execute(&format!(
            "BEGIN; SELECT 1 FROM storyos.editor_sessions
              WHERE editor_session_id = '{}' FOR UPDATE",
            tab.editor_session_id
        ))
        .await
        .unwrap();

    let saved = save.send(&tab.store);
    tab.wait_for_blocked(/*count*/ 1).await;
    issue_project_command_challenge(&tab.store, &other_tab.issue)
        .await
        .unwrap();
    let closed = save.close(&tab.store);
    tab.wait_for_blocked(/*count*/ 2).await;
    tab.admin.batch_execute("COMMIT").await.unwrap();

    let saved = saved.await.unwrap();
    assert!(matches!(
        saved,
        Ok(_) | Err(AuthorEditError::Unavailable(_))
    ));
    let answer = closed.await.unwrap().unwrap();
    assert!(matches!(
        save.final_outcome(&tab, answer).await,
        ApplyAuthorEditOutcome::Committed(_)
    ));
    assert_eq!(tab.rows(&save).await.2, 1);
}

/// The lock on the Challenge row holds the save, and then the close after its issue. So the save
/// applies between the two steps of the close, and the start order is the opposite of the next test.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_save_that_applies_between_the_two_steps_of_a_close_stays_applied() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let tab = Tab::open(/*base*/ 0x4c40).await;
    let save = tab.save("4c50", "4c51").await;
    tab.hold_challenge(&save).await;

    let saved = save.send(&tab.store);
    tab.wait_for_blocked(/*count*/ 1).await;
    let closed = save.close(&tab.store);
    tab.wait_for_blocked(/*count*/ 2).await;
    tab.admin.batch_execute("COMMIT").await.unwrap();

    let saved = saved.await.unwrap();
    assert!(matches!(
        saved,
        Ok(_) | Err(AuthorEditError::Unavailable(_))
    ));
    let answer = closed.await.unwrap().unwrap();
    assert!(matches!(
        save.final_outcome(&tab, answer).await,
        ApplyAuthorEditOutcome::Committed(_)
    ));
    assert_eq!(tab.rows(&save).await.2, 1);
}

/// The end of its connection stops the close after its issue, as a stop of the Server does.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_close_that_stops_between_its_two_steps_leaves_a_key_that_the_next_close_ends() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let tab = Tab::open(/*base*/ 0x4c70).await;
    let save = tab.save("4c80", "4c81").await;
    tab.hold_challenge(&save).await;
    let before = tab.rows(&save).await;

    let stopped = save.close(&tab.store);
    let blocked = tab.wait_for_blocked(/*count*/ 1).await;
    tab.admin
        .execute("SELECT pg_terminate_backend($1)", &[&blocked[0]])
        .await
        .unwrap();
    assert!(matches!(
        stopped.await.unwrap(),
        Err(ProjectCommandChallengeError::Unavailable(_))
    ));
    tab.admin.batch_execute("COMMIT").await.unwrap();
    assert_eq!(tab.rows(&save).await, before);
    assert!(matches!(
        save.outcome(&tab.store).await,
        ApplyAuthorEditOutcome::StillUnknown { .. }
    ));

    let answer = save.close(&tab.store).await.unwrap().unwrap();
    assert_eq!(answer, Some(CLOSED));
    assert_eq!(tab.rows(&save).await, (before.0, false, 0));
}

/// The lock on the Challenge row holds the close, and then the save, which has its snapshot.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_save_that_waits_for_the_close_of_its_key_writes_nothing() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let tab = Tab::open(/*base*/ 0x2bf0).await;
    let save = tab.save("2c00", "2c01").await;
    tab.hold_challenge(&save).await;

    let closed = save.close(&tab.store);
    tab.wait_for_blocked(/*count*/ 1).await;
    let saved = save.send(&tab.store);
    tab.wait_for_blocked(/*count*/ 2).await;
    tab.admin.batch_execute("COMMIT").await.unwrap();

    assert_eq!(closed.await.unwrap().unwrap(), Some(CLOSED));
    // A serialization failure, and not a deadlock (40P01).
    let refused = saved.await.unwrap().unwrap_err();
    assert!(format!("{refused:?}").contains("40001"), "{refused:?}");
    assert!(matches!(
        save.send(&tab.store).await.unwrap(),
        Err(AuthorEditError::InvalidChallenge)
    ));
    assert_eq!(tab.rows(&save).await.2, 0);
    assert_eq!(save.outcome(&tab.store).await, CLOSED);
}

/// The close makes the key, and the save waits for that key. After it, both go on at the same time,
/// so each of the two results is correct, and the outcome after the close is the final one.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_close_and_a_save_that_go_on_together_have_one_final_outcome() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let tab = Tab::open(/*base*/ 0x2c10).await;
    let save = tab.save("2c20", "2c21").await;
    tab.admin
        .batch_execute(&format!(
            "BEGIN; SELECT 1 FROM storyos.project_command_challenge_rate_guards
              WHERE project_id = '{}' FOR UPDATE",
            tab.scope.project_id.as_ref()
        ))
        .await
        .unwrap();

    let closed = save.close(&tab.store);
    tab.wait_for_blocked(/*count*/ 1).await;
    let saved = save.send(&tab.store);
    tab.wait_for_blocked(/*count*/ 2).await;
    tab.admin.batch_execute("COMMIT").await.unwrap();

    let answer = closed.await.unwrap().unwrap();
    let saved = saved.await.unwrap();
    let outcome = save.final_outcome(&tab, answer).await;
    let applied = matches!(outcome, ApplyAuthorEditOutcome::Committed(_));
    assert!(applied || outcome == CLOSED);
    assert!(applied || saved.is_err());
    assert!(!applied || !matches!(saved, Err(AuthorEditError::InvalidChallenge)));
    assert_eq!(tab.rows(&save).await.2, i64::from(applied));
}
