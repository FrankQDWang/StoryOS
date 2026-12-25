//! The waits of the commands that write one Authoritative Revision, on a connection that has each
//! statement prepared, and the error of each group of their statements that go together.

use std::sync::{Arc, Mutex};

use storyos_application::{
    ApplyAuthorEditCommand, AuthorEditError, AuthorEditSettlement, EditorSessionId,
    ProjectCommandError, ProjectScope, UndoEditor, UndoLatestAuthorActionInput,
};
use storyos_core::TransitionOutcome;
use tokio_postgres::error::SqlState;

use crate::PostgresProjectReader;
use crate::author_edit::AuthorEditFault;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::{CommandCall, stores, two_chapter_writer};
use crate::shared_tests::command_sequence_undo::{
    issued_undo, latest_forward, session_chapter_head, undo,
};
use crate::shared_tests::create_volume_authority::{NamedEdit, named_edit_command};
use crate::shared_tests::failing_write::{FAILED_WRITE, sqlstate, with_failing_write};
use crate::shared_tests::message_counting_proxy::{SentMessages, message_counting_proxy};
use crate::statement_cache::Client;
use crate::statement_cache::waits::counted;

/// A writer whose store sends its messages through a counting proxy.
struct Writer {
    store: PostgresProjectReader,
    messages: Arc<Mutex<SentMessages>>,
    admin: Client,
    scope: ProjectScope,
    chapter_id: String,
    editor_session_id: String,
}

impl Writer {
    async fn with_two_chapters(base: u16) -> Self {
        let (setup, admin) = stores().await;
        let (scope, chapter_id, _chapter_b, _revision_b, editor_session_id) =
            two_chapter_writer(&setup, base).await;
        let (proxy_url, messages) = message_counting_proxy(
            &std::env::var("STORYOS_TEST_DATABASE_URL")
                .expect("run through scripts/verify-project-scope.sh"),
        );
        Self {
            store: PostgresProjectReader::new(proxy_url),
            messages,
            admin,
            scope,
            chapter_id,
            editor_session_id,
        }
    }

    async fn head(&self) -> String {
        session_chapter_head(&self.admin, &self.editor_session_id).await
    }

    /// The command of an edit with the ids of `suffix`, which puts `x` before the text.
    async fn edit(&self, suffix: &str, sequence: u64) -> ApplyAuthorEditCommand {
        let head = self.head().await;
        let edit = NamedEdit {
            editor_session_id: &self.editor_session_id,
            chapter_id: &self.chapter_id,
            expected_revision_id: &head,
            suffix,
            local_intent_sequence: sequence,
            text: "x",
            proposal_target: None,
        };
        named_edit_command(&self.store, &self.scope, edit).await
    }

    /// The command of [`Self::edit`] after its Admission and before its settlement.
    async fn admitted_edit(&self, suffix: &str, sequence: u64) -> ApplyAuthorEditCommand {
        let command = self.edit(suffix, sequence).await;
        let cut = self
            .store
            .apply_author_edit_with_fault(&command, AuthorEditFault::AfterAdmissionBeforeCore)
            .await;
        assert!(cut.is_err());
        command
    }

    async fn settle(
        &self,
        command: &ApplyAuthorEditCommand,
    ) -> Result<AuthorEditSettlement, AuthorEditError> {
        self.store
            .complete_admitted_author_edit(command, AuthorEditFault::None)
            .await
    }

    async fn undo_of_latest(&self, suffix: u16) -> CommandCall<UndoLatestAuthorActionInput> {
        let input = UndoLatestAuthorActionInput {
            editor: Some(UndoEditor {
                editor_session_id: EditorSessionId::new(&self.editor_session_id),
                expected_authoritative_revision_id: self.head().await,
            }),
            expected_author_undo_frontier_sequence: latest_forward(&self.admin, &self.scope).await,
        };
        issued_undo(&self.store, &self.scope, suffix, input).await
    }

    /// The result of `work` while each `event` on `table` in the Project fails.
    async fn failing<T>(&self, table: &str, event: &str, work: impl Future<Output = T>) -> T {
        let when = format!(
            "NEW.project_id = '{}'::uuid",
            self.scope.project_id.as_ref()
        );
        with_failing_write(&self.admin, &format!("storyos.{table}"), event, &when, work).await
    }

    /// The round trips and the waits of `work` alone.
    async fn trips(&self, work: impl Future<Output = ()>) -> (usize, usize) {
        *self.messages.lock().unwrap() = SentMessages::default();
        let ((), waits) = counted(work).await;
        let sent = std::mem::take(&mut *self.messages.lock().unwrap());
        assert_eq!(
            sent.parsed,
            Vec::<String>::new(),
            "a statement was new on the connection"
        );
        (sent.round_trips, waits)
    }
}

/// The round trips of the proxy and the waits of the client. With no groups, the save had 34 waits
/// and the Undo had 29.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_save_waits_13_times_and_its_author_undo_15_times_on_a_warm_connection() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let writer = Writer::with_two_chapters(/*base*/ 0x1890).await;
    // The first save and the first Undo prepare each statement on the connection.
    let command = writer.edit("18a0", 1).await;
    writer.store.apply_author_edit(&command).await.unwrap();
    let call = writer.undo_of_latest(0x18a1).await;
    undo(&writer.store, &call).await.unwrap();

    let command = writer.edit("18a2", 2).await;
    let saved = writer
        .trips(async {
            let settled = writer.store.apply_author_edit(&command).await.unwrap();
            assert!(settled.editor_session.is_some());
        })
        .await;
    let call = writer.undo_of_latest(0x18a3).await;
    let undone = writer
        .trips(async {
            let settled = undo(&writer.store, &call).await.unwrap();
            assert!(matches!(settled.outcome, TransitionOutcome::Applied(_)));
        })
        .await;

    assert_eq!([saved, undone], [(38, 13), (34, 15)]);
}

/// Each write of the two groups of a save, in the order of the statements.
const WRITES: [(&str, &str); 16] = [
    ("domain_receipts", "INSERT"),
    ("author_command_admission_settlements", "INSERT"),
    ("authoritative_payloads", "INSERT"),
    ("authoritative_revisions", "INSERT"),
    ("manuscript_blocks", "INSERT"),
    ("manuscript_revision_members", "INSERT"),
    ("authoritative_revision_envelopes", "INSERT"),
    ("authoritative_heads", "UPDATE"),
    ("memory_work_schedules", "INSERT"),
    ("authoritative_commits", "INSERT"),
    ("author_action_entries", "INSERT"),
    ("project_activity_events", "INSERT"),
    ("editor_session_base_snapshots", "UPDATE"),
    ("replay_generations", "INSERT"),
    ("replay_floors", "INSERT"),
    ("project_snapshots", "INSERT"),
];

/// A failed settlement of an admitted save and a failed Undo leave their command as it was, so each
/// case uses the same command, and the last one settles it.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_failed_write_of_a_save_or_an_undo_gives_its_own_sqlstate_and_the_same_command_settles_later()
 {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let writer = Writer::with_two_chapters(/*base*/ 0x18b0).await;
    let own = WRITES.map(|(table, _event)| (table, Some(FAILED_WRITE)));

    let command = writer.admitted_edit("18c0", 1).await;
    let mut saves = Vec::new();
    for (table, event) in WRITES {
        let settled = writer.failing(table, event, writer.settle(&command)).await;
        let Err(AuthorEditError::Unavailable(source)) = settled else {
            panic!("the save must fail with a database error, got {settled:?}");
        };
        saves.push((table, sqlstate(source.as_ref())));
    }
    assert_eq!(saves, own);
    writer.settle(&command).await.unwrap();

    let call = writer.undo_of_latest(0x18c1).await;
    let mut undos = Vec::new();
    // The Undo copies the members of the earlier Revision, so it writes no Block row.
    for (table, event) in WRITES
        .into_iter()
        .filter(|(table, _)| *table != "manuscript_blocks")
    {
        let undone = writer
            .failing(table, event, undo(&writer.store, &call))
            .await;
        let Err(ProjectCommandError::Unavailable(source)) = undone else {
            panic!("the Undo must fail with a database error, got {undone:?}");
        };
        undos.push((table, sqlstate(source.as_ref())));
    }
    let own: Vec<_> = own
        .into_iter()
        .filter(|(table, _)| *table != "manuscript_blocks")
        .collect();
    assert_eq!(undos, own);
    let settled = undo(&writer.store, &call).await.unwrap();
    assert!(matches!(settled.outcome, TransitionOutcome::Applied(_)));
}

/// A head or a Session base that did not move is a binding conflict, also when a later statement of
/// the group fails.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_row_that_did_not_move_comes_before_the_error_of_a_later_statement() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let writer = Writer::with_two_chapters(/*base*/ 0x18d0).await;
    let command = writer.admitted_edit("18e0", 1).await;
    let mut results = Vec::new();
    for table in ["authoritative_heads", "editor_session_base_snapshots"] {
        writer
            .admin
            .batch_execute(&format!(
                "CREATE FUNCTION public.storyos_skip_update() RETURNS trigger LANGUAGE plpgsql
                 AS $$ BEGIN RETURN NULL; END $$;
                 CREATE TRIGGER storyos_skip_update BEFORE UPDATE ON storyos.{table}
                 FOR EACH ROW EXECUTE FUNCTION public.storyos_skip_update();"
            ))
            .await
            .unwrap();
        let saved = writer
            .failing("project_snapshots", "INSERT", writer.settle(&command))
            .await;
        writer
            .admin
            .batch_execute("DROP FUNCTION public.storyos_skip_update() CASCADE")
            .await
            .unwrap();
        results.push(matches!(saved, Err(AuthorEditError::BindingConflict)));
    }

    assert_eq!(results, [true, true]);
}

/// A column of each read of a settlement that goes with other statements, in their order: the
/// Project and the state of the Admission; the head, the open candidates, and the Blocks; the last
/// capture, which goes with the first writes.
const READS: [(&str, &str); 6] = [
    ("projects", "tree_revision"),
    ("author_command_admissions", "challenge_expires_at"),
    ("chapter_removal_decisions", "chapter_id"),
    ("proposal_operations", "candidate_text"),
    ("manuscript_revision_members", "block_order"),
    ("memory_captures", "started_at"),
];

/// A read fails while its column has another name.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_failed_read_of_a_settlement_gives_its_own_sqlstate() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let writer = Writer::with_two_chapters(/*base*/ 0x18f0).await;
    let command = writer.admitted_edit("1900", 1).await;
    let mut failures = Vec::new();
    for (table, column) in READS {
        let rename = async |from: &str, to: &str| {
            let sql = format!("ALTER TABLE storyos.{table} RENAME COLUMN {from} TO {to}");
            writer.admin.batch_execute(&sql).await.unwrap();
        };
        rename(column, "storyos_hidden").await;
        let settled = writer.settle(&command).await;
        rename("storyos_hidden", column).await;
        let Err(AuthorEditError::Unavailable(source)) = settled else {
            panic!("the settlement must fail with a database error, got {settled:?}");
        };
        failures.push((table, sqlstate(source.as_ref())));
    }

    let own = READS.map(|(table, _column)| (table, Some(SqlState::UNDEFINED_COLUMN)));
    assert_eq!(failures, own);
    writer.settle(&command).await.unwrap();
}
