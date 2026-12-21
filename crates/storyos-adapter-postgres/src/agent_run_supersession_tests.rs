//! The closure of the open changes of the replaced versions of a turn at the admission of a
//! version (ADR 0139): the rows of the case table, and each Author Undo after the admission.

use serde_json::{Value, json};
use storyos_application::{
    AcceptProposalInput, CreateAgentRunApplied, EditorSessionId, ProjectReader, ProjectScope,
    UndoLatestAuthorActionSettlement, UndoRecords,
};
use storyos_core::{CreateAgentRunRefusal, TransitionOutcome};
use uuid::Uuid;

use super::{open_window, version_of};
use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_finish_rule::conversation_of;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::chapter_list_context::select;
use crate::shared_tests::command_sequence_acceptance::{ACCEPT_PROPOSAL, accept_proposal};
use crate::shared_tests::command_sequence_proposal_undo_chain::{undo_call, withdraw};
use crate::shared_tests::command_sequence_secondary_operation::{
    CandidateEdit, PRIMARY_TEXT, TwoOperationProposal, chapter_blocks, edit_operation_candidate,
    proposal_head, two_operation_proposal,
};
use crate::shared_tests::command_sequence_support::{issued, run_without_foreign_keys, stores};
use crate::shared_tests::command_sequence_undo::{resulting_revision, undo};
use crate::shared_tests::create_agent_run::{admitted, refused};
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::memory_capture::park_queued_author_runs;
use crate::shared_tests::memory_entries::archived_rows;
use crate::shared_tests::model_gateway::{Admission, make_assistance_available, queued_run};
use crate::shared_tests::runtime_qualification::{authorized, settle};
use crate::shared_tests::test_leads::{lead_prefix, lead_suffix};
use crate::statement_cache::Client;

pub(super) const PENDING: (&str, &str) = ("pending", "unresolved");
const APPLIED: (&str, &str) = ("applied", "resolved");
const REJECTED: (&str, &str) = ("rejected", "resolved");

/// Writes one Proposal of `source` with its head Revision and its Operations, each on a new Block.
/// Only SQL makes the states of the case table that a model Run makes, with the columns that the
/// closure reads: the kind, the source Run, the closure of the head, and the Operations.
pub(super) async fn proposal(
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
pub(super) async fn stored(admin: &Client, proposal_id: &str) -> Value {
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

pub(super) fn pairs(operations: &[(&str, &str)]) -> Value {
    json!(
        operations
            .iter()
            .map(|(resolution, reservation)| json!([resolution, reservation]))
            .collect::<Vec<_>>()
    )
}

/// Each row of the case table against the admission of a version, a refused version, and the
/// exact retry. The turn has the versions R and V2; a version asked at R closes the open changes
/// of both, and only an open `block_edit` Proposal with a pending Operation closes.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_admission_of_a_version_closes_each_open_change_of_each_version_of_the_turn() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    park_queued_author_runs(&admin).await;
    let prefix = |index: u16| lead_prefix(0x8f8, index);
    let (scope, chapter_id, earlier) = queued_run(&store, &prefix(0), authorized()).await;
    let answer = super::place_tests::answer;
    settle(&store, &admin, &scope, &earlier, &answer("resp_e")).await;
    let admission = |place| Admission {
        destination: authorized(),
        conversation: conversation_of(&prefix(0)),
        place,
        ..Default::default()
    };
    open_window(&admin, &scope).await;
    let replaced = admission(storyos_application::RunPlace::AfterNewest)
        .admit(&store, &scope, &chapter_id, &prefix(1))
        .await;
    settle(&store, &admin, &scope, &replaced, &answer("resp_r")).await;
    open_window(&admin, &scope).await;
    let second = admission(version_of(&replaced))
        .admit(&store, &scope, &chapter_id, &prefix(2))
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
        (block_edit("open"), &second, vec![PENDING]),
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
        admission(version_of(&replaced))
            .issued(&store, &scope, &chapter_id, &prefix(index))
            .await
    };

    // V2 is live, so a version of the turn is refused before Admission and closes nothing.
    let busy = version(3).await;
    let busy = refused(store.create_agent_run(&busy.envelope, &busy.input).await);
    assert_eq!(
        (busy, snapshot().await),
        (CreateAgentRunRefusal::ConversationBusy, before.clone())
    );

    settle(&store, &admin, &scope, &second, &answer("resp_v")).await;
    let call = version(4).await;
    let first = admitted(
        &store
            .create_agent_run(&call.envelope, &call.input)
            .await
            .unwrap(),
    );
    let run = json!(first.run_id);
    let resolved = ("pending", "resolved");
    let mut closed = [0, 1, 5, 7].map(|row| ids[row].clone()).to_vec();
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
            json!(["superseded", run, pairs(&[resolved])]),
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
    open_window(&admin, &scope).await;
    let [revisions] = archived_rows(&store, &scope, "f8", ["proposal_revisions"]).await;
    // The first Revision of each Proposal: the Revision that the retry test appends comes later.
    let archived = ids.iter().map(|id| {
        revisions
            .iter()
            .filter(|revision| revision["proposal_id"] == id.as_str())
            .min_by_key(|revision| revision["revision_id"].as_str().map(str::to_owned))
            .unwrap()["superseding_run_id"]
            .clone()
    });
    let closing_run = |row| [0, 1, 5, 7].contains(&row).then(|| run.clone());
    assert_eq!(
        archived.collect::<Vec<_>>(),
        (0..ids.len())
            .map(|row| closing_run(row).unwrap_or(Value::Null))
            .collect::<Vec<_>>()
    );

    // A version asked at the later version V2 closes the open changes of R and of V2: the turn
    // of V2 is the turn of its first version R.
    let third = run.as_str().unwrap();
    settle(&store, &admin, &scope, third, &answer("resp_3")).await;
    let reopened = [
        of(&replaced, block_edit("open"), &[PENDING]).await,
        of(&second, block_edit("open"), &[PENDING]).await,
    ];
    open_window(&admin, &scope).await;
    let at_second = admission(version_of(&second))
        .issued(&store, &scope, &chapter_id, &prefix(5))
        .await;
    let at_second = admitted(
        &store
            .create_agent_run(&at_second.envelope, &at_second.input)
            .await
            .unwrap(),
    );
    let mut later = Vec::new();
    for id in &reopened {
        later.push(stored(&admin, id).await);
    }
    let mut closed = reopened.to_vec();
    closed.sort();
    let superseded = json!(["superseded", at_second.run_id, pairs(&[resolved])]);
    assert_eq!(
        (at_second.closed_proposal_ids, later),
        (closed, vec![superseded.clone(), superseded])
    );
    park_queued_author_runs(&admin).await;
}

/// The Proposal fixture with a settled Run R of the author as its source, in a Project whose
/// assistance is available and whose current Chapter is the Chapter of the fixture. Only a model
/// Run opens a Proposal with two Operations, so the
/// fixture writes it by SQL and the test names R as its source. The Fixture lead `lead` leads the
/// identities.
async fn replaceable(
    store: &PostgresProjectReader,
    admin: &Client,
    lead: u16,
) -> (TwoOperationProposal, String) {
    park_queued_author_runs(admin).await;
    let proposal = two_operation_proposal(store, admin, lead_suffix(lead, 0)).await;
    let from = store.read_project(&proposal.scope).await.unwrap().unwrap();
    let from = from.project.current_chapter_id.unwrap();
    let session = EditorSessionId::new(proposal.editor_session_id.clone());
    let call = select(
        store,
        admin,
        &proposal.scope,
        (&session, lead_suffix(lead, 8)),
        &proposal.chapter_id,
        from.as_ref(),
    )
    .await;
    store
        .set_current_chapter(&call.envelope, &call.input)
        .await
        .unwrap();
    let prefix = lead_prefix(lead, 1);
    make_assistance_available(store, &proposal.scope, &prefix).await;
    open_window(admin, &proposal.scope).await;
    let run = Admission {
        destination: authorized(),
        ..Default::default()
    }
    .admit(store, &proposal.scope, &proposal.chapter_id, &prefix)
    .await;
    let answer = super::place_tests::answer("resp_r");
    settle(store, admin, &proposal.scope, &run, &answer).await;
    name_source(admin, &proposal, &run).await;
    (proposal, run)
}

/// Names `run` as the source Run of the Proposal fixture.
async fn name_source(admin: &Client, proposal: &TwoOperationProposal, run: &str) {
    run_without_foreign_keys(
        admin,
        &format!(
            "UPDATE storyos.proposals SET source_run_id = '{run}'
              WHERE proposal_id = '{}'",
            proposal.proposal_id
        ),
    )
    .await;
}

/// Admits a version of `run`, a Run of the turn of `replaceable` for `lead`, and parks it.
async fn admit_version(
    store: &PostgresProjectReader,
    admin: &Client,
    proposal: &TwoOperationProposal,
    run: &str,
    lead: u16,
) -> CreateAgentRunApplied {
    let applied = version_at(store, admin, proposal, run, (lead, 2)).await;
    park_queued_author_runs(admin).await;
    applied
}

/// Admits a version of `run` in the Conversation of `replaceable` for `lead`, with the identities
/// of the prefix `offset` of the lead.
async fn version_at(
    store: &PostgresProjectReader,
    admin: &Client,
    proposal: &TwoOperationProposal,
    run: &str,
    (lead, offset): (u16, u16),
) -> CreateAgentRunApplied {
    open_window(admin, &proposal.scope).await;
    let call = Admission {
        destination: authorized(),
        conversation: conversation_of(&lead_prefix(lead, 1)),
        place: version_of(run),
        ..Default::default()
    }
    .issued(
        store,
        &proposal.scope,
        &proposal.chapter_id,
        &lead_prefix(lead, offset),
    )
    .await;
    admitted(
        &store
            .create_agent_run(&call.envelope, &call.input)
            .await
            .unwrap(),
    )
}

/// Accepts the selected Operations of the Proposal fixture and gives the accepted head.
async fn accept(
    store: &PostgresProjectReader,
    admin: &Client,
    proposal: &TwoOperationProposal,
    operations: &[usize],
    suffix: u16,
) -> String {
    let (proposal_revision_id, validation_receipt_id) =
        proposal_head(admin, &proposal.proposal_id).await;
    let call = issued(
        store,
        &proposal.scope,
        suffix,
        &ACCEPT_PROPOSAL,
        AcceptProposalInput {
            editor_session_id: EditorSessionId::new(proposal.editor_session_id.clone()),
            proposal_id: proposal.proposal_id.clone(),
            proposal_revision_id,
            validation_receipt_id,
            selected_operation_ids: operations
                .iter()
                .map(|index| proposal.operations[*index].0.clone())
                .collect(),
            expected_authoritative_revision_id: proposal.chapter_revision_id.clone(),
        },
    )
    .await;
    accept_proposal(store, &call).await.unwrap();
    resulting_revision(admin, &call.envelope.ids.receipt_id).await
}

/// One Author Undo of the current Frontier with the expected Chapter head `head`.
async fn undo_at(
    store: &PostgresProjectReader,
    admin: &Client,
    proposal: &TwoOperationProposal,
    head: &str,
    suffix: u16,
) -> UndoLatestAuthorActionSettlement {
    let call = undo_call(
        store,
        admin,
        &proposal.scope,
        &proposal.editor_session_id,
        head,
        suffix,
    )
    .await;
    undo(store, &call).await.unwrap()
}

/// The outcome of an applied Undo of an Acceptance and the Proposal that it placed.
fn placed(settled: &UndoLatestAuthorActionSettlement) -> (&'static str, Option<String>) {
    match &settled.outcome {
        TransitionOutcome::Applied(applied) => match &applied.records {
            UndoRecords::Revision { proposal_id, .. } => ("compensated", proposal_id.clone()),
            UndoRecords::ReversalRequired { proposal_id, .. } => {
                ("reversal_required", Some(proposal_id.clone()))
            }
            other => panic!("the Undo must compensate an Acceptance, got {other:?}"),
        },
        other => panic!("the Undo must apply, got {other:?}"),
    }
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

pub(super) const RESOLVED: (&str, &str) = ("pending", "resolved");

/// An Undo of an earlier Accept of an Operation of a closed Proposal takes the text back and
/// places no Proposal: no change of the replaced answer comes back, and no Block is reserved.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn undo_of_an_acceptance_after_the_closure_takes_the_text_back_and_places_no_proposal() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let lead = 0x4f8;
    let (proposal, run) = replaceable(&store, &admin, lead).await;
    let chapter_before = chapter_blocks(&store, &proposal.scope, &proposal.chapter_id).await;
    let accepted = accept(&store, &admin, &proposal, &[0], lead_suffix(lead, 0xa)).await;
    let version = admit_version(&store, &admin, &proposal, &run, lead).await;
    let undone = undo_at(&store, &admin, &proposal, &accepted, lead_suffix(lead, 0xb)).await;

    assert_eq!(
        (
            version.closed_proposal_ids,
            placed(&undone),
            chapter_blocks(&store, &proposal.scope, &proposal.chapter_id).await,
            stored(&admin, &proposal.proposal_id).await,
            reservations_and_proposals(&admin, &proposal.scope).await,
        ),
        (
            vec![proposal.proposal_id.clone()],
            ("compensated", None),
            chapter_before,
            json!(["superseded", version.run_id, pairs(&[APPLIED, RESOLVED])]),
            (0, 1),
        )
    );
}

/// The admission does not close a Proposal of R with each Operation accepted. The Undo of that
/// Accept still places no Proposal, because a later version of the turn of R is admitted.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn undo_of_an_acceptance_of_each_operation_after_the_admission_places_no_proposal() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let lead = 0xa78;
    let (proposal, run) = replaceable(&store, &admin, lead).await;
    let chapter_before = chapter_blocks(&store, &proposal.scope, &proposal.chapter_id).await;
    let accepted = accept(&store, &admin, &proposal, &[0, 1], lead_suffix(lead, 0xa)).await;
    let version = admit_version(&store, &admin, &proposal, &run, lead).await;
    let undone = undo_at(&store, &admin, &proposal, &accepted, lead_suffix(lead, 0xb)).await;

    assert_eq!(
        (
            version.closed_proposal_ids,
            placed(&undone),
            chapter_blocks(&store, &proposal.scope, &proposal.chapter_id).await,
            stored(&admin, &proposal.proposal_id).await,
            reservations_and_proposals(&admin, &proposal.scope).await,
        ),
        (
            Vec::<String>::new(),
            ("compensated", None),
            chapter_before,
            json!(["open", null, pairs(&[APPLIED, APPLIED])]),
            (0, 1),
        )
    );
}

/// A Proposal of R that the author withdrew before the admission is not closed, and the Undo of
/// the Withdrawal opens it as before (the decision of the READ of #2404).
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn undo_of_a_withdrawal_after_the_admission_opens_the_proposal_as_before() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let lead = 0x698;
    let (proposal, run) = replaceable(&store, &admin, lead).await;
    withdraw(&store, &admin, &proposal, lead_suffix(lead, 0xa)).await;
    let version = admit_version(&store, &admin, &proposal, &run, lead).await;
    let withdrawn = stored(&admin, &proposal.proposal_id).await;
    undo_at(
        &store,
        &admin,
        &proposal,
        &proposal.chapter_revision_id,
        lead_suffix(lead, 0xb),
    )
    .await;

    assert_eq!(
        (
            version.closed_proposal_ids,
            withdrawn,
            stored(&admin, &proposal.proposal_id).await,
            reservations_and_proposals(&admin, &proposal.scope).await,
        ),
        (
            Vec::<String>::new(),
            json!(["withdrawn", null, pairs(&[PENDING, PENDING])]),
            json!(["open", null, pairs(&[PENDING, PENDING])]),
            (2, 1),
        )
    );
}

/// An Undo of an Accept that needs a Reversal after the closure places the Reversal as before.
/// Only SQL moves the Chapter head back with no later Author Action.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn undo_of_an_acceptance_that_needs_a_reversal_after_the_closure_places_it() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let lead = 0x688;
    let (proposal, run) = replaceable(&store, &admin, lead).await;
    let prior = proposal.chapter_revision_id.clone();
    let accepted = accept(&store, &admin, &proposal, &[0], lead_suffix(lead, 0xa)).await;
    let version = admit_version(&store, &admin, &proposal, &run, lead).await;
    run_without_foreign_keys(
        &admin,
        &format!(
            "UPDATE storyos.authoritative_heads SET current_revision_id = '{prior}'
              WHERE current_revision_id = '{accepted}'"
        ),
    )
    .await;
    let (outcome, reversal) =
        placed(&undo_at(&store, &admin, &proposal, &prior, lead_suffix(lead, 0xb)).await);
    let reversal = reversal.unwrap();
    let kind = json_of(
        &admin,
        "SELECT to_jsonb(kind)::text FROM storyos.proposals WHERE proposal_id = $1::text::uuid",
        &[&reversal],
    )
    .await;

    assert_eq!(
        (
            version.closed_proposal_ids,
            outcome,
            kind,
            stored(&admin, &reversal).await[0].clone(),
            stored(&admin, &proposal.proposal_id).await,
        ),
        (
            vec![proposal.proposal_id.clone()],
            "reversal_required",
            json!("reversal"),
            json!("open"),
            json!(["superseded", version.run_id, pairs(&[APPLIED, RESOLVED])]),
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
    let lead = 0x518;
    let (proposal, run) = replaceable(&store, &admin, lead).await;
    edit_operation_candidate(
        &store,
        &admin,
        &proposal,
        CandidateEdit {
            operation: 0,
            suffix: lead_suffix(lead, 0xa),
            local_intent_sequence: 3,
            text: "Edited ",
        },
    )
    .await;
    let (edited_revision, _) = proposal_head(&admin, &proposal.proposal_id).await;
    let version = admit_version(&store, &admin, &proposal, &run, lead).await;
    undo_at(
        &store,
        &admin,
        &proposal,
        &proposal.chapter_revision_id,
        lead_suffix(lead, 0xb),
    )
    .await;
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
        &[&proposal.proposal_id, &version.run_id],
    )
    .await;

    assert_eq!(
        (
            version.closed_proposal_ids,
            head,
            stored(&admin, &proposal.proposal_id).await,
            reservations_and_proposals(&admin, &proposal.scope).await,
        ),
        (
            vec![proposal.proposal_id.clone()],
            json!([edited_revision, PRIMARY_TEXT, 2]),
            json!(["superseded", version.run_id, pairs(&[RESOLVED, RESOLVED])]),
            (0, 1),
        )
    );
}

/// An Undo of an Accept of a Proposal whose source is the later version V2 places no Proposal
/// after V3 is admitted at V2. Only SQL names V2 as the source of the fixture after V2 is admitted:
/// at that time the Proposal of R has each Operation accepted, so the admission of V2 closes
/// nothing.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn undo_of_an_acceptance_of_a_later_version_after_a_version_at_it_places_no_proposal() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let lead = 0xa38;
    let (proposal, run) = replaceable(&store, &admin, lead).await;
    let chapter_before = chapter_blocks(&store, &proposal.scope, &proposal.chapter_id).await;
    let accepted = accept(&store, &admin, &proposal, &[0, 1], lead_suffix(lead, 0xa)).await;
    let second = version_at(&store, &admin, &proposal, &run, (lead, 2)).await;
    let answer = super::place_tests::answer("resp_v");
    settle(&store, &admin, &proposal.scope, &second.run_id, &answer).await;
    name_source(&admin, &proposal, &second.run_id).await;
    let third = version_at(&store, &admin, &proposal, &second.run_id, (lead, 3)).await;
    park_queued_author_runs(&admin).await;
    let undone = undo_at(&store, &admin, &proposal, &accepted, lead_suffix(lead, 0xb)).await;

    assert_eq!(
        (
            (second.closed_proposal_ids, third.closed_proposal_ids),
            placed(&undone),
            chapter_blocks(&store, &proposal.scope, &proposal.chapter_id).await,
            stored(&admin, &proposal.proposal_id).await,
            reservations_and_proposals(&admin, &proposal.scope).await,
        ),
        (
            (Vec::<String>::new(), Vec::<String>::new()),
            ("compensated", None),
            chapter_before,
            json!(["open", null, pairs(&[APPLIED, APPLIED])]),
            (0, 1),
        )
    );
}

/// A Proposal whose source is a Run of another turn is not a change of the replaced answer: after
/// the admission of a version of R, the Undo of its Accept opens it again as before. Only SQL
/// names the other Run as the source of the fixture.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn undo_of_an_acceptance_of_another_turn_after_a_version_of_r_reopens_the_proposal() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let lead = 0x868;
    let (proposal, run) = replaceable(&store, &admin, lead).await;
    open_window(&admin, &proposal.scope).await;
    let other = Admission {
        destination: authorized(),
        ..Default::default()
    }
    .admit(
        &store,
        &proposal.scope,
        &proposal.chapter_id,
        &lead_prefix(lead, 3),
    )
    .await;
    let answer = super::place_tests::answer("resp_o");
    settle(&store, &admin, &proposal.scope, &other, &answer).await;
    name_source(&admin, &proposal, &other).await;
    let accepted = accept(&store, &admin, &proposal, &[0, 1], lead_suffix(lead, 0xa)).await;
    // The version comes after the other Run, so a rule of any later Run would close it.
    let version = version_at(&store, &admin, &proposal, &run, (lead, 4)).await;
    park_queued_author_runs(&admin).await;
    let undone = undo_at(&store, &admin, &proposal, &accepted, lead_suffix(lead, 0xb)).await;

    assert_eq!(
        (
            version.closed_proposal_ids,
            placed(&undone),
            stored(&admin, &proposal.proposal_id).await,
            reservations_and_proposals(&admin, &proposal.scope).await,
        ),
        (
            Vec::<String>::new(),
            ("compensated", Some(proposal.proposal_id.clone())),
            json!(["open", null, pairs(&[PENDING, PENDING])]),
            (2, 1),
        )
    );
}
