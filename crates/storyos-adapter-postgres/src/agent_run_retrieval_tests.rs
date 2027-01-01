use crate::AgentTraceItem::{Arguments, OutputText, Result as ToolResult};
use serde_json::json;
use storyos_application::{CompleteAgentRunError, NoContractFaults, complete_agent_run};

use crate::shared_tests::agent_run_retrieval::{
    AfterExchange, adapter, broken_stream, complete_plan, destination, http_reply, real_run,
    recovery,
};
use crate::shared_tests::agent_run_tool_exposure::message;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::model_gateway::RuntimeClock;
use crate::shared_tests::model_gateway::claim_run;

/// The stored complete response that a Retrieve reads: the answer "Keep it." and a `finish` call.
pub(crate) fn stored_finish(reference: &str) -> String {
    retrieved_finish(reference, "completed")
}

fn retrieved_finish(reference: &str, status: &str) -> String {
    let call = json!({"id": "fc_finish", "type": "function_call", "status": "completed",
        "call_id": format!("call_finish_{reference}"), "name": "finish",
        "arguments": json!({"used_memory": []}).to_string()});
    let body = json!({"id": reference, "status": status, "output": [message("Keep it."), call],
        "usage": {"input_tokens": 40, "output_tokens": 4}});
    http_reply(&body.to_string())
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_restarted_worker_retrieves_the_committed_reference_once_and_settles_the_result() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (base, served) =
        destination(vec![broken_stream("resp_c41"), stored_finish("resp_c41")]).await;
    let (scope, run_id) = real_run(&store, &admin, "c41", &base).await;
    let crash = AfterExchange {
        admin: &admin,
        statement: format!(
            "UPDATE storyos.agent_runs SET fence_token = fence_token + 1 WHERE run_id = '{run_id}'"
        ),
    };
    let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
    let crashed =
        complete_agent_run(&store, &crash, &NoContractFaults, &RuntimeClock, &claim).await;
    let claim = claim_run(&admin, scope, run_id.clone()).await;
    complete_agent_run(&store, &adapter(), &NoContractFaults, &RuntimeClock, &claim)
        .await
        .unwrap();

    let page = store
        .agent_trace_steps(&claim.project_scope, &run_id, /*after*/ None)
        .await
        .unwrap()
        .unwrap();
    let [original, retrieval] = page.attempts.as_slice() else {
        panic!("expected the original request and its Retrieve");
    };
    assert_eq!(
        (
            original.role.as_str(),
            original.usage,
            retrieval.role.as_str(),
            retrieval.usage,
            retrieval.related_attempt_id.as_ref()
        ),
        (
            "decision",
            storyos_application::ModelUsage::Reported {
                input_tokens: 40,
                output_tokens: 4
            },
            "retrieval",
            storyos_application::ModelUsage::Unknown,
            Some(&original.attempt_id)
        )
    );

    // A recovered finish supplies its arguments to a ToolCall on the original Attempt.
    let calls = store
        .agent_trace_calls(&claim.project_scope, &run_id, /*after*/ None)
        .await
        .unwrap()
        .unwrap();
    let call = &calls.calls[0];
    let item = async |source| {
        store
            .agent_trace_item(&claim.project_scope, &run_id, &call.tool_call_id, source)
            .await
            .unwrap()
            .unwrap()
            .content
    };
    let arguments = item(Arguments).await.unwrap();
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&arguments).unwrap(),
        json!({"used_memory": []})
    );
    let result = item(ToolResult).await.unwrap();
    let restricted = "jsonb_set(payload, '{covered_copy_restricted}', 'true')";
    for (id, damage) in [
        (&original.attempt_id, restricted),
        (
            &original.attempt_id,
            "jsonb_set(payload, '{response_reference}', to_jsonb('other'::text))",
        ),
        (&original.attempt_id, "payload - 'response_reference'"),
        (&original.attempt_id, "payload - 'items'"),
        (&original.attempt_id, "payload - 'wire'"),
        (
            &original.attempt_id,
            "payload - 'original_result_retrieval'",
        ),
        (&original.attempt_id, "payload #- '{decision,call_ids}'"),
        (&retrieval.attempt_id, restricted),
        (&retrieval.attempt_id, "payload - 'wire'"),
        (
            &retrieval.attempt_id,
            "jsonb_set(payload, '{produced_binding}', jsonb_build_object('covered_copy_restricted',true))",
        ),
        (
            &retrieval.attempt_id,
            "payload #- '{evidence,0,availability}'",
        ),
        (
            &retrieval.attempt_id,
            "jsonb_set(payload, '{original_model_attempt_id}', to_jsonb(gen_random_uuid()))",
        ),
        (&retrieval.attempt_id, "payload #- '{items,1,arguments}'"),
    ] {
        let payload: String = admin.query_one(
            "SELECT payload::text FROM storyos.model_attempts WHERE model_attempt_id = $1::text::uuid",
            &[id],
        ).await.unwrap().get(0);
        admin
            .execute(
                &format!(
                    "UPDATE storyos.model_attempts SET payload = {damage}
            WHERE model_attempt_id = $1::text::uuid"
                ),
                &[id],
            )
            .await
            .unwrap();
        assert!(item(Arguments).await.is_none(), "{damage}");
        if id == &original.attempt_id && damage == restricted {
            assert!(item(ToolResult).await.is_none());
        } else {
            assert_eq!(item(ToolResult).await.as_ref(), Some(&result));
        }
        admin
            .execute(
                "UPDATE storyos.model_attempts SET payload = $2::text::jsonb
            WHERE model_attempt_id = $1::text::uuid",
                &[id, &payload],
            )
            .await
            .unwrap();
        assert_eq!(item(Arguments).await.as_ref(), Some(&arguments));
    }

    assert_eq!(
        (
            crashed
                .err()
                .map(|error| matches!(error, CompleteAgentRunError::StaleFence)),
            recovery(&admin, &run_id).await,
            served.await.unwrap(),
        ),
        (
            Some(true),
            [
                Some("completed".to_owned()),
                None,
                Some("Keep it.".to_owned()),
                Some("settled".to_owned()),
                None,
                Some("true".to_owned()),
                Some("decision:true,retrieval:true".to_owned()),
            ],
            vec![
                "POST /api/plan/v3/responses HTTP/1.1".to_owned(),
                "GET /api/plan/v3/responses/resp_c41 HTTP/1.1".to_owned(),
            ],
        )
    );
    admin
        .execute(
            "DELETE FROM storyos.model_attempts WHERE model_attempt_id = $1::text::uuid",
            &[&retrieval.attempt_id],
        )
        .await
        .unwrap();
    assert!(item(Arguments).await.is_none());
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_route_that_is_no_longer_admitted_keeps_the_result_unknown_and_sends_no_retrieve() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (base, served) = destination(vec![broken_stream("resp_c44")]).await;
    let (scope, run_id) = real_run(&store, &admin, "c44", &base).await;
    let off = AfterExchange {
        admin: &admin,
        statement: format!(
            "SET session_replication_role = replica;
             UPDATE storyos.project_policy_revisions SET availability = 'unavailable'
              WHERE project_id = '{}';
             SET session_replication_role = DEFAULT;",
            scope.project_id.as_ref()
        ),
    };
    let claim = claim_run(&admin, scope, run_id.clone()).await;
    complete_agent_run(&store, &off, &NoContractFaults, &RuntimeClock, &claim)
        .await
        .unwrap();

    assert_eq!(
        (recovery(&admin, &run_id).await, served.await.unwrap()),
        (
            [
                // The successor gate then pauses the Run, because assistance is off.
                Some("paused".to_owned()),
                Some(
                    r#"{"kind": "unknown_create_successor", "reason": "authority_unavailable"}"#
                        .to_owned()
                ),
                None,
                Some("kept_unknown".to_owned()),
                Some("destination_mismatch".to_owned()),
                Some("false".to_owned()),
                Some("decision:true".to_owned()),
            ],
            vec!["POST /api/plan/v3/responses HTTP/1.1".to_owned()],
        )
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_complete_function_item_does_not_complete_a_retrieved_partial_response() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let reply = retrieved_finish("resp_c42", "incomplete");
    let (base, served) = destination(vec![broken_stream("resp_c42"), reply]).await;
    let (scope, run_id) = real_run(&store, &admin, "c42", &base).await;
    complete_plan(&store, &admin, &scope, &run_id).await;
    assert_eq!(served.await.unwrap().len(), 2);
    let page = store
        .agent_trace_steps(&scope, &run_id, /*after*/ None)
        .await
        .unwrap()
        .unwrap();
    let [original, retrieval] = page.attempts.as_slice() else {
        panic!("expected the original and its Retrieve")
    };
    assert_eq!(
        retrieval.related_attempt_id.as_ref(),
        Some(&original.attempt_id)
    );
    for attempt in [original, retrieval] {
        assert!(attempt.output.complete_items);
        assert_eq!(attempt.output.state(), "partial", "{}", attempt.role);
    }
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn only_the_reference_of_the_received_response_identifies_a_recovered_answer() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let requested = "resp_original";
    for (prefix, received) in [
        ("c4c", Some(requested)),
        ("c4d", None),
        ("c4e", Some("resp_other")),
    ] {
        let mut response = json!({"status":"completed","output":[
            {"id":"msg_01","type":"message","role":"assistant","status":"completed",
             "content":[{"type":"output_text","text":"Recovered text."}]},
            {"id":"fc_finish","type":"function_call","status":"completed","call_id":"call_finish",
             "name":"finish","arguments":json!({"used_memory":[]}).to_string()}
        ]});
        if let Some(id) = received {
            response["id"] = json!(id);
        }
        let (base, served) = destination(vec![
            broken_stream(requested),
            http_reply(&response.to_string()),
        ])
        .await;
        let (scope, run_id) = real_run(&store, &admin, prefix, &base).await;
        complete_plan(&store, &admin, &scope, &run_id).await;
        assert_eq!(
            served.await.unwrap()[1],
            "GET /api/plan/v3/responses/resp_original HTTP/1.1"
        );
        let steps = store
            .agent_trace_steps(&scope, &run_id, /*after*/ None)
            .await
            .unwrap()
            .unwrap();
        let calls = store
            .agent_trace_calls(&scope, &run_id, /*after*/ None)
            .await
            .unwrap()
            .unwrap();
        let call = &calls.calls[0].tool_call_id;
        let read = async |id: &str, item| {
            store
                .agent_trace_item(&scope, &run_id, id, item)
                .await
                .unwrap()
                .unwrap()
                .content
        };
        let matched = received == Some(requested);
        assert_eq!(read(call, Arguments).await.is_some(), matched, "{prefix}");
        assert!(read(call, ToolResult).await.is_some());
        assert_eq!(steps.attempts.len(), 2);
        for attempt in &steps.attempts {
            assert_eq!(
                read(&attempt.attempt_id, OutputText(0)).await.as_deref(),
                matched.then_some("Recovered text."),
                "{prefix} {}",
                attempt.role
            );
        }

        if matched {
            let attempt_id = &steps.attempts[0].attempt_id;
            let payload = crate::shared_tests::json_row::json_of(
                &admin,
                "SELECT payload::text FROM storyos.model_attempts WHERE model_attempt_id = $1::text::uuid",
                &[attempt_id],
            )
            .await;
            let write = async |value: &serde_json::Value| {
                admin
                    .execute(
                        "UPDATE storyos.model_attempts SET payload = $2::text::jsonb
                          WHERE model_attempt_id = $1::text::uuid",
                        &[attempt_id, &value.to_string()],
                    )
                    .await
                    .unwrap();
            };
            for field in [
                "owner_user_id",
                "project_id",
                "conversation_id",
                "assembly_manifest_id",
            ] {
                let mut damaged = payload.clone();
                damaged["original_result_retrieval"][field] = json!(attempt_id);
                write(&damaged).await;
                for attempt in &steps.attempts {
                    assert!(
                        read(&attempt.attempt_id, OutputText(0)).await.is_none(),
                        "{field} {}",
                        attempt.role
                    );
                }
                assert!(read(call, Arguments).await.is_none());
                assert!(read(call, ToolResult).await.is_some());
            }
            write(&payload).await;
        }

        // A selected Tool request cannot come from an observation after cancellation.
        if received.is_none() {
            admin
                .execute(
                    "UPDATE storyos.model_attempts SET payload = jsonb_set(payload,
                '{original_result_retrieval,disposition}', to_jsonb('evidence_only'::text))
                WHERE run_id = $1::text::uuid AND attempt_role = 'decision'",
                    &[&run_id],
                )
                .await
                .unwrap();
            for attempt in &steps.attempts {
                assert!(read(&attempt.attempt_id, OutputText(0)).await.is_none());
            }
            assert!(read(call, Arguments).await.is_none());
            assert!(read(call, ToolResult).await.is_some());
        }
    }
}
