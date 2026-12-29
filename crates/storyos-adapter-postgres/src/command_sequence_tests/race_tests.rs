//! Two requests of one Project at the same time, and a command that loses its race.

use std::future::Future;

use storyos_application::{
    AcceptProposalInput, ApplyAuthorEditCommand, AuthorEditSettlementEffect, CancelAgentRunInput,
    ChapterId, CreateChapterInput, DeleteChapterInput, EditorSessionId, NewChapterIdentity,
    NewIdentityInUse, ProjectCommandError, ProjectScope, RefusableCommandError, UpdateChapterInput,
    UpdateProjectInput,
};
use storyos_contracts::CommandKind;
use storyos_core::{
    CreateChapterPlacement, TransitionOutcome, UndoLatestAuthorActionConflict,
    UndoLatestAuthorActionUnavailable, UpdateMemoryEntryConflict,
};

use super::rejection_undo::agent_writes_text;
use crate::PostgresProjectReader;
use crate::create_agent_run_tests::{named_store, wait_for_row_lock_of};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_acceptance::{
    ACCEPT_PROPOSAL, accept_proposal, acceptable_proposal,
};
use crate::shared_tests::command_sequence_agent_run::{CANCEL_AGENT_RUN, seed_run};
use crate::shared_tests::command_sequence_memory_entry::{
    clear_intent_pass_due, delete_character_call, update_memory_entry_call,
};
use crate::shared_tests::command_sequence_project_session::UPDATE_PROJECT;
use crate::shared_tests::command_sequence_proposal_decision::reject_proposal_operations_call;
use crate::shared_tests::command_sequence_proposal_undo_chain::{
    edit, on, undo_call as latest_undo_call,
};
use crate::shared_tests::command_sequence_secondary_operation::{
    SECONDARY_TEXT, edit_block, one_operation_proposal, operation_candidates, proposal_head,
    two_operation_proposal,
};
use crate::shared_tests::command_sequence_structure::{
    CREATE_CHAPTER, DELETE_CHAPTER, UPDATE_CHAPTER, create_chapter_call, update_chapter_call,
};
use crate::shared_tests::command_sequence_support::{
    CommandCall, applied, issued, seed_project, settlement_rows, stores, two_chapter_writer,
};
use crate::shared_tests::command_sequence_undo::{
    Case, latest_forward, session_chapter_head, undo_call,
};
use crate::shared_tests::create_volume_authority::{NamedEdit, named_edit_command};
use crate::shared_tests::failing_write::{with_sequence, with_trigger};
use crate::shared_tests::set_current_chapter_authority::open_session_request;
use crate::shared_tests::update_structure::tree;
use crate::statement_cache::Client;

fn named(name: &str) -> PostgresProjectReader {
    named_store(&std::env::var("STORYOS_TEST_DATABASE_URL").unwrap(), name)
}

const COUNTERS: &str = "storyos.scope_counters";

/// A connection that holds the counters of the Project until its `ROLLBACK`, and its process ID.
async fn counters_gate(scope: &ProjectScope) -> (Client, i32) {
    let (_, gate) = stores().await;
    let project_id = scope.project_id.as_ref();
    gate.batch_execute(&format!(
        "BEGIN; SELECT 1 FROM {COUNTERS} WHERE project_id = '{project_id}' FOR UPDATE"
    ))
    .await
    .unwrap();
    let pid = gate.query_one("SELECT pg_backend_pid()", &[]).await;
    (gate, pid.unwrap().get(/*idx*/ 0))
}

/// Runs `first` until the command of `names[0]` waits at its read of the counters, which locks them
/// after the Project, and `second` until the command of `names[1]` waits for the Project.
async fn in_turn<A, B>(
    admin: &Client,
    scope: &ProjectScope,
    names: [&str; 2],
    first: impl Future<Output = A>,
    second: impl Future<Output = B>,
) -> (A, B) {
    let (gate, pid) = counters_gate(scope).await;
    let second = async {
        let first_pid = wait_for_row_lock_of(admin, names[0], pid, COUNTERS).await;
        let open_gate = async {
            wait_for_row_lock_of(admin, names[1], first_pid, "storyos.projects").await;
            gate.batch_execute("ROLLBACK").await.unwrap();
        };
        tokio::join!(second, open_gate).0
    };
    tokio::join!(first, second)
}

/// Runs `body` and gives the count of the inserts of a row of the Project into `table`, also of
/// those that a rollback took back.
async fn counting(
    admin: &Client,
    table: &str,
    scope: &ProjectScope,
    body: impl Future<Output = ()>,
) -> i64 {
    let trigger = [
        "storyos_count_inserts",
        &format!("BEFORE INSERT ON {table}"),
        &format!("NEW.project_id = '{}'::uuid", scope.project_id.as_ref()),
        "PERFORM nextval('public.storyos_inserts'); RETURN NEW;",
    ];
    let counted = Box::pin(with_trigger(admin, trigger, body));
    with_sequence(admin, "storyos_inserts", counted).await.1
}

/// The rename of a Chapter of `two_chapter_writer`.
async fn rename_call(
    store: &PostgresProjectReader,
    scope: &ProjectScope,
    key: u16,
    chapter: &str,
) -> CommandCall<UpdateChapterInput> {
    let input = UpdateChapterInput {
        volume_id: None,
        chapter_id: ChapterId::new(chapter),
        title: "Renamed".to_owned(),
        order: 1,
        expected_tree_revision: 4,
    };
    issued(store, scope, key, &UPDATE_CHAPTER, input).await
}

async fn current_chapter(admin: &Client, scope: &ProjectScope) -> String {
    let current = "SELECT current_chapter_id::text FROM storyos.projects
                    WHERE project_id = $1::text::uuid";
    let row = admin
        .query_one(current, &[&scope.project_id.as_ref()])
        .await;
    row.unwrap().get(/*idx*/ 0)
}

/// The save `key` of the text `x` in the Chapter of `session`.
async fn save_call(
    store: &PostgresProjectReader,
    scope: &ProjectScope,
    key: u16,
    (session, chapter, head): (&str, &str, &str),
    local_intent_sequence: u64,
) -> ApplyAuthorEditCommand {
    let edit = NamedEdit {
        editor_session_id: session,
        chapter_id: chapter,
        expected_revision_id: head,
        suffix: &format!("{key:04x}"),
        local_intent_sequence,
        text: "x",
        proposal_target: None,
    };
    named_edit_command(store, scope, edit).await
}

/// A rename and a save of one Project run at the same time, in each order. Each one applies: the one
/// that waited runs again on the committed state, and the other one runs one time.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_command_and_a_save_of_one_project_at_the_same_time_both_apply() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let names = ["storyos_one_rename", "storyos_one_save"];
    let [rename_store, save_store] = names.map(named);
    for (base, save_is_first) in [(0x16e0, false), (0x17e0, true)] {
        let (scope, chapter, _, _, session) = two_chapter_writer(&store, base).await;
        let head = session_chapter_head(&admin, &session).await;
        let save = save_call(&store, &scope, base + 9, (&session, &chapter, &head), 1).await;
        let rename = rename_call(&store, &scope, base + 10, &chapter).await;
        // A boxed future keeps the stack of the test small.
        let rename = Box::pin(async {
            let renamed = rename_store.update_chapter(&rename.envelope, &rename.input);
            matches!(
                renamed.await.unwrap().outcome,
                TransitionOutcome::Applied(_)
            )
        });
        let save = Box::pin(async {
            let saved = save_store.apply_author_edit(&save).await.unwrap().effect;
            matches!(
                saved,
                AuthorEditSettlementEffect::AuthoritativeApplied { .. }
            )
        });
        // Each run claims its key.
        let runs = counting(&admin, "storyos.command_idempotency", &scope, async {
            let applied = if save_is_first {
                in_turn(&admin, &scope, [names[1], names[0]], save, rename).await
            } else {
                in_turn(&admin, &scope, names, rename, save).await
            };
            assert_eq!(applied, (true, true));
        })
        .await;
        assert_eq!(runs, 3);
    }
}

/// A create, a move, and a delete that waited for a save run again and apply to the present tree.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_tree_command_that_waited_for_a_save_applies() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let names = ["storyos_one_save", "storyos_one_tree_command"];
    let [save_store, tree_store] = names.map(named);
    let mut titles = Vec::new();
    for (base, kind) in [
        (0x1330, CommandKind::CreateChapter),
        (0x1350, CommandKind::UpdateChapter),
        (0x1370, CommandKind::DeleteChapter),
    ] {
        let (scope, chapter, _, _, session) = two_chapter_writer(&store, base).await;
        let head = session_chapter_head(&admin, &session).await;
        let save = save_call(&store, &scope, base + 9, (&session, &chapter, &head), 1).await;
        let volume = &tree(&store, &scope).await.volumes[0];
        let key = base + 10;
        // A boxed future keeps the stack of the test small.
        let command = Box::pin(async {
            match kind {
                CommandKind::CreateChapter => {
                    let input = CreateChapterInput {
                        identity: None,
                        volume_id: volume.volume_id.as_ref().to_owned(),
                        title: "New".to_owned(),
                        placement: CreateChapterPlacement::After {
                            chapter_id: chapter.clone(),
                        },
                        expected_tree_revision: 4,
                    };
                    let call = issued(&store, &scope, key, &CREATE_CHAPTER, input).await;
                    let created = tree_store.create_chapter(&call.envelope, &call.input);
                    applied(&created.await.unwrap());
                }
                CommandKind::UpdateChapter => {
                    let input = UpdateChapterInput {
                        volume_id: None,
                        chapter_id: ChapterId::new(&chapter),
                        title: "Moved".to_owned(),
                        order: 2,
                        expected_tree_revision: 4,
                    };
                    let call = issued(&store, &scope, key, &UPDATE_CHAPTER, input).await;
                    let moved = tree_store.update_chapter(&call.envelope, &call.input);
                    applied(&moved.await.unwrap());
                }
                _ => {
                    let input = DeleteChapterInput {
                        chapter_id: ChapterId::new(&chapter),
                        expected_tree_revision: 4,
                    };
                    let call = issued(&store, &scope, key, &DELETE_CHAPTER, input).await;
                    let deleted = tree_store.delete_chapter(&call.envelope, &call.input);
                    applied(&deleted.await.unwrap());
                }
            }
        });
        let save = Box::pin(save_store.apply_author_edit(&save));
        // Each run claims its key.
        let runs = counting(&admin, "storyos.command_idempotency", &scope, async {
            let (saved, ()) = in_turn(&admin, &scope, names, save, command).await;
            assert!(saved.is_ok(), "{saved:?}");
        })
        .await;
        let chapters = tree(&store, &scope).await.volumes.remove(0).chapters;
        let shown: Vec<_> = chapters
            .iter()
            .map(|chapter| chapter.title.as_str())
            .collect();
        titles.push((runs, shown.join(", ")));
    }
    let expected = ["Chapter A, New, Chapter B", "Chapter B, Moved", "Chapter B"];
    assert_eq!(titles, expected.map(|titles| (3, titles.to_owned())));
}

/// Two creates give the same ID at the same moment. The second one runs again and finds the ID.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_create_that_waited_for_a_create_with_its_id_is_refused() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let names = ["storyos_one_create", "storyos_other_create"];
    let [one, other] = names.map(named);
    let mut call = create_chapter_call(&store, /*base*/ 0x2670).await;
    call.input.identity = Some(NewChapterIdentity {
        chapter_id: "018f0000-0000-7001-8000-0000000c2670".to_owned(),
        first_block_id: "018f0000-0000-7001-8000-0000000b2670".to_owned(),
    });
    let scope = &call.envelope.project_scope;
    let input = call.input.clone();
    let second = issued(&store, scope, /*key*/ 0x267a, &CREATE_CHAPTER, input).await;

    let (created, refused) = in_turn(
        &admin,
        scope,
        names,
        one.create_chapter(&call.envelope, &call.input),
        other.create_chapter(&second.envelope, &second.input),
    )
    .await;

    applied(&created.unwrap());
    assert!(
        matches!(
            refused,
            Err(RefusableCommandError::RefusedBeforeAdmission(
                NewIdentityInUse
            ))
        ),
        "{refused:?}"
    );
}

/// A save that expects an earlier Revision reads the Blocks of the Head after its first group. When
/// its read of the counters fails, it runs again and gives its conflict.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_save_with_a_stale_revision_that_waited_for_a_command_gives_its_conflict() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let names = ["storyos_one_rejection", "storyos_one_save"];
    let [reject_store, save_store] = names.map(named);
    // A Rejection does not change the row of the Project, so the save fails at the counters.
    let reject = reject_proposal_operations_call(&store, &admin, /*base*/ 0x2100).await;
    let scope = &reject.envelope.project_scope;
    let session = reject.input.editor_session_id.as_ref();
    let chapter = current_chapter(&admin, scope).await;
    let head = session_chapter_head(&admin, session).await;
    let place = (session, chapter.as_str(), head.as_str());
    let stale = save_call(&store, scope, /*key*/ 0x210a, place, 1).await;
    let newer = save_call(&store, scope, /*key*/ 0x210b, place, 2).await;
    store.apply_author_edit(&newer).await.unwrap();

    let (rejected, saved) = in_turn(
        &admin,
        scope,
        names,
        reject_store.reject_proposal_operations(&reject.envelope, &reject.input),
        save_store.apply_author_edit(&stale),
    )
    .await;

    assert!(matches!(
        rejected.unwrap().outcome,
        TransitionOutcome::Applied(_)
    ));
    let saved = saved.unwrap().effect;
    let conflicted = matches!(saved, AuthorEditSettlementEffect::Conflicted { .. });
    assert!(conflicted, "{saved:?}");
}

/// A Rejection that waited for a rename applies, with the number after the one of the rename.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_rejection_that_waited_for_a_command_applies_with_the_next_number() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let names = ["storyos_one_rename", "storyos_one_rejection"];
    let [rename_store, reject_store] = names.map(named);
    let reject = reject_proposal_operations_call(&store, &admin, /*base*/ 0x2200).await;
    let scope = &reject.envelope.project_scope;
    let chapter = current_chapter(&admin, scope).await;
    let rename = rename_call(&store, scope, /*key*/ 0x220a, &chapter).await;

    let (renamed, rejected) = in_turn(
        &admin,
        scope,
        names,
        rename_store.update_chapter(&rename.envelope, &rename.input),
        reject_store.reject_proposal_operations(&reject.envelope, &reject.input),
    )
    .await;

    assert!(matches!(
        renamed.unwrap().outcome,
        TransitionOutcome::Applied(_)
    ));
    let TransitionOutcome::Applied(rejected) = rejected.unwrap().outcome else {
        panic!("the Rejection must apply");
    };
    let sequence = "SELECT author_action_sequence::text FROM storyos.author_action_entries
                     WHERE receipt_id = $1::text::uuid";
    let sequence = admin
        .query_one(sequence, &[&rename.envelope.ids.receipt_id])
        .await;
    let renamed: u64 = sequence.unwrap().get::<_, String>(0).parse().unwrap();
    assert_eq!(rejected.author_action_sequence, renamed + 1);
}

/// An Acceptance that waited for the save of another Chapter runs again and applies.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_acceptance_that_waited_for_a_save_applies() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let names = ["storyos_one_save", "storyos_one_acceptance"];
    let [save_store, accept_store] = names.map(named);
    let (scope, input, head) = acceptable_proposal(&store, &admin, /*base*/ 0x44e0).await;
    let session = input.editor_session_id.as_ref().to_owned();
    let chapter = current_chapter(&admin, &scope).await;
    let place = (session.as_str(), chapter.as_str(), head.as_str());
    let save = save_call(&store, &scope, /*key*/ 0x44e9, place, 1).await;
    let accept = issued(&store, &scope, 0x44ea, &ACCEPT_PROPOSAL, input).await;

    let save = Box::pin(save_store.apply_author_edit(&save));
    let accept = Box::pin(accept_proposal(&accept_store, &accept));
    let (saved, accepted) = in_turn(&admin, &scope, names, save, accept).await;

    let saved = saved.unwrap().effect;
    let applied = matches!(
        saved,
        AuthorEditSettlementEffect::AuthoritativeApplied { .. }
    );
    assert!(applied, "{saved:?}");
    let accepted = accepted.unwrap().outcome;
    assert!(
        matches!(accepted, TransitionOutcome::Applied(_)),
        "{accepted:?}"
    );
}

/// An Undo that waited for a save runs again, and then reads the action of the save. The author named
/// another action, so the Undo is a conflict and takes back no text.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_undo_that_waited_for_a_save_reads_the_action_of_the_save() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let names = ["storyos_one_save", "storyos_one_undo"];
    let [save_store, undo_store] = names.map(named);
    let undo = undo_call(&store, &admin, Case::ApplyAuthorEdit, /*base*/ 0x1ab0).await;
    let scope = &undo.envelope.project_scope;
    let editor = undo.input.input.editor.as_ref().unwrap();
    let session = editor.editor_session_id.as_ref();
    let chapter = current_chapter(&admin, scope).await;
    let head = session_chapter_head(&admin, session).await;
    let place = (session, chapter.as_str(), head.as_str());
    let save = save_call(&store, scope, /*key*/ 0x1abb, place, 2).await;
    let named_action = undo.input.input.expected_author_undo_frontier_sequence;

    let save = Box::pin(save_store.apply_author_edit(&save));
    let undone = undo_store.undo_latest_author_action(&undo.envelope, &undo.input.input);
    let (saved, undone) = in_turn(&admin, scope, names, save, Box::pin(undone)).await;

    assert!(saved.is_ok(), "{saved:?}");
    let undone = undone.unwrap();
    assert!(
        matches!(
            undone.outcome,
            TransitionOutcome::Conflicted(UndoLatestAuthorActionConflict::FrontierMismatch)
        ),
        "{undone:?}"
    );
    assert_eq!(latest_forward(&admin, scope).await, named_action + 1);
}

/// A Run writes a Revision after the snapshot of an Undo of a candidate edit. A Run moves no counter, so
/// the write of the head stops the first run of the Undo. The second one keeps the text of the Agent.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_undo_of_a_candidate_edit_keeps_a_text_that_the_agent_wrote_after_its_snapshot() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let name = "storyos_one_undo";
    let proposal = two_operation_proposal(&store, &admin, /*base*/ 0x1df0).await;
    let letter = on(
        /*operation*/ 0, /*suffix*/ 0x1df9, /*local_intent_sequence*/ 3,
    );
    edit(&store, &admin, &proposal, letter).await;
    let (scope, session) = (&proposal.scope, &proposal.editor_session_id);
    let head = &proposal.chapter_revision_id;
    let call = latest_undo_call(&store, &admin, scope, session, head, /*suffix*/ 0x1dfa).await;

    let (gate, pid) = counters_gate(scope).await;
    let undo_store = named(name);
    let mut settled = None;
    let runs = counting(&admin, "storyos.command_idempotency", scope, async {
        let agent = async {
            wait_for_row_lock_of(&admin, name, pid, COUNTERS).await;
            agent_writes_text(&admin, &proposal).await;
            gate.batch_execute("ROLLBACK").await.unwrap();
        };
        let undone = Box::pin(undo_store.undo_latest_author_action(&call.envelope, &call.input));
        settled = Some(tokio::join!(undone, agent).0.unwrap());
    })
    .await;

    let outcome = settled.unwrap().outcome;
    assert!(
        matches!(
            outcome,
            TransitionOutcome::Refused(UndoLatestAuthorActionUnavailable::Barrier)
        ),
        "{outcome:?}"
    );
    assert_eq!(
        (runs, operation_candidates(&admin, &proposal).await),
        (2, vec!["Agent text".to_owned(), SECONDARY_TEXT.to_owned()])
    );
}

/// An Acceptance that waited for a save of its own Chapter runs again. Its expected Revision is then
/// not the Head, so it is a conflict and writes no row.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_acceptance_that_waited_for_a_save_of_its_chapter_is_a_conflict() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let names = ["storyos_one_save", "storyos_one_acceptance"];
    let [save_store, accept_store] = names.map(named);
    let proposal = one_operation_proposal(&store, &admin, /*base*/ 0x44f0).await;
    let (proposal_revision_id, validation_receipt_id) =
        proposal_head(&admin, &proposal.proposal_id).await;
    let input = AcceptProposalInput {
        editor_session_id: EditorSessionId::new(proposal.editor_session_id.clone()),
        proposal_id: proposal.proposal_id.clone(),
        proposal_revision_id,
        validation_receipt_id,
        selected_operation_ids: vec![proposal.operations[0].0.clone()],
        expected_authoritative_revision_id: proposal.chapter_revision_id.clone(),
    };
    let scope = &proposal.scope;
    let accept = issued(&store, scope, 0x44fa, &ACCEPT_PROPOSAL, input).await;

    let save = edit_block(
        &save_store,
        &proposal,
        /*block*/ 1,
        0x44f9,
        3,
        Vec::new(),
    );
    let accepted = Box::pin(accept_proposal(&accept_store, &accept));
    let (saved, accepted) = in_turn(&admin, scope, names, Box::pin(save), accepted).await;

    let applied = matches!(
        saved.effect,
        AuthorEditSettlementEffect::AuthoritativeApplied { .. }
    );
    assert!(applied, "{saved:?}");
    let error = accepted.unwrap_err();
    assert!(
        matches!(error, ProjectCommandError::BindingConflict),
        "{error:?}"
    );
    let rows = admin
        .query_one(
            "SELECT (SELECT count(*) FROM storyos.acceptance_receipts
                      WHERE project_id = $1::text::uuid)
                  + (SELECT count(*) FROM storyos.command_idempotency
                      WHERE project_id = $1::text::uuid AND command_kind = 'acceptProposal')",
            &[&scope.project_id.as_ref()],
        )
        .await;
    assert_eq!(rows.unwrap().get::<_, i64>(/*idx*/ 0), 0);
}

/// Holds the row of the Project with `lock` until two sessions of `name` wait. Gives the count of
/// these sessions that wrote a key before they waited.
async fn while_two_wait(admin: &Client, scope: &ProjectScope, lock: &str, name: &str) -> i64 {
    let (_, gate) = stores().await;
    let project_id = scope.project_id.as_ref();
    gate.batch_execute(&format!(
        "BEGIN; SELECT 1 FROM storyos.projects WHERE project_id = '{project_id}' FOR {lock}"
    ))
    .await
    .unwrap();
    let both_wait = async {
        loop {
            let row = admin
                .query_one(
                    "SELECT count(DISTINCT activity.pid), count(DISTINCT key.pid)
                       FROM pg_stat_activity AS activity
                       LEFT JOIN pg_locks AS key
                         ON key.pid = activity.pid AND key.mode = 'RowExclusiveLock'
                        AND key.relation = 'storyos.command_idempotency'::regclass
                      WHERE activity.application_name LIKE '%' || $1::text
                        AND activity.wait_event_type = 'Lock'",
                    &[&name],
                )
                .await
                .unwrap();
            if row.get::<_, i64>(/*idx*/ 0) == 2 {
                return row.get(/*idx*/ 1);
            }
            tokio::task::yield_now().await;
        }
    };
    let keys = tokio::time::timeout(std::time::Duration::from_secs(/*secs*/ 10), both_wait).await;
    gate.batch_execute("ROLLBACK").await.unwrap();
    keys.expect("two sessions must wait")
}

/// The insert of a key takes a key share of the Project row, so two commands that both have a key
/// cannot both lock that row. A command that waits for the row has no key, and then both apply.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_command_locks_its_project_before_it_claims_its_key() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let rename = update_chapter_call(&store, /*base*/ 0x18e0).await;
    let scope = &rename.envelope.project_scope;
    let input = UpdateProjectInput {
        title: "Renamed Novel".to_owned(),
        expected_revision: 1,
        listing: None,
        paragraph_first_line: None,
    };
    let title = issued(&store, scope, 0x18eb, &UPDATE_PROJECT, input).await;
    let name = "storyos_two_commands";
    let waiting = named(name);
    let (keys, renamed, titled) = tokio::join!(
        biased;
        while_two_wait(&admin, scope, "KEY SHARE", name),
        waiting.update_chapter(&rename.envelope, &rename.input),
        waiting.update_project(&title.envelope, &title.input),
    );
    assert_eq!((keys, renamed.is_ok(), titled.is_ok()), (0, true, true));
}

/// The key of the first request waits for the Project row, so the second request with that key
/// waits for the first one, and then it gives the same Editor Session.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn two_requests_with_one_key_open_one_editor_session() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, ..) = two_chapter_writer(&store, /*base*/ 0x19e0).await;
    let [request, mut repeat] = {
        let first = open_session_request(&store, &scope, "19ea").await;
        [first, open_session_request(&store, &scope, "19eb").await].map(|mut request| {
            // The largest generation keeps its value in the store.
            request.client_binding.session_generation = u64::MAX;
            request.command_binding.client_session_generation = u64::MAX;
            request
        })
    };
    repeat.command_binding = request.command_binding.clone();
    let name = "storyos_two_sessions";
    let waiting = named(name);
    let (keys, opened, repeated) = tokio::join!(
        biased;
        while_two_wait(&admin, &scope, "UPDATE", name),
        waiting.create_editor_session(&request),
        waiting.create_editor_session(&repeat),
    );
    assert_eq!((keys, opened.unwrap()), (2, repeated.unwrap()));
}

/// The Worker holds the Run and inserts a Proposal, whose foreign key takes a key share of the
/// Project, while a cancellation holds the Project and waits for the Run. The database stops the
/// cancellation after its `deadlock_timeout` of 1 second. The Worker goes on, and the cancellation
/// runs again and applies one time.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_cancellation_in_a_deadlock_with_the_worker_applies_one_time() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (_, worker) = stores().await;
    let scope = seed_project(&store, "22f0").await;
    let run_id = uuid::Uuid::now_v7().to_string();
    seed_run(&admin, &scope, &run_id, "waiting").await;
    let input = CancelAgentRunInput {
        run_id: run_id.clone(),
    };
    let call = issued(&store, &scope, 0x22f9, &CANCEL_AGENT_RUN, input).await;
    let name = "storyos_one_cancellation";
    let cancelling = named(name);
    // The long limit of the Worker makes the cancellation the victim.
    let lock_run = format!(
        "SET deadlock_timeout = '1min'; BEGIN;
         SELECT 1 FROM storyos.agent_runs WHERE run_id = '{run_id}' FOR UPDATE"
    );
    worker.batch_execute(&lock_run).await.unwrap();
    let pid = worker.query_one("SELECT pg_backend_pid()", &[]).await;
    let pid = pid.unwrap().get(/*idx*/ 0);
    let insert = format!(
        "SELECT 1 FROM storyos.projects WHERE project_id = '{}' FOR KEY SHARE; COMMIT",
        scope.project_id.as_ref()
    );
    let (cancelled, inserted) = tokio::join!(
        cancelling.cancel_agent_run(&call.envelope, &call.input),
        async {
            wait_for_row_lock_of(&admin, name, pid, "storyos.agent_runs").await;
            worker.batch_execute(&insert).await
        },
    );

    let applied = matches!(cancelled.unwrap().outcome, TransitionOutcome::Applied(_));
    let [receipts, ..] = settlement_rows(&admin, &call.envelope.ids.receipt_id).await;
    let run = "SELECT status, fence_token FROM storyos.agent_runs WHERE run_id = $1::text::uuid";
    let run = admin.query_one(run, &[&run_id]).await.unwrap();
    let run: (String, i64) = (run.get(/*idx*/ 0), run.get(/*idx*/ 1));
    assert_eq!(
        (applied, inserted.is_ok(), receipts, run),
        (true, true, 1, ("cancelled".to_owned(), 1))
    );
}

/// PostgreSQL refuses the `COMMIT` of a rename one time. The rename runs again and applies one time.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_rename_whose_commit_fails_one_time_applies_one_time() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let rename = update_chapter_call(&store, /*base*/ 0x1aa0).await;
    let receipt_id = &rename.envelope.ids.receipt_id;
    let trigger = [
        "storyos_fail_one_commit",
        "AFTER INSERT ON storyos.domain_receipts DEFERRABLE INITIALLY DEFERRED",
        &format!("NEW.receipt_id = '{receipt_id}'::uuid"),
        "IF nextval('public.storyos_commits') = 1 THEN
           RAISE EXCEPTION 'injected' USING ERRCODE = 'serialization_failure';
         END IF;
         RETURN NULL;",
    ];
    let renamed = store.update_chapter(&rename.envelope, &rename.input);
    let renamed = with_trigger(&admin, trigger, renamed);
    let (renamed, runs) = with_sequence(&admin, "storyos_commits", renamed).await;
    let applied = matches!(renamed.unwrap().outcome, TransitionOutcome::Applied(_));
    let [receipts, ..] = settlement_rows(&admin, receipt_id).await;
    assert_eq!((applied, runs, receipts), (true, 2, 1));
}

/// PostgreSQL refuses one write in the group of a delete one time: the Activity record, and the row of
/// the key. The mark of the intent pass sends its last statements after these writes, and it does not
/// hide their error. So the delete runs again, and it applies and marks the pass one time.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_delete_of_a_character_whose_group_fails_one_time_applies_one_time() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    for (base, event) in [
        (
            0x23d0,
            "BEFORE INSERT ON storyos.project_activity_event_payloads",
        ),
        (0x23e0, "BEFORE UPDATE ON storyos.command_idempotency"),
    ] {
        let delete = delete_character_call(&store, &admin, base).await;
        let scope = &delete.envelope.project_scope;
        let trigger = [
            "storyos_fail_one_write",
            event,
            &format!("NEW.project_id = '{}'::uuid", scope.project_id.as_ref()),
            "IF nextval('public.storyos_writes') = 1 THEN
               RAISE EXCEPTION 'injected' USING ERRCODE = 'serialization_failure';
             END IF;
             RETURN NEW;",
        ];
        let deleted = store.delete_memory_entry(&delete.envelope, &delete.input);
        let deleted = with_trigger(&admin, trigger, deleted);
        let (deleted, runs) = with_sequence(&admin, "storyos_writes", deleted).await;
        let applied = matches!(deleted.unwrap().outcome, TransitionOutcome::Applied(_));
        let [receipts, ..] = settlement_rows(&admin, &delete.envelope.ids.receipt_id).await;
        let marked = clear_intent_pass_due(&admin, scope).await;
        assert_eq!(
            (applied, runs, receipts, marked),
            (true, 2, 1, 1),
            "{event}"
        );
    }
}

/// An edit waits for the Memory head of the assistant, and the new version of the assistant waits for
/// the Project of the edit. The database stops the edit after its `deadlock_timeout` of 1 second.
/// Then the edit runs again, and it gives its conflict.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_edit_that_waited_for_the_assistant_gives_entry_changed() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (_, assistant) = stores().await;
    let edit = update_memory_entry_call(&store, /*base*/ 0x23f0).await;
    let name = "storyos_one_memory_edit";
    let editing = named(name);
    let project = edit.envelope.project_scope.project_id.as_ref();
    // The long limit of the assistant makes the edit the victim.
    let lock_head = format!(
        "SET deadlock_timeout = '1min'; BEGIN;
         UPDATE storyos.project_memory_heads SET memory_revision = 2 WHERE project_id = '{project}'"
    );
    let write = format!(
        "INSERT INTO storyos.memory_entry_versions
           (owner_user_id, project_id, memory_entry_id, entry_number, version, memory_revision,
            state, entry_type, origin, title, description, text, cause, source_references)
         SELECT owner_user_id, project_id, memory_entry_id, entry_number, 2, 2, state, entry_type,
                origin, title, description, text, cause, source_references
           FROM storyos.memory_entry_versions WHERE project_id = '{project}';
         COMMIT"
    );
    assistant.batch_execute(&lock_head).await.unwrap();
    let pid = assistant.query_one("SELECT pg_backend_pid()", &[]).await;
    let pid = pid.unwrap().get(/*idx*/ 0);
    let (edited, ()) = tokio::join!(
        editing.update_memory_entry(&edit.envelope, &edit.input),
        async {
            wait_for_row_lock_of(&admin, name, pid, "storyos.project_memory_heads").await;
            assistant.batch_execute(&write).await.unwrap();
        },
    );
    let outcome = edited.unwrap().outcome;
    let changed = TransitionOutcome::Conflicted(UpdateMemoryEntryConflict::EntryChanged);
    assert_eq!(outcome, changed);
}
