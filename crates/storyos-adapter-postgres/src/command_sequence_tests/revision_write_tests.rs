//! The waits of the commands that write one Authoritative Revision, on a connection that has each
//! statement prepared, and the error of each group of their statements that go together.

use std::sync::{Arc, Mutex};

use storyos_application::{
    ApplyAuthorEditCommand, AuthorEditError, AuthorEditSettlement, AuthorEditSettlementEffect,
    EditorSessionId, IssueProjectCommandChallenge, ProjectCommandError, ProjectScope, UndoEditor,
    UndoLatestAuthorActionInput, UndoLatestAuthorActionSettlement, issue_project_command_challenge,
};
use storyos_core::{AuthorEditPrimitive, AuthorEditRefusal, TransitionOutcome};
use tokio_postgres::error::SqlState;
use uuid::Uuid;

use crate::PostgresProjectReader;
use crate::author_edit::{
    AuthorEdit, AuthorEditFailure, AuthorEditFault, author_edit_envelope, author_edit_settlement,
};
use crate::command_sequence::settle_admitted_command;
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
    FAILED_WRITE, sqlstate, with_column_hidden_after_the_snapshot, with_failing_write,
    with_hidden_column, with_skipped_update,
};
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

    /// The settle step of `apply_author_edit`.
    async fn settle(
        &self,
        command: &ApplyAuthorEditCommand,
    ) -> Result<AuthorEditSettlement, AuthorEditError> {
        let edit = AuthorEdit::new(command, AuthorEditFault::None);
        Box::pin(settle_admitted_command(
            &self.store,
            &author_edit_envelope(command),
            &edit,
        ))
        .await
        .map_err(|AuthorEditFailure(error)| error)
        .and_then(author_edit_settlement)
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

    assert_eq!([saved, undone], [(40, 13), (34, 15)]);
}

/// A save with no Command Challenge request has the 13 waits of the save and the waits of the issue.
/// The Command Challenge request of its own had one more, the Storage Activation proof read.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_save_that_issues_its_own_challenge_waits_19_times_on_a_warm_connection() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let writer = Writer::with_two_chapters(/*base*/ 0x2c30).await;
    let mut trips = Vec::new();
    // The first save prepares each statement on the connection.
    for (suffix, key, sequence) in [("2c40", "2c41", 1), ("2c42", "2c43", 2)] {
        let mut command = writer.edit(suffix, sequence).await;
        command.challenge_binding.idempotency_key =
            format!("018f0000-0000-7001-8000-00000000{key}");
        command.nonce_digest = format!("sha256:own-nonce-{key}");
        let issue = IssueProjectCommandChallenge {
            binding: command.challenge_binding.clone(),
            nonce: format!("own-nonce-{key}"),
            nonce_digest: command.nonce_digest.clone(),
            earlier_revision_nonces: Vec::new(),
        };
        let work = async {
            issue_project_command_challenge(&writer.store, &issue)
                .await
                .unwrap();
            writer.store.apply_author_edit(&command).await.unwrap();
        };
        if sequence == 1 {
            work.await;
        } else {
            trips.push(writer.trips(work).await);
        }
    }

    assert_eq!(trips, [(53, 19)]);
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

/// The reads of a settlement before its writes, in the order of the statements: the Project and the
/// state of the Admission; the head, the open candidates, and the Blocks.
const READS: [Fault; 5] = [
    Fault::Read("projects", "tree_revision"),
    Fault::Read("author_command_admissions", "challenge_expires_at"),
    Fault::Read("chapter_removal_decisions", "chapter_id"),
    Fault::Read("proposal_operations", "candidate_text"),
    Fault::Read("manuscript_revision_members", "block_order"),
];

/// The statements of the two groups of a save, in their order. The mark of the passage index writes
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

/// Each command of a case is the same one: a failed settlement of an admitted save and a failed
/// Undo leave it as it was, and the last case settles it. The save is the settle step of
/// `apply_author_edit`, with the reads of its response.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_failed_statement_of_a_save_gives_its_own_sqlstate_and_the_command_settles_later() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let writer = Writer::with_two_chapters(/*base*/ 0x1e90).await;
    let command = writer.admitted_edit("1ea0", 1).await;
    for fault in READS.into_iter().chain(WRITES).chain(SESSION) {
        let settled = writer.failing(fault, writer.settle(&command)).await;
        assert_eq!(sqlstate_of_save(settled), fault.sqlstate(), "{fault:?}");
    }

    let settled = writer.settle(&command).await.unwrap();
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
/// fails.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_row_that_did_not_move_comes_before_the_error_of_a_later_statement() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let writer = Writer::with_two_chapters(/*base*/ 0x1ed0).await;
    let command = writer.admitted_edit("1ee0", 1).await;
    let when = writer.of_project();
    let head = with_skipped_update(
        &writer.admin,
        "storyos.authoritative_heads",
        &when,
        writer.failing(
            Fault::Read("memory_captures", "started_at"),
            writer.settle(&command),
        ),
    )
    .await;
    let base = with_skipped_update(
        &writer.admin,
        "storyos.editor_session_base_snapshots",
        &when,
        writer.failing(Fault::Insert("project_snapshots"), writer.settle(&command)),
    )
    .await;

    assert_eq!(
        [head, base].map(|saved| matches!(saved, Err(AuthorEditError::BindingConflict))),
        [true, true]
    );
}

/// A removed Chapter and a head with no Revision do not use the reads that go with the read of the
/// head, so a failure of these reads does not change the refusal.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_failed_read_does_not_change_the_refusal_of_a_save_that_does_not_use_it() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let writer = Writer::with_two_chapters(/*base*/ 0x1ef0).await;
    let project = writer.scope.project_id.as_ref();
    let head = writer.head().await;
    let commands = [
        writer.admitted_edit("1f00", 1).await,
        writer.admitted_edit("1f01", 2).await,
    ];
    let set_head = async |revision_id: &str| {
        writer
            .as_replica(&format!(
                "UPDATE storyos.authoritative_heads SET current_revision_id = '{revision_id}'
                  WHERE project_id = '{project}' AND manuscript_object_id = '{}'",
                writer.chapter_id
            ))
            .await;
    };
    let [.., candidates, members] = READS;

    set_head(&Uuid::now_v7().to_string()).await;
    let mut closed = Vec::new();
    for read in [candidates, members] {
        let settled = writer.failing(read, writer.settle(&commands[0])).await;
        closed.push(matches!(settled, Err(AuthorEditError::BindingConflict)));
    }
    set_head(&head).await;
    writer
        .as_replica(&format!(
            "INSERT INTO storyos.chapter_removal_decisions
               (owner_user_id, project_id, chapter_removal_decision_id, receipt_id, chapter_id,
                volume_id, tree_revision)
             SELECT owner_user_id, project_id, gen_random_uuid(), gen_random_uuid(),
                    manuscript_object_id, parent_volume_id, 1
               FROM storyos.manuscript_objects
              WHERE project_id = '{project}' AND manuscript_object_id = '{}'",
            writer.chapter_id
        ))
        .await;
    let mut removed = Vec::new();
    for (read, command) in [candidates, members].into_iter().zip(&commands) {
        let settled = writer.failing(read, writer.settle(command)).await;
        removed.push(matches!(
            settled.unwrap().effect,
            AuthorEditSettlementEffect::Refused {
                reason: AuthorEditRefusal::TargetMismatch
            }
        ));
    }
    writer
        .as_replica(&format!(
            "DELETE FROM storyos.chapter_removal_decisions WHERE project_id = '{project}'"
        ))
        .await;

    assert_eq!([closed, removed], [[true, true], [true, true]]);
}

/// The Blocks of the expected Revision are not those of another head. A head that is an earlier
/// Revision with one plain text and no Block gets its Block, also when the save is a conflict.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_save_with_a_stale_head_gives_an_earlier_revision_its_block() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let writer = Writer::with_two_chapters(/*base*/ 0x1fe0).await;
    let stale = writer.admitted_edit("1ff0", 1).await;
    let command = writer.edit("1ff1", 2).await;
    writer.store.apply_author_edit(&command).await.unwrap();
    let head = writer.head().await;
    writer.make_earlier_revision(&head).await;

    let settled = writer.settle(&stale).await.unwrap();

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

fn sqlstate_of_save(saved: Result<AuthorEditSettlement, AuthorEditError>) -> Option<SqlState> {
    match saved {
        Err(AuthorEditError::Unavailable(source)) => sqlstate(source.as_ref()),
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
