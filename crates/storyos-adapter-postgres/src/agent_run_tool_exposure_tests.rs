use crate::statement_cache::Client;
use serde_json::json;
use storyos_application::{ConversationSelection, NoContractFaults, complete_agent_run};
use storyos_core::{
    BoundTool, DeploymentDestination, EXA_TOOL_REGISTRATION, ExposureFacts, RESEARCH_TOOL_OFFER,
    ToolCompatibilityDecision, ToolExposure, ToolRegistrationLifecycle,
};

use crate::shared_tests::agent_run_retrieval::{
    adapter, broken_stream, complete_plan, destination, http_reply, real_run, recovery,
    research_run,
};
use crate::shared_tests::agent_run_tool_exposure::{
    ARGUMENTS, QuarantineBeforeClaim, call, finish_stream, function_call_stream, host_exposure,
};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::model_gateway::{Admission, RuntimeClock, claim_run, queued_run};

/// The stored complete response that a Retrieve reads: one complete function call.
fn stored_function_call(reference: &str, arguments: &str) -> String {
    let body =
        json!({"id": reference, "status": "completed", "output": [call(arguments, "completed")],
        "usage": {"input_tokens": 90, "output_tokens": 30}})
        .to_string();
    http_reply(&body)
}

/// The Exposure of the research Tool and the Host Tools on the current Agent Plan Registration,
/// for a Run with Memory use.
fn research_exposure() -> ToolExposure {
    ToolExposure::compute(&ExposureFacts {
        bound: &[BoundTool {
            registration_revision: EXA_TOOL_REGISTRATION.revision.to_owned(),
            lifecycle: ToolRegistrationLifecycle::Active,
            compatibility: Some(ToolCompatibilityDecision::Compatible),
        }],
        model_registration_revision: storyos_core::AGENT_PLAN_REGISTRATION.revision,
        skill_catalog: false,
        memory_use: true,
        hybrid_search: false,
        run_kind: storyos_core::AgentRunKind::Author,
    })
}

/// The `tools` field of a request body that declares `exposure`.
fn declared(exposure: &ToolExposure) -> serde_json::Value {
    json!(
        exposure
            .declarations()
            .iter()
            .map(|declaration| json!({
                "type": "function",
                "name": declaration.name,
                "description": declaration.description,
                "parameters": declaration.parameters,
                "strict": true,
            }))
            .collect::<Vec<_>>()
    )
}

/// The status and settlement of the Run, and the input mapping, prior binding, Step Snapshot,
/// sent body, and items of its decision Attempt.
async fn attempt_facts(admin: &Client, run_id: &str) -> [Option<serde_json::Value>; 7] {
    let row = admin
        .query_one(
            "SELECT to_jsonb(run.status)::text, run.settlement::text,
                    (attempt.payload->'continuation'->'input_mapping')::text,
                    (attempt.payload->'wire'->'prior_continuation_binding_id')::text,
                    (attempt.payload->'step_snapshot'->'tool_exposure')::text,
                    attempt.payload->'wire'->>'serialized_payload',
                    (attempt.payload->'items')::text
               FROM storyos.agent_runs AS run
               JOIN storyos.model_attempts AS attempt
                 ON attempt.run_id = run.run_id AND attempt.attempt_role = 'decision'
                AND attempt.decision_position = 0
              WHERE run.run_id = $1::text::uuid",
            &[&run_id],
        )
        .await
        .unwrap();
    let parsed = |index: usize| {
        row.get::<_, Option<String>>(index)
            .map(|text| serde_json::from_str(&text).unwrap())
    };
    [0, 1, 2, 3, 4, 5, 6].map(parsed)
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_bound_tool_is_declared_on_a_new_transport_and_its_function_call_settles_the_run() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut replies = vec![finish_stream("resp_t1")];
    replies.push(function_call_stream("resp_t2"));
    // The continuation RunStep answers the refused ToolCall.
    replies.push(finish_stream("resp_t3"));
    let (base, served) = destination(replies).await;
    let plan = DeploymentDestination::VolcengineAgentPlan {
        qualification_authorization: None,
    };
    let (scope, chapter_id, first) = queued_run(&store, "f71", plan.clone()).await;
    admin
        .execute(
            "UPDATE storyos.processing_destination_identity_evidence_revisions
                SET endpoint = $2
              WHERE project_id = $1::text::uuid AND evidence_kind = 'volcengine_agent_plan_boundary'",
            &[&scope.project_id.as_ref(), &base],
        )
        .await
        .unwrap();
    let claim = claim_run(&admin, scope.clone(), first.clone()).await;
    complete_agent_run(&store, &adapter(), &NoContractFaults, &RuntimeClock, &claim)
        .await
        .unwrap();
    // The deployment starts to offer the research destination between the two requests of one
    // Conversation, so the second createAgentRun binds it.
    let second = Admission {
        destination: plan,
        message: "Check the tide tables of 1890.",
        conversation: ConversationSelection::Existing {
            conversation_id: "018f0000-0000-7001-8000-00000006f716".to_owned(),
        },
        research: Some(&RESEARCH_TOOL_OFFER),
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, "f72")
    .await;
    let claim = claim_run(&admin, scope, second.clone()).await;
    complete_agent_run(&store, &adapter(), &NoContractFaults, &RuntimeClock, &claim)
        .await
        .unwrap();
    let exposure = research_exposure();
    let [
        status,
        settlement,
        mapping,
        prior_binding,
        snapshot,
        body,
        items,
    ] = attempt_facts(&admin, &second).await;
    let body = body.unwrap();
    let declared: Vec<serde_json::Value> = exposure
        .declarations()
        .into_iter()
        .map(|declaration| {
            json!({
                "type": "function",
                "name": declaration.name,
                "description": declaration.description,
                "parameters": declaration.parameters,
                "strict": true,
            })
        })
        .collect();

    assert_eq!(
        (
            attempt_facts(&admin, &first).await[2..5].to_vec(),
            status,
            settlement,
            mapping,
            prior_binding,
            snapshot,
            body["tools"].clone(),
            body["tool_choice"].clone(),
            body.get("previous_response_id").cloned(),
            items,
            served.await.unwrap(),
        ),
        (
            vec![
                Some(json!("none")),
                Some(serde_json::Value::Null),
                Some(host_exposure().snapshot()),
            ],
            Some(json!("completed")),
            None,
            Some(json!("new_transport")),
            Some(serde_json::Value::Null),
            Some(exposure.snapshot()),
            json!(declared),
            json!("required"),
            None,
            Some(json!([{
                "item_id": "fc_01",
                "role": "tool",
                "state": "complete",
                "phase": "complete",
                "text": null,
                "summary": null,
                "call_id": "call_01",
                "arguments": ARGUMENTS,
                "refusal": null,
                "native_type": "function_call",
                "name": "web_search"
            }])),
            vec!["POST /api/plan/v3/responses HTTP/1.1".to_owned(); 3],
        )
    );
}

/// The result label and items of the retrieval Attempt of the Run.
async fn retrieval_facts(admin: &Client, run_id: &str) -> (Option<String>, Option<String>) {
    let row = admin
        .query_one(
            "SELECT payload->>'result', payload->'items'->0->>'name'
               FROM storyos.model_attempts
              WHERE run_id = $1::text::uuid AND attempt_role = 'retrieval'",
            &[&run_id],
        )
        .await
        .unwrap();
    (row.get(0), row.get(1))
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_retrieved_call_of_an_unexposed_name_is_a_refused_call_and_the_run_continues() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut replies = vec![
        broken_stream("resp_f73"),
        stored_function_call("resp_f73", ARGUMENTS),
    ];
    replies.push(finish_stream("resp_f73b"));
    let (base, served) = destination(replies).await;
    let (scope, run_id) = real_run(&store, &admin, "f73", &base).await;
    let claim = claim_run(&admin, scope, run_id.clone()).await;
    complete_agent_run(&store, &adapter(), &NoContractFaults, &RuntimeClock, &claim)
        .await
        .unwrap();

    // A refused call keeps its raw arguments. Its unexposed name is not a known operation.
    let page = store
        .agent_trace_calls(&claim.project_scope, &run_id, /*after*/ None)
        .await
        .unwrap()
        .unwrap();
    let call = &page.calls[0];
    let item = store
        .agent_trace_item(
            &claim.project_scope,
            &run_id,
            &call.tool_call_id,
            crate::AgentTraceItem::Arguments,
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        (call.tool.operation, item.content.as_deref()),
        (None, Some(ARGUMENTS))
    );

    assert_eq!(
        (
            recovery(&admin, &run_id).await,
            retrieval_facts(&admin, &run_id).await,
            attempt_facts(&admin, &run_id).await[6].clone(),
            served.await.unwrap(),
        ),
        (
            [
                Some("completed".to_owned()),
                None,
                Some("Keep it.".to_owned()),
                Some("settled".to_owned()),
                None,
                Some("true".to_owned()),
                Some("decision:true,retrieval:true,decision:true".to_owned()),
            ],
            (
                Some("complete_selected".to_owned()),
                Some("web_search".to_owned()),
            ),
            // The provisional item of the lost stream is not in the retrieved response, so it
            // leaves the items (#2176).
            Some(json!([{
                "item_id": "fc_01",
                "role": "tool",
                "state": "complete",
                "phase": "complete",
                "text": null,
                "summary": null,
                "call_id": "call_01",
                "arguments": ARGUMENTS,
                "refusal": null,
                "native_type": "function_call",
                "name": "web_search"
            }])),
            vec![
                "POST /api/plan/v3/responses HTTP/1.1".to_owned(),
                "GET /api/plan/v3/responses/resp_f73 HTTP/1.1".to_owned(),
                "POST /api/plan/v3/responses HTTP/1.1".to_owned(),
            ],
        )
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_exposure_change_before_the_claim_sends_the_request_again_with_the_current_exposure() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (base, served) = destination(vec![finish_stream("resp_f79")]).await;
    let (scope, run_id) = research_run(&store, &admin, "f79", &base).await;
    let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
    let route = QuarantineBeforeClaim {
        admin: &admin,
        successor: false,
        quarantined: std::sync::atomic::AtomicBool::new(/*v*/ false),
        prepared: std::sync::Mutex::new(Vec::new()),
    };
    complete_agent_run(&store, &route, &NoContractFaults, &RuntimeClock, &claim)
        .await
        .unwrap();
    crate::shared_tests::agent_run_tool_call::reactivate_research_revision(
        &admin,
        EXA_TOOL_REGISTRATION.revision,
    )
    .await;
    let attempts: i64 = admin
        .query_one(
            "SELECT count(*) FROM storyos.model_attempts WHERE run_id = $1::text::uuid",
            &[&run_id],
        )
        .await
        .unwrap()
        .get(0);
    let [status, _, _, _, snapshot, body, _] = attempt_facts(&admin, &run_id).await;
    let prepared = route.prepared.into_inner().unwrap();

    assert_eq!(
        (
            prepared,
            attempts,
            status,
            snapshot,
            body.and_then(|body| body.get("tools").cloned()),
            served.await.unwrap(),
        ),
        (
            vec![
                (
                    research_exposure().snapshot(),
                    Some(declared(&research_exposure()))
                ),
                (host_exposure().snapshot(), Some(declared(&host_exposure()))),
            ],
            1,
            Some(json!("completed")),
            Some(host_exposure().snapshot()),
            Some(declared(&host_exposure())),
            vec!["POST /api/plan/v3/responses HTTP/1.1".to_owned(); 1],
        )
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_recovered_search_keeps_the_default_of_its_omitted_result_count() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (base, served) = destination(vec![
        broken_stream("resp_c43"),
        stored_function_call("resp_c43", r#"{"query":"tide tables of 1890"}"#),
        finish_stream("resp_c43b"),
    ])
    .await;
    let (scope, run_id) = research_run(&store, &admin, "c43", &base).await;
    complete_plan(&store, &admin, &scope, &run_id).await;
    assert_eq!(served.await.unwrap().len(), 3);
    let page = store
        .agent_trace_calls(&scope, &run_id, /*after*/ None)
        .await
        .unwrap()
        .unwrap();
    let call = &page.calls[0];
    assert_eq!(call.tool.result(), "unavailable");
    let read = async || {
        store
            .agent_trace_item(
                &scope,
                &run_id,
                &call.tool_call_id,
                crate::AgentTraceItem::Arguments,
            )
            .await
            .unwrap()
            .unwrap()
            .content
    };
    let value = read().await.unwrap();
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&value).unwrap(),
        json!({"query":"tide tables of 1890", "result_count":null})
    );
    admin
        .execute(
            "UPDATE storyos.tool_calls SET arguments = jsonb_set(arguments, '{result_count}', '2')
        WHERE tool_call_id = $1::text::uuid",
            &[&call.tool_call_id],
        )
        .await
        .unwrap();
    assert!(read().await.is_none());
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_recovered_refusal_gives_the_stored_replacement_for_a_null_character() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let raw = "{\"query\":\"tide\\\\\u{0}tables\",\"result_count\":null}";
    let (base, served) = destination(vec![
        broken_stream("resp_c4f"),
        stored_function_call("resp_c4f", raw),
        finish_stream("resp_c4fb"),
    ])
    .await;
    let (scope, run_id) = research_run(&store, &admin, "c4f", &base).await;
    complete_plan(&store, &admin, &scope, &run_id).await;
    assert_eq!(served.await.unwrap().len(), 3);
    let page = store
        .agent_trace_calls(&scope, &run_id, /*after*/ None)
        .await
        .unwrap()
        .unwrap();
    let call = &page.calls[0];
    let read = async || {
        store
            .agent_trace_item(
                &scope,
                &run_id,
                &call.tool_call_id,
                crate::AgentTraceItem::Arguments,
            )
            .await
            .unwrap()
            .unwrap()
            .content
    };
    assert_eq!(
        read().await.as_deref(),
        Some("{\"query\":\"tide\\\\\u{fffd}tables\",\"result_count\":null}")
    );

    // The literal replacement has the same stored form and a different original digest.
    let id = &call.tool_call_id;
    let original: String = admin.query_one(
        "SELECT argument_digest::text FROM storyos.tool_calls WHERE tool_call_id=$1::text::uuid", &[id]
    ).await.unwrap().get(0);
    let other = format!(
        "sha256:{}",
        storyos_core::hex_sha256(read().await.unwrap().as_bytes())
    );
    let change = async |digest: &str| {
        admin.execute(
        "UPDATE storyos.tool_calls SET argument_digest=$2 WHERE tool_call_id=$1::text::uuid",
        &[id, &digest]).await.unwrap()
    };
    change(&other).await;
    assert!(read().await.is_none());
    change(&original).await;
    assert!(read().await.is_some());
    admin
        .execute(
            "UPDATE storyos.model_attempts SET payload = payload #- '{items,0,escaped_fields}'
        WHERE run_id = $1::text::uuid AND attempt_role = 'retrieval'",
            &[&run_id],
        )
        .await
        .unwrap();
    assert!(read().await.is_none());
}
