//! The admission of a version of a turn and of a message after a named Run (ADR 0138).

use storyos_application::{
    CacheUse, ConversationSelection, ModelResponse, ModelUsage, Observation, RefusableCommandError,
    RejectionCondition, RunPlace,
};
use storyos_core::CreateAgentRunRefusal;

use super::{after, old_form, path, version_of};
use crate::shared_tests::agent_run_finish_rule::{complete, conversation_of, text_item};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::memory_capture::park_queued_author_runs;
use crate::shared_tests::model_gateway::{Admission, queued_run};
use crate::shared_tests::runtime_qualification::{ScriptedAgentPlan, authorized, settle};
use crate::shared_tests::test_leads::lead_prefix;

pub(super) fn answer(reference: &str) -> ScriptedAgentPlan {
    ScriptedAgentPlan::new(Observation::Terminal(ModelResponse {
        state: storyos_core::StreamItemState::Complete,
        items: vec![text_item(&format!("Answer {reference}."))],
        usage: ModelUsage::Reported {
            input_tokens: 90,
            output_tokens: 30,
        },
        cache_use: CacheUse::Unknown,
        response_reference: Some(reference.to_owned()),
    }))
}

/// The first request of a Run as the Host sent it: the prior response, the earlier messages and
/// turns, and the prior binding that its Model Attempt stored.
type Sent = (Option<String>, Vec<String>, String, serde_json::Value);

/// A version sends the prior response and the earlier turns that the request of its Run sent:
/// for a completed Run, a refused Run, the first Run of a Conversation, and the first Run of a
/// branch.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_version_sends_the_prior_response_and_the_earlier_turns_of_the_request_of_its_run() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    park_queued_author_runs(&admin).await;
    let prefix = |index: u16| lead_prefix([0xa48, 0xcf8][usize::from(index / 8)], index % 8);
    let (scope, chapter_id, c1) = queued_run(&store, &prefix(0), authorized()).await;
    settle(&store, &admin, &scope, &c1, &answer("resp_c1")).await;
    let run = async |index: u16, conversation: u16, place: RunPlace, adapter: ScriptedAgentPlan| {
        let message = format!("Message {index}.");
        let run_id = Admission {
            destination: authorized(),
            message: &message,
            conversation: match index == conversation {
                true => ConversationSelection::New,
                false => conversation_of(&prefix(conversation)),
            },
            place,
            ..Default::default()
        }
        .admit(&store, &scope, &chapter_id, &prefix(index))
        .await;
        settle(&store, &admin, &scope, &run_id, &adapter).await;
        let request = adapter.seen.into_inner().unwrap().swap_remove(0);
        let stored = json_of(
            &admin,
            "SELECT jsonb_build_array(payload #> '{continuation,prior_continuation_binding_id}',
                                      run.status)::text
               FROM storyos.model_attempts
               JOIN storyos.agent_runs AS run USING (owner_user_id, project_id, run_id)
              WHERE run_id = $1::text::uuid AND attempt_role = 'decision'
                AND decision_position = 0",
            &[&run_id],
        )
        .await;
        let sent: Sent = (
            request.previous_response_reference,
            request.earlier_author_messages,
            format!("{:?}", request.earlier_turns),
            stored,
        );
        (run_id, sent)
    };
    let refusal = ScriptedAgentPlan::new(Observation::Rejected {
        condition: RejectionCondition::NoCondition,
        detail: "invalid_request".to_owned(),
    });
    let (c2, completed) = run(1, 0, RunPlace::AfterNewest, answer("resp_c2")).await;
    let (_, completed_version) = run(2, 0, version_of(&c2), answer("resp_c2v")).await;
    let (d1, _) = run(3, 3, RunPlace::AfterNewest, answer("resp_d1")).await;
    let (d2, refused) = run(4, 3, RunPlace::AfterNewest, refusal).await;
    let (d2v, refused_version) = run(5, 3, version_of(&d2), answer("resp_d2v")).await;
    let (e1, first) = run(6, 6, RunPlace::AfterNewest, answer("resp_e1")).await;
    let (_, first_version) = run(7, 6, version_of(&e1), answer("resp_e1v")).await;
    let (f1, branch) = run(8, 8, after(&c1), answer("resp_f1")).await;
    let (_, branch_version) = run(9, 8, version_of(&f1), answer("resp_f1v")).await;

    let prior = |sent: &Sent| (sent.0.clone(), sent.3[0].clone());
    let versions = [
        &completed_version,
        &refused_version,
        &first_version,
        &branch_version,
    ];

    assert_eq!(
        versions.map(prior),
        [&completed, &refused, &first, &branch].map(prior)
    );
    assert_eq!(
        [&completed, &refused, &first, &branch].map(|sent| (sent.0.clone(), sent.3[1].clone())),
        [
            (Some("resp_c1".to_owned()), "completed".into()),
            (Some("resp_d1".to_owned()), "refused".into()),
            (None, "completed".into()),
            (None, "completed".into()),
        ]
    );
    // The earlier turns end before the turn of the Run. The first Run of a branch and its
    // version send the turn of the branch point, which comes before them (ADR 0140).
    assert_eq!(
        versions.map(|sent| (&sent.1, &sent.2)),
        [&completed, &refused, &first, &branch].map(|sent| (&sent.1, &sent.2))
    );
    // The prior response of a refused Run is that of the Run before it, so the place of its
    // version shows only in its columns and its path.
    let columns = json_of(
        &admin,
        "SELECT jsonb_build_array(predecessor_run_id, version_of_run_id)::text
           FROM storyos.agent_runs WHERE run_id = $1::text::uuid",
        &[&d2v],
    )
    .await;
    assert_eq!(
        (columns, path(&admin, &scope, &d2v).await),
        (serde_json::json!([d1, d2]), vec![d2v.clone(), d1.clone()])
    );
    assert_eq!(
        (branch.2.contains(&c1), branch.2.contains(&f1)),
        (true, false)
    );
}

/// Each refusal of a named Run, and the two path columns of each admitted Run. A refused
/// admission writes no Run.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_named_run_gets_its_refusal_or_its_place_and_a_refusal_writes_no_run() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    park_queued_author_runs(&admin).await;
    let prefix = |index: u16| lead_prefix([0xe00, 0xe08][usize::from(index / 8)], index % 8);
    let (scope, chapter_id, c1) =
        crate::shared_tests::agent_run_steering::queued(&store, &prefix(0)).await;
    complete(&store, &admin, &scope, &c1).await;
    let in_c = || conversation_of(&prefix(0));
    let admit = async |index: u16, conversation, place, run_id: Option<String>| {
        let call = Admission {
            conversation,
            place,
            run_id,
            ..Default::default()
        }
        .issued(&store, &scope, &chapter_id, &prefix(index))
        .await;
        let result = store.create_agent_run(&call.envelope, &call.input).await;
        let columns = json_of(
            &admin,
            "SELECT COALESCE((SELECT jsonb_build_array(predecessor_run_id, version_of_run_id)
                                FROM storyos.agent_runs WHERE run_id = $1::text::uuid),
                             'null')::text",
            &[&call.input.run_id],
        )
        .await;
        match result {
            Ok(_) => Ok((call.input.run_id, columns)),
            Err(RefusableCommandError::RefusedBeforeAdmission(refusal)) => Err((refusal, columns)),
            Err(error) => panic!("unexpected error {error:?}"),
        }
    };
    let settled = async |index: u16, conversation, place| {
        let (run_id, _) = admit(index, conversation, place, None).await.unwrap();
        complete(&store, &admin, &scope, &run_id).await;
        run_id
    };
    let c2 = settled(1, in_c(), RunPlace::AfterNewest).await;
    let d1 = settled(2, ConversationSelection::New, RunPlace::AfterNewest).await;
    let d2 = settled(3, conversation_of(&prefix(2)), RunPlace::AfterNewest).await;
    old_form(&admin, &[&d1, &d2]).await;
    let (c3, _) = admit(4, in_c(), after(&c2), None).await.unwrap();
    let refused = |refusal| Err((refusal, serde_json::Value::Null));
    let live = [
        admit(5, in_c(), version_of(&c3), None).await,
        admit(5, in_c(), after(&c3), None).await,
    ];
    complete(&store, &admin, &scope, &c3).await;
    let busy = CreateAgentRunRefusal::ConversationBusy;
    let outside = CreateAgentRunRefusal::RunNotInConversation;
    let followed = CreateAgentRunRefusal::RunHasFollowingTurn;
    let cases = [
        admit(5, in_c(), version_of(&d1), None).await,
        admit(5, in_c(), after(&d2), None).await,
        admit(5, in_c(), version_of(&c1), None).await,
        admit(5, in_c(), after(&c2), None).await,
        admit(5, conversation_of(&prefix(2)), after(&d1), None).await,
        admit(
            5,
            in_c(),
            version_of(&c3),
            Some(format!("018f0000-0000-7001-8000-00000004{}7", prefix(3))),
        )
        .await,
    ];
    let (v1, v1_columns) = admit(6, in_c(), version_of(&c3), None).await.unwrap();
    complete(&store, &admin, &scope, &v1).await;
    let (v2, v2_columns) = admit(7, in_c(), version_of(&c3), None).await.unwrap();
    complete(&store, &admin, &scope, &v2).await;
    let (_, v3_columns) = admit(8, in_c(), version_of(&v1), None).await.unwrap();
    let (_, old_columns) = admit(9, conversation_of(&prefix(2)), version_of(&d2), None)
        .await
        .unwrap();
    // A branch at a Run is in another Conversation, so the Run has no following turn in its own
    // Conversation: a version of it and a message after it are admitted there.
    let g1 = settled(10, ConversationSelection::New, RunPlace::AfterNewest).await;
    let g2 = settled(11, conversation_of(&prefix(10)), RunPlace::AfterNewest).await;
    settled(12, ConversationSelection::New, after(&g2)).await;
    let (g2v, g2v_columns) = admit(13, conversation_of(&prefix(10)), version_of(&g2), None)
        .await
        .unwrap();
    complete(&store, &admin, &scope, &g2v).await;
    let (_, g3_columns) = admit(14, conversation_of(&prefix(10)), after(&g2), None)
        .await
        .unwrap();
    // A following turn in work gets 409, not `conversation_busy`.
    let in_work = admit(15, conversation_of(&prefix(10)), version_of(&g2), None).await;

    assert_eq!(live, [refused(busy), refused(busy)]);
    assert_eq!(
        cases,
        [
            refused(outside),
            refused(outside),
            refused(followed),
            refused(followed),
            refused(followed),
            refused(busy),
        ]
    );
    assert_eq!(
        (g2v_columns, g3_columns, in_work),
        (
            serde_json::json!([g1, g2]),
            serde_json::json!([g2, null]),
            refused(followed)
        )
    );
    let both = serde_json::json!([c2, c3]);
    assert_eq!(
        [v1_columns, v2_columns, v3_columns, old_columns],
        [
            both.clone(),
            both.clone(),
            both,
            serde_json::json!([d1, d2])
        ]
    );
}

/// Only a branch reads the final answer of the named Run (ADR 0140). The proof is
/// the plan of the admission query: a test of the answer cannot show it, because Core ignores the
/// fact for a version and for a message after a named Run. The final answer read is the only part
/// of the query that reads `storyos.model_attempts` and `storyos.tool_calls` (its two sources, the
/// selected advisory Decision and the counted `finish` call), so a scan of one of them with `loops`
/// above 0 is the read. The named Run completed with no final answer, so a branch must read both
/// sources. A version and a message after a named Run have the same parameters (the named
/// Conversation and the named Run), so one plan is the plan of both.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn only_a_branch_reads_the_final_answer_of_the_named_run() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    park_queued_author_runs(&admin).await;
    let (scope, chapter_id, first) =
        crate::shared_tests::agent_run_steering::queued(&store, "d3c").await;
    complete(&store, &admin, &scope, &first).await;
    let named = Admission {
        message: "SCRIPT:empty_final_answer",
        conversation: conversation_of("d3c"),
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, "d3d")
    .await;
    complete(&store, &admin, &scope, &named).await;
    let ConversationSelection::Existing { conversation_id } = conversation_of("d3c") else {
        unreachable!()
    };
    let new_run = uuid::Uuid::now_v7().to_string();
    let answer_reads = async |conversation_id: Option<&str>| {
        let explain = format!(
            "EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF) {}",
            crate::create_agent_run::place::PLACE_ADMISSION_SQL
        );
        let rows = admin
            .query(
                &explain,
                &[
                    &scope.owner_user_id.as_ref(),
                    &scope.project_id.as_ref(),
                    &conversation_id,
                    &new_run,
                    &Some(named.as_str()),
                    &storyos_core::AUTHOR_RESULT_OPERATIONS
                        .map(storyos_core::ToolOperation::function_name)
                        .as_slice(),
                ],
            )
            .await
            .unwrap();
        // The tables of the scans that ran. A scan that did not run shows `never executed`, and
        // the planner can also leave it out of the plan.
        let mut tables = rows
            .iter()
            .map(|row| row.get::<_, String>(/*idx*/ 0))
            .filter(|line| !line.contains("never executed"))
            .filter(|line| {
                line.split("loops=")
                    .nth(1)
                    .is_some_and(|loops| !loops.starts_with('0'))
            })
            .filter_map(|line| {
                ["model_attempts", "tool_calls"]
                    .into_iter()
                    .find(|table| line.contains(&format!(" on {table} ")))
            })
            .collect::<Vec<_>>();
        tables.sort_unstable();
        tables.dedup();
        tables
    };
    let status = json_of(
        &admin,
        "SELECT to_jsonb(status)::text FROM storyos.agent_runs WHERE run_id = $1::text::uuid",
        &[&named],
    )
    .await;
    let version_or_after = answer_reads(Some(&conversation_id)).await;
    let branch = answer_reads(None).await;

    assert_eq!(status, serde_json::json!("completed"));
    assert_eq!(version_or_after, Vec::<&str>::new());
    assert_eq!(branch, ["model_attempts", "tool_calls"]);
}
