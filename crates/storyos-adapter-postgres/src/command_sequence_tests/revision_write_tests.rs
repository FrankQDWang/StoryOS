//! The waits of the commands that write one Authoritative Revision, on a connection that has each
//! statement prepared, and the error of each group of their statements that go together.

use std::pin::Pin;
use std::sync::{Arc, Mutex};

use storyos_application::{
    ApplyAuthorEditCommand, AuthorEditSettlement, AuthorEditSettlementEffect, EditorSessionId,
    ProjectCommandError, ProjectScope, UndoEditor, UndoLatestAuthorActionInput,
    UndoLatestAuthorActionSettlement,
};
use storyos_core::{AuthorEditPrimitive, TransitionOutcome};
use tokio_postgres::error::SqlState;
use uuid::Uuid;

use crate::PostgresProjectReader;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_secondary_operation::chapter_blocks;
use crate::shared_tests::command_sequence_support::{CommandCall, stores, two_chapter_writer};
use crate::shared_tests::command_sequence_undo::{
    issued_undo, latest_forward, session_chapter_head, undo,
};
use crate::shared_tests::create_volume_authority::{
    NamedEdit, adjusted_edit_command, named_edit_command,
};
use crate::shared_tests::failing_write::{
    FAILED_WRITE, MOVES_THE_COUNTERS, sqlstate, with_column_hidden_after_the_snapshot,
    with_failing_write, with_hidden_column, with_skipped_update, with_trigger,
};
use crate::shared_tests::message_counting_proxy::{SentMessages, message_counting_proxy};
use crate::statement_cache::Client;
use crate::statement_cache::waits::counted_groups;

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

    /// An edit with the ids of `suffix`, which puts `x` before the text of the Revision `head`.
    fn named_edit<'a>(&'a self, head: &'a str, suffix: &'a str, sequence: u64) -> NamedEdit<'a> {
        NamedEdit {
            editor_session_id: &self.editor_session_id,
            chapter_id: &self.chapter_id,
            expected_revision_id: head,
            suffix,
            local_intent_sequence: sequence,
            text: "x",
            proposal_target: None,
        }
    }

    /// The command of [`Self::named_edit`] on the present head.
    async fn edit(&self, suffix: &str, sequence: u64) -> ApplyAuthorEditCommand {
        let head = self.head().await;
        let edit = self.named_edit(&head, suffix, sequence);
        named_edit_command(&self.store, &self.scope, edit).await
    }

    /// The save that removes the `x` of the edit `named`, and names it (ADR 0150).
    async fn take_back(&self, suffix: &str, sequence: u64, named: u64) -> ApplyAuthorEditCommand {
        let head = self.head().await;
        let edit = self.named_edit(&head, suffix, sequence);
        adjusted_edit_command(&self.store, &self.scope, edit, |command| {
            let unit = &mut command.author_edit_units[0];
            let AuthorEditPrimitive::ReplaceBlockSelection { to, text, .. } =
                &mut unit.normalized_primitives[0]
            else {
                panic!("the edit replaces a selection");
            };
            *to = 1;
            text.clear();
            unit.selection_snapshot.to = 1;
            command.compensated_source_sequence = Some(named);
        })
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

    /// The condition of a trigger for the rows of the Project.
    fn of_project(&self) -> String {
        let project_id = self.scope.project_id.as_ref();
        format!("NEW.project_id = '{project_id}'::uuid")
    }

    /// The result of `work` while `fault` fails in the Project.
    async fn failing<T>(&self, fault: Fault, work: impl Future<Output = T>) -> T {
        let (admin, when) = (&self.admin, &self.of_project());
        let stored = |table| format!("storyos.{table}");
        match fault {
            Fault::Insert(table) => {
                with_failing_write(admin, &stored(table), "INSERT", when, work).await
            }
            Fault::Update(table) => {
                with_failing_write(admin, &stored(table), "UPDATE", when, work).await
            }
            Fault::Read(table, column) => {
                with_hidden_column(admin, (&stored(table), column), work).await
            }
            Fault::LateRead(table, column) => {
                with_column_hidden_after_the_snapshot(admin, (&stored(table), column), when, work)
                    .await
            }
        }
    }

    /// Runs `sql` with no trigger and no foreign key.
    async fn as_replica(&self, sql: &str) {
        self.admin
            .batch_execute(&format!(
                "BEGIN; SET LOCAL session_replication_role = replica; {sql}; COMMIT"
            ))
            .await
            .unwrap();
    }

    /// Gives `revision_id` the form of an earlier Revision: one plain text and no Block.
    async fn make_earlier_revision(&self, revision_id: &str) {
        self.as_replica(&format!(
            "UPDATE storyos.authoritative_payloads AS payload
                SET canonical_bytes = convert_to('An earlier text', 'UTF8')
               FROM storyos.authoritative_revisions AS revision
              WHERE revision.payload_id = payload.payload_id
                AND revision.revision_id = '{revision_id}';
             DELETE FROM storyos.manuscript_revision_members WHERE revision_id = '{revision_id}'"
        ))
        .await;
    }

    async fn member_count(&self, revision_id: &str) -> i64 {
        self.admin
            .query_one(
                "SELECT count(*) FROM storyos.manuscript_revision_members
                  WHERE revision_id = $1::text::uuid",
                &[&revision_id],
            )
            .await
            .unwrap()
            .get(/*idx*/ 0)
    }

    /// The round trips and the waits of `work` alone.
    async fn trips(&self, work: impl Future<Output = ()>) -> (usize, usize) {
        *self.messages.lock().unwrap() = SentMessages::default();
        let ((), waits) = counted_groups(work).await;
        let sent = std::mem::take(&mut *self.messages.lock().unwrap());
        assert_eq!(
            sent.parsed,
            Vec::<String>::new(),
            "a statement was new on the connection"
        );
        (sent.round_trips, waits)
    }
}

/// The statements of the command, and its round trips to the database: the waits of the client. A
/// save has the reads, the writes, and the `COMMIT` (ADR 0163). With no groups, it had 34 waits and
/// the Undo had 29.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_save_takes_three_round_trips_on_a_warm_connection() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let writer = Writer::with_two_chapters(/*base*/ 0x1890).await;
    let mut observed = Vec::new();
    // The first pass prepares each statement on the connection.
    for (pass, [first, second, third, fourth]) in [
        [0x18a0, 0x18a1, 0x18a2, 0x18a3],
        [0x18a4, 0x18a5, 0x18a6, 0x18a7],
    ]
    .into_iter()
    .enumerate()
    {
        let sequence = 4 * pass as u64;
        let mut measure = async |work: Pin<Box<dyn Future<Output = ()>>>| match pass {
            0 => work.await,
            _ => observed.push(writer.trips(work).await),
        };
        let save = |command: ApplyAuthorEditCommand| {
            let store = writer.store.clone();
            Box::pin(async move {
                let settled = store.apply_author_edit(&command).await.unwrap();
                assert!(settled.editor_session.is_some());
            })
        };
        let command = writer.edit(&format!("{first:x}"), sequence + 1).await;
        measure(save(command)).await;
        let named = latest_forward(&writer.admin, &writer.scope).await;
        let suffix = format!("{second:x}");
        let command = writer.take_back(&suffix, sequence + 2, named).await;
        measure(save(command)).await;
        let command = writer.edit(&format!("{third:x}"), sequence + 3).await;
        measure(save(command)).await;
        let call = writer.undo_of_latest(fourth).await;
        let store = writer.store.clone();
        measure(Box::pin(async move {
            let settled = undo(&store, &call).await.unwrap();
            assert!(matches!(settled.outcome, TransitionOutcome::Applied(_)));
        }))
        .await;
    }

    assert_eq!(observed, [(34, 3), (35, 3), (34, 3), (33, 7)]);
}

/// A statement that fails: a write of a table, a read of a column, or a read of a column after the
/// writes of the command.
#[derive(Clone, Copy, Debug)]
enum Fault {
    Insert(&'static str),
    Update(&'static str),
    Read(&'static str, &'static str),
    LateRead(&'static str, &'static str),
}

impl Fault {
    fn sqlstate(self) -> Option<SqlState> {
        Some(match self {
            Self::Insert(_) | Self::Update(_) => FAILED_WRITE,
            Self::Read(..) | Self::LateRead(..) => SqlState::UNDEFINED_COLUMN,
        })
    }
}

/// The claim of the key and the reads of a save, in the order of the statements, and then the writes
/// that only a save has in its groups.
const SAVE: [Fault; 9] = [
    Fault::Insert("command_idempotency"),
    Fault::Read("projects", "tree_revision"),
    Fault::Read("chapter_removal_decisions", "chapter_id"),
    Fault::Read("proposal_operations", "candidate_text"),
    Fault::Read("manuscript_revision_members", "block_order"),
    Fault::Read("scope_counters", "project_activity_position"),
    Fault::Insert("author_command_admissions"),
    Fault::Update("command_idempotency"),
    Fault::Insert("scope_counters"),
];

/// The statements that write a Revision after the Receipt, in their order. The mark of the passage index writes
/// a row only with an Embedding Registration, so its case hides a column.
const WRITES: [Fault; 18] = [
    Fault::Insert("domain_receipts"),
    Fault::Insert("author_command_admission_settlements"),
    Fault::Insert("authoritative_payloads"),
    Fault::Insert("authoritative_revisions"),
    Fault::Insert("manuscript_blocks"),
    Fault::Insert("manuscript_revision_members"),
    Fault::Insert("authoritative_revision_envelopes"),
    Fault::Update("authoritative_heads"),
    Fault::Read("passage_index_work", "mark_generation"),
    Fault::Read("memory_captures", "started_at"),
    Fault::Insert("memory_work_schedules"),
    Fault::Insert("authoritative_commits"),
    Fault::Insert("author_action_entries"),
    Fault::Insert("project_activity_events"),
    Fault::Update("editor_session_base_snapshots"),
    Fault::Insert("replay_generations"),
    Fault::Insert("replay_floors"),
    Fault::Insert("project_snapshots"),
];

/// The Editor Session and the Author Undo Frontier.
const SESSION: [Fault; 2] = [
    Fault::LateRead("editor_sessions", "opened_at"),
    Fault::LateRead("author_command_admissions", "chapter_object_id"),
];

/// Each save of a case has the same request: a failed save leaves no row, and the last one applies.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_failed_statement_of_a_save_gives_its_own_sqlstate_and_the_command_settles_later() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let writer = Writer::with_two_chapters(/*base*/ 0x1e90).await;
    let command = writer.edit("1ea0", 1).await;
    for fault in SAVE.into_iter().chain(WRITES).chain(SESSION) {
        let save = writer.store.apply_author_edit(&command);
        let settled = writer.failing(fault, save).await;
        assert_eq!(sqlstate_of_save(settled), fault.sqlstate(), "{fault:?}");
    }

    let settled = writer.store.apply_author_edit(&command).await.unwrap();
    assert!(settled.editor_session.is_some());
}

/// The Undo copies the members of the earlier Revision, so it writes no Block row and reads the
/// members back. It reads no Editor Session.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_failed_statement_of_an_undo_gives_its_own_sqlstate_and_the_command_settles_later() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let writer = Writer::with_two_chapters(/*base*/ 0x1eb0).await;
    let command = writer.edit("1ec0", 1).await;
    writer.store.apply_author_edit(&command).await.unwrap();
    let call = writer.undo_of_latest(0x1ec1).await;
    let members = Fault::LateRead("manuscript_revision_members", "block_order");
    let writes = WRITES
        .into_iter()
        .filter(|fault| !matches!(fault, Fault::Insert("manuscript_blocks")));
    for fault in writes.chain([members]) {
        let undone = writer.failing(fault, undo(&writer.store, &call)).await;
        assert_eq!(sqlstate_of_undo(undone), fault.sqlstate(), "{fault:?}");
    }

    let settled = undo(&writer.store, &call).await.unwrap();
    assert!(matches!(settled.outcome, TransitionOutcome::Applied(_)));
}

/// A head or a Session base that did not move is a binding conflict, also when a later statement
/// fails. Counters with other numbers than those of the save are a fault of the store.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_row_that_did_not_move_comes_before_the_error_of_a_later_statement() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let writer = Writer::with_two_chapters(/*base*/ 0x1ed0).await;
    let command = writer.edit("1ee0", 1).await;
    let when = writer.of_project();
    let save = || writer.store.apply_author_edit(&command);
    let head = with_skipped_update(
        &writer.admin,
        "storyos.authoritative_heads",
        &when,
        writer.failing(Fault::Read("passage_index_work", "mark_generation"), save()),
    )
    .await;
    let base = with_skipped_update(
        &writer.admin,
        "storyos.editor_session_base_snapshots",
        &when,
        writer.failing(Fault::Insert("project_snapshots"), save()),
    )
    .await;

    assert_eq!(
        [head, base].map(|saved| matches!(saved, Err(ProjectCommandError::BindingConflict))),
        [true, true]
    );
    let counters = with_trigger(&writer.admin, MOVES_THE_COUNTERS, save()).await;
    assert_eq!(sqlstate_of_save(counters), None);
    save().await.unwrap();
}

/// The Blocks of the expected Revision are not those of another head. A head that is an earlier
/// Revision with one plain text and no Block gets its Block, also when the save is a conflict.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_save_with_a_stale_head_gives_an_earlier_revision_its_block() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let writer = Writer::with_two_chapters(/*base*/ 0x1fe0).await;
    let stale = writer.edit("1ff0", 1).await;
    let command = writer.edit("1ff1", 2).await;
    writer.store.apply_author_edit(&command).await.unwrap();
    let head = writer.head().await;
    writer.make_earlier_revision(&head).await;

    let settled = writer.store.apply_author_edit(&stale).await.unwrap();

    let conflicted = matches!(
        settled.effect,
        AuthorEditSettlementEffect::Conflicted { .. }
    );
    assert!(conflicted, "{settled:?}");
    assert_eq!(writer.member_count(&head).await, 1);
}

/// The members of an earlier Revision with no Block come after the statements of the first group. A
/// failed statement of the group gives its own error, and the Undo then gives the Revision its
/// Block and copies it.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_undo_to_an_earlier_revision_with_no_block_gives_it_one() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let writer = Writer::with_two_chapters(/*base*/ 0x2000).await;
    let earlier = writer.head().await;
    let command = writer.edit("2010", 1).await;
    writer.store.apply_author_edit(&command).await.unwrap();
    let call = writer.undo_of_latest(0x2011).await;
    writer.make_earlier_revision(&earlier).await;

    let failed = writer
        .failing(
            Fault::Insert("authoritative_revision_envelopes"),
            undo(&writer.store, &call),
        )
        .await;
    assert_eq!(sqlstate_of_undo(failed), Some(FAILED_WRITE));
    let settled = undo(&writer.store, &call).await.unwrap();

    assert!(matches!(settled.outcome, TransitionOutcome::Applied(_)));
    let head = writer.head().await;
    assert_eq!(
        [
            writer.member_count(&earlier).await,
            writer.member_count(&head).await
        ],
        [1, 1]
    );

    // The same Undo on the warm connection: four more round trips than the Undo of another text.
    let command = writer.edit("2012", 2).await;
    writer.store.apply_author_edit(&command).await.unwrap();
    let call = writer.undo_of_latest(0x2013).await;
    writer.make_earlier_revision(&head).await;
    let (_, waits) = writer
        .trips(async {
            let settled = undo(&writer.store, &call).await.unwrap();
            assert!(matches!(settled.outcome, TransitionOutcome::Applied(_)));
        })
        .await;
    assert_eq!(waits, 11);
}

/// The spellings of an identity that are not its stored form. Rust does not read the last two.
fn other_spellings(id: Uuid) -> [String; 3] {
    let digits = id.simple().to_string();
    let (eight, more) = digits.split_at(8);
    [
        id.to_string().to_uppercase(),
        format!("{eight}-{}-{}-{}", &more[..8], &more[8..16], &more[16..]),
        format!("{{{digits}}}"),
    ]
}

/// The payload keeps the Block identity of the request, and the members have its stored form. When
/// the two are different, the Chapter has no Blocks that a read can give: the save fails, and it
/// writes no Revision. A Chapter of one plain text has its identity only in the members, so its save
/// gives the stored form.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_save_uses_the_stored_form_of_a_block_identity_with_another_spelling() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let writer = Writer::with_two_chapters(/*base*/ 0x2020).await;
    let id = Uuid::now_v7();
    // Puts a new empty Block after the first one, or in its place.
    let save = async |suffix: &str, sequence, new: &String, in_place| {
        let head = writer.head().await;
        let blocks = chapter_blocks(&writer.store, &writer.scope, &writer.chapter_id).await;
        let first = &blocks[0].0;
        let mut primitives = vec![AuthorEditPrimitive::SplitBlock {
            manuscript_block_id: first.clone(),
            offset: 0,
            new_manuscript_block_id: new.clone(),
        }];
        if in_place {
            primitives.push(AuthorEditPrimitive::MoveBlock {
                manuscript_block_id: new.clone(),
                to_index: 0,
            });
            primitives.push(AuthorEditPrimitive::JoinBlocks {
                left_manuscript_block_id: new.clone(),
                right_manuscript_block_id: first.clone(),
            });
        }
        let edit = writer.named_edit(&head, suffix, sequence);
        let command = adjusted_edit_command(&writer.store, &writer.scope, edit, |command| {
            command.author_edit_units[0].normalized_primitives = primitives;
        });
        writer.store.apply_author_edit(&command.await).await
    };
    let head = writer.head().await;
    let spellings = other_spellings(id);
    for (suffix, spelling) in ["2030", "2031", "2032"].into_iter().zip(&spellings) {
        let saved = save(suffix, 1, spelling, /*in_place*/ false).await;
        assert_eq!(sqlstate_of_save(saved), Some(SqlState::UNIQUE_VIOLATION));
    }
    assert_eq!(writer.head().await, head);

    let saved = save("2033", 1, &spellings[1], /*in_place*/ true)
        .await
        .unwrap();
    let session = saved.editor_session.unwrap().base_snapshot.blocks;
    let AuthorEditSettlementEffect::AuthoritativeApplied { blocks, .. } = saved.effect else {
        panic!("the save must apply");
    };
    let answered = [session, blocks].map(|blocks| blocks[0].manuscript_block_id.clone());
    assert_eq!(answered, [id.to_string(), id.to_string()]);
}

fn sqlstate_of_save(saved: Result<AuthorEditSettlement, ProjectCommandError>) -> Option<SqlState> {
    match saved {
        Err(ProjectCommandError::Unavailable(source)) => sqlstate(source.as_ref()),
        other => panic!("the save must fail with a database error, got {other:?}"),
    }
}

fn sqlstate_of_undo(
    undone: Result<UndoLatestAuthorActionSettlement, ProjectCommandError>,
) -> Option<SqlState> {
    match undone {
        Err(ProjectCommandError::Unavailable(source)) => sqlstate(source.as_ref()),
        other => panic!("the Undo must fail with a database error, got {other:?}"),
    }
}
