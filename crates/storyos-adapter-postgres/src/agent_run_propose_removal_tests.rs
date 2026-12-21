//! A `propose_edit` change with the empty candidate text opens a removal Operation, and its
//! Acceptance, Rejection, and Author Undo (ADR 0116).

use serde_json::{Value, json};
use storyos_application::{
    AcceptProposalInput, AcceptProposalSettlement, AuthorEditSettlementEffect, ProjectScope,
    ProposalReader, RejectProposalOperationsInput, RejectionNote,
};
use storyos_core::{
    AuthorEditConflict, AuthorEditPrimitive, DeploymentDestination, PROSE_CHANGE_TEXT,
    ProposalOperationKind, SECOND_PROSE_CHANGE_TEXT, SelectionReference, TransitionOutcome,
};

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_current_candidate::settled;
use crate::shared_tests::agent_run_propose_edit::{REVISE, complete, opened, propose_edit_calls};
use crate::shared_tests::agent_run_propose_edit_revise::{CandidateChange, Fixture, SENTENCES};
use crate::shared_tests::agent_run_steering::{
    AuthorAction, AuthorAt, Moment, settle, steering, step_references,
};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_acceptance::{ACCEPT_PROPOSAL, advance_chapter_head};
use crate::shared_tests::command_sequence_proposal_decision::REJECT_PROPOSAL_OPERATIONS;
use crate::shared_tests::command_sequence_proposal_undo_chain::undo_call;
use crate::shared_tests::command_sequence_secondary_operation::chapter_blocks;
use crate::shared_tests::command_sequence_support::{issued, stores};
use crate::shared_tests::command_sequence_undo::undo;
use crate::shared_tests::memory_entries::{archived_files, canonical};
use crate::shared_tests::model_gateway::{Admission, queued_run_offering};
use crate::statement_cache::Client;

pub(super) const TOOL_LOOP: DeploymentDestination = DeploymentDestination::HostFakeToolLoop;
pub(super) const REMOVE_LAST: &str = " SCRIPT:remove_last_location";

/// The Proposal of the Run.
/// The Working texts of each decision request of the Run, and of its stored record.
async fn working_texts(admin: &Client, run_id: &str) -> Vec<Value> {
    let rows = admin
        .query(
            "SELECT jsonb_build_array(
                      jsonb_path_query_array((attempt.payload #>> '{wire,serialized_payload}')::jsonb,
                        '$.context[*] ? (@.source_class == \"working_target\").content'),
                      jsonb_path_query_array(manifest.payload,
                        '$.selected[*] ? (@.source_class == \"working_target\").content'))::text
               FROM storyos.model_attempts AS attempt
               JOIN storyos.context_assembly_manifests AS manifest
                 USING (owner_user_id, project_id, run_id, decision_position)
              WHERE attempt.run_id = $1::text::uuid AND attempt.attempt_role = 'decision'
                AND manifest.manifest_role = 'decision'
              ORDER BY attempt.decision_position",
            &[&run_id],
        )
        .await
        .unwrap();
    (rows.iter())
        .map(|row| serde_json::from_str(row.get(/*idx*/ 0)).unwrap())
        .collect()
}

pub(super) async fn proposal_of(admin: &Client, run_id: &str) -> String {
    admin
        .query_one(
            "SELECT proposal_id::text FROM storyos.proposals WHERE source_run_id = $1::text::uuid",
            &[&run_id],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0)
}

/// The index of `block_id` in the Blocks of the fixture, or `None` for another Block.
pub(super) fn index(fixture: &Fixture, block_id: &str) -> Option<usize> {
    (0..SENTENCES.len()).find(|index| fixture.block(*index) == block_id)
}

/// The bundle policy and each Operation of the public read of the Proposal: its kind, its Block,
/// its candidate text, and its resolution, in Block order.
pub(super) type Operations = Vec<(ProposalOperationKind, Option<usize>, String, String)>;

pub(super) async fn read(
    store: &PostgresProjectReader,
    fixture: &Fixture,
    proposal_id: &str,
) -> (String, Operations) {
    let record = store
        .read_proposal(&fixture.scope, proposal_id)
        .await
        .unwrap()
        .unwrap();
    let mut operations: Operations = record
        .operations
        .into_iter()
        .map(|operation| {
            (
                operation.kind,
                index(fixture, &operation.manuscript_block_id),
                operation.candidate_text,
                operation.resolution,
            )
        })
        .collect();
    operations.sort_by_key(|operation| operation.1);
    (record.bundle_policy, operations)
}

/// The Blocks of the current Chapter: the fixture index of each Block and its text.
pub(super) async fn chapter(
    store: &PostgresProjectReader,
    fixture: &Fixture,
) -> Vec<(Option<usize>, String)> {
    chapter_blocks(store, &fixture.scope, &fixture.chapter_id)
        .await
        .into_iter()
        .map(|(id, text)| (index(fixture, &id), text))
        .collect()
}

pub(super) fn texts(blocks: &[(usize, &str)]) -> Vec<(Option<usize>, String)> {
    blocks
        .iter()
        .map(|(index, text)| (Some(*index), (*text).to_owned()))
        .collect()
}

pub(super) async fn chapter_head(admin: &Client, chapter_id: &str) -> String {
    admin
        .query_one(
            "SELECT current_revision_id::text FROM storyos.authoritative_heads
              WHERE manuscript_object_id = $1::text::uuid",
            &[&chapter_id],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0)
}

/// The Operations of an Acceptance or a Rejection.
#[derive(Clone, Copy)]
pub(super) enum Selection {
    Each,
    Removals,
    /// The Operation at this index in the order of the Operation ids.
    One(usize),
    /// The Operations before this index in the order of the Operation ids.
    Before(usize),
    /// The Operations that wait for a decision.
    Undecided,
}

/// The input facts of a decision on the current Proposal Revision of `selection`.
async fn decision_input(
    admin: &Client,
    fixture: &Fixture,
    proposal_id: &str,
    selection: Selection,
) -> (String, String, Vec<String>, String) {
    let row = admin
        .query_one(
            "SELECT head.current_revision_id::text, receipt.validation_receipt_id::text,
                    (SELECT array_agg(operation.operation_id::text ORDER BY operation.operation_id)
                       FROM storyos.proposal_operations AS operation
                      WHERE operation.proposal_id = head.proposal_id
                        AND ($2 OR operation.operation_kind = 'removal')
                        AND ($3 OR operation.resolution = 'pending'))
               FROM storyos.proposal_heads AS head
               JOIN storyos.validation_receipts AS receipt
                 ON receipt.proposal_revision_id = head.current_revision_id
              WHERE head.proposal_id = $1::text::uuid",
            &[
                &proposal_id,
                &!matches!(selection, Selection::Removals),
                &!matches!(selection, Selection::Undecided),
            ],
        )
        .await
        .unwrap();
    let mut operations: Vec<String> = row.get(/*idx*/ 2);
    match selection {
        Selection::One(index) => operations = vec![operations.swap_remove(index)],
        Selection::Before(index) => operations.truncate(index),
        Selection::Each | Selection::Removals | Selection::Undecided => {}
    }
    (
        row.get(/*idx*/ 0),
        row.get(/*idx*/ 1),
        operations,
        chapter_head(admin, &fixture.chapter_id).await,
    )
}

/// Accepts the Operations of `selection` and returns whether the Acceptance applied.
pub(super) async fn accept(
    store: &PostgresProjectReader,
    admin: &Client,
    fixture: &Fixture,
    proposal_id: &str,
    selection: Selection,
    suffix: u16,
) -> bool {
    let outcome = acceptance(store, admin, fixture, proposal_id, selection, suffix).await;
    matches!(outcome.outcome, TransitionOutcome::Applied(_))
}

/// The settlement of an Acceptance of `selection`.
pub(super) async fn acceptance(
    store: &PostgresProjectReader,
    admin: &Client,
    fixture: &Fixture,
    proposal_id: &str,
    selection: Selection,
    suffix: u16,
) -> AcceptProposalSettlement {
    let (revision, receipt, operations, head) =
        decision_input(admin, fixture, proposal_id, selection).await;
    let input = AcceptProposalInput {
        editor_session_id: fixture.writer().0,
        proposal_id: proposal_id.to_owned(),
        proposal_revision_id: revision,
        validation_receipt_id: receipt,
        selected_operation_ids: operations,
        expected_authoritative_revision_id: head,
    };
    let call = issued(store, &fixture.scope, suffix, &ACCEPT_PROPOSAL, input).await;
    store
        .accept_proposal(&call.envelope, &call.input)
        .await
        .unwrap()
}

/// A fixture Chapter with no Proposal, and the Proposal of one Run with `script`.
pub(super) async fn proposed(
    store: &PostgresProjectReader,
    admin: &Client,
    lead: u16,
    script: &str,
) -> (Fixture, String, String) {
    let fixture = Fixture::chapter(store, admin, lead, TOOL_LOOP).await;
    let run_id = fixture
        .run(store, admin, 1, &format!("{REVISE}{script}"), Vec::new())
        .await;
    let proposal_id = proposal_of(admin, &run_id).await;
    (fixture, run_id, proposal_id)
}

/// The count of Revisions and of Acceptance Receipts of the Chapter.
async fn records(admin: &Client, scope: &ProjectScope, chapter_id: &str) -> [i64; 2] {
    let row = admin
        .query_one(
            "SELECT (SELECT count(*) FROM storyos.authoritative_revisions
                      WHERE manuscript_object_id = $2::text::uuid),
                    (SELECT count(*) FROM storyos.acceptance_receipts
                      WHERE project_id = $1::text::uuid)",
            &[&scope.project_id.as_ref(), &chapter_id],
        )
        .await
        .unwrap();
    [row.get(/*idx*/ 0), row.get(/*idx*/ 1)]
}

/// Each empty candidate text of a Chapter block opens a removal Operation in the one Proposal of
/// the call, beside the replacements of the other blocks, and the public read gives its kind.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_empty_candidate_text_opens_a_removal_operation_of_its_block() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let removal = |block: usize| {
        (
            ProposalOperationKind::Removal,
            Some(block),
            String::new(),
            "pending".to_owned(),
        )
    };
    let replacement = |block: usize, text: &str| {
        (
            ProposalOperationKind::Replacement,
            Some(block),
            text.to_owned(),
            "pending".to_owned(),
        )
    };
    let mixed = vec![
        replacement(0, PROSE_CHANGE_TEXT),
        replacement(1, SECOND_PROSE_CHANGE_TEXT),
        replacement(2, SECOND_PROSE_CHANGE_TEXT),
        removal(3),
    ];
    let cases = [
        (
            0x270,
            " SCRIPT:remove_locations",
            "none",
            (0..4).map(removal).collect(),
        ),
        (0x278, REMOVE_LAST, "none", mixed.clone()),
        (
            0x370,
            " Change them as a bundle. SCRIPT:remove_last_location",
            "atomic",
            mixed,
        ),
    ];
    let mut observed = Vec::new();
    let mut wanted = Vec::new();
    let mut proposals = Vec::new();
    for (lead, script, bundle, operations) in cases {
        let (fixture, run_id, proposal_id) = proposed(&store, &admin, lead, script).await;
        observed.push((
            propose_edit_calls(&admin, &run_id).await,
            read(&store, &fixture, &proposal_id).await,
        ));
        wanted.push((vec![opened(0)], (bundle.to_owned(), operations)));
        proposals.push((fixture.scope, proposal_id));
    }
    let (scope, first) = &proposals[0];
    let files = archived_files(&store, scope, "af").await;
    let archive = std::str::from_utf8(canonical(&files, "proposal_operations")).unwrap();

    assert_eq!(observed, wanted);
    assert_eq!(
        archived_kinds(&admin, archive, first).await,
        ["removal"; 4],
        "the Project Export Archive keeps the kind of each Operation"
    );
}

/// The kind of each Operation of `proposal_id` in the archived rows `archive`, as the table
/// reads them again.
async fn archived_kinds(admin: &Client, archive: &str, proposal_id: &str) -> Vec<String> {
    admin
        .query(
            "SELECT operation_kind
               FROM jsonb_populate_recordset(NULL::storyos.proposal_operations, $1::text::jsonb)
              WHERE proposal_id = $2::text::uuid AND candidate_text = ''
              ORDER BY operation_id",
            &[&archive, &proposal_id],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| row.get(0))
        .collect()
}

/// A growth that removes the joinable blocks adds removal Operations to the atomic Proposal of
/// the candidate, and their Acceptance with the revised candidate removes them. Author Undo of
/// that Acceptance brings them back.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_growth_adds_removal_operations_and_their_acceptance_removes_the_blocks() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let fixture = Fixture::new(&store, &admin, 0x378, TOOL_LOOP).await;
    let mut references = fixture.candidates(&admin).await;
    let removed = fixture.chapter_text(1, 2);
    references.insert(0, removed.clone());
    let message = format!("{REVISE} SCRIPT:grow_removal");
    let run_id = fixture.admit(&store, 2, &message, references).await;
    // A steering input with no reference moves the references after the growth.
    let input = steering(&store, &fixture.scope, 0x1460, &run_id, "Go on.", None).await;
    let author = AuthorAt::new(
        &store,
        Moment::DuringRequest(1),
        AuthorAction::Steer(vec![input]),
    );
    settle(&store, &admin, &fixture.scope, &run_id, &author)
        .await
        .unwrap();
    let proposal_id = proposal_of(&admin, &fixture.source_run).await;
    let (bundle, operations) = read(&store, &fixture, &proposal_id).await;
    let revised = operations[2].2.clone();
    // The Run read gives each location of the growth, a removal also, its current state.
    let selection = storyos_application::AgentRunReadSelection::Current;
    let record =
        storyos_application::inspect_agent_run(&store, &fixture.scope, &run_id, &selection);
    let current: Vec<bool> = (record.await.unwrap().unwrap().results.unwrap().into_iter())
        .flat_map(|result| match result {
            storyos_contracts::AgentRunResultInspect::Proposal { locations, .. } => locations,
            _ => Vec::new(),
        })
        .map(|location| location.current.is_some())
        .collect();
    let only_removals = accept(
        &store,
        &admin,
        &fixture,
        &proposal_id,
        Selection::Removals,
        0x3101,
    )
    .await;
    let applied = accept(
        &store,
        &admin,
        &fixture,
        &proposal_id,
        Selection::Each,
        0x3102,
    )
    .await;
    let accepted = chapter(&store, &fixture).await;
    // Author Undo of the atomic Acceptance brings the removed blocks back and opens each
    // Operation again.
    let head = chapter_head(&admin, &fixture.chapter_id).await;
    let session = fixture.writer().0;
    let call = undo_call(
        &store,
        &admin,
        &fixture.scope,
        session.as_ref(),
        &head,
        0x3103,
    );
    let undone = matches!(
        undo(&store, &call.await).await.unwrap().outcome,
        TransitionOutcome::Applied(_)
    );
    let reopened: Vec<_> = (read(&store, &fixture, &proposal_id).await.1.into_iter())
        .map(|operation| operation.3)
        .collect();

    assert_eq!(
        (
            propose_edit_calls(&admin, &run_id).await,
            bundle,
            operations
                .iter()
                .map(|operation| (operation.0, operation.1))
                .collect::<Vec<_>>(),
            current,
            [only_removals, applied, undone],
            accepted,
            (chapter(&store, &fixture).await, reopened),
            settled(&store, &fixture.scope, &run_id).await.0,
            step_references(&admin, &run_id).await.as_array().unwrap()[1][1]
                .as_array()
                .unwrap()
                .contains(&json!(removed)),
        ),
        (
            vec![opened(0), opened(1)],
            "atomic".to_owned(),
            vec![
                (ProposalOperationKind::Removal, Some(1)),
                (ProposalOperationKind::Removal, Some(2)),
                (ProposalOperationKind::Replacement, Some(3)),
            ],
            vec![true; 4],
            [false, true, true],
            vec![(Some(0), SENTENCES[0].to_owned()), (Some(3), revised)],
            (
                texts(&[0, 1, 2, 3].map(|index| (index, SENTENCES[index]))),
                vec!["pending".to_owned(); 3]
            ),
            // The RunStep after the growth keeps the Chapter reference of the removed blocks.
            "Completed".to_owned(),
            true,
        )
    );
}

/// The Run read gives each location of a growth its current state when the Run settled the call,
/// before a later RunStep refers to the joined blocks: a joined replacement and a joined removal.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_run_read_gives_each_location_of_a_growth_its_current_state() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    for (lead, script) in [(0x608, "grow_proposal"), (0x628, "grow_mixed")] {
        let fixture = Fixture::new(&store, &admin, lead, TOOL_LOOP).await;
        let mut references = fixture.candidates(&admin).await;
        references.insert(0, fixture.chapter_text(1, 2));
        let message = format!("{REVISE} SCRIPT:{script}");
        let run_id = fixture.run(&store, &admin, 2, &message, references).await;
        let proposal_id = proposal_of(&admin, &fixture.source_run).await;
        let kinds: Vec<_> = (read(&store, &fixture, &proposal_id).await.1.into_iter())
            .map(|operation| operation.0)
            .collect();
        let selection = storyos_application::AgentRunReadSelection::Current;
        let record =
            storyos_application::inspect_agent_run(&store, &fixture.scope, &run_id, &selection);
        let current: Vec<_> = (record.await.unwrap().unwrap().results.unwrap().into_iter())
            .flat_map(|result| match result {
                storyos_contracts::AgentRunResultInspect::Proposal { locations, .. } => locations,
                _ => Vec::new(),
            })
            .map(|location| location.current.map(|current| current.resolution))
            .collect();
        observed.push((script, kinds, current));
    }

    let (replacement, removal) = (
        ProposalOperationKind::Replacement,
        ProposalOperationKind::Removal,
    );
    let pending = Some("pending".to_owned());
    assert_eq!(
        observed,
        [
            (
                "grow_proposal",
                vec![replacement; 3],
                vec![pending.clone(); 3]
            ),
            (
                "grow_mixed",
                vec![removal, replacement, replacement],
                vec![pending; 3]
            ),
        ]
    );
}

/// The Acceptance of a removal Operation removes its Block in one Revision and one Receipt, and
/// the other Blocks keep their order. When each Block leaves, the first Block stays with empty
/// text. A Rejection changes no text.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_acceptance_of_a_removal_removes_the_block_and_a_rejection_keeps_it() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    let cases = [
        (0x500, REMOVE_LAST, Selection::Each, 0x15b0),
        (0x508, REMOVE_LAST, Selection::Removals, 0x15b1),
        (0x550, " SCRIPT:remove_locations", Selection::Each, 0x15b2),
    ];
    for (lead, script, selection, suffix) in cases {
        let (fixture, _, proposal_id) = proposed(&store, &admin, lead, script).await;
        let before = records(&admin, &fixture.scope, &fixture.chapter_id).await;
        let applied = accept(&store, &admin, &fixture, &proposal_id, selection, suffix).await;
        let after = records(&admin, &fixture.scope, &fixture.chapter_id).await;
        observed.push((
            applied,
            [after[0] - before[0], after[1] - before[1]],
            chapter(&store, &fixture).await,
        ));
    }
    // Decision 11: the removals of each Block one at a time give the same text as the removals in
    // one Acceptance of case 3, one Block with empty text. The test compares only the texts,
    // because the Block that stays can be another Block.
    let (fixture, _, proposal_id) =
        proposed(&store, &admin, 0xd48, " SCRIPT:remove_locations").await;
    let mut one_at_a_time = Vec::new();
    for (index, suffix) in (0..4).zip([0x15d0, 0x15d1, 0x15d2, 0x15d3]) {
        let one = Selection::One(index);
        one_at_a_time.push(accept(&store, &admin, &fixture, &proposal_id, one, suffix).await);
    }
    let last_texts: Vec<String> = chapter(&store, &fixture)
        .await
        .into_iter()
        .map(|(_, text)| text)
        .collect();
    let (fixture, _, proposal_id) = proposed(&store, &admin, 0x558, REMOVE_LAST).await;
    let (revision, _, operations, head) =
        decision_input(&admin, &fixture, &proposal_id, Selection::Removals).await;
    let input = RejectProposalOperationsInput {
        editor_session_id: fixture.writer().0,
        proposal_id: proposal_id.clone(),
        proposal_revision_id: revision,
        selected_pending_operation_ids: operations,
        expected_authoritative_revision_id: head,
        rejection_note: RejectionNote::Omitted,
    };
    let call = issued(
        &store,
        &fixture.scope,
        0x3113,
        &REJECT_PROPOSAL_OPERATIONS,
        input,
    )
    .await;
    let rejected = store
        .reject_proposal_operations(&call.envelope, &call.input)
        .await
        .unwrap();
    let removal_resolution = read(&store, &fixture, &proposal_id).await.1[3].3.clone();

    let sentences = |indices: &[usize]| {
        texts(
            &indices
                .iter()
                .map(|index| (*index, SENTENCES[*index]))
                .collect::<Vec<_>>(),
        )
    };
    assert_eq!(
        (
            observed,
            matches!(rejected.outcome, TransitionOutcome::Applied(_)),
            removal_resolution,
            chapter(&store, &fixture).await,
        ),
        (
            vec![
                (
                    true,
                    [1, 1],
                    texts(&[
                        (0, PROSE_CHANGE_TEXT),
                        (1, SECOND_PROSE_CHANGE_TEXT),
                        (2, SECOND_PROSE_CHANGE_TEXT),
                    ]),
                ),
                (true, [1, 1], sentences(&[0, 1, 2])),
                (true, [1, 1], texts(&[(0, "")])),
            ],
            true,
            "rejected".to_owned(),
            sentences(&[0, 1, 2, 3]),
        )
    );
    assert_eq!(
        (one_at_a_time, last_texts),
        (vec![true; 4], vec![String::new()])
    );
}

/// The removal of the only Block of a Chapter keeps the Block with empty text and its Block ID, and
/// Author Undo gives the Block its text again. After the Head moved, Author Undo is unavailable.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_acceptance_of_the_removal_of_the_only_block_keeps_it_with_empty_text() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    for (case, project, run, session, suffix) in [
        ("own", "33e", "33f", "33d0", 0x3120),
        ("moved", "6c8", "6c9", "6ca0", 0x31d0),
    ] {
        let (scope, chapter_id, first) =
            queued_run_offering(&store, project, TOOL_LOOP, None).await;
        complete(&store, &admin, &scope, &first).await;
        let run_id = Admission {
            destination: TOOL_LOOP,
            message: &format!("{REVISE} SCRIPT:remove_locations"),
            ..Default::default()
        }
        .admit(&store, &scope, &chapter_id, run)
        .await;
        complete(&store, &admin, &scope, &run_id).await;
        let before = chapter_blocks(&store, &scope, &chapter_id).await;
        let row = admin
            .query_one(
                "SELECT proposal.proposal_id::text, head.current_revision_id::text,
                        receipt.validation_receipt_id::text,
                        array_agg(operation.operation_id::text), array_agg(operation.operation_kind)
                   FROM storyos.proposals AS proposal
                   JOIN storyos.proposal_heads AS head USING (owner_user_id, project_id, proposal_id)
                   JOIN storyos.validation_receipts AS receipt
                     ON receipt.proposal_revision_id = head.current_revision_id
                   JOIN storyos.proposal_operations AS operation
                     ON operation.proposal_id = proposal.proposal_id
                  WHERE proposal.source_run_id = $1::text::uuid
                  GROUP BY 1, 2, 3",
                &[&run_id],
            )
            .await
            .unwrap();
        let request = crate::shared_tests::set_current_chapter_authority::open_session_request(
            &store, &scope, session,
        )
        .await;
        let session =
            storyos_application::EditorSessionStore::create_editor_session(&store, &request)
                .await
                .unwrap();
        let input = AcceptProposalInput {
            editor_session_id: request.editor_session_id.clone(),
            proposal_id: row.get(/*idx*/ 0),
            proposal_revision_id: row.get(/*idx*/ 1),
            validation_receipt_id: row.get(/*idx*/ 2),
            selected_operation_ids: row.get(/*idx*/ 3),
            expected_authoritative_revision_id: session.base_snapshot.authoritative_revision_id,
        };
        let call = issued(&store, &scope, suffix, &ACCEPT_PROPOSAL, input).await;
        let settled = store
            .accept_proposal(&call.envelope, &call.input)
            .await
            .unwrap();
        let accepted = chapter_blocks(&store, &scope, &chapter_id).await;
        let mut head = chapter_head(&admin, &chapter_id).await;
        if case == "moved" {
            // The Block stays in the Chapter, so only the kind of the Operation makes the Undo
            // unavailable after the Head moved.
            let later = [(before[0].0.clone(), "Later.".to_owned())];
            head = advance_chapter_head(&admin, &head, &later).await;
        }
        let session = request.editor_session_id.as_ref();
        let call = undo_call(&store, &admin, &scope, session, &head, suffix + 2).await;
        let undone = match undo(&store, &call).await.unwrap().outcome {
            TransitionOutcome::Applied(_) => "Applied".to_owned(),
            other => format!("{other:?}"),
        };
        observed.push((
            case,
            row.get::<_, Vec<String>>(/*idx*/ 4),
            matches!(settled.outcome, TransitionOutcome::Applied(_)),
            accepted == vec![(before[0].0.clone(), String::new())],
            undone,
            chapter_blocks(&store, &scope, &chapter_id).await == before,
        ));
    }

    let removal = vec!["removal".to_owned()];
    assert_eq!(
        observed,
        [
            (
                "own",
                removal.clone(),
                true,
                true,
                "Applied".to_owned(),
                true
            ),
            (
                "moved",
                removal,
                true,
                true,
                "Refused(SourceUnavailable)".to_owned(),
                false
            ),
        ]
    );
}

/// Decisions 10 and 12: a candidate that the author emptied and a candidate with only a line feed
/// stay replacements, and their Acceptance keeps their Blocks with empty text. A candidate
/// revision with the empty text is refused with `empty_candidate`.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_empty_text_of_a_candidate_is_no_removal() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (mut fixture, run_id, proposal_id) =
        proposed(&store, &admin, 0x568, " SCRIPT:line_feed_last_location").await;
    fixture.source_run = run_id;
    let references = fixture.candidates(&admin).await;
    let message = format!("{REVISE} SCRIPT:empty_revision");
    let revised = (fixture.admit(&store, 2, &message, vec![references[1].clone()])).await;
    complete(&store, &admin, &fixture.scope, &revised).await;
    let emptied = CandidateChange::RemoveAll;
    let edit = (fixture.candidate_edit(&store, &admin, &references[0], 3, emptied)).await;
    store.apply_author_edit(&edit).await.unwrap();
    let kinds: Vec<_> = read(&store, &fixture, &proposal_id)
        .await
        .1
        .into_iter()
        .map(|(kind, _, text, _)| (kind, text))
        .collect();
    let applied = accept(
        &store,
        &admin,
        &fixture,
        &proposal_id,
        Selection::Each,
        0x3160,
    )
    .await;
    let blocks = chapter(&store, &fixture).await;

    let refused = json!([
        0,
        "refused",
        "empty_candidate",
        "The Host refused this call because an empty candidate text removes only a Chapter block, \
         and this candidate waits for the decision of the author, so no Proposal opened."
    ]);
    assert_eq!(
        (
            propose_edit_calls(&admin, &revised).await[0].clone(),
            kinds,
            applied,
            blocks
                .iter()
                .map(|(_, text)| text.as_str())
                .collect::<Vec<_>>(),
            blocks.iter().map(|block| block.0).collect::<Vec<_>>(),
        ),
        (
            refused,
            ["", SECOND_PROSE_CHANGE_TEXT, SECOND_PROSE_CHANGE_TEXT, "\n"]
                .map(|text| (ProposalOperationKind::Replacement, text.to_owned()))
                .to_vec(),
            true,
            vec!["", SECOND_PROSE_CHANGE_TEXT, SECOND_PROSE_CHANGE_TEXT, ""],
            (0..4).map(Some).collect::<Vec<_>>(),
        )
    );
}

/// A record of before a43f7b49 names its candidate in `candidate_target`. The request gives the
/// candidate text as the pending candidate, so its revision starts from that text, and its empty
/// text stays the refusal `empty_candidate` (decision 12 of #2215).
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_retained_candidate_target_keeps_the_refusal_of_an_empty_candidate() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    for (lead, script) in [(0xf28, " SCRIPT:empty_revision"), (0xc08, "")] {
        let (mut fixture, run_id, proposal_id) = proposed(&store, &admin, lead, REMOVE_LAST).await;
        fixture.source_run = run_id;
        let reference = fixture.candidates(&admin).await[1].clone();
        let target = json!(reference.candidate_target().unwrap());
        let message = format!("{REVISE}{script}");
        let run_id = fixture.admit(&store, 2, &message, vec![reference]).await;
        // The record form of before a43f7b49: the candidate target, its Block, and the Working
        // text of the candidate, with no passage target or reference.
        admin
            .execute(
                "UPDATE storyos.operation_requirements
                    SET payload = jsonb_set(jsonb_set(payload
                          #- '{operation_requirement,passage_targets}'
                          #- '{operation_requirement,selection_references}',
                          '{operation_requirement,candidate_target}', $2::text::jsonb),
                          '{operation_requirement,proposal_target_block_ids}', $3::text::jsonb)
                  WHERE run_id = $1::text::uuid",
                &[
                    &run_id,
                    &target.to_string(),
                    &json!([fixture.block(1)]).to_string(),
                ],
            )
            .await
            .unwrap();
        complete(&store, &admin, &fixture.scope, &run_id).await;
        observed.push((
            propose_edit_calls(&admin, &run_id).await[0][1].clone(),
            propose_edit_calls(&admin, &run_id).await[0][2].clone(),
            read(&store, &fixture, &proposal_id).await.1[1].2.clone(),
        ));
    }

    // The fake model revises the text that the request gives as the candidate.
    let revised = format!("{SECOND_PROSE_CHANGE_TEXT} Keep the voice consistent.");
    assert_eq!(
        observed,
        [
            (
                json!("refused"),
                json!("empty_candidate"),
                SECOND_PROSE_CHANGE_TEXT.to_owned()
            ),
            (json!("settled"), Value::Null, revised),
        ]
    );
}

/// An Author Edit of a Block that a removal Operation reserves conflicts as for a replacement.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_author_edit_of_a_block_that_a_removal_reserves_conflicts() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (fixture, _, _) = proposed(&store, &admin, 0x538, REMOVE_LAST).await;
    let mut observed = Vec::new();
    // Block 3 has the removal, and Block 2 a replacement.
    for (sequence, block) in [(2, 3), (3, 2)] {
        let primitive = AuthorEditPrimitive::ReplaceBlockSelection {
            manuscript_block_id: fixture.block(block).to_owned(),
            from: 0,
            to: 0,
            text: "Still, ".to_owned(),
        };
        let edit = fixture
            .chapter_edit(&store, sequence, vec![primitive])
            .await;
        observed.push(match store.apply_author_edit(&edit).await.unwrap().effect {
            AuthorEditSettlementEffect::Conflicted { reason, .. } => Some(reason),
            _ => None,
        });
    }

    assert_eq!(
        observed,
        vec![Some(AuthorEditConflict::ProposalHeadPresent); 2]
    );
}

/// A removal Operation has no candidate: the author cannot edit it, and a reference to it in a
/// request is a candidate that is no more unresolved, at the creation of the Run and in steering.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_removal_operation_is_no_candidate_that_the_author_or_a_run_revises() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (mut fixture, run_id, proposal_id) = proposed(&store, &admin, 0xd40, REMOVE_LAST).await;
    fixture.source_run = run_id;
    let references = fixture.candidates(&admin).await;
    let removal = references[3].clone();
    let mut unmatched = json!(references[0]);
    unmatched["proposal_id"] = json!("018f0000-0000-7001-8000-000000000d41");
    let unmatched: SelectionReference = serde_json::from_value(unmatched).unwrap();
    let mut edits = Vec::new();
    for (sequence, reference) in [(2, &removal), (3, &unmatched), (4, &references[0])] {
        let prefix = CandidateChange::Prefix("Still, ");
        let edit = (fixture.candidate_edit(&store, &admin, reference, sequence, prefix)).await;
        let effect = store.apply_author_edit(&edit).await.unwrap().effect;
        edits.push(format!("{effect:?}"));
    }
    // A request with a Chapter selection and the removal of an earlier and of the current
    // Revision keeps only the Chapter selection, at the creation of the Run and after steering.
    let removals = vec![removal.clone(), fixture.candidates(&admin).await[3].clone()];
    let chapter = fixture.chapter_text(0, 0);
    let help = "Help with this passage.";
    let selected = [vec![chapter.clone()], removals.clone()].concat();
    let created = fixture.admit(&store, 2, help, selected).await;
    complete(&store, &admin, &fixture.scope, &created).await;
    // The removal IDs with the ID of another Chapter are not a removal reference: the request
    // blocks.
    let mut misbound = json!(removal);
    misbound["chapter_id"] = json!("018f0000-0000-7001-8000-000000000d42");
    let misbound = serde_json::from_value(misbound).unwrap();
    let blocked = (fixture.admit(&store, 4, help, vec![chapter.clone(), misbound])).await;
    complete(&store, &admin, &fixture.scope, &blocked).await;
    let steered = fixture.admit(&store, 3, help, vec![chapter.clone()]).await;
    let scope = &fixture.scope;
    let input = steering(&store, scope, 0x1450, &steered, help, Some(removals)).await;
    let action = AuthorAction::Steer(vec![input]);
    let author = AuthorAt::new(&store, Moment::DuringRequest(1), action);
    (settle(&store, &admin, scope, &steered, &author).await).unwrap();
    let mut runs = Vec::new();
    // The request before the steering has only the Chapter selection: a skipped reference adds
    // no Working text to a request or to its record.
    let chapter_only = working_texts(&admin, &steered).await[0].clone();
    for run_id in [&created, &steered] {
        let steps = step_references(&admin, run_id).await;
        runs.push((
            settled(&store, &fixture.scope, run_id).await.0,
            (steps.as_array().unwrap().iter()).all(|step| step[1] == json!([chapter])),
            (working_texts(&admin, run_id).await.iter()).all(|step| *step == chapter_only),
        ));
    }

    // The same outcome as a target that matches no Operation.
    assert_eq!(edits[..2], ["Refused { reason: TargetMismatch }"; 2]);
    // The edit of the replacement moves the Proposal to a new Revision, so each reference to the
    // removal names the Revision before.
    assert!(edits[2].starts_with("ProposalRevised"), "{}", edits[2]);
    assert_eq!(
        (
            settled(&store, &fixture.scope, &blocked).await.0,
            runs,
            read(&store, &fixture, &proposal_id).await.1[3].clone()
        ),
        (
            "Refused".to_owned(),
            vec![("Completed".to_owned(), true, true); 2],
            (
                ProposalOperationKind::Removal,
                Some(3),
                String::new(),
                "pending".to_owned()
            ),
        )
    );
}
