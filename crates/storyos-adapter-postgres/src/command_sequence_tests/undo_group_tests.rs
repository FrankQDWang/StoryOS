//! The groups of statements of an Author Undo: the first error of a group, and a write that changes no
//! row (#2673).

use storyos_application::{
    ProjectCommandEnvelope, ProjectCommandError, UndoLatestAuthorActionInput,
};
use tokio_postgres::error::SqlState;

use Fault::{Read, Skipped};

use super::undo_wait::undo_of_the_tree_command;
use crate::PostgresProjectReader;

use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_structure::{
    delete_chapter_call, delete_volume_call, restore_manuscript_object_call, restore_volume_call,
    update_chapter_call, update_volume_call,
};
use crate::shared_tests::command_sequence_support::{settlement_rows, stores};
use crate::shared_tests::command_sequence_undo::{Case, undo_call};
use crate::shared_tests::failing_write::{sqlstate, with_hidden_column, with_trigger};
use crate::statement_cache::Client;

/// A statement that fails or changes no row.
#[derive(Clone, Copy, Debug)]
enum Fault {
    /// The one statement of the second reads that has the column fails.
    Read(&'static str, &'static str),
    /// The write of the row in the table changes no row, and gives this fault.
    Skipped(&'static str, &'static str, &'static str),
}

const CONFLICT: &str = "binding conflict";

/// The error of an Undo is that of the first statement that failed, and an Undo with a write that
/// changed no row does not commit. The same request settles later.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_failed_or_skipped_statement_of_an_undo_gives_its_own_error_and_writes_no_row() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let child = "the child Receipt of the Acceptance has no row";
    let receipt = "the Validation Receipt has no row";
    let copy = "the copy of the Proposal Revision has no row";
    let receipt_copy = "the copy of the Validation Receipt has no row";
    let cases: [(Case, u16, &[Fault]); 9] = [
        (
            Case::ApplyAuthorEdit,
            0x13e0,
            // Each column of the read of the lineage is also in a read before it.
            &[Read("authoritative_payloads", "canonical_bytes")],
        ),
        (
            Case::AcceptProposal,
            0x14b0,
            &[
                Read("acceptance_receipts", "selected_operation_ids"),
                Read("proposal_rejection_receipts", "rejection_receipt_id"),
                Skipped("INSERT", "proposal_revisions", CONFLICT),
                Skipped("UPDATE", "proposal_heads", CONFLICT),
                Skipped("UPDATE", "proposal_operations", CONFLICT),
                Skipped("INSERT", "validation_receipts", receipt),
                Skipped("INSERT", "undo_acceptance_receipts", child),
            ],
        ),
        (
            Case::AcceptanceReversal,
            0x14d0,
            &[
                Skipped("INSERT", "proposals", CONFLICT),
                Skipped("INSERT", "proposal_revisions", CONFLICT),
                Skipped(
                    "INSERT",
                    "proposal_heads",
                    "the head of the new Proposal has no row",
                ),
                Skipped("INSERT", "proposal_operations", CONFLICT),
                Skipped("INSERT", "validation_receipts", receipt),
                Skipped(
                    "INSERT",
                    "author_action_entries",
                    "the Author Action has no row",
                ),
                Skipped("INSERT", "undo_acceptance_receipts", child),
            ],
        ),
        (
            Case::AcceptanceUnavailable,
            0x15f0,
            &[Skipped("INSERT", "undo_acceptance_receipts", child)],
        ),
        (
            Case::EditProposalCandidate,
            0x16b0,
            &[
                Read("proposal_revisions", "prior_operation_candidate_text"),
                Read("proposal_withdrawals", "withdrawal_reason"),
                Skipped(
                    "INSERT",
                    "proposal_revisions",
                    "the Proposal Revision has no row",
                ),
                Skipped("UPDATE", "proposal_heads", CONFLICT),
                Skipped("INSERT", "validation_receipts", receipt),
                Skipped("UPDATE", "proposal_operations", CONFLICT),
                Skipped(
                    "INSERT",
                    "author_action_entries",
                    "the Author Action has no row",
                ),
            ],
        ),
        (
            Case::RejectProposalOperations,
            0x17d0,
            &[
                Read("proposal_operation_resolutions", "rejection_receipt_id"),
                Skipped("INSERT", "proposal_revisions", copy),
                Skipped("INSERT", "validation_receipts", receipt_copy),
                Skipped("UPDATE", "proposal_heads", CONFLICT),
                Skipped("UPDATE", "proposal_operations", CONFLICT),
            ],
        ),
        (
            Case::WithdrawProposal,
            0x18b0,
            &[
                Read("proposal_revisions", "closure"),
                Read("proposal_revisions", "parent_revision_id"),
                Skipped("INSERT", "proposal_revisions", copy),
                Skipped("UPDATE", "proposal_heads", CONFLICT),
            ],
        ),
        (
            Case::CreateChapter,
            0x19f0,
            &[
                Read("project_activity_event_payloads", "payload"),
                Skipped(
                    "UPDATE",
                    "projects",
                    "tree revision changed under FOR UPDATE",
                ),
                Skipped(
                    "INSERT",
                    "chapter_removal_decisions",
                    "the removal of the Chapter has no row",
                ),
                Skipped(
                    "INSERT",
                    "project_snapshots",
                    "a canonical Snapshot has no row",
                ),
                Skipped(
                    "UPDATE",
                    "editor_session_base_snapshots",
                    "the base of an Editor Session did not move",
                ),
            ],
        ),
        (
            Case::CreateVolume,
            0x1a00,
            &[Skipped(
                "INSERT",
                "volume_removal_decisions",
                "the removal of the Volume has no row",
            )],
        ),
    ];
    for (case, base, faults) in cases {
        let call = undo_call(&store, &admin, case, base).await;
        let name = format!("{case:?}");
        fails_and_then_settles(
            &store,
            &admin,
            &name,
            (&call.envelope, &call.input.input),
            faults,
        )
        .await;
    }
}

/// The Undo of a rename, of a deletion, and of a restore, as the test above. The title goes before the order, and
/// the read of the live siblings after the read of the commit.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_failed_or_skipped_statement_of_the_undo_of_a_rename_or_a_deletion_gives_its_own_error()
 {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let siblings = Read("manuscript_objects", "tree_order");
    let volume = Skipped(
        "UPDATE",
        "manuscript_objects",
        "Volume row changed under FOR UPDATE",
    );
    let chapter = Skipped(
        "UPDATE",
        "manuscript_objects",
        "Chapter row changed under FOR UPDATE",
    );
    let decision = "the removal decision of the tree row did not change";
    macro_rules! check {
        ($method:ident $call:ident($base:literal) $faults:expr) => {{
            let call = $call(&store, $base).await;
            store.$method(&call.envelope, &call.input).await.unwrap();
            let scope = &call.envelope.project_scope;
            let call = undo_of_the_tree_command(&store, &admin, scope, $base).await;
            let undo = (&call.envelope, &call.input);
            fails_and_then_settles(&store, &admin, stringify!($method), undo, &$faults).await;
        }};
    }
    check!(update_volume update_volume_call(0x14c0) [siblings, volume]);
    check!(update_chapter update_chapter_call(0x14e0) [siblings, chapter]);
    check!(delete_volume delete_volume_call(0x16d0)
        [Skipped("DELETE", "volume_removal_decisions", decision)]);
    check!(delete_chapter delete_chapter_call(0x17f0)
        [Skipped("DELETE", "chapter_removal_decisions", decision)]);
    let chapter = "the removal of the Chapter has no row";
    check!(restore_manuscript_object restore_manuscript_object_call(0x5ef0)
        [Skipped("INSERT", "chapter_removal_decisions", chapter)]);
    let volume = "the removal of the Volume has no row";
    check!(restore_manuscript_object restore_volume_call(0x5fa0)
        [Skipped("INSERT", "volume_removal_decisions", volume)]);
}

/// Each fault gives its error and no row, and then the same request settles.
async fn fails_and_then_settles(
    store: &PostgresProjectReader,
    admin: &Client,
    name: &str,
    (envelope, input): (&ProjectCommandEnvelope, &UndoLatestAuthorActionInput),
    faults: &[Fault],
) {
    let project_id = envelope.project_scope.project_id.as_ref();
    let undo = || store.undo_latest_author_action(envelope, input);
    for fault in faults {
        let (error, expected) = match *fault {
            Read(table, column) => {
                let table = format!("storyos.{table}");
                let failed = with_hidden_column(admin, (&table, column), undo()).await;
                let code = sqlstate(&failed.unwrap_err());
                (
                    format!("{code:?}"),
                    format!("{:?}", Some(SqlState::UNDEFINED_COLUMN)),
                )
            }
            Skipped(event, table, message) => {
                let row = if event == "DELETE" { "OLD" } else { "NEW" };
                let when = format!("{row}.project_id = '{project_id}'::uuid");
                let event = format!("BEFORE {event} ON storyos.{table}");
                let trigger = ["storyos_skip_undo_write", &event, &when, "RETURN NULL;"];
                let error = match with_trigger(admin, trigger, undo()).await.unwrap_err() {
                    ProjectCommandError::BindingConflict => CONFLICT.to_owned(),
                    ProjectCommandError::Unavailable(source) => source.to_string(),
                    other => other.to_string(),
                };
                (error, message.to_owned())
            }
        };
        let rows = settlement_rows(admin, &envelope.ids.receipt_id).await;
        assert_eq!((error, rows), (expected, [0; 5]), "{name}: {fault:?}");
    }
    let settled = undo().await;
    assert!(settled.is_ok(), "{name}: {settled:?}");
}
