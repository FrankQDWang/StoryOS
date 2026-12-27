//! Author Undo of a chain of Forward actions on one Chapter (ADR 0067). Each Undo takes the
//! Author Undo Frontier and the current Chapter Head, as the Web Client does.

use crate::statement_cache::Client;
use storyos_application::{
    AcceptProposalInput, EditorSessionId, ProjectScope, UndoEditor, UndoLatestAuthorActionInput,
    UndoLatestAuthorActionSettlement, UndoRecords, open_project,
};
use storyos_core::{AcceptanceTargetResolution, TransitionOutcome, UndoLatestAuthorActionConflict};

use super::undo_wait::undo_of_the_tree_command;
use crate::PostgresProjectReader;
use crate::shared_tests::create_volume_authority::{NamedEdit, apply_named_edit};

use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_acceptance::{
    ACCEPT_PROPOSAL, accept_proposal, acceptable_proposal,
};
use crate::shared_tests::command_sequence_agent_run::seed_run;
use crate::shared_tests::command_sequence_proposal_decision::{
    REJECT_PROPOSAL_OPERATIONS, pending_proposal, reject_proposal_operations,
};
use crate::shared_tests::command_sequence_secondary_operation::{
    PRIMARY_TEXT, chapter_blocks, earlier_base_proposal, proposal_head,
};
use crate::shared_tests::command_sequence_structure::{
    set_current_chapter_call, update_chapter_call,
};
use crate::shared_tests::command_sequence_support::{issued, stores, two_chapter_writer};
use crate::shared_tests::command_sequence_undo::{
    edit_in_chapter_of, issued_undo, latest_forward, resulting_revision, session_chapter_head, undo,
};
use crate::shared_tests::set_current_chapter_authority::open_session;

/// One Author Edit that inserts `text` at the start of the Chapter of the Editor Session.
async fn edit(
    store: &PostgresProjectReader,
    admin: &Client,
    scope: &ProjectScope,
    session: &str,
    suffix: u16,
    text: &str,
) -> u64 {
    let chapter_id = session_chapter(admin, session).await;
    let head = session_chapter_head(admin, session).await;
    apply_named_edit(
        store,
        scope,
        NamedEdit {
            editor_session_id: session,
            chapter_id: &chapter_id,
            expected_revision_id: &head,
            suffix: &format!("{suffix:04x}"),
            local_intent_sequence: u64::from(suffix),
            text,
            proposal_target: None,
        },
    )
    .await;
    latest_forward(admin, scope).await
}

/// One Author Undo with the current Author Undo Frontier and the current Chapter Head.
async fn undo_latest(
    store: &PostgresProjectReader,
    admin: &Client,
    scope: &ProjectScope,
    session: &str,
    suffix: u16,
) -> UndoLatestAuthorActionSettlement {
    let input = UndoLatestAuthorActionInput {
        editor: Some(UndoEditor {
            editor_session_id: EditorSessionId::new(session),
            expected_authoritative_revision_id: session_chapter_head(admin, session).await,
        }),
        expected_author_undo_frontier_sequence: latest_forward(admin, scope).await,
    };
    let call = issued_undo(store, scope, suffix, input).await;
    undo(store, &call).await.unwrap()
}

/// The compensated source of an applied Author Undo and the Frontier after it. A Reversal
/// Proposal is not a Compensation.
fn compensated(settlement: UndoLatestAuthorActionSettlement) -> (u64, Option<u64>) {
    match settlement.outcome {
        TransitionOutcome::Applied(applied)
            if !matches!(applied.records, UndoRecords::ReversalRequired { .. }) =>
        {
            (
                applied.source_sequence,
                applied.author_undo_frontier_sequence,
            )
        }
        other => panic!("the Undo must compensate, got {other:?}"),
    }
}

async fn session_chapter(admin: &Client, session: &str) -> String {
    admin
        .query_one(
            "SELECT chapter_object_id::text FROM storyos.editor_session_base_snapshots
              WHERE editor_session_id = $1::text::uuid",
            &[&session],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0)
}

/// The payload and the ordered Block identities of the Head of the Chapter of the session.
async fn chapter_content(admin: &Client, session: &str) -> (String, Vec<String>) {
    let head = session_chapter_head(admin, session).await;
    let payload: String = admin
        .query_one(
            "SELECT convert_from(payload.canonical_bytes, 'UTF8')
               FROM storyos.authoritative_revisions AS revision
               JOIN storyos.authoritative_payloads AS payload
                 ON (payload.owner_user_id, payload.project_id, payload.payload_id) =
                    (revision.owner_user_id, revision.project_id, revision.payload_id)
              WHERE revision.revision_id = $1::text::uuid",
            &[&head],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    let blocks = admin
        .query(
            "SELECT manuscript_block_id::text FROM storyos.manuscript_revision_members
              WHERE revision_id = $1::text::uuid ORDER BY block_order",
            &[&head],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| row.get(/*idx*/ 0))
        .collect();
    (payload, blocks)
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn author_undo_reverses_three_prose_edits_in_reverse_order() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, _chapter_a, _chapter_b, _revision_b, session) =
        two_chapter_writer(&store, /*base*/ 0xa700).await;
    let before = chapter_content(&admin, &session).await;
    let prior_frontier = latest_forward(&admin, &scope).await;
    let first = edit(
        &store, &admin, &scope, &session, /*suffix*/ 0xa709, "one ",
    )
    .await;
    let second = edit(
        &store, &admin, &scope, &session, /*suffix*/ 0xa70a, "two ",
    )
    .await;
    let third = edit(
        &store, &admin, &scope, &session, /*suffix*/ 0xa70b, "three ",
    )
    .await;

    let mut steps = Vec::new();
    for suffix in [0xa70c, 0xa70d, 0xa70e] {
        steps.push(compensated(
            undo_latest(&store, &admin, &scope, &session, suffix).await,
        ));
    }

    assert_eq!(
        (steps, chapter_content(&admin, &session).await),
        (
            vec![
                (third, Some(second)),
                (second, Some(first)),
                (first, Some(prior_frontier)),
            ],
            before
        )
    );
}

/// A new edit after an Undo, and the Undo of that edit, do not stop the earlier chain.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn author_undo_continues_after_a_later_edit_is_also_undone() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, _chapter_a, _chapter_b, _revision_b, session) =
        two_chapter_writer(&store, /*base*/ 0xa720).await;
    let before = chapter_content(&admin, &session).await;
    let first = edit(
        &store, &admin, &scope, &session, /*suffix*/ 0xa729, "one ",
    )
    .await;
    let second = edit(
        &store, &admin, &scope, &session, /*suffix*/ 0xa72a, "two ",
    )
    .await;
    let undo_second =
        compensated(undo_latest(&store, &admin, &scope, &session, /*suffix*/ 0xa72b).await);
    let third = edit(
        &store, &admin, &scope, &session, /*suffix*/ 0xa72c, "three ",
    )
    .await;
    let undo_third =
        compensated(undo_latest(&store, &admin, &scope, &session, /*suffix*/ 0xa72d).await);
    let undo_first =
        compensated(undo_latest(&store, &admin, &scope, &session, /*suffix*/ 0xa72e).await);

    assert_eq!(
        (
            [undo_second.0, undo_third.0, undo_first.0],
            chapter_content(&admin, &session).await
        ),
        ([second, third, first], before)
    );
}

/// A Rejection between two prose edits goes back in its turn, and the earlier edit after it.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn author_undo_takes_a_rejection_between_two_prose_edits_back() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, input) = pending_proposal(&store, &admin, /*base*/ 0xa740).await;
    let session = input.editor_session_id.as_ref().to_owned();
    let before = chapter_content(&admin, &session).await;
    let first = edit(
        &store, &admin, &scope, &session, /*suffix*/ 0xa74a, "one ",
    )
    .await;
    let rejection = issued(
        &store,
        &scope,
        /*suffix*/ 0xa74b,
        &REJECT_PROPOSAL_OPERATIONS,
        input,
    )
    .await;
    reject_proposal_operations(&store, &rejection)
        .await
        .unwrap();
    let rejected = latest_forward(&admin, &scope).await;
    let second = edit(
        &store, &admin, &scope, &session, /*suffix*/ 0xa74c, "two ",
    )
    .await;
    let mut undone = Vec::new();
    for suffix in [0xa74d, 0xa74e, 0xa74f] {
        undone.push(compensated(undo_latest(&store, &admin, &scope, &session, suffix).await).0);
    }

    assert_eq!(
        (undone, chapter_content(&admin, &session).await),
        (vec![second, rejected, first], before)
    );
}

/// An Acceptance in the chain is compensated after the Undo of a later edit of its Chapter.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn author_undo_compensates_an_acceptance_after_the_undo_of_a_later_edit() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, input, _chapter_a_head) =
        acceptable_proposal(&store, &admin, /*base*/ 0xa760).await;
    let run_id: String = admin
        .query_one(
            "SELECT source_run_id::text FROM storyos.proposals WHERE proposal_id = $1::text::uuid",
            &[&input.proposal_id],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    seed_run(&admin, &scope, &run_id, "completed").await;
    let session = input.editor_session_id.as_ref().to_owned();
    let call = issued(
        &store,
        &scope,
        /*suffix*/ 0xa769,
        &ACCEPT_PROPOSAL,
        input,
    )
    .await;
    // The writer Editor Session edits the accepted Chapter B, as an author who accepts in the
    // Chapter does.
    edit_in_chapter_of(
        &admin,
        &session,
        &call.input.expected_authoritative_revision_id,
    )
    .await;
    let before = chapter_content(&admin, &session).await;
    accept_proposal(&store, &call).await.unwrap();
    let accepted = resulting_revision(&admin, &call.envelope.ids.receipt_id).await;
    edit_in_chapter_of(&admin, &session, &accepted).await;
    let acceptance = latest_forward(&admin, &scope).await;
    let second = edit(
        &store, &admin, &scope, &session, /*suffix*/ 0xa76a, "two ",
    )
    .await;
    let undo_second =
        compensated(undo_latest(&store, &admin, &scope, &session, /*suffix*/ 0xa76b).await);
    let undo_acceptance =
        compensated(undo_latest(&store, &admin, &scope, &session, /*suffix*/ 0xa76c).await);

    assert_eq!(
        (
            undo_second.0,
            undo_acceptance.0,
            chapter_content(&admin, &session).await
        ),
        (second, acceptance, before)
    );
}

/// An Acceptance on an earlier base replaces the target Block of the current head and records
/// that head. Its Undo restores that head, not the base of the Proposal.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn author_undo_of_an_earlier_base_acceptance_restores_the_head_that_it_replaced() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (proposal, _earlier) = earlier_base_proposal(&store, &admin, /*base*/ 0x8ae0).await;
    let head = chapter_blocks(&store, &proposal.scope, &proposal.chapter_id).await;
    let (proposal_revision_id, validation_receipt_id) =
        proposal_head(&admin, &proposal.proposal_id).await;
    let call = issued(
        &store,
        &proposal.scope,
        /*suffix*/ 0x8ae9,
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
    let resolution = match accept_proposal(&store, &call).await.unwrap().outcome {
        TransitionOutcome::Applied(applied) => applied.effect,
        other => panic!("the Acceptance must apply, got {other:?}"),
    };
    let receipt = admin
        .query_one(
            "SELECT acceptance.applied_authoritative_revision_id::text,
                    acceptance.target_resolution, domain.prior_heads::text[]
               FROM storyos.acceptance_receipts AS acceptance
               JOIN storyos.domain_receipts AS domain
                 ON domain.receipt_id = acceptance.acceptance_receipt_id
              WHERE acceptance.acceptance_receipt_id = $1::text::uuid",
            &[&call.envelope.ids.receipt_id],
        )
        .await
        .map(|row| {
            (
                row.get::<_, String>(/*idx*/ 0),
                row.get::<_, String>(/*idx*/ 1),
                row.get::<_, Vec<String>>(/*idx*/ 2),
            )
        })
        .unwrap();
    let accepted = chapter_blocks(&store, &proposal.scope, &proposal.chapter_id).await;
    let acceptance = latest_forward(&admin, &proposal.scope).await;
    let undone = compensated(
        undo_latest(
            &store,
            &admin,
            &proposal.scope,
            &proposal.editor_session_id,
            /*suffix*/ 0x8aea,
        )
        .await,
    );

    let mut replaced = head.clone();
    replaced[0].1 = PRIMARY_TEXT.to_owned();
    let expected_head = proposal.chapter_revision_id.clone();
    assert_eq!(
        (
            resolution,
            receipt,
            accepted,
            undone.0,
            chapter_blocks(&store, &proposal.scope, &proposal.chapter_id).await,
        ),
        (
            AcceptanceTargetResolution::BlockReplacement,
            (
                expected_head.clone(),
                "block_replacement".to_owned(),
                vec![expected_head],
            ),
            replaced,
            acceptance,
            head,
        )
    );
}

/// The creation of a Chapter and a text in it go back one after the other. The second Undo opens the
/// earlier Chapter again, with its text, in each of the two Editor Sessions on the new one.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn author_undo_takes_a_text_and_the_creation_of_its_chapter_back() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let call = set_current_chapter_call(&store, /*base*/ 0x1a90).await;
    let scope = &call.envelope.project_scope;
    let session = call.input.editor_session_id.as_ref();
    let earlier = (
        call.input.expected_current_chapter_id.clone(),
        chapter_content(&admin, session).await,
    );
    let opened = store.set_current_chapter(&call.envelope, &call.input).await;
    assert!(opened.is_ok(), "{opened:?}");
    let other = open_session(&store, scope, "1a9d").await;
    let new_chapter = chapter_content(&admin, session).await;
    assert_eq!(chapter_content(&admin, &other).await, new_chapter);
    let created = latest_forward(&admin, scope).await;
    let edited = edit(&store, &admin, scope, session, 0x1a9a, "x").await;

    let first = compensated(undo_latest(&store, &admin, scope, session, 0x1a9b).await);
    let after_first = (first, chapter_content(&admin, session).await);
    let second = compensated(undo_latest(&store, &admin, scope, session, 0x1a9c).await);
    let project = open_project(&store, scope).await.unwrap().unwrap().project;

    assert_eq!(after_first, ((edited, Some(created)), new_chapter));
    assert_eq!(second.0, created);
    assert_eq!(
        project
            .current_chapter_id
            .map(|chapter| chapter.as_ref().to_owned()),
        Some(earlier.0.clone())
    );
    for session in [session, &other] {
        let open = (
            session_chapter(&admin, session).await,
            chapter_content(&admin, session).await,
        );
        assert_eq!(open, earlier);
    }
}

/// A stale Undo is a conflict. Its Admission names the Chapter and the Revision of the latest open
/// action, also when the Editor Session is in another Chapter.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_stale_undo_records_the_chapter_of_the_latest_open_text() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_a, _chapter_b, revision_b, session) =
        two_chapter_writer(&store, /*base*/ 0x1e00).await;
    let edited = edit(&store, &admin, &scope, &session, 0x1e09, "x").await;
    let revision_a = session_chapter_head(&admin, &session).await;
    edit_in_chapter_of(&admin, &session, &revision_b).await;
    let input = UndoLatestAuthorActionInput {
        editor: Some(UndoEditor {
            editor_session_id: EditorSessionId::new(&session),
            expected_authoritative_revision_id: revision_b,
        }),
        expected_author_undo_frontier_sequence: edited - 1,
    };
    let call = issued_undo(&store, &scope, /*suffix*/ 0x1e0a, input).await;
    let outcome = undo(&store, &call).await.unwrap().outcome;
    let admission = admin
        .query_one(
            "SELECT chapter_object_id::text, expected_authoritative_revision_id::text
               FROM storyos.author_command_admissions
              WHERE author_command_admission_id = $1::text::uuid",
            &[&call.envelope.ids.author_command_admission_id],
        )
        .await
        .unwrap();

    assert!(
        matches!(
            outcome,
            TransitionOutcome::Conflicted(UndoLatestAuthorActionConflict::FrontierMismatch)
        ),
        "{outcome:?}"
    );
    assert_eq!(
        [admission.get::<_, String>(0), admission.get::<_, String>(1)],
        [chapter_a, revision_a]
    );
}

/// A stale Undo is a conflict also when the latest open action has a damaged place. Only the Undo of
/// that action needs the place.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_damaged_place_of_a_chapter_does_not_change_the_answer_of_a_stale_undo() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let base = 0x13f0;
    let rename = update_chapter_call(&store, base).await;
    store
        .update_chapter(&rename.envelope, &rename.input)
        .await
        .unwrap();
    let damaged = admin
        .execute(
            "UPDATE storyos.project_activity_event_payloads
                SET payload = jsonb_set(payload, '{prior_order}', to_jsonb('99999999999999999999'::text))
              WHERE receipt_id = $1::text::uuid",
            &[&rename.envelope.ids.receipt_id],
        )
        .await;
    assert_eq!(damaged.unwrap(), 1);
    let scope = &rename.envelope.project_scope;
    let call = undo_of_the_tree_command(&store, &admin, scope, base).await;
    let mut stale = call.input.clone();
    stale.expected_author_undo_frontier_sequence -= 1;
    let stale = issued_undo(&store, scope, base + 12, stale).await;

    let outcome = undo(&store, &stale).await.unwrap().outcome;
    assert!(
        matches!(
            outcome,
            TransitionOutcome::Conflicted(UndoLatestAuthorActionConflict::FrontierMismatch)
        ),
        "{outcome:?}"
    );
    let failed = undo(&store, &call).await.unwrap_err();
    assert!(format!("{failed:?}").contains("PosOverflow"), "{failed:?}");
}
