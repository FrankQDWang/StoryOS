//! The closure of the open changes of a replaced answer at the admission of a version (ADR 0139):
//! the rows of the case table of each state of a Proposal of R, and the Author Undo after it.

use serde_json::{Value, json};
use storyos_application::{
    AcceptProposalInput, EditorSessionId, IssueProjectCommandChallenge, ProjectScope,
    UndoLatestAuthorActionInput, VerifiedExportArchive, claim_next_archive_export,
    complete_archive_export, get_verified_export_archive, issue_project_command_challenge,
};
use storyos_core::{CreateAgentRunRefusal, TransitionOutcome};
use uuid::Uuid;

use super::{open_window, version_of};
use crate::shared_tests::agent_run_finish_rule::conversation_of;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_acceptance::{ACCEPT_PROPOSAL, accept_proposal};
use crate::shared_tests::command_sequence_secondary_operation::{
    CandidateEdit, PRIMARY_TEXT, TwoOperationProposal, chapter_blocks, edit_operation_candidate,
    proposal_head, two_operation_proposal,
};
use crate::shared_tests::command_sequence_support::{issued, run_without_foreign_keys, stores};
use crate::shared_tests::command_sequence_undo::{
    issued_undo, latest_forward, resulting_revision, undo,
};
use crate::shared_tests::create_agent_run::{admitted, refused};
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::memory_capture::park_queued_author_runs;
use crate::shared_tests::model_gateway::{Admission, queued_run};
use crate::shared_tests::project_archive_build::{export_command, zip_store_files};
use crate::shared_tests::runtime_qualification::{authorized, settle};
use crate::statement_cache::Client;

const PENDING: (&str, &str) = ("pending", "unresolved");
const APPLIED: (&str, &str) = ("applied", "resolved");
const REJECTED: (&str, &str) = ("rejected", "resolved");

/// Writes one Proposal of `source` with its head Revision and its Operations, each on a new Block.
async fn proposal(
    admin: &Client,
    scope: &ProjectScope,
    chapter_id: &str,
    source: &str,
    (kind, closure): (&str, &str),
    operations: &[(&str, &str)],
) -> String {
    let [proposal_id, revision] = [(); 2].map(|()| Uuid::now_v7().to_string());
    let (owner, project) = (scope.owner_user_id.as_ref(), scope.project_id.as_ref());
    let mut statements = format!(
        "INSERT INTO storyos.proposals
           (owner_user_id, project_id, proposal_id, kind, chapter_id, manuscript_block_id,
            source_run_id, source_decision_id)
         VALUES ('{owner}', '{project}', '{proposal_id}', '{kind}', '{chapter_id}',
                 '{block}', '{source}', '{decision}');
         INSERT INTO storyos.proposal_revisions
           (owner_user_id, project_id, proposal_id, revision_id, generation, validation,
            closure, candidate_text, base_authoritative_revision_id)
         VALUES ('{owner}', '{project}', '{proposal_id}', '{revision}', 'ready', 'valid',
                 '{closure}', 'Candidate', '{base}');
         INSERT INTO storyos.proposal_heads
           (owner_user_id, project_id, proposal_id, current_revision_id)
         VALUES ('{owner}', '{project}', '{proposal_id}', '{revision}');",
        block = Uuid::now_v7(),
        decision = Uuid::now_v7(),
        base = Uuid::now_v7(),
    );
    for (resolution, reservation) in operations {
        statements.push_str(&format!(
            "INSERT INTO storyos.proposal_operations
               (owner_user_id, project_id, proposal_id, operation_id, manuscript_block_id,
                resolution, reservation_state, candidate_text)
             VALUES ('{owner}', '{project}', '{proposal_id}', '{operation}', '{block}',
                     '{resolution}', '{reservation}', 'Candidate');",
            operation = Uuid::now_v7(),
            block = Uuid::now_v7(),
        ));
    }
    run_without_foreign_keys(admin, &statements).await;
    proposal_id
}

/// The closure and the Run of the head of a Proposal, and the resolution and the reservation of
/// each of its Operations.
async fn stored(admin: &Client, proposal_id: &str) -> Value {
    json_of(
        admin,
        "SELECT jsonb_build_array(revision.closure, revision.superseding_run_id::text,
                  (SELECT jsonb_agg(jsonb_build_array(operation.resolution,
                                                      operation.reservation_state)
                                    ORDER BY operation.operation_id)
                     FROM storyos.proposal_operations AS operation
                    WHERE operation.proposal_id = head.proposal_id))::text
           FROM storyos.proposal_heads AS head
           JOIN storyos.proposal_revisions AS revision
             ON (revision.proposal_id, revision.revision_id) =
                (head.proposal_id, head.current_revision_id)
          WHERE head.proposal_id = $1::text::uuid",
        &[&proposal_id],
    )
    .await
}

fn pairs(operations: &[(&str, &str)]) -> Value {
    json!(
        operations
            .iter()
            .map(|(resolution, reservation)| json!([resolution, reservation]))
            .collect::<Vec<_>>()
    )
}

/// Each row of the case table against the admission of a version of R, a refused version, and the
/// exact retry. Only an open `block_edit` Proposal of R with a pending Operation closes.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_admission_of_a_version_closes_each_open_change_of_the_replaced_answer() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    park_queued_author_runs(&admin).await;
    let prefix = |index: u16| format!("{:03x}", 0x8f8 + index);
    let (scope, chapter_id, earlier) = queued_run(&store, &prefix(0), authorized()).await;
    settle(
        &store,
        &admin,
        &scope,
        &earlier,
        &super::place_tests::answer("resp_e"),
    )
    .await;
    open_window(&admin, &scope).await;
    let replaced = Admission {
        destination: authorized(),
        conversation: conversation_of(&prefix(0)),
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, &prefix(1))
    .await;
    let of = async |source: &str, form: (&str, &str), operations: &[(&str, &str)]| {
        proposal(&admin, &scope, &chapter_id, source, form, operations).await
    };
    let block_edit = |closure| ("block_edit", closure);
    let rows = [
        (block_edit("open"), &replaced, vec![PENDING, PENDING]),
        (
            block_edit("open"),
            &replaced,
            vec![APPLIED, REJECTED, PENDING],
        ),
        (block_edit("open"), &replaced, vec![APPLIED, REJECTED]),
        (block_edit("withdrawn"), &replaced, vec![PENDING]),
        // A Proposal of an earlier Run that R changed keeps the source of the earlier Run.
        (block_edit("open"), &earlier, vec![PENDING]),
        // A derived Proposal of Undo Acceptance has the kind and the source of its source.
        (block_edit("open"), &replaced, vec![PENDING]),
        (("reversal", "open"), &replaced, vec![PENDING]),
    ];
    let mut ids = Vec::new();
    for (form, source, operations) in &rows {
        ids.push(of(source, *form, operations).await);
    }
    let snapshot = async || {
        let mut values = Vec::new();
        for id in &ids {
            values.push(stored(&admin, id).await);
        }
        values
    };
    let before = snapshot().await;
    let version = async |index: u16| {
        open_window(&admin, &scope).await;
        Admission {
            destination: authorized(),
            conversation: conversation_of(&prefix(0)),
            place: version_of(&replaced),
            ..Default::default()
        }
        .issued(&store, &scope, &chapter_id, &prefix(index))
        .await
    };

    // R is live, so its version is refused before Admission and closes nothing.
    let busy = version(2).await;
    let busy = refused(store.create_agent_run(&busy.envelope, &busy.input).await);
    assert_eq!(
        (busy, snapshot().await),
        (CreateAgentRunRefusal::ConversationBusy, before.clone())
    );

    settle(
        &store,
        &admin,
        &scope,
        &replaced,
        &super::place_tests::answer("resp_r"),
    )
    .await;
    let call = version(3).await;
    let first = admitted(
        &store
            .create_agent_run(&call.envelope, &call.input)
            .await
            .unwrap(),
    );
    let run = json!(first.run_id);
    let resolved = ("pending", "resolved");
    let mut closed = vec![ids[0].clone(), ids[1].clone(), ids[5].clone()];
    closed.sort();
    let after = snapshot().await;
    assert_eq!(first.closed_proposal_ids, closed);
    assert_eq!(
        after,
        [
            json!(["superseded", run, pairs(&[resolved, resolved])]),
            json!(["superseded", run, pairs(&[APPLIED, REJECTED, resolved])]),
            before[2].clone(),
            before[3].clone(),
            before[4].clone(),
            json!(["superseded", run, pairs(&[resolved])]),
            before[6].clone(),
        ]
    );
    assert_eq!(
        [2, 3, 4, 6].map(|row| after[row][0].clone()),
        ["open", "withdrawn", "open", "open"].map(Value::from)
    );

    // An Undo of a candidate edit appends a Revision that keeps the closure and its Run, so the
    // retry reads the Proposal one time.
    run_without_foreign_keys(
        &admin,
        &format!(
            "INSERT INTO storyos.proposal_revisions
               (owner_user_id, project_id, proposal_id, revision_id, generation, validation,
                closure, candidate_text, base_authoritative_revision_id, parent_revision_id,
                superseding_run_id)
             SELECT owner_user_id, project_id, proposal_id, '{}', generation, validation,
                    closure, candidate_text, base_authoritative_revision_id, revision_id,
                    superseding_run_id
               FROM storyos.proposal_revisions
              WHERE proposal_id = '{}' AND superseding_run_id IS NOT NULL",
            Uuid::now_v7(),
            ids[0]
        ),
    )
    .await;
    let retry = admitted(
        &store
            .create_agent_run(&call.envelope, &call.input)
            .await
            .unwrap(),
    );
    assert_eq!(
        (retry, snapshot().await),
        (first, after),
        "the exact retry gives the same closed Proposals and closes nothing more"
    );
    assert_eq!(archived_runs(&store, &admin, &scope, &ids).await, {
        let mut runs = vec![Value::Null; ids.len()];
        for row in [0, 1, 5] {
            runs[row] = run.clone();
        }
        runs
    });
}

/// The `superseding_run_id` of the head Revision of each Proposal in the Project Export Archive.
async fn archived_runs(
    store: &crate::PostgresProjectReader,
    admin: &Client,
    scope: &ProjectScope,
    ids: &[String],
) -> Vec<Value> {
    open_window(admin, scope).await;
    let (export, input) = export_command(scope, "f8");
    issue_project_command_challenge(
        store,
        &IssueProjectCommandChallenge {
            binding: export.challenge_binding.clone(),
            nonce: "nonce-export-supersession".to_owned(),
            nonce_digest: export.nonce_digest.clone(),
            earlier_revision_nonces: Vec::new(),
        },
    )
    .await
    .unwrap();
    store.export_project_archive(&export, &input).await.unwrap();
    let claimed = claim_next_archive_export(store).await.unwrap().unwrap();
    complete_archive_export(store, &claimed).await.unwrap();
    let VerifiedExportArchive::Ready(zip_bytes) =
        get_verified_export_archive(store, scope, &input.export_id)
            .await
            .unwrap()
    else {
        panic!("the export of the Project must be ready");
    };
    let files = zip_store_files(&zip_bytes);
    let (_, revisions) = files
        .iter()
        .find(|(path, _)| path == "canonical/proposal_revisions.json")
        .unwrap();
    let revisions: Vec<Value> = serde_json::from_slice(revisions).unwrap();
    // The first Revision of each Proposal: the Revision that the retry test appends comes later.
    ids.iter()
        .map(|id| {
            revisions
                .iter()
                .filter(|revision| revision["proposal_id"] == id.as_str())
                .min_by_key(|revision| revision["revision_id"].as_str().map(str::to_owned))
                .unwrap()["superseding_run_id"]
                .clone()
        })
        .collect()
}

/// Gives the head of `proposal` the closure of an admission of a version of its source Run, as
/// the admission writes it. The version is a stored Run with only the columns that its row needs.
async fn supersede(admin: &Client, proposal: &TwoOperationProposal) -> String {
    let source: String = admin
        .query_one(
            "SELECT source_run_id::text FROM storyos.proposals WHERE proposal_id = $1::text::uuid",
            &[&proposal.proposal_id],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    let run_id = Uuid::now_v7().to_string();
    let [
        agent,
        conversation,
        memory,
        grant,
        binding,
        receipt,
        registration,
    ] = [(); 7].map(|()| Uuid::now_v7().to_string());
    run_without_foreign_keys(
        admin,
        &format!(
            "INSERT INTO storyos.agent_runs
               (owner_user_id, project_id, run_id, project_agent_id, conversation_id,
                memory_settings_revision, grant_id, project_model_use_binding_revision,
                chapter_id, author_message, status, receipt_id, wakeup_pending,
                model_registration_revision, run_kind)
             VALUES ('{owner}', '{project}', '{run_id}', '{agent}', '{conversation}',
                     '{memory}', '{grant}', '{binding}', '{chapter}', 'Again.', 'queued',
                     '{receipt}', false, '{registration}', 'author')",
            owner = proposal.scope.owner_user_id.as_ref(),
            project = proposal.scope.project_id.as_ref(),
            chapter = proposal.chapter_id,
        ),
    )
    .await;
    let closed = crate::create_agent_run::supersession::close_replaced_changes(
        admin,
        &proposal.scope,
        &source,
        &run_id,
    )
    .await
    .unwrap();
    assert_eq!(closed, std::slice::from_ref(&proposal.proposal_id));
    run_id
}

/// The unresolved Operations of the Project, and the Proposals of the Project.
async fn reservations_and_proposals(admin: &Client, scope: &ProjectScope) -> (i64, i64) {
    let row = admin
        .query_one(
            "SELECT (SELECT count(*) FROM storyos.proposal_operations
                      WHERE project_id = $1::text::uuid AND reservation_state = 'unresolved'),
                    (SELECT count(*) FROM storyos.proposals WHERE project_id = $1::text::uuid)",
            &[&scope.project_id.as_ref()],
        )
        .await
        .unwrap();
    (row.get(/*idx*/ 0), row.get(/*idx*/ 1))
}

fn undo_input(
    proposal: &TwoOperationProposal,
    sequence: u64,
    revision: String,
) -> UndoLatestAuthorActionInput {
    UndoLatestAuthorActionInput {
        editor_session_id: EditorSessionId::new(proposal.editor_session_id.clone()),
        expected_author_undo_frontier_sequence: sequence,
        expected_authoritative_revision_id: revision,
    }
}

/// An Undo of an earlier Accept of an Operation of a closed Proposal takes the text back and
/// places no Proposal: no change of the replaced answer comes back, and no Block is reserved.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn undo_of_an_acceptance_after_the_closure_takes_the_text_back_and_places_no_proposal() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let proposal = two_operation_proposal(&store, &admin, /*base*/ 0x6380).await;
    let chapter_before = chapter_blocks(&store, &proposal.scope, &proposal.chapter_id).await;
    let (proposal_revision_id, validation_receipt_id) =
        proposal_head(&admin, &proposal.proposal_id).await;
    let accept = issued(
        &store,
        &proposal.scope,
        /*suffix*/ 0x638a,
        &ACCEPT_PROPOSAL,
        AcceptProposalInput {
            editor_session_id: EditorSessionId::new(proposal.editor_session_id.clone()),
            proposal_id: proposal.proposal_id.clone(),
            proposal_revision_id,
            validation_receipt_id,
            selected_operation_ids: vec![proposal.operations[0].0.clone()],
            expected_authoritative_revision_id: proposal.chapter_revision_id.clone(),
        },
    )
    .await;
    accept_proposal(&store, &accept).await.unwrap();
    let accepted_revision = resulting_revision(&admin, &accept.envelope.ids.receipt_id).await;
    let run_id = supersede(&admin, &proposal).await;
    let call = issued_undo(
        &store,
        &proposal.scope,
        /*suffix*/ 0x638b,
        undo_input(
            &proposal,
            latest_forward(&admin, &proposal.scope).await,
            accepted_revision,
        ),
    )
    .await;
    let compensated = matches!(
        undo(&store, &call).await.unwrap().outcome,
        TransitionOutcome::Applied(_)
    );
    let receipt = json_of(
        &admin,
        "SELECT jsonb_build_array(outcome, proposal_id)::text
           FROM storyos.undo_acceptance_receipts WHERE project_id = $1::text::uuid",
        &[&proposal.scope.project_id.as_ref()],
    )
    .await;

    assert_eq!(
        (
            compensated,
            receipt,
            chapter_blocks(&store, &proposal.scope, &proposal.chapter_id).await,
            stored(&admin, &proposal.proposal_id).await,
            reservations_and_proposals(&admin, &proposal.scope).await,
        ),
        (
            true,
            json!(["compensated", null]),
            chapter_before,
            json!([
                "superseded",
                run_id,
                pairs(&[APPLIED, ("pending", "resolved")])
            ]),
            (0, 1),
        )
    );
}

/// An Undo of a candidate edit of the author after the closure restores the candidate in a
/// Revision that keeps the closure `superseded` and its Run: the Proposal does not open again.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn undo_of_a_candidate_edit_after_the_closure_keeps_the_proposal_closed() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let proposal = two_operation_proposal(&store, &admin, /*base*/ 0x6400).await;
    edit_operation_candidate(
        &store,
        &admin,
        &proposal,
        CandidateEdit {
            operation: 0,
            suffix: 0x6409,
            local_intent_sequence: 3,
            text: "Edited ",
        },
    )
    .await;
    let (edited_revision, _) = proposal_head(&admin, &proposal.proposal_id).await;
    let run_id = supersede(&admin, &proposal).await;
    let call = issued_undo(
        &store,
        &proposal.scope,
        /*suffix*/ 0x640a,
        undo_input(
            &proposal,
            latest_forward(&admin, &proposal.scope).await,
            proposal.chapter_revision_id.clone(),
        ),
    )
    .await;
    let compensated = matches!(
        undo(&store, &call).await.unwrap().outcome,
        TransitionOutcome::Applied(_)
    );
    let head = json_of(
        &admin,
        "SELECT jsonb_build_array(revision.parent_revision_id::text, revision.candidate_text,
                  (SELECT count(*) FROM storyos.proposal_revisions AS closed
                    WHERE closed.superseding_run_id = $2::text::uuid))::text
           FROM storyos.proposal_heads AS head
           JOIN storyos.proposal_revisions AS revision
             ON (revision.proposal_id, revision.revision_id) =
                (head.proposal_id, head.current_revision_id)
          WHERE head.proposal_id = $1::text::uuid",
        &[&proposal.proposal_id, &run_id],
    )
    .await;
    let resolved = json!(["pending", "resolved"]);

    assert_eq!(
        (
            compensated,
            head,
            stored(&admin, &proposal.proposal_id).await,
            reservations_and_proposals(&admin, &proposal.scope).await,
        ),
        (
            true,
            json!([edited_revision, PRIMARY_TEXT, 2]),
            json!(["superseded", run_id, [resolved.clone(), resolved]]),
            (0, 1),
        )
    );
}
