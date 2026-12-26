//! The idempotency key of an Author Edit: two saves with one key, the close beside a save, and the
//! outcome Query (ADR 0163).

use std::time::Duration;

use storyos_application::{
    ApplyAuthorEditCommand, ApplyAuthorEditOutcome, AuthorCommandAdmissionIds,
    AuthorEditSettlement, ProjectCommandError,
};
use tokio::task::JoinHandle;
use tokio_postgres::error::SqlState;

use super::*;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::{
    run_without_foreign_keys, stores, two_chapter_writer,
};
use crate::shared_tests::command_sequence_undo::session_chapter_head;
use crate::shared_tests::create_volume_authority::{NamedEdit, named_edit_command};
use crate::shared_tests::failing_write::sqlstate;
use crate::statement_cache::Client;
use crate::statement_cache::waits::counted;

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

    /// Runs `work` between the snapshot of the save and its claim of the key. Gives the result of the
    /// save, and the number of claims.
    async fn save_after<T>(
        &self,
        work: impl AsyncFnOnce() -> T,
    ) -> (Result<AuthorEditSettlement, ProjectCommandError>, T, i64) {
        self.hold(HOLD_FIRST_CLAIM).await;
        self.release().await;
        let save = self.save.send(&self.store);
        self.wait_for_blocked(1).await;
        let worked = work().await;
        self.admin
            .batch_execute("SELECT pg_advisory_unlock(2667)")
            .await
            .unwrap();
        let saved = save.await.unwrap();
        let claims = self
            .admin
            .query_one("SELECT last_value FROM storyos.test_claims", &[])
            .await
            .unwrap()
            .get(/*idx*/ 0);
        self.admin
            .batch_execute(
                "DROP FUNCTION storyos.test_claim() CASCADE; DROP SEQUENCE storyos.test_claims",
            )
            .await
            .unwrap();
        (saved, worked, claims)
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

/// Holds the first claim of a key by the save of the Project, after the snapshot of its transaction.
/// Each later claim goes on. The sequence counts the claims, and a rollback keeps its value.
const HOLD_FIRST_CLAIM: &str = "SELECT pg_advisory_lock(2667);
    CREATE SEQUENCE storyos.test_claims;
    CREATE FUNCTION storyos.test_claim() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
      BEGIN
        IF NEW.project_id = '{project}' AND nextval('storyos.test_claims') = 1 THEN
          PERFORM pg_advisory_xact_lock(2667);
        END IF;
        RETURN NEW;
      END $$;
    CREATE TRIGGER test_claim BEFORE INSERT ON storyos.command_idempotency
      FOR EACH ROW EXECUTE FUNCTION storyos.test_claim()";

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

/// The close commits after the snapshot of the save, and before its claim. The second run of the
/// save sees the closed key.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_save_whose_key_closes_after_its_snapshot_is_refused() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let tab = Tab::open(/*base*/ 0x2c40).await;
    let (saved, closed, claims) = tab
        .save_after(async || tab.save.close(&tab.store).await)
        .await;

    assert_eq!(closed.unwrap().unwrap(), ApplyAuthorEditOutcome::Closed);
    assert!(
        matches!(saved, Err(ProjectCommandError::InvalidChallenge)),
        "{saved:?}"
    );
    assert_eq!(claims, 3);
    assert_eq!(tab.rows().await, (0, 0, Some("closed".to_owned())));
}

/// The same request commits after the snapshot of the save, and before its claim.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_save_whose_key_settles_after_its_snapshot_gives_the_receipt() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let tab = Tab::open(/*base*/ 0xdeb0).await;
    let (saved, other, claims) = tab
        .save_after(async || tab.save.again().send(&tab.store).await)
        .await;

    assert_eq!(saved.unwrap().ids, other.unwrap().unwrap().ids);
    assert_eq!(claims, 3);
    assert_eq!(tab.rows().await, (1, 1, Some("settled".to_owned())));
}

/// A second serialization failure ends the save.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_save_runs_two_times_at_most() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let tab = Tab::open(/*base*/ 0x4c60).await;
    let fault = "CREATE SEQUENCE storyos.test_runs;
        CREATE FUNCTION storyos.test_run() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
          BEGIN
            IF NEW.project_id = '{project}' THEN
              PERFORM nextval('storyos.test_runs');
              RAISE EXCEPTION 'run' USING ERRCODE = 'serialization_failure';
            END IF;
            RETURN NEW;
          END $$;
        CREATE TRIGGER test_run BEFORE INSERT ON storyos.command_idempotency
          FOR EACH ROW EXECUTE FUNCTION storyos.test_run()";
    tab.hold(fault).await;
    tab.release().await;
    let failed = tab.save.send(&tab.store).await.unwrap();
    let runs = tab
        .admin
        .query_one("SELECT last_value FROM storyos.test_runs", &[])
        .await
        .unwrap();
    tab.admin
        .batch_execute("DROP FUNCTION storyos.test_run() CASCADE; DROP SEQUENCE storyos.test_runs")
        .await
        .unwrap();
    assert!(matches!(failed, Err(ProjectCommandError::Unavailable(_))));
    assert_eq!(runs.get::<_, i64>(/*idx*/ 0), 2);
    assert_eq!(tab.rows().await, (0, 0, None));
}

/// The payload of a save from before ADR 0107 has the v1 form, which names a writer generation.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_outcome_reads_a_save_of_the_v1_form() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let tab = Tab::open(/*base*/ 0x4c80).await;
    let saved = tab.save.send(&tab.store).await.unwrap().unwrap();
    let mut payload: serde_json::Value =
        serde_json::from_slice(&tab.save.0.canonical_command_bytes).unwrap();
    payload["command_schema"] = "storyos.command.apply-author-edit.request.v1".into();
    payload["writer_generation"] = "1".into();
    let digest = crate::author_edit::sha256_hex(&serde_json::to_vec(&payload).unwrap());
    let digest = format!("sha256:storyos.command.applyAuthorEdit.jcs.v1:{digest}");
    let of_key = format!(
        "WHERE idempotency_key = '{}'",
        tab.save.0.challenge_binding.idempotency_key
    );
    let stored_form = format!(
        "UPDATE storyos.author_command_admissions
            SET command_payload = '{payload}', canonical_command_digest = '{digest}' {of_key};
         UPDATE storyos.domain_receipts SET command_digest = '{digest}' {of_key};
         UPDATE storyos.command_idempotency SET canonical_command_digest = '{digest}' {of_key}"
    );
    run_without_foreign_keys(&tab.admin, &stored_form).await;
    let Some(ApplyAuthorEditOutcome::Committed(outcome)) = tab.save.outcome(&tab.store).await
    else {
        panic!("the save of the v1 form has a Receipt");
    };
    assert_eq!(outcome.settlement.ids, saved.ids);
    assert_eq!(outcome.canonical_command_digest, digest);
}

/// An Admission with another digest, and a key in a state that no command writes, are damaged
/// evidence, and not a key with no effect.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_outcome_and_the_close_refuse_damaged_rows() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    for (base, damage) in [
        (
            0x3b10,
            "UPDATE storyos.author_command_admissions SET canonical_command_digest = 'other'",
        ),
        (
            0x3b20,
            "UPDATE storyos.command_idempotency SET outcome_kind = 'in_progress'",
        ),
    ] {
        let tab = Tab::open(base).await;
        tab.save.send(&tab.store).await.unwrap().unwrap();
        let command = &tab.save.0;
        let key = &command.challenge_binding.idempotency_key;
        let damage = format!("{damage} WHERE idempotency_key = '{key}'");
        run_without_foreign_keys(&tab.admin, &damage).await;
        let (scope, client) = (&command.project_scope, &command.client_binding);
        let outcome = tab.store.author_edit_outcome(scope, client, key).await;
        let closed = tab.save.close(&tab.store).await.unwrap();
        for refused in [outcome, closed.map(Some)] {
            assert!(
                matches!(refused, Err(ProjectCommandError::Unavailable(_))),
                "{damage}: {refused:?}"
            );
        }
    }
}

/// The round trips on a connection that has each statement prepared. A repeat of a save does not
/// classify it again, also when the Head moved (ADR 0163).
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_round_trips_of_an_outcome_a_close_and_a_repeat() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let tab = Tab::open(/*base*/ 0x3b30).await;
    let mut unused = tab.save.again();
    let mut waits = [0; 5];
    // The first pass prepares each statement on the connection.
    for _ in 0..2 {
        unused.0.challenge_binding.idempotency_key = uuid::Uuid::now_v7().to_string();
        waits[0] = counted(unused.outcome(&tab.store)).await.1;
        let key = &unused.0.challenge_binding;
        let (closed, trips) = counted(tab.store.close_author_edit_key(
            &unused.0.project_scope,
            &unused.0.client_binding,
            &key.idempotency_key,
            key.canonical_command_digest.clone(),
        ))
        .await;
        assert_eq!(closed.unwrap(), ApplyAuthorEditOutcome::Closed);
        waits[1] = trips;
    }
    let saved = tab.save.send(&tab.store).await.unwrap().unwrap();
    let command = &tab.save.0;
    let edit = NamedEdit {
        editor_session_id: command.editor_session_id.as_ref(),
        chapter_id: &command.chapter_id,
        expected_revision_id: &session_chapter_head(&tab.admin, command.editor_session_id.as_ref())
            .await,
        suffix: "3b3f",
        local_intent_sequence: 2,
        text: "y",
        proposal_target: None,
    };
    let next = named_edit_command(&tab.store, &command.project_scope, edit).await;
    tab.store.apply_author_edit(&next).await.unwrap();
    for _ in 0..2 {
        waits[2] = counted(tab.save.outcome(&tab.store)).await.1;
        let key = &command.challenge_binding;
        let (closed, trips) = counted(tab.store.close_author_edit_key(
            &command.project_scope,
            &command.client_binding,
            &key.idempotency_key,
            key.canonical_command_digest.clone(),
        ))
        .await;
        assert_eq!(receipt(Some(closed.unwrap())), saved.ids.receipt_id);
        waits[3] = trips;
        let again = tab.save.again();
        let (repeated, trips) = counted(tab.store.apply_author_edit(&again.0)).await;
        assert_eq!(repeated.unwrap().ids, saved.ids);
        waits[4] = trips;
    }
    assert_eq!(waits, [4, 2, 6, 4, 7]);
}

/// The `COMMIT` of a save fails one time to serialize, and the second run applies. Another fault of
/// the `COMMIT` ends the save with no row.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_save_whose_commit_fails_has_one_effect_or_none() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    for (base, failure, expected, rows) in [
        (
            0x4f00,
            "nextval('storyos.test_commits') = 1 THEN RAISE EXCEPTION 'commit' USING ERRCODE = '40001'",
            (None, 2),
            (1, 1, Some("settled".to_owned())),
        ),
        (
            0x3b00,
            "nextval('storyos.test_commits') > 0 THEN RAISE EXCEPTION 'commit' USING ERRCODE = '53100'",
            (Some(SqlState::DISK_FULL), 1),
            (0, 0, None),
        ),
    ] {
        let tab = Tab::open(base).await;
        let fault = format!(
            "CREATE SEQUENCE storyos.test_commits;
             CREATE FUNCTION storyos.test_commit() RETURNS trigger LANGUAGE plpgsql
               SECURITY DEFINER AS $$
               BEGIN
                 IF NEW.project_id = '{{project}}' AND {failure}; END IF;
                 RETURN NULL;
               END $$;
             CREATE CONSTRAINT TRIGGER test_commit AFTER INSERT ON storyos.domain_receipts
               DEFERRABLE INITIALLY DEFERRED
               FOR EACH ROW EXECUTE FUNCTION storyos.test_commit()"
        );
        tab.hold(&fault).await;
        tab.release().await;
        let saved = tab.save.send(&tab.store).await.unwrap();
        let commits: i64 = tab
            .admin
            .query_one(
                "SELECT CASE WHEN is_called THEN last_value ELSE 0 END FROM storyos.test_commits",
                &[],
            )
            .await
            .unwrap()
            .get(/*idx*/ 0);
        tab.admin
            .batch_execute(
                "DROP FUNCTION storyos.test_commit() CASCADE; DROP SEQUENCE storyos.test_commits",
            )
            .await
            .unwrap();
        let failure = match saved {
            Ok(_) => None,
            Err(ProjectCommandError::Unavailable(source)) => sqlstate(source.as_ref()),
            Err(error) => panic!("the COMMIT must fail, got {error:?}"),
        };
        assert_eq!((failure, commits), expected);
        assert_eq!(tab.rows().await, rows);
    }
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

/// ADR 0114: a path that held two connections stops at the time limit.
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
