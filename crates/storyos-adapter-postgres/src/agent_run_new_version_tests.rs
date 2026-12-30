//! A `propose_edit` change of a Block with an open suggestion gives a new version of that
//! suggestion in its Proposal, with no Selection Reference (issue 2641, ADR 0117).

use serde_json::{Value, json};
use storyos_application::{RejectProposalOperationsInput, RejectionNote, RunPlace};
use storyos_core::{AuthorEditPrimitive, PROSE_CHANGE_TEXT, TransitionOutcome};

use super::removal_tests::{
    Selection, TOOL_LOOP, accept, chapter, chapter_head, decision_input, proposal_of, texts,
};
use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_finish_rule::conversation_of;
use crate::shared_tests::agent_run_propose_edit::{REVISE, opened, propose_edit_calls};
use crate::shared_tests::agent_run_propose_edit_revise::{CandidateChange, Fixture, SENTENCES};
use crate::shared_tests::agent_run_steering::{
    AuthorAction, AuthorAt, Moment, cancellation, settle,
};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_acceptance::{ACCEPT_PROPOSAL, advance_chapter_head};
use crate::shared_tests::command_sequence_proposal_decision::REJECT_PROPOSAL_OPERATIONS;
use crate::shared_tests::command_sequence_proposal_undo_chain::undo_call;
use crate::shared_tests::command_sequence_support::{issued, stores};
use crate::shared_tests::command_sequence_undo::undo;
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::model_gateway::Admission;
use crate::shared_tests::test_leads::lead_prefix;
use crate::statement_cache::Client;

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
    json!([
        0,
        "refused",
        "stale_candidate",
        "The Host refused this call because the open suggestion changed after this request read \
         it, so no Proposal opened."
    ])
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

/// Criterion 4: when the author changes one of two suggestions of a Proposal after the request read
/// them, a call that changes both gives the other one its new version, and the text of the author
/// stays.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_stale_suggestion_does_not_refuse_the_new_version_of_another_one_of_its_proposal() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut fixture = Fixture::chapter(&store, &admin, 0xc08, TOOL_LOOP).await;
    fixture.source_run = propose(&store, &admin, &fixture, 1, "propose_block", &[1, 2, 3]).await;
    let reference = fixture.candidates(&admin).await.remove(0);
    let prefix = CandidateChange::Prefix("Still, ");
    let edit = (fixture.candidate_edit(&store, &admin, &reference, 2, prefix)).await;
    let message = change(&fixture, "propose_block", &[1, 2]);
    let run_id = fixture.admit(&store, 2, &message, Vec::new()).await;
    let action = AuthorAction::Edit(Box::new(edit));
    let author = AuthorAt::new(&store, Moment::DuringRequest(1), action);
    (settle(&store, &admin, &fixture.scope, &run_id, &author).await).unwrap();

    let first = PROSE_CHANGE_TEXT;
    let stays = waits(1, &format!("Still, {first}"));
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
            json!([[3, [stays, version, waits(3, first)]]]),
        )
    );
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
        let each = Selection::Each;
        let action = decide(
            &store,
            &admin,
            &fixture,
            (decision, suffix),
            &proposal_id,
            each,
        )
        .await;
        match action {
            AuthorAction::Accept(call) => {
                store
                    .accept_proposal(&call.envelope, &call.input)
                    .await
                    .unwrap();
            }
            AuthorAction::Reject(call) => {
                store
                    .reject_proposal_operations(&call.envelope, &call.input)
                    .await
                    .unwrap();
            }
            _ => unreachable!("a decision"),
        }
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

/// 重新生成 of an answer that gave a new version of an earlier suggestion: that suggestion stays
/// open, and the new answer gives a new version of it.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_version_of_an_answer_that_changed_an_earlier_suggestion_changes_it_again() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    for (lead, referenced) in [(0xbd9, false), (0xc91, true)] {
        let mut fixture = Fixture::chapter(&store, &admin, lead, TOOL_LOOP).await;
        fixture.source_run = propose(&store, &admin, &fixture, 1, "propose_block", &[1]).await;
        let references = fixture.candidates(&admin).await;
        let (message, references) = match referenced {
            true => (REVISE.to_owned(), Some(references)),
            false => (change(&fixture, "propose_block", &[1]), None),
        };
        let mut place = RunPlace::AfterNewest;
        for offset in [2, 3] {
            let run_id = Admission {
                message: &message,
                conversation: conversation_of(&lead_prefix(lead, 1)),
                references: references.clone(),
                place,
                ..Default::default()
            }
            .admit(
                &store,
                &fixture.scope,
                &fixture.chapter_id,
                &lead_prefix(lead, offset),
            )
            .await;
            crate::shared_tests::agent_run_propose_edit::complete(
                &store,
                &admin,
                &fixture.scope,
                &run_id,
            )
            .await;
            place = RunPlace::VersionOf { run_id };
        }
        observed.push(suggestions(&admin, &fixture).await);
    }

    let version = format!("{PROSE_CHANGE_TEXT}{AGAIN}{AGAIN}");
    assert_eq!(observed, vec![json!([[3, [waits(1, &version)]]]); 2]);
}

/// 重新生成 of an answer that changed the suggestions A and B of one Proposal, or one of them: a
/// reference covers all of a text that the answer changed, and it keeps its range in the other one.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_reference_of_a_version_covers_the_new_text_of_each_suggestion_that_the_answer_changed() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    // The answer changes A and B, only B, or only A. The calmer text is shorter.
    for (lead, message, order) in [
        (
            0xe9f,
            "calmer SCRIPT:propose_two_candidates",
            [0, 1].as_slice(),
        ),
        (0xee9, "calmer", &[1]),
        (0x070, "", &[1]),
    ] {
        let mut fixture = Fixture::chapter(&store, &admin, lead, TOOL_LOOP).await;
        fixture.source_run = propose(&store, &admin, &fixture, 1, "propose_block", &[1, 2]).await;
        let candidates = fixture.candidates(&admin).await;
        let only_a = message.is_empty();
        let references: Vec<storyos_core::SelectionReference> = (order.iter())
            .map(|index| {
                let mut reference = json!(candidates[*index]);
                if only_a {
                    reference["end_offset"] = json!(5);
                }
                serde_json::from_value(reference).unwrap()
            })
            .collect();
        let message = match only_a {
            true => change(&fixture, "propose_block", &[1]),
            false => format!("Make these passages {message}"),
        };
        let mut place = RunPlace::AfterNewest;
        let mut run_id = String::new();
        for offset in [2, 3] {
            run_id = Admission {
                message: &message,
                conversation: conversation_of(&lead_prefix(lead, 1)),
                references: Some(references.clone()),
                place,
                ..Default::default()
            }
            .admit(
                &store,
                &fixture.scope,
                &fixture.chapter_id,
                &lead_prefix(lead, offset),
            )
            .await;
            if offset == 2 {
                crate::shared_tests::agent_run_propose_edit::complete(
                    &store,
                    &admin,
                    &fixture.scope,
                    &run_id,
                )
                .await;
            }
            place = RunPlace::VersionOf {
                run_id: run_id.clone(),
            };
        }
        let steps = crate::shared_tests::agent_run_steering::step_references(&admin, &run_id).await;
        let current = fixture.candidates(&admin).await;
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
        observed.push(ranges);
    }

    let calm = json!([0, "Keep the narrator calm in this passage.".len()]);
    assert_eq!(
        observed,
        [
            vec![calm.clone(), calm.clone()],
            vec![calm],
            vec![json!([0, 5])]
        ]
    );
}

/// A Joinable Block joins only the suggestion that a reference names. A call that changes another
/// suggestion of the same Proposal opens that Block in a Proposal of its own (ADR 0071).
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_block_does_not_join_a_suggestion_that_no_reference_names() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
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
    }

    let first = PROSE_CHANGE_TEXT;
    let again = format!("{first}{AGAIN}");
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

/// The author edits the Chapter during a call that grows one Proposal and changes a suggestion of
/// another one. The growth does not apply: the joined Block says that the Chapter changed, and the
/// suggestion that nobody changed says that its group was refused. The other suggestion changes.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_growth_that_the_chapter_head_refuses_gives_each_block_its_own_reason() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut fixture = Fixture::chapter(&store, &admin, 0x027, TOOL_LOOP).await;
    fixture.source_run = propose(&store, &admin, &fixture, 1, "propose_block", &[1]).await;
    let mut references = fixture.candidates(&admin).await;
    references.push(fixture.chapter_text(2, 2));
    propose(&store, &admin, &fixture, 2, "propose_block", &[3]).await;
    let message = change(&fixture, "propose_block", &[1, 2, 3]);
    let run_id = fixture.admit(&store, 3, &message, references).await;
    let primitive = AuthorEditPrimitive::ReplaceBlockSelection {
        manuscript_block_id: fixture.block(0).to_owned(),
        from: 0,
        to: 0,
        text: "Soon, ".to_owned(),
    };
    let edit = fixture.chapter_edit(&store, 2, vec![primitive]).await;
    let action = AuthorAction::Edit(Box::new(edit));
    let author = AuthorAt::new(&store, Moment::DuringRequest(1), action);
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
                [2, [waits(3, &format!("{first}{AGAIN}"))]]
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
