//! A `propose_edit` change with the empty candidate text opens a removal Operation, and its
//! Acceptance, Rejection, and Author Undo (ADR 0116).

use serde_json::{Value, json};
use storyos_application::{
    AcceptProposalInput, AuthorEditSettlementEffect, ProjectScope, ProposalReader,
    RejectProposalOperationsInput, RejectionNote,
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
use crate::shared_tests::command_sequence_support::{issued, run_without_foreign_keys, stores};
use crate::shared_tests::command_sequence_undo::undo;
use crate::shared_tests::memory_entries::{archived_files, canonical};
use crate::shared_tests::model_gateway::{Admission, queued_run_offering};
use crate::statement_cache::Client;

const TOOL_LOOP: DeploymentDestination = DeploymentDestination::HostFakeToolLoop;
const REMOVE_LAST: &str = " SCRIPT:remove_last_location";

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

async fn proposal_of(admin: &Client, run_id: &str) -> String {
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
fn index(fixture: &Fixture, block_id: &str) -> Option<usize> {
    (0..SENTENCES.len()).find(|index| fixture.block(*index) == block_id)
}

/// The bundle policy and each Operation of the public read of the Proposal: its kind, its Block,
/// its candidate text, and its resolution, in Block order.
type Operations = Vec<(ProposalOperationKind, Option<usize>, String, String)>;

async fn read(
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
async fn chapter(store: &PostgresProjectReader, fixture: &Fixture) -> Vec<(Option<usize>, String)> {
    chapter_blocks(store, &fixture.scope, &fixture.chapter_id)
        .await
        .into_iter()
        .map(|(id, text)| (index(fixture, &id), text))
        .collect()
}

fn texts(blocks: &[(usize, &str)]) -> Vec<(Option<usize>, String)> {
    blocks
        .iter()
        .map(|(index, text)| (Some(*index), (*text).to_owned()))
        .collect()
}

async fn chapter_head(admin: &Client, chapter_id: &str) -> String {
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
enum Selection {
    Each,
    Removals,
    /// The Operation at this index in the order of the Operation ids.
    One(usize),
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
                        AND ($2 OR operation.operation_kind = 'removal'))
               FROM storyos.proposal_heads AS head
               JOIN storyos.validation_receipts AS receipt
                 ON receipt.proposal_revision_id = head.current_revision_id
              WHERE head.proposal_id = $1::text::uuid",
            &[&proposal_id, &!matches!(selection, Selection::Removals)],
        )
        .await
        .unwrap();
    let mut operations: Vec<String> = row.get(/*idx*/ 2);
    if let Selection::One(index) = selection {
        operations = vec![operations.swap_remove(index)];
    }
    (
        row.get(/*idx*/ 0),
        row.get(/*idx*/ 1),
        operations,
        chapter_head(admin, &fixture.chapter_id).await,
    )
}

/// Accepts the Operations of `selection` and returns whether the Acceptance applied.
async fn accept(
    store: &PostgresProjectReader,
    admin: &Client,
    fixture: &Fixture,
    proposal_id: &str,
    selection: Selection,
    suffix: u16,
) -> bool {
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
    matches!(
        store
            .accept_proposal(&call.envelope, &call.input)
            .await
            .unwrap()
            .outcome,
        TransitionOutcome::Applied(_)
    )
}

/// A fixture Chapter with no Proposal, and the Proposal of one Run with `script`.
async fn proposed(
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
/// the candidate, and their Acceptance with the revised candidate removes them.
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
    let input = steering(&store, &fixture.scope, 0xd4e8, &run_id, "Go on.", None).await;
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

    assert_eq!(
        (
            propose_edit_calls(&admin, &run_id).await,
            bundle,
            operations
                .iter()
                .map(|operation| (operation.0, operation.1))
                .collect::<Vec<_>>(),
            current,
            [only_removals, applied],
            chapter(&store, &fixture).await,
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
            [false, true],
            vec![(Some(0), SENTENCES[0].to_owned()), (Some(3), revised)],
            // The RunStep after the growth keeps the Chapter reference of the removed blocks.
            "Completed".to_owned(),
            true,
        )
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
        (0x500, REMOVE_LAST, Selection::Each, 0x3110),
        (0x508, REMOVE_LAST, Selection::Removals, 0x3111),
        (0x550, " SCRIPT:remove_locations", Selection::Each, 0x3112),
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
    for (index, suffix) in (0..4).zip(0x3150..) {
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
/// Author Undo gives the Block its text again.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_acceptance_of_the_removal_of_the_only_block_keeps_it_with_empty_text() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id, first) = queued_run_offering(&store, "33e", TOOL_LOOP, None).await;
    complete(&store, &admin, &scope, &first).await;
    let run_id = Admission {
        destination: TOOL_LOOP,
        message: &format!("{REVISE} SCRIPT:remove_locations"),
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, "33f")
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
        &store, &scope, "33d0",
    )
    .await;
    let session = storyos_application::EditorSessionStore::create_editor_session(&store, &request)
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
    let call = issued(&store, &scope, 0x3120, &ACCEPT_PROPOSAL, input).await;
    let settled = store
        .accept_proposal(&call.envelope, &call.input)
        .await
        .unwrap();
    let accepted = chapter_blocks(&store, &scope, &chapter_id).await;
    let head = chapter_head(&admin, &chapter_id).await;
    let session = request.editor_session_id.as_ref();
    let call = undo_call(&store, &admin, &scope, session, &head, 0x3122).await;
    let undone = matches!(
        undo(&store, &call).await.unwrap().outcome,
        TransitionOutcome::Applied(_)
    );

    assert_eq!(
        (
            row.get::<_, Vec<String>>(/*idx*/ 4),
            matches!(settled.outcome, TransitionOutcome::Applied(_)),
            accepted,
            undone,
            chapter_blocks(&store, &scope, &chapter_id).await,
        ),
        (
            vec!["removal".to_owned()],
            true,
            vec![(before[0].0.clone(), String::new())],
            true,
            before,
        )
    );
}

/// Each Proposal of the Project in order: its kind, the closure of its current Revision, and the
/// kind and resolution of each Operation.
async fn proposals(admin: &Client, scope: &ProjectScope) -> Value {
    let row = admin
        .query_one(
            "SELECT COALESCE(jsonb_agg(jsonb_build_array(proposal.kind, revision.closure,
                      (SELECT jsonb_agg(jsonb_build_array(operation.operation_kind,
                                                          operation.resolution)
                                        ORDER BY operation.operation_id)
                         FROM storyos.proposal_operations AS operation
                        WHERE operation.proposal_id = proposal.proposal_id))
                    ORDER BY proposal.proposal_id), '[]')::text
               FROM storyos.proposals AS proposal
               JOIN storyos.proposal_heads AS head USING (owner_user_id, project_id, proposal_id)
               JOIN storyos.proposal_revisions AS revision
                 ON revision.revision_id = head.current_revision_id
              WHERE proposal.project_id = $1::text::uuid",
            &[&scope.project_id.as_ref()],
        )
        .await
        .unwrap();
    serde_json::from_str(row.get(/*idx*/ 0)).unwrap()
}

/// The Author Undo cases of ADR 0116 (decisions 8, 15, and 16 of #2215). Each case gives the
/// outcome of the Undo, the Chapter after it, and each Proposal of the Project.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn author_undo_of_an_acceptance_with_a_removal() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    let mut readers = Vec::new();
    for (lead, script, case, suffix) in [
        (0x520, REMOVE_LAST, "own", 0x3130),
        (0x528, " SCRIPT:remove_locations", "all", 0x3138),
        (0x530, REMOVE_LAST, "lineage", 0x3140),
        (0x5c8, REMOVE_LAST, "moved", 0x3170),
        (0xaa0, REMOVE_LAST, "earlier", 0x3148),
        (0xb88, REMOVE_LAST, "earlier_moved", 0x3178),
        (
            0xb98,
            " SCRIPT:remove_first_location",
            "placement_gone",
            0x3180,
        ),
        (0xf18, REMOVE_LAST, "derived", 0x3188),
        (0xac8, REMOVE_LAST, "reserved", 0x3190),
        (0xaa8, REMOVE_LAST, "main", 0x3158),
    ] {
        let (mut fixture, run_id, proposal_id) = proposed(&store, &admin, lead, script).await;
        fixture.source_run = run_id;
        let first = match case {
            "earlier" | "earlier_moved" | "derived" => Selection::Removals,
            "placement_gone" | "main" => Selection::One(0),
            _ => Selection::Each,
        };
        assert!(accept(&store, &admin, &fixture, &proposal_id, first, suffix).await);
        let accepted = chapter(&store, &fixture).await;
        if case.starts_with("earlier") || case == "placement_gone" {
            let later = Selection::One(1);
            assert!(accept(&store, &admin, &fixture, &proposal_id, later, suffix + 1).await);
        }
        let session = fixture.writer().0;
        let mut head = chapter_head(&admin, &fixture.chapter_id).await;
        fixture.expect_head(head.clone());
        match case {
            "lineage" => {
                fixture.edit_chapter(&store, 2, "Still, ").await;
                let edited = chapter_head(&admin, &fixture.chapter_id).await;
                let call = undo_call(
                    &store,
                    &admin,
                    &fixture.scope,
                    session.as_ref(),
                    &edited,
                    suffix + 3,
                );
                undo(&store, &call.await).await.unwrap();
                head = chapter_head(&admin, &fixture.chapter_id).await;
            }
            "moved" | "earlier_moved" | "placement_gone" => {
                let edited: Vec<_> = (accepted.iter().enumerate())
                    .map(|(index, _)| {
                        (
                            fixture
                                .block(index + usize::from(case == "placement_gone"))
                                .to_owned(),
                            "Later.".to_owned(),
                        )
                    })
                    .collect();
                head = advance_chapter_head(&admin, &head, &edited).await;
            }
            "derived" => {
                // As `a_drifted_acceptance_undo_places_a_derived_or_a_reversal_proposal`: a
                // closed lineage of the Proposal derives a new Proposal.
                let closed = format!(
                    "UPDATE storyos.proposal_revisions SET closure = 'withdrawn'
                      WHERE proposal_id = '{proposal_id}'::uuid"
                );
                run_without_foreign_keys(&admin, &closed).await;
            }
            "reserved" => {
                fixture.run(&store, &admin, 2, REVISE, Vec::new()).await;
            }
            _ => {}
        }
        let call = undo_call(
            &store,
            &admin,
            &fixture.scope,
            session.as_ref(),
            &head,
            suffix + 2,
        );
        let outcome = match undo(&store, &call.await).await.unwrap().outcome {
            TransitionOutcome::Applied(_) => "Applied".to_owned(),
            other => format!("{other:?}"),
        };
        observed.push((
            case,
            outcome,
            chapter(&store, &fixture).await,
            proposals(&admin, &fixture.scope).await,
        ));
        if case == "own" {
            // The readers of a reopened removal Operation see it as before the Acceptance.
            fixture.expect_head(chapter_head(&admin, &fixture.chapter_id).await);
            let removal = fixture.candidates(&admin).await[3].clone();
            let prefix = CandidateChange::Prefix("Still, ");
            let edit = (fixture.candidate_edit(&store, &admin, &removal, 3, prefix)).await;
            let effect = store.apply_author_edit(&edit).await.unwrap().effect;
            let again = accept(
                &store,
                &admin,
                &fixture,
                &proposal_id,
                Selection::Each,
                suffix + 4,
            )
            .await;
            readers.push((
                format!("{effect:?}"),
                again,
                chapter(&store, &fixture).await == accepted,
            ));
        }
    }

    let sentences = |indices: [usize; 3]| texts(&indices.map(|index| (index, SENTENCES[index])));
    let all = texts(&[0, 1, 2, 3].map(|index| (index, SENTENCES[index])));
    let later = |first: usize| texts(&[first, first + 1, first + 2].map(|index| (index, "Later.")));
    let (r, x, p, a) = ("replacement", "removal", "pending", "applied");
    let edit = |closure: &str, operations: Value| json!(["block_edit", closure, operations]);
    let reopened = json!([edit("open", json!([[r, p], [r, p], [r, p], [x, p]]))]);
    let (applied, unavailable) = ("Applied", "Refused(SourceUnavailable)");
    let expected = [
        ("own", applied, all.clone(), reopened.clone()),
        (
            "all",
            applied,
            all.clone(),
            json!([edit("open", json!([[x, p], [x, p], [x, p], [x, p]]))]),
        ),
        ("lineage", applied, all.clone(), reopened.clone()),
        (
            "moved",
            unavailable,
            later(0),
            json!([edit("open", json!([[r, a], [r, a], [r, a], [x, a]]))]),
        ),
        (
            "earlier",
            applied,
            sentences([0, 1, 2]),
            json!([edit("open", json!([[r, p], [r, p], [r, p], [x, a]]))]),
        ),
        (
            "earlier_moved",
            applied,
            later(0),
            json!([
                edit("open", json!([[r, p], [r, a], [r, p], [x, a]])),
                ["reversal", "open", [[r, p]]]
            ]),
        ),
        (
            "placement_gone",
            unavailable,
            later(1),
            json!([edit("open", json!([[x, a], [r, a], [r, p], [r, p]]))]),
        ),
        (
            "derived",
            applied,
            all.clone(),
            json!([
                edit("withdrawn", json!([[r, p], [r, p], [r, p], [x, a]])),
                edit("open", json!([[x, p]]))
            ]),
        ),
        (
            "reserved",
            applied,
            all.clone(),
            json!([
                edit("open", json!([[r, a], [r, a], [r, a], [x, a]])),
                edit("open", json!([[r, p], [r, p], [r, p]]))
            ]),
        ),
        ("main", applied, all, reopened),
    ]
    .map(|(case, outcome, chapter, proposals)| (case, outcome.to_owned(), chapter, proposals));
    assert_eq!(observed, expected);
    // After the Undo, the reopened removal is no candidate to edit, and its second Acceptance
    // removes the Block again.
    assert_eq!(
        readers,
        [("Refused { reason: TargetMismatch }".to_owned(), true, true)]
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

/// A record of before a43f7b49 names its candidate in `candidate_target`. The empty text of that
/// candidate stays the refusal `empty_candidate` (decision 12 of #2215).
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_retained_candidate_target_keeps_the_refusal_of_an_empty_candidate() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (mut fixture, run_id, proposal_id) = proposed(&store, &admin, 0xf28, REMOVE_LAST).await;
    fixture.source_run = run_id;
    let reference = fixture.candidates(&admin).await[1].clone();
    let target = json!(reference.candidate_target().unwrap());
    let message = format!("{REVISE} SCRIPT:empty_revision");
    let run_id = fixture.admit(&store, 2, &message, Vec::new()).await;
    // The record form of before a43f7b49: the Chapter request with the candidate target and its
    // Block, and no passage target or reference.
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

    assert_eq!(
        (
            propose_edit_calls(&admin, &run_id).await[0][2].clone(),
            read(&store, &fixture, &proposal_id).await.1[1].2.clone(),
        ),
        (
            json!("empty_candidate"),
            SECOND_PROSE_CHANGE_TEXT.to_owned()
        )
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
    let input = steering(&store, scope, 0xd4e0, &steered, help, Some(removals)).await;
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
