//! `propose_edit` calls that revise a referenced pending candidate or grow its Proposal over
//! Joinable Blocks (ADR 0062, ADR 0071), with the fake of each profile.

use serde_json::{Value, json};
use storyos_application::{
    AgentRunDecisionInspect, AgentRunReadSelection, ApplyAuthorEditCommand, ProjectScope,
};
use storyos_core::{AuthorEditPrimitive, DeploymentDestination};

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_propose_edit::{
    REVISE, opened, proposal_records, propose_edit_calls,
};
use crate::shared_tests::agent_run_propose_edit_revise::{Fixture, SENTENCES};
use crate::shared_tests::agent_run_steering::{AuthorAction, AuthorAt, Moment, settle};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;

/// The locations of the public `prose_change` of the Run.
async fn locations(store: &PostgresProjectReader, scope: &ProjectScope, run_id: &str) -> Value {
    let record = store
        .read_agent_run(scope, run_id, &AgentRunReadSelection::Current)
        .await
        .unwrap()
        .unwrap();
    let AgentRunDecisionInspect::ProseChange {
        locations: Some(locations),
        ..
    } = record.decision
    else {
        panic!("{:?}", record.decision);
    };
    json!(locations)
}

/// The author edits a Block that the call does not name during its request, and the call revises the
/// candidate and joins the other Blocks as with no edit (ADR 0173).
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_call_revises_the_candidate_or_grows_its_proposal() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let grow = format!("{REVISE} SCRIPT:grow_proposal");
    let cases = [
        ("revise", 0xd10, REVISE, false),
        ("grow", 0xd30, grow.as_str(), true),
    ];
    for (name, lead, message, joined) in cases {
        let fixture = Fixture::new(
            &store,
            &admin,
            lead,
            DeploymentDestination::HostFakeToolLoop,
        )
        .await;
        let mut references = fixture.candidates(&admin).await;
        if joined {
            references.insert(0, fixture.chapter_text(1, 2));
        }
        let run_id = &fixture.admit(&store, 2, message, references).await;
        let edit = fixture.chapter_edit(&store, 2, vec![prefix(&fixture, 0)]);
        complete_during_edit(&store, &admin, &fixture, run_id, edit.await).await;
        let page = store
            .agent_trace_calls(&fixture.scope, run_id, /*after*/ None)
            .await
            .unwrap()
            .unwrap();
        let trace = store
            .agent_trace_summary(&fixture.scope, run_id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            (
                page.calls[0].tool.effect(),
                trace.task.result_kinds,
                trace.task.evidence
            ),
            (Some("proposal_revision"), vec!["proposal"], "available"),
            "{name}"
        );
        let records = proposal_records(&admin, &fixture.source_run).await;
        let kinds: Vec<Value> = locations(&store, &fixture.scope, run_id)
            .await
            .as_array()
            .unwrap()
            .iter()
            .map(|location| location["outcome"]["kind"].clone())
            .collect();
        let blocks = if joined { 3 } else { 1 };
        let bundle = if joined { "atomic" } else { "none" };

        assert_eq!(
            (
                kinds,
                records[0]["proposal"].clone(),
                records[0]["revisions"].as_array().unwrap().len(),
                records[0]["operations"].as_array().unwrap().len(),
                propose_edit_calls(&admin, run_id).await,
            ),
            (
                vec![json!("revised"); blocks],
                json!(["block_edit", bundle]),
                2,
                blocks,
                vec![opened(0)],
            ),
            "{name}"
        );
    }
}

fn prefix(fixture: &Fixture, block: usize) -> AuthorEditPrimitive {
    AuthorEditPrimitive::ReplaceBlockSelection {
        manuscript_block_id: fixture.block(block).to_owned(),
        from: 0,
        to: 0,
        text: "Soon, ".to_owned(),
    }
}

/// Completes the Run `run_id`, and the author makes `edit` during its first request.
async fn complete_during_edit(
    store: &PostgresProjectReader,
    admin: &crate::statement_cache::Client,
    fixture: &Fixture,
    run_id: &str,
    edit: ApplyAuthorEditCommand,
) {
    let action = AuthorAction::Edit(Box::new(edit));
    let author = AuthorAt::new(store, Moment::DuringRequest(1), action);
    (settle(store, admin, &fixture.scope, run_id, &author).await).unwrap();
}

/// The bundle policy, the count of the Revisions, and the texts of each Proposal of the Run.
async fn texts(admin: &crate::statement_cache::Client, run_id: &str) -> Value {
    crate::shared_tests::json_row::json_of(
        admin,
        "SELECT COALESCE(jsonb_agg(jsonb_build_array(proposal.bundle_policy,
                  (SELECT count(*) FROM storyos.proposal_revisions AS revision
                    WHERE revision.proposal_id = proposal.proposal_id),
                  (SELECT jsonb_agg(operation.candidate_text ORDER BY operation.candidate_text)
                     FROM storyos.proposal_operations AS operation
                    WHERE operation.proposal_id = proposal.proposal_id))), '[]')::text
           FROM storyos.proposals AS proposal
          WHERE proposal.source_run_id = $1::text::uuid",
        &[&run_id],
    )
    .await
}

/// A Block that does not continue the text of the referenced candidate opens in a Proposal of its
/// own, also when the author puts a new Block between them during the request (ADR 0173). One call
/// revises two candidates of one Proposal in one Revision (issue 2641).
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_block_that_cannot_join_opens_in_its_own_proposal_beside_the_revised_candidates() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let tool_loop = DeploymentDestination::HostFakeToolLoop;
    let mut observed = Vec::new();
    let grow = format!("{REVISE} SCRIPT:grow_proposal");
    // A Block that is not joinable, and a joinable Block that leaves a gap. After the first one, the
    // author puts a new Block between the joinable Blocks and the candidate.
    for (lead, script) in [(0xda9, "grow_gap"), (0x430, "grow_unjoinable")] {
        let fixture = Fixture::new(&store, &admin, lead, tool_loop.clone()).await;
        let mut references = fixture.candidates(&admin).await;
        references.insert(0, fixture.chapter_text(1, 2));
        let message = format!("{REVISE} SCRIPT:{script}");
        let run_id = (fixture.run(&store, &admin, 2, &message, references)).await;
        observed.push((
            script,
            texts(&admin, &fixture.source_run).await,
            texts(&admin, &run_id).await,
        ));
        if script == "grow_gap" {
            continue;
        }
        let mut references = fixture.candidates(&admin).await;
        references.insert(0, fixture.chapter_text(1, 2));
        let run_id = fixture.admit(&store, 3, &grow, references).await;
        let split = AuthorEditPrimitive::SplitBlock {
            manuscript_block_id: fixture.block(2).to_owned(),
            offset: SENTENCES[2].len() as u32,
            new_manuscript_block_id: uuid::Uuid::now_v7().to_string(),
        };
        let edit = fixture.chapter_edit(&store, 2, vec![split]).await;
        complete_during_edit(&store, &admin, &fixture, &run_id, edit).await;
        observed.push((
            "a new Block between",
            texts(&admin, &fixture.source_run).await,
            texts(&admin, &run_id).await,
        ));
    }
    let grown = Fixture::new(&store, &admin, 0x438, tool_loop).await;
    let mut references = grown.candidates(&admin).await;
    references.insert(0, grown.chapter_text(1, 2));
    grown.run(&store, &admin, 2, &grow, references).await;
    let message = format!("{REVISE} SCRIPT:propose_two_candidates");
    let references = grown.candidates(&admin).await[1..].to_vec();
    let run_id = grown.run(&store, &admin, 3, &message, references).await;
    observed.push((
        "two_candidates",
        texts(&admin, &grown.source_run).await,
        texts(&admin, &run_id).await,
    ));

    let again = |text: &str| format!("{text} Keep the voice consistent.");
    let candidate = again(storyos_core::SECOND_PROSE_CHANGE_TEXT);
    let joined = |sentence: &str| format!("{sentence} Join the scene.");
    assert_eq!(
        observed,
        vec![
            (
                "grow_gap",
                json!([["none", 2, [candidate]]]),
                json!([["none", 1, [joined("Wind rose.")]]])
            ),
            (
                "grow_unjoinable",
                json!([["none", 2, [candidate]]]),
                json!([["none", 1, [joined("Rain fell.")]]])
            ),
            (
                "a new Block between",
                json!([["none", 3, [again(&candidate)]]]),
                json!([["none", 1, [joined("Night came."), joined("Wind rose.")]]])
            ),
            (
                "two_candidates",
                json!([[
                    "atomic",
                    3,
                    [
                        again(&candidate),
                        again(&joined("Night came.")),
                        joined("Wind rose.")
                    ]
                ]]),
                json!([])
            ),
        ]
    );
}
