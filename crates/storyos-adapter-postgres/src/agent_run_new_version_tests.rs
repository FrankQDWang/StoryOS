//! A `propose_edit` change of a Block with an open suggestion gives a new version of that
//! suggestion in its Proposal, with no Selection Reference (issue 2641, ADR 0117).

use serde_json::{Value, json};
use storyos_application::{RejectProposalOperationsInput, RejectionNote, RunPlace};
use storyos_core::{AuthorEditPrimitive, PROSE_CHANGE_TEXT, TransitionOutcome};

use super::removal_tests::{
    Selection, TOOL_LOOP, accept, chapter, chapter_head, decision_input, proposal_of, read, texts,
};
use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_finish_rule::conversation_of;
use crate::shared_tests::agent_run_propose_edit::{REVISE, opened, propose_edit_calls};
use crate::shared_tests::agent_run_propose_edit_revise::{CandidateChange, Fixture, SENTENCES};
use crate::shared_tests::agent_run_steering::{
    AuthorAction, AuthorAt, Moment, cancellation, settle, steering, step_references,
};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_acceptance::{ACCEPT_PROPOSAL, advance_chapter_head};
use crate::shared_tests::command_sequence_proposal_decision::REJECT_PROPOSAL_OPERATIONS;
use crate::shared_tests::command_sequence_proposal_undo_chain::undo_call;
use crate::shared_tests::command_sequence_support::{issued, stores};
use crate::shared_tests::command_sequence_undo::{latest_forward, undo};
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::model_gateway::Admission;
use crate::shared_tests::open_blocks::changed;
use crate::shared_tests::test_leads::lead_prefix;
use crate::statement_cache::Client;

/// The script whose Run makes its call again after a refusal and a read of the Blocks that it names.
const CHANGE_AGAIN: &str = "reread_changed SCRIPT:propose_block";

const AGAIN: &str = " Keep the voice consistent.";

/// Each Proposal of the Project in order: the count of its Revisions, and the Block, the kind,
/// the text, and the resolution of each Operation in Block order.
async fn suggestions(admin: &Client, fixture: &Fixture) -> Value {
    let blocks: Vec<&str> = (0..SENTENCES.len()).map(|i| fixture.block(i)).collect();
    json_of(
        admin,
        "SELECT COALESCE(jsonb_agg(jsonb_build_array(
                  (SELECT count(*) FROM storyos.proposal_revisions AS revision
                    WHERE revision.proposal_id = proposal.proposal_id),
                  (SELECT jsonb_agg(jsonb_build_array(
                            array_position($2::text[], operation.manuscript_block_id::text) - 1,
                            operation.operation_kind, operation.candidate_text,
                            operation.resolution)
                          ORDER BY array_position($2::text[], operation.manuscript_block_id::text))
                     FROM storyos.proposal_operations AS operation
                    WHERE operation.proposal_id = proposal.proposal_id))
                  ORDER BY proposal.proposal_id), '[]')::text
           FROM storyos.proposals AS proposal
          WHERE proposal.project_id = $1::text::uuid",
        &[&fixture.scope.project_id.as_ref(), &blocks],
    )
    .await
}

/// A pending replacement of Block `block`.
fn waits(block: usize, text: &str) -> Value {
    json!([block, "replacement", text, "pending"])
}

/// The message that gets one call with a change of each of `blocks`.
fn change(fixture: &Fixture, script: &str, blocks: &[usize]) -> String {
    let ids: Vec<&str> = blocks.iter().map(|block| fixture.block(*block)).collect();
    format!("Another version. SCRIPT:{script} {}", ids.join(" "))
}

/// Completes a Run in a new Conversation that changes `blocks`, with no reference.
async fn propose(
    store: &PostgresProjectReader,
    admin: &Client,
    fixture: &Fixture,
    offset: u16,
    script: &str,
    blocks: &[usize],
) -> String {
    let message = change(fixture, script, blocks);
    fixture
        .run(store, admin, offset, &message, Vec::new())
        .await
}

/// The outcome kind of each location of the last call of the Run that made a Proposal.
async fn outcomes(admin: &Client, run_id: &str) -> Value {
    json_of(
        admin,
        "SELECT jsonb_path_query_array(payload, '$.proposed_edit.locations[*].outcome.kind')::text
           FROM storyos.model_attempts
          WHERE run_id = $1::text::uuid AND payload ? 'proposed_edit'",
        &[&run_id],
    )
    .await
}

fn stale() -> Value {
    changed(0, "stale_candidate", "Chapter 1, block 2")
}

/// Criteria 2 and 6: the new version of one of three suggestions of a Proposal leaves the other
/// two, and a message with a reference to the suggestion and one without it give one result.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_new_version_of_one_of_three_suggestions_takes_its_place_with_and_without_a_reference() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    for (lead, referenced) in [(0xe91, false), (0x479, true)] {
        let mut fixture = Fixture::chapter(&store, &admin, lead, TOOL_LOOP).await;
        fixture.source_run =
            propose(&store, &admin, &fixture, 1, "propose_block", &[1, 2, 3]).await;
        let run_id = if referenced {
            let reference = fixture.candidates(&admin).await.remove(1);
            fixture
                .run(&store, &admin, 2, REVISE, vec![reference])
                .await
        } else {
            propose(&store, &admin, &fixture, 2, "propose_block", &[2]).await
        };
        observed.push((
            propose_edit_calls(&admin, &run_id).await,
            outcomes(&admin, &run_id).await,
            suggestions(&admin, &fixture).await,
        ));
    }

    let new_version = format!("{PROSE_CHANGE_TEXT}{AGAIN}");
    let expected = (
        vec![opened(0)],
        json!(["revised"]),
        json!([[
            2,
            [
                waits(1, PROSE_CHANGE_TEXT),
                waits(2, &new_version),
                waits(3, PROSE_CHANGE_TEXT)
            ]
        ]]),
    );
    assert_eq!(observed, vec![expected.clone(), expected]);
}

/// Criteria 3 and 5: one call gives a new version of a suggestion of each of two Proposals and
/// opens a Block with no suggestion. A new version can also change a replacement to a removal, and
/// a removal to a replacement.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn one_call_changes_suggestions_of_two_proposals_and_a_free_block() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let fixture = Fixture::chapter(&store, &admin, 0x599, TOOL_LOOP).await;
    propose(&store, &admin, &fixture, 1, "propose_block", &[1, 2]).await;
    propose(&store, &admin, &fixture, 2, "propose_block", &[3]).await;
    let mut observed = Vec::new();
    for (offset, script, blocks) in [
        (3, "propose_block", vec![3, 0, 1]),
        (4, "remove_block", vec![1]),
        (5, "propose_block", vec![1]),
    ] {
        let run_id = propose(&store, &admin, &fixture, offset, script, &blocks).await;
        observed.push((
            outcomes(&admin, &run_id).await,
            suggestions(&admin, &fixture).await,
        ));
    }

    let first = PROSE_CHANGE_TEXT;
    let again = format!("{first}{AGAIN}");
    let after = |revisions: u64, second: Value| {
        json!([
            [revisions, [second, waits(2, first)]],
            [2, [waits(3, &again)]],
            [1, [waits(0, first)]]
        ])
    };
    assert_eq!(
        observed,
        [
            (
                json!(["opened", "revised", "revised"]),
                after(2, waits(1, &again))
            ),
            (
                json!(["revised"]),
                after(3, json!([1, "removal", "", "pending"]))
            ),
            (json!(["revised"]), after(4, waits(1, first))),
        ]
    );
}

/// The author decides the Operations of `selection` of `proposal_id`.
async fn decide(
    store: &PostgresProjectReader,
    admin: &Client,
    fixture: &Fixture,
    (decision, suffix): (&str, u16),
    proposal_id: &str,
    selection: Selection,
) -> AuthorAction {
    let (revision, receipt, operations, head) =
        decision_input(admin, fixture, proposal_id, selection).await;
    let editor_session_id = fixture.writer().0;
    let (scope, proposal_id) = (&fixture.scope, proposal_id.to_owned());
    if decision == "accept" {
        let input = storyos_application::AcceptProposalInput {
            editor_session_id,
            proposal_id,
            proposal_revision_id: revision,
            validation_receipt_id: receipt,
            selected_operation_ids: operations,
            expected_authoritative_revision_id: head,
        };
        return AuthorAction::Accept(Box::new(
            issued(store, scope, suffix, &ACCEPT_PROPOSAL, input).await,
        ));
    }
    let input = RejectProposalOperationsInput {
        editor_session_id,
        proposal_id,
        proposal_revision_id: revision,
        selected_pending_operation_ids: operations,
        expected_authoritative_revision_id: head,
        rejection_note: RejectionNote::Omitted,
    };
    AuthorAction::Reject(Box::new(
        issued(store, scope, suffix, &REJECT_PROPOSAL_OPERATIONS, input).await,
    ))
}

/// Criterion 4: an edit of the author before the request is in the text that the model reads.
/// After the request read the suggestion, an edit or a decision of the author on it refuses the
/// change, and the text and the decision of the author stay. An edit or a decision of another
/// suggestion of the Proposal, and an edit of another paragraph, do not refuse it.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_change_of_the_author_on_the_suggestion_during_the_request_stays_and_refuses_the_call() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut fixture = Fixture::chapter(&store, &admin, 0x67f, TOOL_LOOP).await;
    fixture.source_run = propose(&store, &admin, &fixture, 1, "propose_block", &[1, 2, 3]).await;
    let proposal_id = proposal_of(&admin, &fixture.source_run).await;
    let mut observed = Vec::new();
    for (offset, case) in [
        (2, "edit"),
        (3, "edit_other"),
        (4, "accept_other"),
        (5, "edit_chapter"),
        (6, "reject"),
    ] {
        fixture.expect_head(chapter_head(&admin, &fixture.chapter_id).await);
        let prefix = CandidateChange::Prefix("Still, ");
        let references = fixture.candidates(&admin).await;
        let action = match case {
            "edit" | "edit_other" => {
                let (reference, sequence) = match case {
                    "edit" => (&references[0], 2),
                    _ => (&references[1], 3),
                };
                let edit =
                    (fixture.candidate_edit(&store, &admin, reference, sequence, prefix)).await;
                AuthorAction::Edit(Box::new(edit))
            }
            "accept_other" => {
                let (decision, one) = (("accept", 0x2a50), Selection::One(1));
                decide(&store, &admin, &fixture, decision, &proposal_id, one).await
            }
            "reject" => {
                let (decision, one) = (("reject", 0x2a60), Selection::One(0));
                decide(&store, &admin, &fixture, decision, &proposal_id, one).await
            }
            _ => {
                let primitive = AuthorEditPrimitive::ReplaceBlockSelection {
                    manuscript_block_id: fixture.block(0).to_owned(),
                    from: 0,
                    to: 0,
                    text: "Soon, ".to_owned(),
                };
                let edit = fixture.chapter_edit(&store, 4, vec![primitive]).await;
                AuthorAction::Edit(Box::new(edit))
            }
        };
        let message = change(&fixture, "propose_block", &[1]);
        let run_id = fixture.admit(&store, offset, &message, Vec::new()).await;
        let author = AuthorAt::new(&store, Moment::DuringRequest(1), action);
        (settle(&store, &admin, &fixture.scope, &run_id, &author).await).unwrap();
        observed.push((
            case,
            propose_edit_calls(&admin, &run_id).await,
            suggestions(&admin, &fixture).await,
        ));
    }

    let first = PROSE_CHANGE_TEXT;
    let edited = format!("Still, {first}");
    let version = |count: usize| format!("{edited}{}", AGAIN.repeat(count));
    let other = |resolution: &str| json!([2, "replacement", edited, resolution]);
    let last = waits(3, first);
    assert_eq!(
        observed,
        [
            (
                "edit",
                vec![stale()],
                json!([[2, [waits(1, &edited), waits(2, first), last]]])
            ),
            (
                "edit_other",
                vec![opened(0)],
                json!([[4, [waits(1, &version(1)), other("pending"), last]]])
            ),
            (
                "accept_other",
                vec![opened(0)],
                json!([[5, [waits(1, &version(2)), other("applied"), last]]])
            ),
            (
                "edit_chapter",
                vec![opened(0)],
                json!([[6, [waits(1, &version(3)), other("applied"), last]]])
            ),
            (
                "reject",
                vec![stale()],
                json!([[
                    6,
                    [
                        json!([1, "replacement", version(3), "rejected"]),
                        other("applied"),
                        last
                    ]
                ]])
            ),
        ]
    );
}

/// Criterion 4: the author changes one of two suggestions of a Proposal after the Run read them, and the Host
/// refuses the whole call one time. When the author changes it again after the new read, the next call
/// gives the other one its new version, and the text of the author stays.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_stale_suggestion_does_not_refuse_the_new_version_of_another_one_of_its_proposal() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut fixture = Fixture::chapter(&store, &admin, 0xc08, TOOL_LOOP).await;
    fixture.source_run = propose(&store, &admin, &fixture, 1, "propose_block", &[1, 2, 3]).await;
    let reference = fixture.candidates(&admin).await.remove(0);
    let prefix = || CandidateChange::Prefix("Still, ");
    let edit = (fixture.candidate_edit(&store, &admin, &reference, 2, prefix())).await;
    let message = change(&fixture, CHANGE_AGAIN, &[1, 2]);
    // The suggestions of the first request are the ones of the admission.
    let run_id = fixture.admit(&store, 2, &message, Vec::new()).await;
    store.apply_author_edit(&edit).await.unwrap();
    let reference = fixture.candidates(&admin).await.remove(0);
    let edit = (fixture.candidate_edit(&store, &admin, &reference, 3, prefix())).await;
    let action = AuthorAction::Edit(Box::new(edit));
    let author = AuthorAt::new(&store, Moment::DuringRequest(3), action);
    (settle(&store, &admin, &fixture.scope, &run_id, &author).await).unwrap();

    let first = PROSE_CHANGE_TEXT;
    let stays = waits(1, &format!("Still, Still, {first}"));
    let version = waits(2, &format!("{first}{AGAIN}"));
    let reasons = json_of(
        &admin,
        "SELECT jsonb_path_query_array(payload, '$.proposed_edit.locations[*].outcome.reason')::text
           FROM storyos.model_attempts
          WHERE run_id = $1::text::uuid AND payload ? 'proposed_edit'",
        &[&run_id],
    )
    .await;
    assert_eq!(
        (
            outcomes(&admin, &run_id).await,
            reasons,
            suggestions(&admin, &fixture).await,
        ),
        (
            json!(["refused", "revised"]),
            json!(["stale_candidate"]),
            json!([[4, [stays, version, waits(3, first)]]]),
        )
    );
    assert_eq!(propose_edit_calls(&admin, &run_id).await[0], stale());
}

/// The author stops a Run after its Proposal opened. The next message in the Conversation gets the
/// stopped turn, and its call gives the suggestion of that turn a new version (issue 2656).
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_message_after_a_stop_changes_the_suggestion_of_the_stopped_turn() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let lead = 0xf28;
    let fixture = Fixture::chapter(&store, &admin, lead, TOOL_LOOP).await;
    let message = "Revise this passage: keep the voice. SCRIPT:propose_alone";
    let stopped = fixture.admit(&store, 1, message, Vec::new()).await;
    let stop = cancellation(&store, &fixture.scope, 0x2af0, &stopped).await;
    let action = AuthorAction::Cancel(Box::new(stop));
    let author = AuthorAt::new(&store, Moment::BeforeRequest(2), action);
    let _fenced = settle(&store, &admin, &fixture.scope, &stopped, &author).await;
    let next = Admission {
        message: &change(&fixture, "propose_block", &[1]),
        conversation: conversation_of(&lead_prefix(lead, 1)),
        ..Default::default()
    }
    .admit(
        &store,
        &fixture.scope,
        &fixture.chapter_id,
        &lead_prefix(lead, 2),
    )
    .await;
    crate::shared_tests::agent_run_propose_edit::complete(&store, &admin, &fixture.scope, &next)
        .await;

    let turns = json_of(
        &admin,
        "SELECT ((payload #>> '{wire,serialized_payload}')::jsonb #> '{earlier_turns,turns}')::text
           FROM storyos.model_attempts
          WHERE run_id = $1::text::uuid AND decision_position = 0 AND attempt_role = 'decision'",
        &[&next],
    )
    .await;
    let other = "Keep the second block voice in this passage.";
    let version = format!("{other}{AGAIN}");
    let open = [0, 1, 2, 3].map(|block| match block {
        0 => waits(0, PROSE_CHANGE_TEXT),
        1 => waits(1, &version),
        _ => waits(block, other),
    });
    assert_eq!(
        (
            turns,
            outcomes(&admin, &next).await,
            suggestions(&admin, &fixture).await,
        ),
        (
            json!([[["author", message], ["no_answer", "stopped"]]]),
            json!(["revised"]),
            json!([[2, open]]),
        )
    );
}

/// Criterion 7: 接受, 拒绝, and ⌘Z work on the text of the new version, also after a new version
/// that removes the Block. A request after the decision opens a new suggestion.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_decisions_and_the_undo_of_the_author_work_on_the_new_version() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut fixture = Fixture::chapter(&store, &admin, 0x797, TOOL_LOOP).await;
    fixture.source_run = propose(&store, &admin, &fixture, 1, "propose_block", &[1, 2]).await;
    propose(&store, &admin, &fixture, 2, "propose_block", &[1]).await;
    propose(&store, &admin, &fixture, 3, "remove_block", &[2]).await;
    let proposal_id = proposal_of(&admin, &fixture.source_run).await;
    let session = fixture.writer().0;
    let mut observed = Vec::new();
    for (decision, suffix, undo_suffix) in [("accept", 0x2a70, 0x2a90), ("reject", 0x2aa0, 0x2ab0)]
    {
        let (decided_by, each) = ((decision, suffix), Selection::Each);
        settle_decision(&store, &admin, &fixture, decided_by, &proposal_id, each).await;
        let decided = chapter(&store, &fixture).await;
        let head = chapter_head(&admin, &fixture.chapter_id).await;
        let scope = &fixture.scope;
        let call = undo_call(&store, &admin, scope, session.as_ref(), &head, undo_suffix).await;
        let undone = undo(&store, &call).await.unwrap().outcome;
        observed.push((
            decision,
            decided,
            matches!(undone, TransitionOutcome::Applied(_)),
            chapter(&store, &fixture).await,
            suggestions(&admin, &fixture).await[0][1].clone(),
        ));
    }
    let each = Selection::Each;
    assert!(accept(&store, &admin, &fixture, &proposal_id, each, 0x2ac0).await);
    propose(&store, &admin, &fixture, 4, "propose_block", &[1]).await;

    let version = format!("{PROSE_CHANGE_TEXT}{AGAIN}");
    let before = texts(&[0, 1, 2, 3].map(|index| (index, SENTENCES[index])));
    let accepted = texts(&[(0, SENTENCES[0]), (1, &version), (3, SENTENCES[3])]);
    let open = json!([waits(1, &version), [2, "removal", "", "pending"]]);
    assert_eq!(
        observed,
        [
            ("accept", accepted, true, before.clone(), open.clone()),
            ("reject", before.clone(), true, before, open),
        ]
    );
    assert_eq!(
        suggestions(&admin, &fixture).await[1],
        json!([1, [waits(1, PROSE_CHANGE_TEXT)]])
    );
}

/// Criterion 5: a Reversal Proposal holds its Block. A change of the Block is refused, and the
/// Reversal Proposal stays.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_change_of_a_block_of_a_reversal_proposal_is_refused() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut fixture = Fixture::chapter(&store, &admin, 0x806, TOOL_LOOP).await;
    fixture.source_run = propose(&store, &admin, &fixture, 1, "propose_block", &[1]).await;
    let proposal_id = proposal_of(&admin, &fixture.source_run).await;
    let each = Selection::Each;
    assert!(accept(&store, &admin, &fixture, &proposal_id, each, 0x2ad0).await);
    let head = chapter_head(&admin, &fixture.chapter_id).await;
    let later: Vec<_> = (0..SENTENCES.len())
        .map(|index| (fixture.block(index).to_owned(), "Later.".to_owned()))
        .collect();
    let head = advance_chapter_head(&admin, &head, &later).await;
    let session = fixture.writer().0;
    let call = undo_call(
        &store,
        &admin,
        &fixture.scope,
        session.as_ref(),
        &head,
        0x2ae0,
    );
    undo(&store, &call.await).await.unwrap();
    let before = suggestions(&admin, &fixture).await;
    let run_id = propose(&store, &admin, &fixture, 2, "propose_block", &[1]).await;

    assert_eq!(before[1], json!([1, [waits(1, SENTENCES[1])]]));
    assert_eq!(
        (
            propose_edit_calls(&admin, &run_id).await,
            suggestions(&admin, &fixture).await
        ),
        (
            vec![json!([
                0,
                "refused",
                "not_opened",
                "The Host refused this call because a block changed or another Proposal holds it, \
                 so no Proposal opened."
            ])],
            before
        )
    );
}

/// 重新生成 of an answer that changed two referenced suggestions in one call, and of one that changed
/// a suggestion in two calls: each text goes back, so each reference keeps its range.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_reference_of_a_version_keeps_its_range_in_the_suggestion_that_goes_back() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut turn = Turn::new(&store, &admin, 0xe9f, &[1, 2]).await;
    let mut observed = Vec::new();
    for (offset, message, order) in [
        (
            2,
            "Make these passages calmer SCRIPT:propose_two_candidates",
            [0, 1].as_slice(),
        ),
        (4, REVISE, &[1]),
    ] {
        let candidates = turn.fixture.candidates(&admin).await;
        let references: Vec<storyos_core::SelectionReference> = (order.iter())
            .map(|index| {
                let mut reference = json!(candidates[*index]);
                reference["end_offset"] = json!(5);
                serde_json::from_value(reference).unwrap()
            })
            .collect();
        let before = suggestions(&admin, &turn.fixture).await[0].clone();
        if offset == 4 {
            // In a new Conversation, the call after a steering input changes the text of the first
            // call.
            turn.newest = (turn.fixture)
                .admit(&store, offset, message, references.clone())
                .await;
            turn.first = offset;
            let again = "Revise it again. SCRIPT:propose_again";
            let scope = &turn.fixture.scope;
            let input = steering(&store, scope, 0x2ac8, &turn.newest, again, None).await;
            let steer = AuthorAction::Steer(vec![input]);
            let author = AuthorAt::new(&store, Moment::DuringRequest(1), steer);
            settle(&store, &admin, scope, &turn.newest, &author)
                .await
                .unwrap();
        } else {
            let (next, references) = (RunPlace::AfterNewest, Some(references.clone()));
            (turn.admit(&store, offset, message, references, next)).await;
            turn.complete(&store, &admin).await;
        }
        let changed = suggestions(&admin, &turn.fixture).await[0].clone();
        (turn.replace(&store, offset + 1, message, Some(references))).await;
        let back = suggestions(&admin, &turn.fixture).await[0].clone();
        assert_ne!(changed[1], before[1]);
        assert_eq!(back[1], before[1]);
        let count = |state: &Value| state[0].as_u64().unwrap();
        let steps = step_references(&admin, &turn.newest).await;
        let current = turn.fixture.candidates(&admin).await;
        let ranges: Vec<Value> = (steps[0][1].as_array().unwrap().iter())
            .zip(order)
            .map(|(reference, index)| {
                assert_eq!(
                    reference["revision_id"],
                    json!(current[*index])["revision_id"]
                );
                json!([reference["start_offset"], reference["end_offset"]])
            })
            .collect();
        observed.push((
            count(&changed) - count(&before),
            count(&back) - count(&changed),
            ranges,
        ));
        turn.complete(&store, &admin).await;
    }

    let range = json!([0, 5]);
    assert_eq!(
        observed,
        [
            (1, 1, vec![range.clone(), range.clone()]),
            (2, 1, vec![range])
        ]
    );
}

/// A Joinable Block joins only the suggestion that a reference names. A call that changes another
/// suggestion of the same Proposal opens that Block in a Proposal of its own (ADR 0071). A change with the text of its
/// Block is no change (issue 2651), so the changed Block after it does not join either.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_block_does_not_join_a_suggestion_that_no_reference_names() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    let mut last = None;
    for (lead, changed) in [(0x078, 1), (0x08b, 2)] {
        let mut fixture = Fixture::chapter(&store, &admin, lead, TOOL_LOOP).await;
        fixture.source_run = propose(&store, &admin, &fixture, 1, "propose_block", &[1, 2]).await;
        let references = vec![
            fixture.candidates(&admin).await.remove(1),
            fixture.chapter_text(3, 3),
        ];
        let message = change(&fixture, "propose_block", &[changed, 3]);
        (fixture.run(&store, &admin, 2, &message, references)).await;
        observed.push(suggestions(&admin, &fixture).await);
        last = Some(fixture);
    }
    // The author accepts the three changes, so Block 1 has the text that the next call gives it.
    let mut fixture = last.unwrap();
    let proposal_id = proposal_of(&admin, &fixture.source_run).await;
    assert!(
        accept(
            &store,
            &admin,
            &fixture,
            &proposal_id,
            Selection::Each,
            0x11f1
        )
        .await
    );
    fixture.expect_head(chapter_head(&admin, &fixture.chapter_id).await);
    fixture.source_run = propose(&store, &admin, &fixture, 3, "propose_block", &[0]).await;
    let references = vec![
        fixture.candidates(&admin).await.remove(0),
        fixture.chapter_text(1, 2),
    ];
    let message = change(&fixture, "propose_block", &[0, 1, 2]);
    let run_id = fixture.run(&store, &admin, 4, &message, references).await;
    let after_gap = suggestions(&admin, &fixture).await;

    let first = PROSE_CHANGE_TEXT;
    let again = format!("{first}{AGAIN}");
    assert_eq!(
        (
            &after_gap[1],
            &after_gap[2],
            propose_edit_calls(&admin, &run_id).await
        ),
        (
            &json!([2, [waits(0, &again)]]),
            &json!([1, [waits(2, first)]]),
            vec![json!([
                0,
                "settled",
                null,
                "StoryOS opened the Proposal of changes 1 and 3 of this call, and it waits for the decision of the \
                 author. StoryOS did not open the other changes, and the author has no suggestion for them: change 2 \
                 because it is the same text."
            ])]
        )
    );
    assert_eq!(
        observed,
        [
            json!([
                [2, [waits(1, &again), waits(2, first)]],
                [1, [waits(3, first)]]
            ]),
            json!([[2, [waits(1, first), waits(2, &again), waits(3, first)]]]),
        ]
    );
}

/// The author edits the joined Block during a call that grows one Proposal and changes a suggestion
/// of another one. An earlier call of the Run was refused for a changed suggestion, so the other suggestion
/// changes. The growth does not apply: the joined Block says that it changed, and the suggestion that nobody
/// changed says that its group was refused.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_growth_that_a_changed_block_refuses_gives_each_block_its_own_reason() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut fixture = Fixture::chapter(&store, &admin, 0x027, TOOL_LOOP).await;
    fixture.source_run = propose(&store, &admin, &fixture, 1, "propose_block", &[1]).await;
    let mut references = fixture.candidates(&admin).await;
    references.push(fixture.chapter_text(2, 2));
    fixture.source_run = propose(&store, &admin, &fixture, 2, "propose_block", &[3]).await;
    let message = change(&fixture, CHANGE_AGAIN, &[1, 2, 3]);
    let run_id = fixture.admit(&store, 3, &message, references).await;
    let changed = &fixture.candidates(&admin).await[0];
    let prefix = CandidateChange::Prefix("Still, ");
    let edit = (fixture.candidate_edit(&store, &admin, changed, 2, prefix)).await;
    store.apply_author_edit(&edit).await.unwrap();
    let primitive = AuthorEditPrimitive::ReplaceBlockSelection {
        manuscript_block_id: fixture.block(2).to_owned(),
        from: 0,
        to: 0,
        text: "Soon, ".to_owned(),
    };
    let edit = fixture.chapter_edit(&store, 3, vec![primitive]).await;
    let action = AuthorAction::Edit(Box::new(edit));
    let author = AuthorAt::new(&store, Moment::DuringRequest(3), action);
    (settle(&store, &admin, &fixture.scope, &run_id, &author).await).unwrap();

    let refusals = json_of(
        &admin,
        "SELECT jsonb_agg(jsonb_build_array(member.block_order - 1, location #> '{outcome,kind}',
                                            location #> '{outcome,reason}')
                          ORDER BY member.block_order)::text
           FROM storyos.model_attempts AS attempt,
                jsonb_array_elements(attempt.payload #> '{proposed_edit,locations}') AS location,
                storyos.manuscript_revision_members AS member,
                storyos.authoritative_heads AS head
          WHERE attempt.run_id = $1::text::uuid
            AND head.manuscript_object_id = $2::text::uuid
            AND member.revision_id = head.current_revision_id
            AND member.manuscript_block_id::text = location ->> 'manuscript_block_id'",
        &[&run_id, &fixture.chapter_id],
    )
    .await;
    let first = PROSE_CHANGE_TEXT;
    assert_eq!(
        (refusals, suggestions(&admin, &fixture).await),
        (
            json!([
                [1, "refused", "group_precondition_failed"],
                [2, "refused", "changed_head"],
                [3, "revised", null]
            ]),
            json!([
                [1, [waits(1, first)]],
                [3, [waits(3, &format!("Still, {first}{AGAIN}"))]]
            ]),
        )
    );
}

/// The order of the open suggestions goes into the request record, so it does not follow the rows
/// that a change moves or the plan of the database.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_open_suggestions_keep_their_order_after_a_change_of_one() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut fixture = Fixture::chapter(&store, &admin, 0x093, TOOL_LOOP).await;
    fixture.source_run = propose(&store, &admin, &fixture, 1, "propose_block", &[1, 2, 3]).await;
    let reference = fixture.candidates(&admin).await.remove(0);
    let change = CandidateChange::Prefix("Still, ");
    let edit = (fixture.candidate_edit(&store, &admin, &reference, 2, change)).await;
    store.apply_author_edit(&edit).await.unwrap();
    let mut observed = Vec::new();
    for plan in ["on", "off"] {
        for path in ["indexscan", "bitmapscan"] {
            let set = format!("SET enable_{path} = {plan}");
            admin.batch_execute(&set).await.unwrap();
        }
        let open = crate::open_candidates::read(&admin, &fixture.scope, None).await;
        let ids = (open.unwrap().candidates.into_iter()).map(|open| open.operation_id);
        observed.push(ids.collect::<Vec<String>>());
    }

    let mut ordered = observed[0].clone();
    ordered.sort_unstable();
    assert_eq!(ordered.len(), 3);
    assert_eq!(observed, [ordered.clone(), ordered]);
}

/// The texts of the open suggestions that the first request of the Run `run_id` gave the model.
async fn given(admin: &Client, run_id: &str) -> Value {
    json_of(
        admin,
        "SELECT jsonb_path_query_array(payload,
                  '$.operation_requirement.open_candidates[*].candidate_text')::text
           FROM storyos.operation_requirements
          WHERE run_id = $1::text::uuid AND decision_position = 0",
        &[&run_id],
    )
    .await
}

/// The case of the instance: an answer changed earlier suggestions, and the author pressed
/// 重新生成. Each version starts from the state of before the first answer, with the kind and the edit
/// of the author of that time (ADR 0139). A version that did not run yet leaves that state.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_version_of_a_turn_starts_from_the_suggestions_of_before_the_replaced_answer() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut turn = Turn::new(&store, &admin, 0xbd9, &[1, 2, 3]).await;
    let removal = propose(&store, &admin, &turn.fixture, 2, "remove_block", &[2]).await;
    (turn.edit(&store, &admin, 2, 2)).await;
    let first = PROSE_CHANGE_TEXT;
    let still = format!("Still, {first}");
    let before = json!([
        waits(1, first),
        [2, "removal", "", "pending"],
        waits(3, &still)
    ]);
    let message = change(&turn.fixture, "propose_block", &[2, 3]);
    // A reference to a removal has no text, so the request names it in no Selection Reference.
    let mut references = turn.fixture.candidates(&admin).await;
    let kept = references.pop().unwrap();
    let references = Some(vec![references.pop().unwrap(), kept]);
    (turn.admit(
        &store,
        3,
        &message,
        references.clone(),
        RunPlace::AfterNewest,
    ))
    .await;
    let named = async |turn: &Turn| step_references(&admin, &turn.newest).await[0][1].clone();
    assert_eq!(named(&turn).await.as_array().unwrap().len(), 1);
    turn.complete(&store, &admin).await;
    let mut observed = vec![suggestions(&admin, &turn.fixture).await];
    let opened = Some(turn.fixture.source_run.clone());
    let answer = Some(turn.newest.clone());
    let given_by = vec![opened.clone(), answer.clone(), answer];
    assert_eq!(turn.text_runs(&store, &admin).await, given_by);
    for offset in [4, 5] {
        turn.replace(&store, offset, &message, references.clone())
            .await;
        let kept = turn.fixture.candidates(&admin).await.pop().unwrap();
        assert_eq!(named(&turn).await, json!([kept]));
        // The author edited the last one before the answer.
        let given_by = vec![opened.clone(), Some(removal.clone()), None];
        assert_eq!(turn.text_runs(&store, &admin).await, given_by);
        observed.push(suggestions(&admin, &turn.fixture).await);
        turn.complete(&store, &admin).await;
        assert_eq!(given(&admin, &turn.newest).await, json!([first, "", still]));
        observed.push(suggestions(&admin, &turn.fixture).await);
    }

    let changed = json!([
        waits(1, first),
        waits(2, first),
        waits(3, &format!("{still}{AGAIN}"))
    ]);
    let expected: Vec<Value> = (4..)
        .zip([&changed, &before, &changed, &before, &changed])
        .map(|(revisions, state)| json!([[revisions, state]]))
        .collect();
    assert_eq!(observed, expected);
}

/// What the author edited or decided after the answer stays, and so does the change of a later answer
/// of another turn. A decision that ⌘Z took back leaves the text of the answer, which goes back as the
/// other suggestions of the same Proposal Revision do.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_version_of_a_turn_keeps_each_later_change_and_decision() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut turn = Turn::new(&store, &admin, 0xee9, &[0, 1, 2, 3]).await;
    let message = change(&turn.fixture, "propose_block", &[0, 1, 2, 3]);
    turn.answer(&store, &admin, 2, &message).await;
    turn.edit(&store, &admin, 0, 2).await;
    turn.decide(&store, &admin, ("reject", 0x2ac1), 1).await;
    turn.decide(&store, &admin, ("accept", 0x2ac2), 2).await;
    turn.undo(&store, &admin, 0x2ac3).await;
    turn.replace(&store, 3, &message, None).await;
    let mut observed = vec![suggestions(&admin, &turn.fixture).await];
    turn.complete(&store, &admin).await;

    let message = change(&turn.fixture, "propose_block", &[0, 2, 3]);
    turn.answer(&store, &admin, 4, &message).await;
    // An answer of another Conversation changes the first suggestion again.
    propose(&store, &admin, &turn.fixture, 6, "propose_block", &[0]).await;
    turn.decide(&store, &admin, ("reject", 0x2ac4), 3).await;
    turn.undo(&store, &admin, 0x2ac5).await;
    turn.replace(&store, 5, &message, None).await;
    observed.push(suggestions(&admin, &turn.fixture).await);

    let first = PROSE_CHANGE_TEXT;
    let text = |count: usize| format!("{first}{}", AGAIN.repeat(count));
    let still = |count: usize| format!("Still, {}", text(count));
    let rejected = json!([1, "replacement", text(1), "rejected"]);
    let states: Vec<&Value> = observed.iter().map(|state| &state[0][1]).collect();
    assert_eq!(
        states,
        [
            &json!([
                waits(0, &still(1)),
                rejected,
                waits(2, first),
                waits(3, first)
            ]),
            &json!([
                waits(0, &still(4)),
                rejected,
                waits(2, &text(1)),
                waits(3, &text(1))
            ]),
        ]
    );
}

/// 重新生成 of an answer that grew a Proposal: the joined Block goes out of it and is free again, the
/// bundle policy goes back, and the author can decide one part. The first answer grew it in two
/// calls. The new answer can join the Block again. When the author changed the joined text, that part stays (ADR 0071, ADR 0139).
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_version_of_a_turn_takes_the_joined_block_out_of_the_proposal() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut turn = Turn::new(&store, &admin, 0x070, &[1, 2]).await;
    let proposal_id = proposal_of(&admin, &turn.fixture.source_run).await;
    let references = vec![
        turn.fixture.candidates(&admin).await.remove(1),
        turn.fixture.chapter_text(3, 3),
    ];
    let message = "make these lines one tight scene. SCRIPT:grow_proposal";
    let next = RunPlace::AfterNewest;
    (turn.admit(&store, 2, message, Some(references.clone()), next)).await;
    let scope = &turn.fixture.scope;
    let more = Some(vec![turn.fixture.chapter_text(0, 0)]);
    let input = turn.steering(&store, 0x2ea0, message, more).await;
    let author = AuthorAt::new(&store, Moment::DuringRequest(1), input);
    (settle(&store, &admin, scope, &turn.newest, &author).await).unwrap();
    let state = async |turn: &Turn| {
        let (policy, open) = read(&store, &turn.fixture, &proposal_id).await;
        let texts: Vec<_> = (open.into_iter())
            .map(|(_, block, text, resolution)| json!([block, text, resolution]))
            .collect();
        json!([policy, texts])
    };
    let mut observed = vec![state(&turn).await];
    (turn.replace(&store, 3, message, Some(references.clone()))).await;
    observed.push(state(&turn).await);
    turn.decide(&store, &admin, ("reject", 0x2ac6), 0).await;
    turn.complete(&store, &admin).await;
    observed.push(state(&turn).await);
    turn.edit(&store, &admin, 1, 2).await;
    turn.replace(&store, 4, message, Some(references)).await;
    observed.push(state(&turn).await);
    let rest = Selection::Undecided;
    assert!(accept(&store, &admin, &turn.fixture, &proposal_id, rest, 0x2ac7).await);

    let first = PROSE_CHANGE_TEXT;
    let again = format!("{first}{AGAIN}");
    let joined = |index: usize| format!("{} Join the scene.", SENTENCES[index]);
    let changed = format!("{}{AGAIN}", joined(3));
    let still = format!("Still, {}", joined(3));
    assert_eq!(
        observed,
        [
            json!([
                "atomic",
                [
                    [0, joined(0), "pending"],
                    [1, first, "pending"],
                    [2, again, "pending"],
                    [3, changed, "pending"]
                ]
            ]),
            json!([
                "none",
                [
                    [0, joined(0), "rejected"],
                    [1, first, "pending"],
                    [2, first, "pending"],
                    [3, changed, "rejected"]
                ]
            ]),
            json!([
                "atomic",
                [
                    [0, joined(0), "rejected"],
                    [1, first, "rejected"],
                    [2, again, "pending"],
                    [3, changed, "rejected"],
                    [3, joined(3), "pending"]
                ]
            ]),
            json!([
                "atomic",
                [
                    [0, joined(0), "rejected"],
                    [1, first, "rejected"],
                    [2, first, "pending"],
                    [3, changed, "rejected"],
                    [3, still, "pending"]
                ]
            ]),
        ]
    );
}

/// ⌘Z after 重新生成. The author changed or decided one suggestion of the answer, which stays, and the
/// other one goes back in a new Revision of the same Proposal. ⌘Z takes the last act of the
/// author back, in that Proposal, and it stops at a Revision of the Agent (ADR 0067). A suggestion
/// that two ⌘Z put in a Proposal of its own goes back too.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn author_undo_passes_the_suggestions_that_a_version_put_back() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut turn = Turn::new(&store, &admin, 0xc91, &[1, 2]).await;
    turn.edit(&store, &admin, 0, 2).await;
    let message = change(&turn.fixture, CHANGE_AGAIN, &[1, 2]);
    turn.answer(&store, &admin, 2, &message).await;
    let first = PROSE_CHANGE_TEXT;
    let texts = async |turn: &Turn| {
        let proposals = suggestions(&admin, &turn.fixture).await;
        let texts: Vec<Value> = (proposals.as_array().unwrap().iter())
            .map(|proposal| proposal[1].clone())
            .collect();
        json!(texts)
    };

    // Two edits, and the save that takes the second one back after the 重新生成 (ADR 0150).
    turn.edit(&store, &admin, 0, 3).await;
    let edited = texts(&turn).await;
    turn.edit(&store, &admin, 0, 4).await;
    let last = latest_forward(&admin, &turn.fixture.scope).await;
    turn.replace(&store, 3, &message, None).await;
    let reference = turn.fixture.candidates(&admin).await.remove(0);
    let text = edited[0][0][2].as_str().unwrap();
    let back = CandidateChange::ReplaceAll(text);
    let mut save = (turn.fixture)
        .candidate_edit(&store, &admin, &reference, 5, back)
        .await;
    save.compensated_source_sequence = Some(last);
    store.apply_author_edit(&save).await.unwrap();
    let mut observed = vec![texts(&turn).await];
    turn.undo(&store, &admin, 0x2eb0).await;
    observed.push(texts(&turn).await);
    // The edit of before the answer is under the Revision of the Agent.
    assert!(!turn.undone(&store, &admin, 0x2eb1).await);
    assert_eq!(texts(&turn).await, observed[1]);
    turn.complete(&store, &admin).await;

    let mut versions = Vec::new();
    for (offset, decision, index) in [(4, ("accept", 0x2eb2), 1), (5, ("reject", 0x2eb4), 0)] {
        let shown = texts(&turn).await;
        turn.decide(&store, &admin, decision, index).await;
        turn.replace(&store, offset, &message, None).await;
        turn.undo(&store, &admin, decision.1 + 1).await;
        let undone = texts(&turn).await;
        assert_eq!(undone[0][index], shown[0][index], "{decision:?}");
        // The Proposal has the text of its first Block.
        let proposal_id = proposal_of(&admin, &turn.fixture.source_run).await;
        let read = (store.open_proposal(&turn.fixture.scope, &proposal_id)).await;
        assert_eq!(read.unwrap().unwrap().candidate_text, undone[0][0][2]);
        observed.push(undone);
        turn.complete(&store, &admin).await;
        versions.push(turn.newest.clone());
    }

    turn.decide(&store, &admin, ("accept", 0x2eb6), 0).await;
    turn.decide(&store, &admin, ("accept", 0x2eb7), 1).await;
    for suffix in [0x2eb8, 0x2eb9] {
        turn.undo(&store, &admin, suffix).await;
    }
    let derived = super::removal_undo_tests::newest_proposal(&admin, &turn.fixture.scope).await;
    let read = (store.open_proposal(&turn.fixture.scope, &derived)).await;
    let given_by = read.unwrap().unwrap().operations.remove(0).text_run_id;
    // The last version started while this suggestion was rejected, so the one before it gave the text.
    assert_eq!(given_by.as_ref(), Some(&versions[0]));
    turn.replace(&store, 6, &message, None).await;
    let apart = texts(&turn).await;

    let shown = |one: &str, count: usize, two: &str| {
        let one = format!("{one}{first}{}", AGAIN.repeat(count));
        json!([[waits(1, &one), waits(2, two)]])
    };
    assert_eq!(
        observed,
        [
            shown("Still, Still, ", 1, first),
            shown("Still, ", 1, first),
            shown("Still, ", 0, &format!("{first}{AGAIN}")),
            shown("Still, ", 1, first),
        ]
    );
    let accepted = json!([
        1,
        "replacement",
        format!("Still, {first}{AGAIN}"),
        "applied"
    ]);
    assert_eq!(
        apart,
        json!([
            [accepted, waits(2, first)],
            [waits(1, &format!("Still, {first}"))]
        ])
    );
}

/// A Project with one Conversation. Its first turn opened the suggestions of one Proposal.
struct Turn {
    fixture: Fixture,
    /// The offset of the first Run of the Conversation.
    first: u16,
    newest: String,
}

impl Turn {
    async fn new(
        store: &PostgresProjectReader,
        admin: &Client,
        lead: u16,
        blocks: &[usize],
    ) -> Self {
        let mut fixture = Fixture::chapter(store, admin, lead, TOOL_LOOP).await;
        fixture.source_run = propose(store, admin, &fixture, 1, "propose_block", blocks).await;
        let newest = fixture.source_run.clone();
        Self {
            fixture,
            first: 1,
            newest,
        }
    }

    async fn admit(
        &mut self,
        store: &PostgresProjectReader,
        offset: u16,
        message: &str,
        references: Option<Vec<storyos_core::SelectionReference>>,
        place: RunPlace,
    ) {
        let lead = self.fixture.lead();
        self.newest = Admission {
            message,
            conversation: conversation_of(&lead_prefix(lead, self.first)),
            destination: TOOL_LOOP,
            references,
            place,
            ..Default::default()
        }
        .admit(
            store,
            &self.fixture.scope,
            &self.fixture.chapter_id,
            &lead_prefix(lead, offset),
        )
        .await;
    }

    async fn complete(&self, store: &PostgresProjectReader, admin: &Client) {
        let scope = &self.fixture.scope;
        crate::shared_tests::agent_run_propose_edit::complete(store, admin, scope, &self.newest)
            .await;
    }

    /// The answer to the next message of the Conversation.
    async fn answer(
        &mut self,
        store: &PostgresProjectReader,
        admin: &Client,
        offset: u16,
        message: &str,
    ) {
        (self.admit(store, offset, message, None, RunPlace::AfterNewest)).await;
        self.complete(store, admin).await;
    }

    /// The admission of a 重新生成 of the newest answer.
    async fn replace(
        &mut self,
        store: &PostgresProjectReader,
        offset: u16,
        message: &str,
        references: Option<Vec<storyos_core::SelectionReference>>,
    ) {
        let run_id = self.newest.clone();
        let place = RunPlace::VersionOf { run_id };
        self.admit(store, offset, message, references, place).await;
    }

    /// The Run that gave the text of each suggestion, in Block order, in the public read.
    async fn text_runs(
        &self,
        store: &PostgresProjectReader,
        admin: &Client,
    ) -> Vec<Option<String>> {
        let proposal_id = proposal_of(admin, &self.fixture.source_run).await;
        let read = store.open_proposal(&self.fixture.scope, &proposal_id).await;
        let mut operations = read.unwrap().unwrap().operations;
        operations.sort_by_key(|operation| {
            super::removal_tests::index(&self.fixture, &operation.manuscript_block_id)
        });
        (operations.into_iter())
            .map(|operation| operation.text_run_id)
            .collect()
    }

    /// The author writes "Still, " before the text of the suggestion `index`.
    async fn edit(
        &self,
        store: &PostgresProjectReader,
        admin: &Client,
        index: usize,
        sequence: u64,
    ) {
        let reference = &self.fixture.candidates(admin).await[index];
        let prefix = CandidateChange::Prefix("Still, ");
        let edit = (self.fixture)
            .candidate_edit(store, admin, reference, sequence, prefix)
            .await;
        store.apply_author_edit(&edit).await.unwrap();
    }

    /// The author decides the suggestion `index`.
    async fn decide(
        &self,
        store: &PostgresProjectReader,
        admin: &Client,
        decision: (&str, u16),
        index: usize,
    ) {
        let proposal_id = proposal_of(admin, &self.fixture.source_run).await;
        let one = Selection::One(index);
        settle_decision(store, admin, &self.fixture, decision, &proposal_id, one).await;
    }

    /// The steering input `message` for the newest answer.
    async fn steering(
        &self,
        store: &PostgresProjectReader,
        suffix: u16,
        message: &str,
        references: Option<Vec<storyos_core::SelectionReference>>,
    ) -> AuthorAction {
        let scope = &self.fixture.scope;
        let mut call = steering(store, scope, suffix, &self.newest, message, references).await;
        call.input.conversation_id = format!(
            "018f0000-0000-7001-8000-00000006{}6",
            lead_prefix(self.fixture.lead(), self.first)
        );
        AuthorAction::Steer(vec![call])
    }

    /// ⌘Z of the last action of the author.
    async fn undo(&self, store: &PostgresProjectReader, admin: &Client, suffix: u16) {
        assert!(self.undone(store, admin, suffix).await);
    }

    /// Whether ⌘Z took the last action of the author back.
    async fn undone(&self, store: &PostgresProjectReader, admin: &Client, suffix: u16) -> bool {
        let head = chapter_head(admin, &self.fixture.chapter_id).await;
        let session = self.fixture.writer().0;
        let scope = &self.fixture.scope;
        let call = undo_call(store, admin, scope, session.as_ref(), &head, suffix).await;
        let undone = undo(store, &call).await.unwrap().outcome;
        matches!(undone, TransitionOutcome::Applied(_))
    }
}

/// The author decides the Operations of `selection` of `proposal_id` now.
async fn settle_decision(
    store: &PostgresProjectReader,
    admin: &Client,
    fixture: &Fixture,
    decision: (&str, u16),
    proposal_id: &str,
    selection: Selection,
) {
    match decide(store, admin, fixture, decision, proposal_id, selection).await {
        AuthorAction::Accept(call) => {
            let settled = store.accept_proposal(&call.envelope, &call.input).await;
            assert!(matches!(
                settled.unwrap().outcome,
                TransitionOutcome::Applied(_)
            ));
        }
        AuthorAction::Reject(call) => {
            let settled = store
                .reject_proposal_operations(&call.envelope, &call.input)
                .await;
            assert!(matches!(
                settled.unwrap().outcome,
                TransitionOutcome::Applied(_)
            ));
        }
        _ => unreachable!("a decision"),
    }
}
