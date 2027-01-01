//! The Host Tool `propose_replacement` (ADR 0170) in the store: the record of an accepted call, the
//! refusal that names each place to correct, one change for each Run, more than 500 places, and a Run
//! that the author stops.

use serde_json::{Value, json};
use storyos_adapter_fake_destination::FakeDestination;
use storyos_application::{
    AgentRunReadSelection, ConversationSelection, NoContractFaults, complete_agent_run,
};
use storyos_core::REPLACEMENT_WAITS_RESULT;

use crate::shared_tests::agent_run_finish_rule::complete;
use crate::shared_tests::agent_run_load_skill::calls;
use crate::shared_tests::agent_run_propose_replacement::{doubt, script};
use crate::shared_tests::agent_run_read_chapter::{call_ids, finish, project, read_head};
use crate::shared_tests::agent_run_steering::{
    AuthorAction, AuthorAt, Moment, cancellation, claim_duties, settle,
};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::chapter_list_context::admitted;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::model_gateway::RuntimeClock;

fn accepted() -> Value {
    json!([
        "propose_replacement",
        "settled",
        null,
        REPLACEMENT_WAITS_RESULT,
        true
    ])
}

/// The records of the Run, and the counts of its Proposals and of the changes of the manuscript.
async fn records(admin: &crate::statement_cache::Client, run_id: &str) -> Value {
    json_of(
        admin,
        "SELECT jsonb_build_array(
                  (SELECT jsonb_agg(attempt.payload -> 'proposed_replacement')
                     FROM storyos.model_attempts AS attempt
                    WHERE attempt.run_id = run.run_id AND attempt.payload ? 'proposed_replacement'),
                  (SELECT count(*) FROM storyos.proposals AS proposal
                    WHERE proposal.project_id = run.project_id),
                  (SELECT count(*) FROM storyos.model_attempts AS attempt
                    WHERE attempt.run_id = run.run_id AND attempt.payload ? 'proposed_edit'))::text
           FROM storyos.agent_runs AS run WHERE run.run_id = $1::text::uuid",
        &[&run_id],
    )
    .await
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_accepted_call_keeps_its_record_and_changes_no_text() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let blocks = ["林舟来了。", "小舟说，小舟靠岸了，小舟笑了。"];
    let (scope, chapter_a, fog, _) = project(&store, &admin, "5da", 0x5db0, &blocks).await;
    let head = read_head(&admin, &chapter_a).await;
    let judged = head.block_ids[1].as_str();
    // The first call gives two of the three results. The Host names the third place, and the author
    // sees no replacement of that call.
    let name = json!({"text": "林舟", "replacement": "林晚", "places": null});
    let incomplete = script(&json!([name, doubt(&[(judged, 1)], &[(judged, 2)], &[])]));
    let correct = script(&json!([
        name,
        doubt(&[(judged, 1)], &[(judged, 2)], &[(judged, 3)])
    ]));
    // One Run makes one change, so the Host refuses the call after the accepted one.
    let message = format!("{incomplete}\n{correct}\n{correct}");
    let new = ConversationSelection::New;
    let run_id = admitted(&store, &scope, &chapter_a, "5dc", &message, new).await;
    complete(&store, &admin, &scope, &run_id).await;

    let missing = format!(
        "The Host refused this call because the results are not equal to the matches in the \
         text that you can read, so the author sees no replacement. 1 matches have no result, 0 \
         results name no match, and 0 matches have two results. Correct these places, and call again \
         with the result of each match:\n[no result] \"小舟\" in Chapter 1, block 2, block_id {judged}, match 3"
    );
    let after = storyos_core::ProposeEditRefusal::AfterProposal;
    assert_eq!(
        calls(&admin, &run_id).await,
        json!([
            "completed",
            [
                ["propose_replacement", "refused", "places", missing, true],
                accepted(),
                [
                    "propose_replacement",
                    "refused",
                    after.label(),
                    after.result_text(),
                    true
                ],
                finish(),
            ]
        ])
    );
    let ids = call_ids(&admin, &run_id, None).await;
    let digest = storyos_core::block_text_digest(blocks[1]);
    let record = json!({
        "tool_call_id": ids[1],
        "summary": "全书找到两种叫法。",
        "pairs": [
            {"text": "林舟", "replacement": "林晚", "doubt": false, "count": 1},
            {"text": "小舟", "replacement": "小晚", "doubt": true, "count": 1},
        ],
        "judged": [{"block_id": judged, "text_digest": digest, "results": [
            {"pair": 1, "start": 0, "side": "change"},
            {"pair": 1, "start": 12, "side": "keep", "reason": "说的是船"},
            {"pair": 1, "start": 30, "side": "unsure", "reason": "都说得通"},
        ]}],
        "revision_ids": [head.revision_id, read_head(&admin, &fog).await.revision_id],
    });
    assert_eq!(records(&admin, &run_id).await, json!([[record], 0, 0]));
    assert_eq!(
        read_head(&admin, &chapter_a).await.revision_id,
        head.revision_id
    );
}

/// Case 4: a name with doubt has 600 places. The search goes on after its first result, and the call
/// gives one result for each place.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_name_with_more_than_500_places_gets_a_result_for_each_one() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    // The two Blocks fit in the Working text, but not in one result, whose JSON has two characters for
    // each quotation mark.
    let block = format!("{}{}", "小舟。".repeat(300), "\"".repeat(14_000));
    let blocks = [block.as_str(), block.as_str()];
    let (scope, chapter_a, _, _) = project(&store, &admin, "5dd", 0x5de0, &blocks).await;
    let ids = read_head(&admin, &chapter_a).await.block_ids;
    let mut pair = doubt(&[(&ids[0], 1), (&ids[1], 1)], &[], &[]);
    for place in pair["places"]["change"].as_array_mut().unwrap() {
        place["through"] = json!(300);
    }
    let message = format!(
        "SCRIPT:search_manuscript 小舟\nSCRIPT:search_manuscript 小舟|{}\n{}",
        ids[0],
        script(&json!([pair]))
    );
    let new = ConversationSelection::New;
    let run_id = admitted(&store, &scope, &chapter_a, "5df", &message, new).await;
    complete(&store, &admin, &scope, &run_id).await;

    let calls = calls(&admin, &run_id).await;
    let header = |index: usize| -> Value {
        let text = calls[1][index][3].as_str().unwrap();
        serde_json::from_str(text.lines().next().unwrap()).unwrap()
    };
    let shown = |complete: bool| {
        json!({"blocks": 2, "blocks_returned": 1, "complete": complete, "matches": 600,
               "query": "小舟"})
    };
    assert_eq!(
        (header(0), header(1), &calls[1][2]),
        (shown(false), shown(true), &accepted())
    );
    assert_eq!(
        records(&admin, &run_id).await[0][0]["pairs"],
        json!([{"text": "小舟", "replacement": "小晚", "doubt": true, "count": 600}])
    );
}

/// Case 18: a Run that the author stops during the request of the call has no card. A Run that the author
/// stops after the call keeps its card.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_stopped_run_keeps_the_card_of_its_settled_call() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_a, _, _) = project(&store, &admin, "64d", 0x64e0, &["林舟来了。"]).await;
    let message = script(&json!([
        {"text": "林舟", "replacement": "林晚", "places": null}
    ]));
    let mut states = Vec::new();
    for (lead, base, request) in [("64f", 0x6550, 1), ("653", 0x6560, 2)] {
        let new = ConversationSelection::New;
        let run_id = admitted(&store, &scope, &chapter_a, lead, &message, new).await;
        let cancel = Box::new(cancellation(&store, &scope, base, &run_id).await);
        let moment = Moment::DuringRequest(request);
        let author = AuthorAt::new(&store, moment, AuthorAction::Cancel(cancel));
        let _cancelled = settle(&store, &admin, &scope, &run_id, &author).await;
        // The claim does the duties of the request that was out, so the Run leaves no work.
        let claim = claim_duties(&admin, &scope, &run_id).await.unwrap();
        complete_agent_run(
            &store,
            &FakeDestination,
            &NoContractFaults,
            &RuntimeClock,
            &claim,
        )
        .await
        .unwrap();
        let run = store
            .read_agent_run(&scope, &run_id, &AgentRunReadSelection::Current)
            .await
            .unwrap()
            .unwrap();
        let results = json!(run.results.unwrap_or_default());
        states.push((
            run.status,
            results[0]["kind"].clone(),
            results[0]["state"].clone(),
        ));
    }
    let stopped = storyos_core::AgentRunStatus::Cancelled;
    assert_eq!(
        states,
        [
            (stopped, json!(null), json!(null)),
            (stopped, json!("replacement"), json!("waiting")),
        ]
    );
}
