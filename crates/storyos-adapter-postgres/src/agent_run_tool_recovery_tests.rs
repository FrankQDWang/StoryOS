use crate::statement_cache::Client;
use serde_json::{Value, json};
use storyos_adapter_mcp_client::McpExchange;
use storyos_application::{
    AgentRunReadSelection, AgentRunReadStore, CancelAgentRunInput, CompleteAgentRunError,
    ContractFaultPoint, ConversationSelection, NoContractFaults, PreDispatchRefusal,
    PreparedRequest, ProjectConversationReader, ProjectScope, ToolCallRequest,
    ToolDestinationAdapter, complete_agent_run_with_tools,
};
use storyos_core::{DeploymentDestination, ToolObservation};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::oneshot;

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_lease::SteppedClock;
use crate::shared_tests::agent_run_retrieval::{
    adapter, broken_stream, destination, not_found, research_run,
};
use crate::shared_tests::agent_run_tool_call::text_and_call_stream;
use crate::shared_tests::agent_run_tool_dispatch::{
    POST, RESULT, SEARCH, attempt, client, exa_tools, interrupted_attempt, mcp_replies, point_mcp,
    reply, settled_event, tool_facts, tool_run,
};
use crate::shared_tests::agent_run_tool_exposure::finish_stream;
use crate::shared_tests::agent_run_tool_recovery::{Fault, FaultAt};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_agent_run::CANCEL_AGENT_RUN;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::command_sequence_support::{CommandCall, issued};
use crate::shared_tests::model_gateway::{Admission, RuntimeClock, claim_run};
use crate::shared_tests::research_source::calls_stream;

/// The result of the one search, as the fake MCP server sends it.
fn search_result() -> String {
    reply(
        /*id*/ 0,
        json!({"content": [{"type": "text", "text": RESULT}], "isError": false}),
    )
}

/// The cancelAgentRun of the author, with a fresh key.
async fn cancel_call(
    store: &PostgresProjectReader,
    scope: &ProjectScope,
    suffix: u16,
    run_id: &str,
) -> CommandCall<CancelAgentRunInput> {
    issued(
        store,
        scope,
        suffix,
        &CANCEL_AGENT_RUN,
        CancelAgentRunInput {
            run_id: run_id.to_owned(),
        },
    )
    .await
}

/// The real MCP client, and the cancellation of the Run by the author after the exchange
/// returned and before its record, while the Worker holds the old fence.
struct CancelAfterExchange<'a> {
    store: &'a PostgresProjectReader,
    cancel: CommandCall<CancelAgentRunInput>,
}

impl ToolDestinationAdapter for CancelAfterExchange<'_> {
    type Prepared = McpExchange;

    async fn prepare(
        &self,
        request: &ToolCallRequest,
    ) -> Result<PreparedRequest<McpExchange>, PreDispatchRefusal> {
        ToolDestinationAdapter::prepare(&client(), request).await
    }

    async fn exchange(&self, prepared: McpExchange) -> ToolObservation {
        let observation = ToolDestinationAdapter::exchange(&client(), prepared).await;
        self.store
            .cancel_agent_run(&self.cancel.envelope, &self.cancel.input)
            .await
            .unwrap();
        observation
    }
}

/// The prepared request of the real MCP client, and one observation of `script` for each call in
/// place of its exchange.
struct ScriptedExchange {
    script: std::sync::Mutex<std::collections::VecDeque<ToolObservation>>,
}

impl ToolDestinationAdapter for ScriptedExchange {
    type Prepared = McpExchange;

    async fn prepare(
        &self,
        request: &ToolCallRequest,
    ) -> Result<PreparedRequest<McpExchange>, PreDispatchRefusal> {
        ToolDestinationAdapter::prepare(&client(), request).await
    }

    async fn exchange(&self, _prepared: McpExchange) -> ToolObservation {
        self.script.lock().unwrap().pop_front().unwrap()
    }
}

/// A fake MCP server that answers `replies` in order, then reads one more request, reports it,
/// and holds its answer `held` until the test releases it. A dropped release sends no answer.
async fn held_mcp(
    replies: Vec<String>,
    held: String,
) -> (
    String,
    oneshot::Receiver<()>,
    oneshot::Sender<()>,
    tokio::task::JoinHandle<Vec<String>>,
) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}/api/plan/v3", listener.local_addr().unwrap());
    let (received, received_rx) = oneshot::channel();
    let (release, release_rx) = oneshot::channel::<()>();
    let served = tokio::spawn(async move {
        let mut lines = Vec::new();
        let mut received = Some(received);
        let mut release_rx = Some(release_rx);
        let count = replies.len();
        for (index, reply) in replies.into_iter().chain([held]).enumerate() {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut request = Vec::new();
            let mut chunk = [0_u8; 4096];
            while !request
                .windows(/*size*/ 4)
                .any(|window| window == b"\r\n\r\n")
            {
                let read = stream.read(&mut chunk).await.unwrap();
                request.extend_from_slice(&chunk[..read]);
            }
            let text = String::from_utf8_lossy(&request).into_owned();
            lines.push(text.lines().next().unwrap_or_default().to_owned());
            if index == count {
                let _reported = received.take().unwrap().send(());
                if release_rx.take().unwrap().await.is_err() {
                    break;
                }
            }
            let _answered = stream.write_all(reply.as_bytes()).await;
        }
        lines
    });
    (base, received_rx, release, served)
}

/// The Run status, the number of Model Attempts and Source Snapshots of the Run, and whether an
/// Attempt holds an automatic successor marker.
async fn run_counts(admin: &Client, run_id: &str) -> Value {
    admin
        .query_one(
            "SELECT jsonb_build_object(
                      'status', run.status, 'settlement', run.settlement,
                      'model_attempts', (SELECT count(*) FROM storyos.model_attempts AS attempt
                                          WHERE attempt.run_id = run.run_id),
                      'successor_marker', EXISTS (
                         SELECT 1 FROM storyos.model_attempts AS attempt
                          WHERE attempt.run_id = run.run_id
                            AND attempt.payload ? 'unknown_create_successor'),
                      'source_snapshots', (SELECT count(*) FROM storyos.source_snapshots AS source
                                            WHERE source.run_id = run.run_id))::text
               FROM storyos.agent_runs AS run WHERE run.run_id = $1::text::uuid",
            &[&run_id],
        )
        .await
        .unwrap()
        .get::<_, String>(/*idx*/ 0)
        .parse()
        .unwrap()
}

/// The research calls with an unknown outcome, with no identifier. Each listed Decision
/// must be the Decision of the ToolCall row. The Run read and the Conversation read must give the
/// same calls (ADR 0115).
async fn unknown_calls(
    store: &PostgresProjectReader,
    admin: &Client,
    scope: &ProjectScope,
    run_id: &str,
) -> Value {
    let run = store
        .read_agent_run(scope, run_id, &AgentRunReadSelection::Current)
        .await
        .unwrap()
        .unwrap();
    let conversation = store
        .read_project_conversation(scope, &run.conversation_id, Some(run_id), 64)
        .await
        .unwrap()
        .unwrap();
    let mut rows = conversation.newest_first.into_iter();
    let row = rows.find(|row| row.run_id == run_id).unwrap();
    assert_eq!(run.unknown_calls, row.shown.unknown_calls);
    let mut listed = Vec::new();
    for call in run.unknown_calls {
        let decision: String = admin
            .query_one(
                "SELECT decision_id::text FROM storyos.tool_calls WHERE tool_call_id = $1::text::uuid",
                &[&call.tool_call_id],
            )
            .await
            .unwrap()
            .get(/*idx*/ 0);
        assert_eq!(call.decision_id, decision);
        listed.push(json!({"call": call.call, "late_result": call.late_result}));
    }
    Value::Array(listed)
}

fn unknown_search() -> Value {
    json!({"kind": "search", "query": "tide tables of 1890", "outcome": "unknown"})
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_cancel_after_the_claim_sends_nothing_and_the_next_message_asks_with_a_new_tool_call() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (model_base, _model) = destination(vec![
        text_and_call_stream("resp_081", "call_01", "web_search", SEARCH, "completed"),
        text_and_call_stream("resp_081_2", "call_01", "web_search", SEARCH, "completed"),
        finish_stream("resp_081_3"),
    ])
    .await;
    let (scope, run_id) = research_run(&store, &admin, "081", &model_base).await;
    // The first Run sends nothing; only the new ToolCall of the next message reaches the server.
    let (mcp_base, mcp) = destination(mcp_replies(exa_tools(|_| {}), Some(search_result()))).await;
    point_mcp(&admin, &scope, &mcp_base).await;
    let observer = FaultAt::new(
        ContractFaultPoint::ToolDispatchClaimed,
        /*nth*/ 1,
        Fault::Cancel {
            store: &store,
            call: Box::new(cancel_call(&store, &scope, 0x081b, &run_id).await),
        },
    );
    let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
    let cancelled = complete_agent_run_with_tools(
        &store,
        &adapter(),
        &client(),
        &observer,
        &RuntimeClock,
        &claim,
    )
    .await;
    let before_next = tool_facts(&admin, &run_id).await;
    let run: (String, String) = admin
        .query_one(
            "SELECT chapter_id::text, conversation_id::text FROM storyos.agent_runs
              WHERE run_id = $1::text::uuid",
            &[&run_id],
        )
        .await
        .map(|row| (row.get(/*idx*/ 0), row.get(/*idx*/ 1)))
        .unwrap();
    let next_run = Admission {
        destination: DeploymentDestination::VolcengineAgentPlan {
            qualification_authorization: None,
        },
        message: "Check the tide tables again.",
        conversation: ConversationSelection::Existing {
            conversation_id: run.1,
        },
        ..Default::default()
    }
    .admit(&store, &scope, &run.0, "082")
    .await;
    let claim = claim_run(&admin, scope.clone(), next_run.clone()).await;
    complete_agent_run_with_tools(
        &store,
        &adapter(),
        &client(),
        &NoContractFaults,
        &RuntimeClock,
        &claim,
    )
    .await
    .unwrap();
    // Each ToolCall has its own identity, Context Assembly, and dispatch claim.
    let identities: Vec<i64> = admin
        .query_one(
            "SELECT count(DISTINCT tool_call_id), count(DISTINCT destination_attempt_id),
                    count(DISTINCT attempt #> '{context_assembly}')
               FROM storyos.tool_calls WHERE run_id IN ($1::text::uuid, $2::text::uuid)
                AND registration_id IS DISTINCT FROM 'host_tools'",
            &[&run_id, &next_run],
        )
        .await
        .map(|row| (0..3).map(|index| row.get(index)).collect())
        .unwrap();
    let outcome = json!({"external_read": "unknown", "outbound_disclosure": "unknown"});

    assert_eq!(
        (
            matches!(cancelled, Err(CompleteAgentRunError::StaleFence)),
            before_next["run"]["status"].clone(),
            before_next["tool_call"].clone(),
            before_next["events"].clone(),
            unknown_calls(&store, &admin, &scope, &run_id).await,
            tool_facts(&admin, &run_id).await == before_next,
            tool_facts(&admin, &next_run).await["tool_call"]["attempt"].clone(),
            identities,
            mcp.await.unwrap(),
        ),
        (
            true,
            json!("cancelled"),
            json!({"state": "unknown", "refusal": null,
                   "attempt": interrupted_attempt("run_cancelled"), "has_attempt_id": true,
                   "effect_outcome": outcome, "result_text": null, "result_digest": null,
                   "result_bytes": null}),
            json!([settled_event("unknown", Value::Null, outcome, Value::Null)]),
            json!([{"call": unknown_search(), "late_result": false}]),
            true,
            attempt("terminal_result", "confirmed", /*released*/ true),
            vec![2, 2, 2],
            vec![POST.to_owned(); 4],
        )
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_cancel_during_the_exchange_drops_it_locally_and_keeps_the_tool_call_unknown() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (mcp_base, received, release, mcp) =
        held_mcp(mcp_replies(exa_tools(|_| {}), None), search_result()).await;
    let (scope, run_id) = tool_run(&store, &admin, "083", &mcp_base).await;
    let cancel = cancel_call(&store, &scope, 0x083b, &run_id).await;
    let clock = SteppedClock::new();
    let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
    let (model, tools) = (adapter(), client());
    let gateway =
        complete_agent_run_with_tools(&store, &model, &tools, &NoContractFaults, &clock, &claim);
    let fault = async {
        received.await.unwrap();
        store
            .cancel_agent_run(&cancel.envelope, &cancel.input)
            .await
            .unwrap();
        // The next lease renewal reads the committed fence.
        clock.step();
    };
    let (dropped, ()) = tokio::join!(gateway, fault);
    drop(release);
    let outcome = json!({"external_read": "unknown", "outbound_disclosure": "unknown"});
    let facts = tool_facts(&admin, &run_id).await;
    // The record of the ToolCall has the fence that the cancellation gave to the Run.
    let fence = "SELECT run.fence_token::text = call.attempt #>> '{fence,run_fence_token}'
                   FROM storyos.agent_runs AS run
                   JOIN storyos.tool_calls AS call ON call.run_id = run.run_id
                  WHERE run.run_id = $1::text::uuid AND call.state = 'unknown'";
    let fence = admin.query_one(fence, &[&run_id]).await.unwrap();
    assert_eq!(fence.get::<_, Option<bool>>(/*idx*/ 0), Some(true));

    let page = store
        .agent_trace_calls(&scope, &run_id, /*after*/ None)
        .await
        .unwrap()
        .unwrap();
    let tool = &page.calls[0].tool;
    assert_eq!(
        (
            tool.destination_class(),
            tool.external_read,
            tool.late,
            tool.result(),
            tool.effect()
        ),
        (
            Some(storyos_core::ToolCallClass::Unknown),
            Some(storyos_core::EffectOutcome::Unknown),
            None,
            "unavailable",
            None
        )
    );

    assert_eq!(
        (
            matches!(dropped, Err(CompleteAgentRunError::StaleFence)),
            facts["run"]["status"].clone(),
            facts["tool_call"].clone(),
            facts["events"].clone(),
            unknown_calls(&store, &admin, &scope, &run_id).await,
            mcp.await.unwrap(),
        ),
        (
            true,
            json!("cancelled"),
            json!({"state": "unknown", "refusal": null,
                   "attempt": interrupted_attempt("run_cancelled"), "has_attempt_id": true,
                   "effect_outcome": outcome, "result_text": null, "result_digest": null,
                   "result_bytes": null}),
            json!([settled_event("unknown", Value::Null, outcome, Value::Null)]),
            json!([{"call": unknown_search(), "late_result": false}]),
            vec![POST.to_owned(); 4],
        )
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_result_after_the_cancellation_fence_is_kept_as_evidence_only() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (mcp_base, mcp) = destination(mcp_replies(exa_tools(|_| {}), Some(search_result()))).await;
    let (scope, run_id) = tool_run(&store, &admin, "084", &mcp_base).await;
    let tools = CancelAfterExchange {
        store: &store,
        cancel: cancel_call(&store, &scope, 0x084b, &run_id).await,
    };
    let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
    // No renewal runs during the exchange, so the result arrives before the Worker reads the fence.
    let completed = complete_agent_run_with_tools(
        &store,
        &adapter(),
        &tools,
        &NoContractFaults,
        &SteppedClock::new(),
        &claim,
    )
    .await;
    let unknown = json!({"external_read": "unknown", "outbound_disclosure": "unknown"});
    let confirmed = json!({"external_read": "confirmed", "outbound_disclosure": "confirmed"});
    let mut attempt = interrupted_attempt("run_cancelled");
    attempt["late_observation"] = json!({
        "settlement": "terminal_result", "outcome": confirmed,
        "disclosure_confirmation": {"state": "confirmed"},
        "result_text": RESULT,
        "result_digest": format!("sha256:{}", storyos_core::hex_sha256(RESULT.as_bytes())),
        "result_bytes": RESULT.len(),
    });
    let facts = tool_facts(&admin, &run_id).await;

    let page = store
        .agent_trace_calls(&scope, &run_id, /*after*/ None)
        .await
        .unwrap()
        .unwrap();
    let tool = &page.calls[0].tool;
    assert_eq!(
        (
            tool.destination_class(),
            tool.external_read,
            tool.late_result,
            tool.result(),
            tool.effect()
        ),
        (
            Some(storyos_core::ToolCallClass::Partial),
            Some(storyos_core::EffectOutcome::Confirmed),
            true,
            "unavailable",
            None
        )
    );

    assert_eq!(
        (
            matches!(completed, Err(CompleteAgentRunError::StaleFence)),
            facts["tool_call"].clone(),
            facts["events"].clone(),
            run_counts(&admin, &run_id).await,
            unknown_calls(&store, &admin, &scope, &run_id).await,
            mcp.await.unwrap(),
        ),
        (
            true,
            json!({"state": "unknown", "refusal": null, "attempt": attempt,
                   "has_attempt_id": true, "effect_outcome": confirmed, "result_text": null,
                   "result_digest": null, "result_bytes": null}),
            json!([
                settled_event("unknown", Value::Null, unknown, Value::Null),
                {"kind": "tool_call_late_result", "position": 1, "call_id": "call_01",
                 "class": "partial", "outcome": confirmed, "result_bytes": RESULT.len()},
            ]),
            json!({"status": "cancelled", "settlement": null, "model_attempts": 1,
                   "successor_marker": false, "source_snapshots": 0}),
            json!([{"call": unknown_search(), "late_result": true}]),
            vec![POST.to_owned(); 4],
        )
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_cancel_between_two_tool_calls_keeps_the_settled_one_and_refuses_the_pending_one() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let calls = [
        ("call_01", "web_search", SEARCH),
        (
            "call_02",
            "web_search",
            r#"{"query":"harbour log","result_count":null}"#,
        ),
    ];
    let (model_base, _model) = destination(vec![calls_stream("resp_085", &calls)]).await;
    let (scope, run_id) = research_run(&store, &admin, "085", &model_base).await;
    let (mcp_base, mcp) = destination(mcp_replies(exa_tools(|_| {}), Some(search_result()))).await;
    point_mcp(&admin, &scope, &mcp_base).await;
    let observer = FaultAt::new(
        ContractFaultPoint::ToolContextCommitted,
        /*nth*/ 2,
        Fault::Cancel {
            store: &store,
            call: Box::new(cancel_call(&store, &scope, 0x085b, &run_id).await),
        },
    );
    let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
    let cancelled = complete_agent_run_with_tools(
        &store,
        &adapter(),
        &client(),
        &observer,
        &RuntimeClock,
        &claim,
    )
    .await;
    let rows: Vec<Value> = admin
        .query(
            "SELECT jsonb_build_object('call_id', call_id, 'state', state, 'refusal', refusal,
                      'reservation', attempt -> 'reservation', 'fenced', attempt ? 'fence')::text
               FROM storyos.tool_calls WHERE run_id = $1::text::uuid ORDER BY call_position",
            &[&run_id],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| serde_json::from_str(row.get(/*idx*/ 0)).unwrap())
        .collect();

    assert_eq!(
        (
            matches!(cancelled, Err(CompleteAgentRunError::StaleFence)),
            rows,
            unknown_calls(&store, &admin, &scope, &run_id).await,
            mcp.await.unwrap(),
        ),
        (
            true,
            vec![
                json!({"call_id": "call_01", "state": "settled", "refusal": null,
                       "reservation": attempt("", "", /*released*/ true)["reservation"],
                       "fenced": false}),
                json!({"call_id": "call_02", "state": "refused", "refusal": "run_cancelled",
                       "reservation": null, "fenced": null}),
            ],
            json!([]),
            vec![POST.to_owned(); 4],
        )
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_takeover_after_the_claim_settles_unknown_at_the_next_claim_with_no_successor() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (model_base, model) = destination(vec![
        text_and_call_stream("resp_086", "call_01", "web_search", SEARCH, "completed"),
        broken_stream("resp_086_2"),
        not_found(),
    ])
    .await;
    let (scope, run_id) = research_run(&store, &admin, "086", &model_base).await;
    let (mcp_base, mcp) = destination(Vec::new()).await;
    point_mcp(&admin, &scope, &mcp_base).await;
    let observer = FaultAt::new(
        ContractFaultPoint::ToolDispatchClaimed,
        /*nth*/ 1,
        Fault::TakeOver {
            admin: &admin,
            run_id: run_id.clone(),
        },
    );
    let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
    let lost = complete_agent_run_with_tools(
        &store,
        &adapter(),
        &client(),
        &observer,
        &RuntimeClock,
        &claim,
    )
    .await;
    let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
    complete_agent_run_with_tools(
        &store,
        &adapter(),
        &client(),
        &NoContractFaults,
        &RuntimeClock,
        &claim,
    )
    .await
    .unwrap();
    let outcome = json!({"external_read": "unknown", "outbound_disclosure": "unknown"});

    assert_eq!(
        (
            matches!(lost, Err(CompleteAgentRunError::StaleFence)),
            tool_facts(&admin, &run_id).await["tool_call"].clone(),
            run_counts(&admin, &run_id).await,
            // The continuation is a later request of the Run.
            unknown_calls(&store, &admin, &scope, &run_id).await,
            mcp.await.unwrap(),
            model.await.unwrap(),
        ),
        (
            true,
            json!({"state": "unknown", "refusal": null,
                   "attempt": interrupted_attempt("worker_restart"), "has_attempt_id": true,
                   "effect_outcome": outcome, "result_text": null, "result_digest": null,
                   "result_bytes": null}),
            // The continuation Attempt gets one Retrieve, and the route did not store the
            // response. The unknown ToolCall is an unresolved effect, so the successor pauses
            // before its fence and sends nothing (ADR 0088).
            json!({"status": "paused",
                   "settlement": {"kind": "unknown_create_successor",
                                  "reason": "unresolved_effect"},
                   "model_attempts": 3, "successor_marker": true, "source_snapshots": 0}),
            json!([{"call": unknown_search(), "late_result": false}]),
            Vec::<String>::new(),
            vec![
                "POST /api/plan/v3/responses HTTP/1.1".to_owned(),
                "POST /api/plan/v3/responses HTTP/1.1".to_owned(),
                "GET /api/plan/v3/responses/resp_086_2 HTTP/1.1".to_owned(),
            ],
        )
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_answer_with_no_result_after_the_fence_keeps_the_tool_call_unknown() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let failed = "HTTP/1.1 502 Bad Gateway\r\ncontent-length: 0\r\nconnection: close\r\n\r\n";
    let (mcp_base, mcp) =
        destination(mcp_replies(exa_tools(|_| {}), Some(failed.to_owned()))).await;
    let (scope, run_id) = tool_run(&store, &admin, "087", &mcp_base).await;
    let tools = CancelAfterExchange {
        store: &store,
        cancel: cancel_call(&store, &scope, 0x087b, &run_id).await,
    };
    let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
    let completed = complete_agent_run_with_tools(
        &store,
        &adapter(),
        &tools,
        &NoContractFaults,
        &SteppedClock::new(),
        &claim,
    )
    .await;
    let disclosed = json!({"external_read": "unknown", "outbound_disclosure": "confirmed"});
    let facts = tool_facts(&admin, &run_id).await;

    assert_eq!(
        (
            matches!(completed, Err(CompleteAgentRunError::StaleFence)),
            facts["tool_call"]["state"].clone(),
            facts["tool_call"]["attempt"]["late_observation"]["settlement"].clone(),
            facts["tool_call"]["effect_outcome"].clone(),
            facts["events"][1]["class"].clone(),
            unknown_calls(&store, &admin, &scope, &run_id).await,
            mcp.await.unwrap(),
        ),
        (
            true,
            json!("unknown"),
            json!("outcome_unknown"),
            disclosed,
            json!("unknown"),
            json!([{"call": unknown_search(), "late_result": false}]),
            vec![POST.to_owned(); 4],
        )
    );
}

/// Issue 2539: only the calls with an unknown outcome are in the lists of the three reads, in the
/// order of the request, also when a later request of the Run followed.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_read_lists_only_the_unknown_calls_of_an_earlier_request_in_their_order() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let calls = [
        ("call_01", "web_search", SEARCH),
        (
            "call_02",
            "web_search",
            r#"{"query":"harbour log","result_count":null}"#,
        ),
        (
            "call_03",
            "web_search",
            r#"{"query":"moon table","result_count":null}"#,
        ),
        (
            "call_04",
            "web_fetch",
            r#"{"urls":["https://example.org/log"]}"#,
        ),
    ];
    let (model_base, _model) = destination(vec![
        calls_stream("resp_08a", &calls),
        finish_stream("resp_08a_2"),
    ])
    .await;
    let (scope, run_id) = research_run(&store, &admin, "08a", &model_base).await;
    let tools = ScriptedExchange {
        script: std::sync::Mutex::new(
            [
                ToolObservation::OutcomeUnknown,
                ToolObservation::JsonRpcError { code: -32603 },
                ToolObservation::Called {
                    text: vec![RESULT.to_owned()],
                    is_error: false,
                },
                ToolObservation::OutcomeUnknown,
            ]
            .into(),
        ),
    };
    let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
    complete_agent_run_with_tools(
        &store,
        &adapter(),
        &tools,
        &NoContractFaults,
        &RuntimeClock,
        &claim,
    )
    .await
    .unwrap();
    let states: Vec<(String, String)> = admin
        .query(
            "SELECT call_id, state FROM storyos.tool_calls
              WHERE run_id = $1::text::uuid AND registration_id IS DISTINCT FROM 'host_tools'
              ORDER BY decision_position, call_position",
            &[&run_id],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| (row.get(/*idx*/ 0), row.get(/*idx*/ 1)))
        .collect();
    let counts = run_counts(&admin, &run_id).await;

    assert_eq!(
        (
            states,
            [&counts["status"], &counts["model_attempts"]],
            unknown_calls(&store, &admin, &scope, &run_id).await,
        ),
        (
            [
                ("call_01", "unknown"),
                ("call_02", "failed"),
                ("call_03", "settled"),
                ("call_04", "unknown"),
            ]
            .map(|(call, state)| (call.to_owned(), state.to_owned()))
            .to_vec(),
            [&json!("completed"), &json!(2)],
            json!([
                {"call": unknown_search(), "late_result": false},
                {"call": {"kind": "page_read", "urls": ["https://example.org/log"],
                          "outcome": "unknown"}, "late_result": false},
            ]),
        )
    );
}
