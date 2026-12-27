use crate::statement_cache::Client;
use storyos_application::{
    EditorSessionId, UndoEditor, UndoLatestAuthorActionInput, UndoRecords, UpdateProjectInput,
};
use storyos_core::{ReceiptResult, TransitionOutcome};

use crate::shared_tests::create_volume_authority::{NamedEdit, apply_named_edit};
use crate::undo_latest_author_action::UndoLatestAuthorAction;

use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_damaged_evidence::{
    ReplayError, damaged_replay, evidence_replays,
};
use crate::shared_tests::command_sequence_project_session::UPDATE_PROJECT;
use crate::shared_tests::command_sequence_retry::in_progress_retry;
use crate::shared_tests::command_sequence_rollback::failed_then_settled;
use crate::shared_tests::command_sequence_support::{
    CommandCall, issued, replayed_outcome, run_without_foreign_keys, stores, two_chapter_writer,
    with_new_request_ids,
};
use crate::shared_tests::command_sequence_undo::{
    Case, issued_undo, latest_forward, session_chapter_head, undo, undo_call,
};

/// The cases whose Author Undo applies, in the order of their result rows.
const APPLIED: [Case; 9] = [
    Case::CreateVolume,
    Case::CreateChapter,
    Case::WithdrawProposal,
    Case::ApplyAuthorEdit,
    Case::EditProposalCandidate,
    Case::EditSecondaryCandidate,
    Case::AcceptProposal,
    Case::AcceptanceReversal,
    Case::RejectProposalOperations,
];

/// The cases whose Author Undo has a zero-authority outcome.
const ZERO_AUTHORITY: [Case; 4] = [
    Case::StaleFrontier,
    Case::Barrier,
    Case::AcceptanceWrongHead,
    Case::AcceptanceUnavailable,
];

/// All cases, applied first.
fn all_cases() -> impl Iterator<Item = Case> {
    APPLIED.into_iter().chain(ZERO_AUTHORITY)
}

/// Counts the `undo_acceptance_receipts` rows of one Author Undo Receipt.
async fn undo_acceptance_rows(admin: &Client, receipt_id: &str) -> i64 {
    admin
        .query_one(
            "SELECT count(*) FROM storyos.undo_acceptance_receipts
              WHERE author_undo_receipt_id = $1::text::uuid",
            &[&receipt_id],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0)
}

fn plain(call: &CommandCall<UndoLatestAuthorAction>) -> CommandCall<UndoLatestAuthorActionInput> {
    CommandCall {
        envelope: call.envelope.clone(),
        input: call.input.input.clone(),
    }
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn every_undo_outcome_replays_its_first_settlement_and_writes_only_its_records() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    let mut acceptance_children = Vec::new();
    let bases: [u16; APPLIED.len() + ZERO_AUTHORITY.len()] = [
        0x3000, 0x3010, 0x3020, 0x3030, 0x3040, 0x3050, 0x3060, 0x3070, 0x3080, 0x3090, 0x30a0,
        0x30b0, 0x30c0,
    ];
    for (case, base) in all_cases().zip(bases) {
        let call = plain(&undo_call(&store, &admin, case, base).await);
        observed.push(replayed_outcome(&store, &admin, &call, undo).await);
        acceptance_children.push(undo_acceptance_rows(&admin, &call.envelope.ids.receipt_id).await);
    }

    // Receipt, Author Action, Activity, Commit, and Snapshot rows of each outcome. A Structure
    // Compensation writes a canonical Snapshot and no Activity event. The
    // Snapshot count joins the Activity rows, so it is zero.
    let structure = ("authoritative_applied", [1, 1, 0, 1, 0]);
    let proposal = ("authoritative_applied", [1, 1, 0, 0, 0]);
    let revision = ("authoritative_applied", [1, 1, 1, 1, 1]);
    // The Receipt of a Reversal records `authoritative_applied` and a Forward Author Action, as
    // on `main`.
    let reversal = ("authoritative_applied", [1, 1, 0, 0, 0]);
    let conflicted = ("conflicted", [1, 0, 0, 0, 0]);
    let refused = ("refused", [1, 0, 0, 0, 0]);
    assert_eq!(
        observed
            .iter()
            .map(|(result_kind, rows)| (result_kind.as_str(), *rows))
            .collect::<Vec<_>>(),
        vec![
            structure, structure, proposal, revision, proposal, proposal, revision, reversal,
            proposal, conflicted, refused, conflicted, refused,
        ]
    );
    // The `undo_acceptance_receipts` row of each outcome. An Acceptance conflict writes none, as
    // on `main`.
    assert_eq!(
        acceptance_children,
        vec![0, 0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 1]
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn every_failing_undo_step_rolls_back_every_row_and_keeps_the_challenge_unused() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    let bases: [u16; APPLIED.len() + ZERO_AUTHORITY.len()] = [
        0x3200, 0x3210, 0x3220, 0x3230, 0x3240, 0x3250, 0x3260, 0x3270, 0x3280, 0x3290, 0x32a0,
        0x32b0, 0x32c0,
    ];
    for (case, base) in all_cases().zip(bases) {
        let call = undo_call(&store, &admin, case, base).await;
        observed.push(failed_then_settled(&store, &admin, &call).await);
    }
    let rolled_back = |result, after_classify: [&'static str; 2]| {
        let failures = std::iter::once("classify")
            .chain(after_classify)
            .map(|step| (Some(step), [0; 5]))
            .collect::<Vec<_>>();
        (failures, result)
    };
    let applied = rolled_back(
        ReceiptResult::AuthoritativeApplied,
        ["apply", "after authority"],
    );
    // The Undo of an unavailable Acceptance writes its child Receipt after its Receipt. A conflict
    // and a refusal at a Barrier write only the Receipt, so only their classify step can fail. The
    // first settlement after that failure is real, and the next one replays it.
    let refused = rolled_back(ReceiptResult::Refused, ["zero-authority write"; 2]);
    let receipt_alone = |result| {
        (
            vec![
                (Some("classify"), [0; 5]),
                (None, [1, 0, 0, 0, 0]),
                (None, [1, 0, 0, 0, 0]),
            ],
            result,
        )
    };
    let mut expected = vec![applied; APPLIED.len()];
    expected.extend([
        receipt_alone(ReceiptResult::Conflicted),
        receipt_alone(ReceiptResult::Refused),
        receipt_alone(ReceiptResult::Conflicted),
        refused,
    ]);
    assert_eq!(observed, expected);
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn every_in_progress_undo_retry_conflicts_and_writes_no_row() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    let bases: [u16; APPLIED.len() + ZERO_AUTHORITY.len()] = [
        0x3400, 0x3410, 0x3420, 0x3430, 0x3440, 0x3450, 0x3460, 0x3470, 0x3480, 0x3490, 0x34a0,
        0x34b0, 0x34c0,
    ];
    for (case, base) in all_cases().zip(bases) {
        let call = undo_call(&store, &admin, case, base).await;
        observed.push(in_progress_retry(&store, &admin, &call).await);
    }
    assert_eq!(
        observed,
        vec![(true, [0; 5]); APPLIED.len() + ZERO_AUTHORITY.len()]
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn every_undo_replay_separates_pre_capture_from_damaged_evidence() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    let bases: [u16; APPLIED.len() + ZERO_AUTHORITY.len()] = [
        0x3600, 0x3610, 0x3620, 0x3630, 0x3640, 0x3650, 0x3660, 0x3670, 0x3680, 0x3690, 0x36a0,
        0x36b0, 0x36c0,
    ];
    for (case, base) in all_cases().zip(bases) {
        let call = undo_call(&store, &admin, case, base).await;
        observed.push(evidence_replays(&store, &admin, &call).await);
    }
    let pre_capture_then_damaged = [
        ReplayError::HistoricalAcknowledgementUnavailable,
        ReplayError::Unavailable,
    ];
    let mut expected = vec![
        (
            ReceiptResult::AuthoritativeApplied,
            pre_capture_then_damaged.clone()
        );
        APPLIED.len()
    ];
    expected.extend(
        [
            ReceiptResult::Conflicted,
            ReceiptResult::Refused,
            ReceiptResult::Conflicted,
            ReceiptResult::Refused,
        ]
        .map(|result| (result, pre_capture_then_damaged.clone())),
    );
    assert_eq!(observed, expected);
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_damaged_undo_replay_is_a_store_fault() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    for (case, base, damage) in [
        (
            Case::CreateVolume,
            0x3e00,
            (|receipt_id: &str| {
                format!(
                    "DELETE FROM storyos.project_snapshots AS snapshot
                      USING storyos.domain_receipts AS receipt
                      WHERE receipt.receipt_id = '{receipt_id}'
                        AND snapshot.project_id = receipt.project_id
                        AND snapshot.snapshot_kind = 'canonical'
                        AND snapshot.created_at >= receipt.created_at"
                )
            }) as fn(&str) -> String,
        ),
        (Case::AcceptProposal, 0x3e10, |receipt_id: &str| {
            format!("DELETE FROM storyos.authoritative_commits WHERE receipt_id = '{receipt_id}'")
        }),
        (Case::CreateChapter, 0x3e20, |receipt_id: &str| {
            format!(
                "UPDATE storyos.author_action_entries SET disposition = 'forward',
                        compensated_source_sequence = NULL
                  WHERE receipt_id = '{receipt_id}'"
            )
        }),
    ] {
        let call = undo_call(&store, &admin, case, base).await;
        observed.push(damaged_replay(&store, &admin, &call, damage).await);
    }
    assert_eq!(observed, vec![ReplayError::Unavailable; 3]);
}

/// A switch of the Chapter has no Author Undo (ADR 0152). An exact retry of an earlier one gives
/// the same records. Its Author Undo Frontier is by the present rule, which passes over switches.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_exact_retry_of_an_undone_chapter_switch_gives_the_same_records() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    // The Author Undo of a new Chapter, with a switch of the Chapter after the creation.
    let call = plain(&undo_call(&store, &admin, Case::CreateChapter, /*base*/ 0x3e30).await);
    let first = undo(&store, &call).await.unwrap();
    run_without_foreign_keys(
        &admin,
        &format!(
            "UPDATE storyos.author_action_entries AS compensation
                SET compensated_source_sequence = switch.author_action_sequence
               FROM storyos.author_action_entries AS switch
               JOIN storyos.domain_receipts AS receipt USING (project_id, receipt_id)
              WHERE compensation.receipt_id = '{}'
                AND switch.project_id = compensation.project_id
                AND receipt.command_kind = 'setCurrentChapter'",
            call.envelope.ids.receipt_id
        ),
    )
    .await;
    let retry = undo(&store, &with_new_request_ids(&call)).await.unwrap();
    let (TransitionOutcome::Applied(first), TransitionOutcome::Applied(retry)) =
        (first.outcome, retry.outcome)
    else {
        panic!("both answers must be applied");
    };
    let UndoRecords::Structure {
        snapshot_id,
        project_activity_position,
        ..
    } = first.records
    else {
        panic!("the undo of a creation has structure records");
    };
    assert_eq!(
        retry.records,
        UndoRecords::CurrentChapter {
            snapshot_id,
            project_activity_position,
        }
    );
}

/// A Project setting command writes no Author Action (ADR 0076). Thus Author Undo after a
/// rename compensates the earlier prose edit and keeps the new title.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn author_undo_after_a_rename_compensates_the_earlier_prose_edit_and_keeps_the_title_and_the_default()
 {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_a, _chapter_b, _revision_b, editor_session_id) =
        two_chapter_writer(&store, /*base*/ 0xe110).await;
    let prior_head = session_chapter_head(&admin, &editor_session_id).await;
    apply_named_edit(
        &store,
        &scope,
        NamedEdit {
            editor_session_id: &editor_session_id,
            chapter_id: &chapter_a,
            expected_revision_id: &prior_head,
            suffix: "e119",
            local_intent_sequence: 1,
            text: "Keep this sentence.",
            proposal_target: None,
        },
    )
    .await;
    let edited_head = session_chapter_head(&admin, &editor_session_id).await;
    let edit_sequence = latest_forward(&admin, &scope).await;
    let rename = issued(
        &store,
        &scope,
        /*suffix*/ 0xe11a,
        &UPDATE_PROJECT,
        UpdateProjectInput {
            title: "Renamed".to_owned(),
            expected_revision: 1,
            listing: None,
            paragraph_first_line: Some(storyos_core::FirstLine::Flush),
        },
    )
    .await;
    store
        .update_project(&rename.envelope, &rename.input)
        .await
        .unwrap();
    let call = issued_undo(
        &store,
        &scope,
        /*suffix*/ 0xe11b,
        UndoLatestAuthorActionInput {
            editor: Some(UndoEditor {
                editor_session_id: EditorSessionId::new(editor_session_id.clone()),
                expected_authoritative_revision_id: edited_head,
            }),
            expected_author_undo_frontier_sequence: latest_forward(&admin, &scope).await,
        },
    )
    .await;
    let source_sequence = match undo(&store, &call).await.unwrap().outcome {
        TransitionOutcome::Applied(applied) => applied.source_sequence,
        other => panic!("the Undo must compensate the prose edit, got {other:?}"),
    };
    let project = admin
        .query_one(
            "SELECT title, paragraph_first_line FROM storyos.projects
              WHERE project_id = $1::text::uuid",
            &[&scope.project_id.as_ref()],
        )
        .await
        .unwrap();
    assert_eq!(
        (
            source_sequence,
            project.get::<_, String>(/*idx*/ 0),
            project.get::<_, String>(/*idx*/ 1)
        ),
        (edit_sequence, "Renamed".to_owned(), "flush".to_owned())
    );
}

/// ADR 0155: with no Editor Session, a Project with a Chapter refuses the Undo, and a Project with
/// no Current Chapter takes back only a command of the tree. No outcome of an Acceptance writes its
/// child Receipt.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_undo_with_no_editor_session_takes_back_only_a_command_of_the_tree() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let bases: [u16; APPLIED.len() + ZERO_AUTHORITY.len()] = [
        0xf640, 0xf650, 0xf6b0, 0xf6c0, 0xf6d0, 0xf6e0, 0xf6f0, 0xf700, 0xf7b0, 0xf7d0, 0xf840,
        0xf850, 0x0cf0,
    ];
    let structure = ("authoritative_applied", [1, 1, 0, 1, 0]);
    let conflicted = ("conflicted", [1, 0, 0, 0, 0]);
    let refused = ("refused", [1, 0, 0, 0, 0]);
    for (case, base) in all_cases().zip(bases) {
        let with_editor = plain(&undo_call(&store, &admin, case, base).await);
        let scope = with_editor.envelope.project_scope.clone();
        let input = UndoLatestAuthorActionInput {
            editor: None,
            ..with_editor.input
        };
        let expected_empty = match case {
            Case::CreateVolume | Case::CreateChapter => structure,
            Case::Barrier => refused,
            Case::WithdrawProposal
            | Case::ApplyAuthorEdit
            | Case::EditProposalCandidate
            | Case::EditSecondaryCandidate
            | Case::AcceptProposal
            | Case::AcceptanceReversal
            | Case::RejectProposalOperations
            | Case::StaleFrontier
            | Case::AcceptanceWrongHead
            | Case::AcceptanceUnavailable => conflicted,
        };
        for (empty, suffix, expected) in [
            (false, base + 11, refused),
            (true, base + 12, expected_empty),
        ] {
            if empty {
                run_without_foreign_keys(
                    &admin,
                    &format!(
                        "UPDATE storyos.projects SET current_chapter_id = NULL
                          WHERE project_id = '{}'",
                        scope.project_id.as_ref()
                    ),
                )
                .await;
            }
            let call = issued_undo(&store, &scope, suffix, input.clone()).await;
            let (result_kind, rows) = replayed_outcome(&store, &admin, &call, undo).await;
            assert_eq!(
                (result_kind.as_str(), rows),
                expected,
                "{case:?}, empty: {empty}"
            );
            assert_eq!(
                undo_acceptance_rows(&admin, &call.envelope.ids.receipt_id).await,
                0,
                "{case:?}, empty: {empty}"
            );
            // The database takes no applied Receipt with no heads and no commit (migration 0020).
            if result_kind == "authoritative_applied" {
                let refused = admin
                    .execute(
                        "UPDATE storyos.domain_receipts SET authoritative_commit_ids = '{}'
                          WHERE receipt_id = $1::text::uuid",
                        &[&call.envelope.ids.receipt_id],
                    )
                    .await
                    .unwrap_err();
                assert_eq!(
                    refused.as_db_error().and_then(|error| error.constraint()),
                    Some("domain_receipts_common_shape")
                );
            }
        }
    }
}
