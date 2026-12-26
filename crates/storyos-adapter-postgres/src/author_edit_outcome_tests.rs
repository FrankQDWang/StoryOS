//! The idempotency key of an Author Edit: two saves with one key, the close beside a save, and the
//! outcome Query (ADR 0163).

use std::time::Duration;

use storyos_application::{
    ApplyAuthorEditCommand, ApplyAuthorEditOutcome, AuthorCommandAdmissionIds,
    AuthorEditSettlement, ProjectCommandError,
};
use tokio::task::JoinHandle;

use super::*;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::{stores, two_chapter_writer};
use crate::shared_tests::command_sequence_undo::session_chapter_head;
use crate::shared_tests::create_volume_authority::{NamedEdit, named_edit_command};
use crate::statement_cache::Client;

struct Tab {
    store: PostgresProjectReader,
    admin: Client,
    save: Save,
}

impl Tab {
    async fn open(base: u16) -> Self {
        let (store, admin) = stores().await;
        let (scope, chapter_id, _chapter_b, _revision_b, editor_session_id) =
            two_chapter_writer(&store, base).await;
        let edit = NamedEdit {
            editor_session_id: &editor_session_id,
            chapter_id: &chapter_id,
            expected_revision_id: &session_chapter_head(&admin, &editor_session_id).await,
            suffix: &format!("{:04x}", base + 9),
            local_intent_sequence: 1,
            text: "x",
            proposal_target: None,
        };
        let command = named_edit_command(&store, &scope, edit).await;
        Self {
            store,
            admin,
            save: Save(command),
        }
    }

    /// Locks a row that each save of the Project needs after its key, until the `COMMIT` of `admin`.
    async fn hold(&self, statement: &str) {
        let project_id = self.save.0.project_scope.project_id.as_ref();
        self.admin
            .batch_execute(&format!(
                "BEGIN; {}",
                statement.replace("{project}", project_id)
            ))
            .await
            .unwrap();
    }

    async fn release(&self) {
        self.admin.batch_execute("COMMIT").await.unwrap();
    }

    /// Waits until `count` sessions wait for the open transaction of `admin`, directly or behind
    /// another one of them.
    async fn wait_for_blocked(&self, count: i64) {
        tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                let blocked: i64 = self
                    .admin
                    .query_one(
                        "WITH RECURSIVE blocked (pid) AS (
                           SELECT pg_backend_pid()
                           UNION
                           SELECT waiting.pid FROM blocked
                             JOIN (SELECT DISTINCT pid FROM pg_catalog.pg_locks
                                    WHERE NOT granted) AS waiting
                               ON blocked.pid = ANY (pg_blocking_pids(waiting.pid)))
                         SELECT count(*) - 1 FROM blocked",
                        &[],
                    )
                    .await
                    .unwrap()
                    .get(/*idx*/ 0);
                if blocked == count {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("each statement must wait for its lock");
    }

    /// The Receipts and the Author Actions of the saves of the Project, and the state of the key.
    async fn rows(&self) -> (i64, i64, Option<String>) {
        let row = self
            .admin
            .query_one(
                "SELECT (SELECT count(*) FROM storyos.domain_receipts
                          WHERE project_id = $1::text::uuid AND command_kind = 'applyAuthorEdit'),
                        (SELECT count(*) FROM storyos.author_action_entries
                          WHERE project_id = $1::text::uuid AND disposition = 'forward'
                            AND receipt_id IN (SELECT receipt_id FROM storyos.domain_receipts
                                                WHERE command_kind = 'applyAuthorEdit')),
                        (SELECT outcome_kind FROM storyos.command_idempotency
                          WHERE project_id = $1::text::uuid AND idempotency_key = $2::text::uuid)",
                &[
                    &self.save.0.project_scope.project_id.as_ref(),
                    &self.save.0.challenge_binding.idempotency_key,
                ],
            )
            .await
            .unwrap();
        (row.get(/*idx*/ 0), row.get(/*idx*/ 1), row.get(/*idx*/ 2))
    }
}

const LOCK_HEADS: &str = "SELECT 1 FROM storyos.authoritative_heads
                           WHERE project_id = '{project}' FOR UPDATE";
const MOVE_COUNTERS: &str =
    "UPDATE storyos.scope_counters SET author_action_sequence = author_action_sequence + 1
      WHERE project_id = '{project}'";

#[derive(Clone)]
struct Save(ApplyAuthorEditCommand);

impl Save {
    /// The same request again: the Server gives it new identities.
    fn again(&self) -> Self {
        let mut again = self.clone();
        again.0.ids = AuthorCommandAdmissionIds {
            command_id: uuid::Uuid::now_v7().to_string(),
            author_command_admission_id: uuid::Uuid::now_v7().to_string(),
            receipt_id: uuid::Uuid::now_v7().to_string(),
        };
        again
    }

    fn send(
        &self,
        store: &PostgresProjectReader,
    ) -> JoinHandle<Result<AuthorEditSettlement, ProjectCommandError>> {
        let (store, Self(command)) = (store.clone(), self.clone());
        tokio::spawn(async move { store.apply_author_edit(&command).await })
    }

    fn close(
        &self,
        store: &PostgresProjectReader,
    ) -> JoinHandle<Result<ApplyAuthorEditOutcome, ProjectCommandError>> {
        let (store, Self(command)) = (store.clone(), self.clone());
        tokio::spawn(async move {
            let key = &command.challenge_binding;
            store
                .close_author_edit_key(
                    &command.project_scope,
                    &command.client_binding,
                    &key.idempotency_key,
                    key.canonical_command_digest.clone(),
                )
                .await
        })
    }

    async fn outcome(&self, store: &PostgresProjectReader) -> Option<ApplyAuthorEditOutcome> {
        let Self(command) = self;
        let key = &command.challenge_binding.idempotency_key;
        store
            .author_edit_outcome(&command.project_scope, &command.client_binding, key)
            .await
            .unwrap()
    }
}

fn receipt(outcome: Option<ApplyAuthorEditOutcome>) -> String {
    match outcome {
        Some(ApplyAuthorEditOutcome::Committed(committed)) => committed.settlement.ids.receipt_id,
        other => panic!("the save must have a Receipt, got {other:?}"),
    }
}

/// The first save holds its key and waits for the head. The second one waits for the key, and then
/// it gives the Receipt of the first one.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn two_saves_with_one_key_at_the_same_time_have_one_effect() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let tab = Tab::open(/*base*/ 0x2bb0).await;
    tab.hold(LOCK_HEADS).await;
    let first = tab.save.send(&tab.store);
    tab.wait_for_blocked(1).await;
    let second = tab.save.again().send(&tab.store);
    tab.wait_for_blocked(2).await;
    tab.release().await;

    let first = first.await.unwrap().unwrap();
    let second = second.await.unwrap().unwrap();
    assert_eq!(first.ids, tab.save.0.ids);
    assert_eq!((second.ids, second.effect), (first.ids, first.effect));
    assert_eq!(tab.rows().await, (1, 1, Some("settled".to_owned())));
}

/// The close waits for the save that runs, and it answers with the Receipt.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_close_beside_a_save_waits_and_answers_with_the_receipt() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let tab = Tab::open(/*base*/ 0x2bd0).await;
    tab.hold(LOCK_HEADS).await;
    let save = tab.save.send(&tab.store);
    tab.wait_for_blocked(1).await;
    let close = tab.save.close(&tab.store);
    tab.wait_for_blocked(2).await;
    tab.release().await;

    let saved = save.await.unwrap().unwrap();
    let closed = close.await.unwrap().unwrap();
    assert_eq!(receipt(Some(closed)), saved.ids.receipt_id);
    assert_eq!(tab.rows().await, (1, 1, Some("settled".to_owned())));
}

/// A closed key refuses its save, also when the save comes again. The outcome Query writes nothing:
/// it gives no outcome for a key with no row and for a key with a Command Challenge.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_save_after_the_close_of_its_key_is_refused() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let tab = Tab::open(/*base*/ 0x4c40).await;
    assert_eq!(tab.save.outcome(&tab.store).await, None);
    assert_eq!(tab.rows().await, (0, 0, None));
    tab.admin
        .execute(
            "INSERT INTO storyos.command_idempotency
               (owner_user_id, project_id, command_kind, idempotency_key,
                canonical_command_digest)
             VALUES ($1::text::uuid, $2::text::uuid, 'applyAuthorEdit', $3::text::uuid, $4)",
            &[
                &tab.save.0.project_scope.owner_user_id.as_ref(),
                &tab.save.0.project_scope.project_id.as_ref(),
                &tab.save.0.challenge_binding.idempotency_key,
                &tab.save.0.challenge_binding.canonical_command_digest,
            ],
        )
        .await
        .unwrap();
    assert_eq!(tab.save.outcome(&tab.store).await, None);

    for _ in 0..2 {
        let closed = tab.save.close(&tab.store).await.unwrap().unwrap();
        assert_eq!(closed, ApplyAuthorEditOutcome::Closed);
        let refused = tab.save.again().send(&tab.store).await.unwrap();
        assert!(matches!(
            refused,
            Err(ProjectCommandError::InvalidChallenge)
        ));
    }
    assert_eq!(
        tab.save.outcome(&tab.store).await,
        Some(ApplyAuthorEditOutcome::Closed)
    );
    assert_eq!(tab.rows().await, (0, 0, Some("closed".to_owned())));
}

/// A key has one command digest: another command with the key has no effect, and it does not close
/// the key.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_key_with_another_command_digest_is_a_conflict() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let tab = Tab::open(/*base*/ 0x4c70).await;
    let saved = tab.save.send(&tab.store).await.unwrap().unwrap();
    let mut other = tab.save.again();
    other.0.challenge_binding.canonical_command_digest += "0";
    let results = [
        other.send(&tab.store).await.unwrap().map(|_| ()),
        other.close(&tab.store).await.unwrap().map(|_| ()),
    ];
    assert!(
        results
            .iter()
            .all(|result| matches!(result, Err(ProjectCommandError::BindingConflict))),
        "{results:?}"
    );
    let outcome = tab.save.outcome(&tab.store).await;
    assert_eq!(receipt(outcome), saved.ids.receipt_id);
}

/// The author logs in again before the repeat, so the request has another Client Session.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_repeat_after_a_new_login_gives_the_receipt() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let tab = Tab::open(/*base*/ 0x2c30).await;
    let saved = tab.save.send(&tab.store).await.unwrap().unwrap();
    let mut repeat = tab.save.again();
    let binding_ref = "sha256:a-new-login".to_owned();
    repeat.0.client_binding.binding_ref = binding_ref.clone();
    repeat.0.challenge_binding.client_session_binding_digest = binding_ref;

    let repeated = repeat.send(&tab.store).await.unwrap().unwrap();
    assert_eq!(repeated.ids, saved.ids);
    let outcome = repeat.outcome(&tab.store).await;
    assert_eq!(receipt(outcome), saved.ids.receipt_id);
}

/// Another command took numbers of the Project after the snapshot of the save. The save runs one
/// more time, and the page sees no failure.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_save_beside_another_command_of_the_project_applies() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let tab = Tab::open(/*base*/ 0x2bf0).await;
    tab.hold(MOVE_COUNTERS).await;
    let save = tab.save.send(&tab.store);
    tab.wait_for_blocked(1).await;
    tab.release().await;

    save.await.unwrap().unwrap();
    assert_eq!(tab.rows().await, (1, 1, Some("settled".to_owned())));
}

/// ADR 0114: the close gives its connection back before the outcome Query takes one. A path that
/// held two connections stops at the time limit.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_save_and_its_close_run_with_a_pool_of_one_connection() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let tab = Tab::open(/*base*/ 0x2c10).await;
    let one = tab
        .store
        .clone()
        .with_max_connections(crate::MaxConnections::new(std::num::NonZeroU16::MIN));
    let run = async {
        let saved = tab.save.send(&one).await.unwrap().unwrap();
        let replayed = tab.save.again().send(&one).await.unwrap().unwrap();
        let closed = tab.save.close(&one).await.unwrap().unwrap();
        let receipt_id = receipt(Some(closed));
        assert_eq!(
            [saved, replayed].map(|saved| saved.ids.receipt_id),
            [receipt_id.clone(), receipt_id]
        );
    };
    tokio::time::timeout(Duration::from_secs(10), run)
        .await
        .expect("each step uses one connection");
}
