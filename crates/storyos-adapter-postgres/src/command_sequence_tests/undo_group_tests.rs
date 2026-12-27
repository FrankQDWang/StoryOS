//! The groups of statements of the Author Undo of a text and of a Proposal decision: the first error
//! of a group, and a write that changes no row (#2673).

use storyos_application::ProjectCommandError;
use tokio_postgres::error::SqlState;

use Fault::{Read, Skipped};

use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::{settlement_rows, stores};
use crate::shared_tests::command_sequence_undo::{Case, undo_call};
use crate::shared_tests::failing_write::{sqlstate, with_hidden_column, with_trigger};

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
    let receipt = "the Validation Receipt has no row";
    let copy = "the copy of the Proposal Revision has no row";
    let receipt_copy = "the copy of the Validation Receipt has no row";
    let cases: [(Case, u16, &[Fault]); 4] = [
        (
            Case::ApplyAuthorEdit,
            0x13e0,
            // Each column of the read of the lineage is also in a read before it.
            &[Read("authoritative_payloads", "canonical_bytes")],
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
    ];
    for (case, base, faults) in cases {
        let call = undo_call(&store, &admin, case, base).await;
        let project_id = call.envelope.project_scope.project_id.as_ref();
        let when = format!("NEW.project_id = '{project_id}'::uuid");
        let undo = || store.undo_latest_author_action(&call.envelope, &call.input.input);
        for fault in faults {
            let (error, expected) = match *fault {
                Read(table, column) => {
                    let table = format!("storyos.{table}");
                    let failed = with_hidden_column(&admin, (&table, column), undo()).await;
                    let code = sqlstate(&failed.unwrap_err());
                    (
                        format!("{code:?}"),
                        format!("{:?}", Some(SqlState::UNDEFINED_COLUMN)),
                    )
                }
                Skipped(event, table, message) => {
                    let event = format!("BEFORE {event} ON storyos.{table}");
                    let trigger = ["storyos_skip_undo_write", &event, &when, "RETURN NULL;"];
                    let error = match with_trigger(&admin, trigger, undo()).await.unwrap_err() {
                        ProjectCommandError::BindingConflict => CONFLICT.to_owned(),
                        ProjectCommandError::Unavailable(source) => source.to_string(),
                        other => other.to_string(),
                    };
                    (error, message.to_owned())
                }
            };
            let rows = settlement_rows(&admin, &call.envelope.ids.receipt_id).await;
            assert_eq!((error, rows), (expected, [0; 5]), "{case:?}: {fault:?}");
        }
        let settled = undo().await;
        assert!(settled.is_ok(), "{case:?}: {settled:?}");
    }
}
