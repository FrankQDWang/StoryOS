use std::sync::Mutex;

use crate::statement_cache::Client;
use storyos_application::{
    AgentRunReadSelection, CacheUse, DestinationRequest, ModelProviderAdapter, ModelResponse,
    ModelStreamSink, ModelUsage, NoContractFaults, Observation, PreDispatchRefusal,
    PreparedRequest, ReferenceRetrieval, ReportedBinding, ResponseReference, StreamControl,
    WirePayloadProjection, complete_agent_run,
};
use storyos_contracts::RunPreviewInspect;
use storyos_core::{
    AGENT_PLAN_REGISTRATION, DeploymentDestination, ModelAdapter, NativeStreamItem,
    ProposeEditRefusal, ProseChangeCandidate, RetrievalBounds,
};

use crate::shared_tests::agent_run_finish_rule::{
    answer_items, finish_item, propose_edit_item, text_item,
};
use crate::shared_tests::agent_run_propose_edit::{opened, propose_edit_calls};
use crate::shared_tests::agent_run_retrieval::{
    AfterExchange, adapter, broken_stream, destination, plan, real_run, research_run, stored,
};
use crate::shared_tests::agent_run_tool_exposure::{finish_stream, function_call_stream};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::model_gateway::RuntimeClock;
use crate::shared_tests::model_gateway::{claim_run, queued_run};

/// A stream that reports `reference` and a function call item, and then ends.
fn tool_stream(reference: &str) -> String {
    sse(&[
        format!(
            r#"{{"type":"response.created","response":{{"id":"{reference}","status":"in_progress","output":[]}}}}"#
        ),
        r#"{"type":"response.output_item.done","output_index":0,"item":{"id":"fc_01","type":"function_call","status":"completed","call_id":"call_01","name":"edit","arguments":"{}"}}"#.to_owned(),
    ])
}

fn sse(events: &[String]) -> String {
    let mut reply = String::from(
        "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n",
    );
    for event in events {
        reply.push_str(&format!("data: {event}\n\n"));
    }
    reply
}

/// The status and settlement of the Run, the successor marker facts, and the Attempt roles.
async fn successor_facts(admin: &Client, run_id: &str) -> [Option<String>; 8] {
    let row = admin
        .query_one(
            "SELECT run.status, run.settlement::text,
                    marker->>'disposition', marker->>'pause_reason',
                    (marker->>'allowance_consumed') || ',' || (marker->>'predecessor_fenced'),
                    (marker->>'late_evidence_applied') || ',' || (marker->>'predecessor_usage_kind'),
                    (SELECT successor.payload->'decision'->>'text'
                       FROM storyos.model_attempts AS successor
                      WHERE successor.run_id = run.run_id AND successor.attempt_role = 'successor'),
                    (SELECT string_agg(attempt.attempt_role, ',' ORDER BY attempt.model_attempt_id)
                       FROM storyos.model_attempts AS attempt
                      WHERE attempt.run_id = run.run_id)
               FROM storyos.agent_runs AS run
               JOIN storyos.model_attempts AS decision
                 ON decision.run_id = run.run_id AND decision.attempt_role = 'decision'
                AND decision.decision_position = 0,
                    LATERAL (SELECT decision.payload->'unknown_create_successor' AS marker) AS facts
              WHERE run.run_id = $1::text::uuid",
            &[&run_id],
        )
        .await
        .unwrap();
    [0, 1, 2, 3, 4, 5, 6, 7].map(|index| row.get(index))
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_unknown_real_create_sends_the_same_request_once_and_keeps_its_late_result_as_evidence()
{
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (base, served) = destination(vec![
        broken_stream("resp_c46"),
        stored("resp_c46", "in_progress"),
        finish_stream("resp_c46s"),
        stored("resp_c46", "completed"),
    ])
    .await;
    let (scope, run_id) = real_run(&store, &admin, "c46", &base).await;
    let claim = claim_run(&admin, scope, run_id.clone()).await;
    complete_agent_run(&store, &adapter(), &NoContractFaults, &RuntimeClock, &claim)
        .await
        .unwrap();
    let digests: (String, String) = {
        let row = admin
            .query_one(
                "SELECT decision.payload->'wire'->>'digest',
                        successor.payload->'projection'->>'digest'
                   FROM storyos.model_attempts AS decision
                   JOIN storyos.model_attempts AS successor
                     ON successor.run_id = decision.run_id AND successor.attempt_role = 'successor'
                  WHERE decision.run_id = $1::text::uuid AND decision.attempt_role = 'decision'
                    AND decision.decision_position = 0",
                &[&run_id],
            )
            .await
            .unwrap();
        (row.get(/*idx*/ 0), row.get(/*idx*/ 1))
    };

    assert_eq!(
        (
            successor_facts(&admin, &run_id).await,
            digests.0 == digests.1,
            served.await.unwrap(),
        ),
        (
            [
                Some("completed".to_owned()),
                None,
                Some("dispatched".to_owned()),
                None,
                Some("true,true".to_owned()),
                Some("true,reported".to_owned()),
                None,
                Some("decision,retrieval,successor,late_retrieval".to_owned()),
            ],
            true,
            vec![
                "POST /api/plan/v3/responses HTTP/1.1".to_owned(),
                "GET /api/plan/v3/responses/resp_c46 HTTP/1.1".to_owned(),
                "POST /api/plan/v3/responses HTTP/1.1".to_owned(),
                "GET /api/plan/v3/responses/resp_c46 HTTP/1.1".to_owned(),
            ],
        )
    );

    let scope = &claim.project_scope;
    let steps = store
        .agent_trace_steps(scope, &run_id, /*after*/ None)
        .await
        .unwrap()
        .unwrap();
    let [original, _, successor, late] = steps.attempts.as_slice() else {
        panic!("expected four Attempts")
    };
    let read = async |attempt: &crate::AgentTraceAttempt, item| {
        store
            .agent_trace_item(scope, &run_id, &attempt.attempt_id, item)
            .await
            .unwrap()
            .unwrap()
            .content
    };
    use crate::AgentTraceItem::{OutputText, Request};
    let request = read(original, Request).await.unwrap();
    assert_eq!(read(successor, Request).await, Some(request));
    // The late Retrieve kept the requested ID only. The original stream has its own text.
    let partial = read(original, OutputText(0)).await.unwrap();
    assert_eq!(partial, r#"{"kind""#);
    assert!(original.late_evidence);
    assert_eq!(late.related_attempt_id.as_ref(), Some(&original.attempt_id));
    assert_eq!(late.observation.as_deref(), Some("complete_selected"));
    assert_eq!(late.output.items, Some(1));
    assert!(read(late, OutputText(0)).await.is_none());
    // The first Retrieve did not supply this stream item.
    let deleted = admin
        .execute(
            "DELETE FROM storyos.context_assembly_manifests
              WHERE run_id = $1::text::uuid AND manifest_role = 'retrieval'",
            &[&run_id],
        )
        .await
        .unwrap();
    assert_eq!(deleted, 1);
    assert_eq!(read(original, OutputText(0)).await.as_ref(), Some(&partial));
    admin.execute("UPDATE storyos.model_attempts SET payload = payload || '{\"covered_copy_restricted\":true}'
        WHERE model_attempt_id = $1::text::uuid", &[&original.attempt_id]).await.unwrap();
    assert!(read(original, OutputText(0)).await.is_none());
    assert!(read(successor, Request).await.is_none());
    admin
        .execute(
            "UPDATE storyos.model_attempts SET payload = payload - 'covered_copy_restricted'
        WHERE model_attempt_id = $1::text::uuid",
            &[&original.attempt_id],
        )
        .await
        .unwrap();
    admin.execute("UPDATE storyos.model_attempts SET payload = payload || '{\"covered_copy_restricted\":true}'
        WHERE model_attempt_id = $1::text::uuid", &[&successor.attempt_id]).await.unwrap();
    assert!(read(original, Request).await.is_none());
    assert_eq!(read(original, OutputText(0)).await, Some(partial));
    admin
        .execute(
            "UPDATE storyos.model_attempts SET model_invocation_id = gen_random_uuid()
        WHERE model_attempt_id = $1::text::uuid",
            &[&late.attempt_id],
        )
        .await
        .unwrap();
    let damaged = store
        .agent_trace_steps(scope, &run_id, /*after*/ None)
        .await
        .unwrap()
        .unwrap();
    assert!(damaged.attempts[3].related_attempt_id.is_none());
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_successor_call_of_an_unexposed_name_is_a_refused_call_and_the_run_continues() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (base, served) = destination(vec![
        broken_stream("resp_f74"),
        stored("resp_f74", "in_progress"),
        function_call_stream("resp_f74s"),
        stored("resp_f74", "in_progress"),
        finish_stream("resp_f74c"),
    ])
    .await;
    let (scope, run_id) = real_run(&store, &admin, "f74", &base).await;
    let claim = claim_run(&admin, scope, run_id.clone()).await;
    complete_agent_run(&store, &adapter(), &NoContractFaults, &RuntimeClock, &claim)
        .await
        .unwrap();
    let successor_items: Option<String> = admin
        .query_one(
            "SELECT payload->'items'->0->>'name' FROM storyos.model_attempts
              WHERE run_id = $1::text::uuid AND attempt_role = 'successor'",
            &[&run_id],
        )
        .await
        .unwrap()
        .get(0);

    assert_eq!(
        (
            successor_facts(&admin, &run_id).await,
            successor_items,
            served.await.unwrap(),
        ),
        (
            [
                Some("completed".to_owned()),
                None,
                Some("dispatched".to_owned()),
                None,
                Some("true,true".to_owned()),
                Some("false,unknown".to_owned()),
                None,
                Some("decision,retrieval,successor,late_retrieval,decision".to_owned()),
            ],
            Some("web_search".to_owned()),
            vec![
                "POST /api/plan/v3/responses HTTP/1.1".to_owned(),
                "GET /api/plan/v3/responses/resp_f74 HTTP/1.1".to_owned(),
                "POST /api/plan/v3/responses HTTP/1.1".to_owned(),
                "GET /api/plan/v3/responses/resp_f74 HTTP/1.1".to_owned(),
                "POST /api/plan/v3/responses HTTP/1.1".to_owned(),
            ],
        )
    );
}

/// The request after the response of a successor Attempt continues that response. The successor
/// stores the input of its predecessor, so the input of the request is not a changed input
/// (#2158).
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_request_after_a_successor_response_continues_it_with_the_current_input() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (base, served) = destination(vec![
        broken_stream("resp_fa1"),
        stored("resp_fa1", "in_progress"),
        function_call_stream("resp_fa1s"),
        stored("resp_fa1", "in_progress"),
        finish_stream("resp_fa1c"),
    ])
    .await;
    let (scope, run_id) = real_run(&store, &admin, "fa1", &base).await;
    let claim = claim_run(&admin, scope, run_id.clone()).await;
    // Each wait has a limit, so that a Run that ends early does not hold the test lock.
    let limit = std::time::Duration::from_secs(/*secs*/ 120);
    let adapter = adapter();
    let gateway = complete_agent_run(&store, &adapter, &NoContractFaults, &RuntimeClock, &claim);
    (tokio::time::timeout(limit, gateway).await)
        .expect("the Run settles")
        .unwrap();
    (tokio::time::timeout(limit, served).await)
        .expect("the fake destination serves each reply")
        .unwrap();
    let row = admin
        .query_one(
            "SELECT later.payload #>> '{continuation,input_mapping}',
                    later.payload #>> '{continuation,prior_input}',
                    later.payload #>> '{continuation,prior_continuation_binding_id}'
                      = successor.continuation_binding_id::text
               FROM storyos.model_attempts AS later
               JOIN storyos.model_attempts AS successor USING (run_id)
              WHERE later.run_id = $1::text::uuid AND later.attempt_role = 'decision'
                AND later.decision_position = 1 AND successor.attempt_role = 'successor'",
            &[&run_id],
        )
        .await
        .unwrap();

    assert_eq!(
        (row.get(0), row.get(1), row.get(2)),
        (
            Some("incremental".to_owned()),
            Some("current".to_owned()),
            Some(true)
        )
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_committed_tool_item_or_a_changed_request_pauses_the_successor_before_egress() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (tool_base, tool_served) = destination(vec![
        tool_stream("resp_c47"),
        stored("resp_c47", "in_progress"),
    ])
    .await;
    let (tool_scope, tool_run) = real_run(&store, &admin, "c47", &tool_base).await;
    let claim = claim_run(&admin, tool_scope, tool_run.clone()).await;
    complete_agent_run(&store, &adapter(), &NoContractFaults, &RuntimeClock, &claim)
        .await
        .unwrap();
    let (changed_base, changed_served) = destination(vec![
        broken_stream("resp_c48"),
        stored("resp_c48", "in_progress"),
    ])
    .await;
    let (changed_scope, changed_run) = real_run(&store, &admin, "c48", &changed_base).await;
    // The committed request differs from the request that a successor prepares.
    let changed = AfterExchange {
        admin: &admin,
        statement: format!(
            "UPDATE storyos.model_attempts
                SET payload = jsonb_set(payload, '{{wire,digest}}', '\"sha256:changed\"')
              WHERE run_id = '{changed_run}' AND attempt_role = 'decision'"
        ),
    };
    let claim = claim_run(&admin, changed_scope, changed_run.clone()).await;
    complete_agent_run(&store, &changed, &NoContractFaults, &RuntimeClock, &claim)
        .await
        .unwrap();
    let paused = |reason: &str| {
        [
            Some("paused".to_owned()),
            Some(format!(
                r#"{{"kind": "unknown_create_successor", "reason": "{reason}"}}"#
            )),
            Some("paused".to_owned()),
            Some(reason.to_owned()),
        ]
    };
    let lines = |reference: &str| {
        vec![
            "POST /api/plan/v3/responses HTTP/1.1".to_owned(),
            format!("GET /api/plan/v3/responses/{reference} HTTP/1.1"),
        ]
    };
    let tool = successor_facts(&admin, &tool_run).await;
    let changed = successor_facts(&admin, &changed_run).await;

    assert_eq!(
        (
            tool[..4].to_vec(),
            tool[4].clone(),
            tool[7].clone(),
            tool_served.await.unwrap(),
            changed[..4].to_vec(),
            changed[4].clone(),
            changed[7].clone(),
            changed_served.await.unwrap(),
        ),
        (
            paused("unresolved_effect").to_vec(),
            Some("false,false".to_owned()),
            Some("decision,retrieval".to_owned()),
            lines("resp_c47"),
            paused("request_changed").to_vec(),
            Some("true,true".to_owned()),
            Some("decision,retrieval".to_owned()),
            lines("resp_c48"),
        )
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_exposure_change_before_the_successor_claim_pauses_the_successor_before_egress() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (base, served) = destination(vec![
        broken_stream("resp_e32"),
        stored("resp_e32", "in_progress"),
    ])
    .await;
    let (scope, run_id) = research_run(&store, &admin, "e32", &base).await;
    let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
    // A Tool Contract Drift quarantines the research revision after the successor request was
    // prepared.
    let route = crate::shared_tests::agent_run_tool_exposure::QuarantineBeforeClaim {
        admin: &admin,
        successor: true,
        quarantined: std::sync::atomic::AtomicBool::new(/*v*/ false),
        prepared: Mutex::new(Vec::new()),
    };
    complete_agent_run(&store, &route, &NoContractFaults, &RuntimeClock, &claim)
        .await
        .unwrap();
    crate::shared_tests::agent_run_tool_call::reactivate_research_revision(
        &admin,
        storyos_core::EXA_TOOL_REGISTRATION.revision,
    )
    .await;
    let facts = successor_facts(&admin, &run_id).await;
    let declared: Vec<bool> = route
        .prepared
        .into_inner()
        .unwrap()
        .iter()
        .map(|(snapshot, tools)| snapshot["tools"] != serde_json::json!([]) && tools.is_some())
        .collect();

    assert_eq!(
        (
            facts[..4].to_vec(),
            facts[4].clone(),
            facts[7].clone(),
            declared,
            served.await.unwrap(),
        ),
        (
            vec![
                Some("paused".to_owned()),
                Some(
                    r#"{"kind": "unknown_create_successor", "reason": "request_changed"}"#
                        .to_owned()
                ),
                Some("paused".to_owned()),
                Some("request_changed".to_owned()),
            ],
            Some("true,true".to_owned()),
            Some("decision,retrieval".to_owned()),
            vec![true, true],
            vec![
                "POST /api/plan/v3/responses HTTP/1.1".to_owned(),
                "GET /api/plan/v3/responses/resp_e32 HTTP/1.1".to_owned(),
            ],
        )
    );
}

/// How many `propose_edit` calls of the same change one response of a route makes. Only the
/// screen of the batch refuses the second call.
#[derive(Clone, Copy)]
enum ProposeEditCalls {
    One,
    Two,
    /// One call with no `finish` call, so the Run sends a later request.
    Alone,
}

impl ProposeEditCalls {
    /// The `propose_edit` calls of `changes` beside a `finish` call.
    fn items(self, call_id: &str, changes: &[ProseChangeCandidate]) -> Vec<NativeStreamItem> {
        let mut items = vec![propose_edit_item(call_id, changes)];
        if let Self::Two = self {
            items.push(propose_edit_item(&format!("{call_id}_second"), changes));
        }
        if !matches!(self, Self::Alone) {
            items.push(finish_item("call_finish"));
        }
        items
    }
}

/// An Agent Plan route whose first Create outcome is unknown and whose stored response is the
/// `propose_edit` calls of each declared target beside a `finish` call. A later Create gets a
/// `finish` call, or a text in the last RunStep. It records the declared targets of the Retrieve.
/// With `read`, the later Create streams its items and reads the Run before its outcome.
struct StoredProseChange<'a> {
    declared: Mutex<Vec<String>>,
    calls: ProposeEditCalls,
    read: Option<LaterRead<'a>>,
}

/// The Run read of a later Create of `StoredProseChange`: the Decision and the Run Preview of each.
struct LaterRead<'a> {
    store: &'a crate::PostgresProjectReader,
    scope: storyos_application::ProjectScope,
    run_id: String,
    reads: Mutex<
        Vec<(
            storyos_application::AgentRunDecisionInspect,
            Option<RunPreviewInspect>,
        )>,
    >,
}

impl ModelProviderAdapter for StoredProseChange<'_> {
    const ADAPTERS: &'static [ModelAdapter] = &[ModelAdapter::VolcengineAgentPlanResponses];
    type Prepared = Option<Vec<NativeStreamItem>>;

    async fn prepare(
        &self,
        request: &DestinationRequest,
    ) -> Result<PreparedRequest<Self::Prepared>, PreDispatchRefusal> {
        let prepared = match request {
            DestinationRequest::Create(_) if self.declared.lock().unwrap().is_empty() => None,
            DestinationRequest::Create(create) => Some(match create.tool_choice {
                storyos_core::ToolChoice::None => vec![text_item("Shorter.")],
                _ => answer_items("call_finish_2", "The answer."),
            }),
            DestinationRequest::Retrieve(retrieve) => {
                *self.declared.lock().unwrap() = retrieve
                    .declared_targets
                    .iter()
                    .map(|target| target.block_id.clone())
                    .collect();
                let changes = prose_changes(&retrieve.declared_targets, /*block*/ None);
                Some(self.calls.items("call_c49", &changes))
            }
            DestinationRequest::Abort(_) => return Err(PreDispatchRefusal::UnsupportedRequest),
        };
        Ok(PreparedRequest {
            projection: WirePayloadProjection {
                execution_profile: "storyos.volcengine-agent-plan.execution.v1".to_owned(),
                mapping_revision: AGENT_PLAN_REGISTRATION.mapping_revision.to_owned(),
                digest: format!("sha256:{}", prepared.is_some()),
                serialized_payload: None,
                cache_setting: None,
            },
            prepared,
        })
    }

    async fn exchange(
        &self,
        prepared: Self::Prepared,
        sink: &mut impl ModelStreamSink,
    ) -> Observation {
        let Some(items) = prepared else {
            return Observation::OutcomeUnknown {
                response_reference: Some(stored_reference("resp_c49")),
            };
        };
        let later = items
            .iter()
            .any(|item| item.call_id.as_deref() == Some("call_finish_2"));
        if let (Some(read), true) = (&self.read, later) {
            let provisional: Vec<NativeStreamItem> = (items.iter().cloned())
                .map(|item| NativeStreamItem {
                    state: storyos_core::StreamItemState::Provisional,
                    ..item
                })
                .collect();
            assert_eq!(sink.append(&provisional).await, StreamControl::Continue);
            let run = (read.store)
                .read_agent_run(&read.scope, &read.run_id, &AgentRunReadSelection::Current)
                .await
                .unwrap()
                .unwrap();
            read.reads
                .lock()
                .unwrap()
                .push((run.decision, run.run_preview));
        }
        complete(items, "resp_c49")
    }
}

/// A reference of the route that a Retrieve can read.
fn stored_reference(reference: &str) -> ResponseReference {
    ResponseReference {
        reference_id: reference.to_owned(),
        retrieval: ReferenceRetrieval::Supported {
            bounds: RetrievalBounds::DeclaredReadOnly,
        },
        reported_binding: ReportedBinding {
            owner_user_id: None,
            conversation_id: None,
            destination_identity: None,
            mapping_revision: AGENT_PLAN_REGISTRATION.mapping_revision.to_owned(),
        },
    }
}

/// A complete response of `items` with the reference `reference`.
fn complete(items: Vec<NativeStreamItem>, reference: &str) -> Observation {
    Observation::Terminal(ModelResponse {
        state: storyos_core::StreamItemState::Complete,
        items,
        usage: ModelUsage::Reported {
            input_tokens: 40,
            output_tokens: 12,
        },
        cache_use: CacheUse::Unknown,
        response_reference: Some(reference.to_owned()),
    })
}

/// A change of each of `targets`, of `block` when it is set.
fn prose_changes(
    targets: &[storyos_application::DeclaredTarget],
    block: Option<&str>,
) -> Vec<ProseChangeCandidate> {
    targets
        .iter()
        .map(|target| ProseChangeCandidate {
            chapter_id: target.chapter_id.clone(),
            base_authoritative_revision_id: target.base_revision_id.clone(),
            manuscript_block_id: block.unwrap_or(&target.block_id).to_owned(),
            candidate_text: "Rain hit the roof.".to_owned(),
            explanation: "Shorter.".to_owned(),
        })
        .collect()
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_retrieved_prose_change_settles_with_its_proposal_and_sends_no_successor() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, _, run_id) = queued_run(
        &store,
        "c49",
        DeploymentDestination::VolcengineAgentPlan {
            qualification_authorization: None,
        },
    )
    .await;
    let route = StoredProseChange {
        declared: Mutex::default(),
        calls: ProposeEditCalls::One,
        read: None,
    };
    let claim = claim_run(&admin, scope, run_id.clone()).await;
    complete_agent_run(&store, &route, &NoContractFaults, &RuntimeClock, &claim)
        .await
        .unwrap();
    let row = admin
        .query_one(
            "SELECT run.status, decision.payload->'decision'->>'kind',
                    (SELECT string_agg(
                              (proposal.source_decision_id = decision.decision_id)::text, ',')
                       FROM storyos.proposals AS proposal
                      WHERE proposal.source_run_id = run.run_id),
                    decision.payload->'original_result_retrieval'->>'disposition',
                    decision.payload->'reservation'->>'released',
                    decision.continuation_binding_id IS NOT NULL,
                    (SELECT string_agg(attempt.attempt_role, ',' ORDER BY attempt.model_attempt_id)
                       FROM storyos.model_attempts AS attempt
                      WHERE attempt.run_id = run.run_id)
               FROM storyos.agent_runs AS run
               JOIN storyos.model_attempts AS decision
                 ON decision.run_id = run.run_id AND decision.attempt_role = 'decision'
                AND decision.decision_position = 0
              WHERE run.run_id = $1::text::uuid",
            &[&run_id],
        )
        .await
        .unwrap();

    assert_eq!(
        (
            route.declared.lock().unwrap().is_empty(),
            row.get::<_, String>(0),
            row.get::<_, Option<String>>(1),
            row.get::<_, Option<String>>(2),
            row.get::<_, Option<String>>(3),
            row.get::<_, Option<String>>(4),
            row.get::<_, bool>(5),
            row.get::<_, Option<String>>(6),
        ),
        (
            false,
            "completed".to_owned(),
            Some("tool_request".to_owned()),
            Some("true".to_owned()),
            Some("settled".to_owned()),
            Some("true".to_owned()),
            true,
            // The retrieved response has the `finish` call that counted, so the Run completes
            // with no later request (ADR 0111).
            Some("decision,retrieval".to_owned()),
        )
    );
}

/// Issue 2524, row 7 of the review of pull request 2529 (S1-working-09): the retrieved response
/// opens a Proposal with one `propose_edit` call and no `finish` call, and a later request works.
/// The Run read then has the `prose_change` of the earlier attempt and a Run Preview with only the
/// texts of the later attempt: no change text of the attempt whose Proposal the Decision shows.
/// The gate unit test of `agent_run_preview` proves the read between the store of the
/// `propose_edit` Decision and the open of its Proposal.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_later_request_reads_the_opened_proposal_and_only_its_own_texts() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, _, run_id) = queued_run(
        &store,
        "c4a",
        DeploymentDestination::VolcengineAgentPlan {
            qualification_authorization: None,
        },
    )
    .await;
    let route = StoredProseChange {
        declared: Mutex::default(),
        calls: ProposeEditCalls::Alone,
        read: Some(LaterRead {
            store: &store,
            scope: scope.clone(),
            run_id: run_id.clone(),
            reads: Mutex::default(),
        }),
    };
    let claim = claim_run(&admin, scope, run_id.clone()).await;
    complete_agent_run(&store, &route, &NoContractFaults, &RuntimeClock, &claim)
        .await
        .unwrap();
    let proposal_decision: String = admin
        .query_one(
            "SELECT source_decision_id::text FROM storyos.proposals
              WHERE source_run_id = $1::text::uuid",
            &[&run_id],
        )
        .await
        .unwrap()
        .get(0);
    let reads: Vec<_> = (route.read.unwrap().reads.into_inner().unwrap().into_iter())
        .map(|(decision, preview)| {
            let decision = match decision {
                storyos_application::AgentRunDecisionInspect::ProseChange {
                    decision_id,
                    opened_proposal_id,
                    ..
                } => Some((decision_id, opened_proposal_id.is_some())),
                _ => None,
            };
            (decision, preview)
        })
        .collect();

    assert_eq!(
        reads,
        [(
            Some((proposal_decision, true)),
            Some(RunPreviewInspect {
                answer_text: None,
                change_texts: None,
                work_notes: Some(vec!["The answer.".to_owned()]),
            })
        )]
    );
}

/// An Agent Plan route whose first Create outcome stays unknown. The successor Create returns the
/// `propose_edit` calls of `successor_block`, or of each declared target when it is `None`, beside
/// a `finish` call. The late Retrieve of the predecessor returns a `propose_edit` call of each
/// declared target. A later Create gets a `finish` call, or a text in the last RunStep.
struct SuccessorProseChange {
    successor_block: Option<&'static str>,
    successor_calls: ProposeEditCalls,
    created: std::sync::atomic::AtomicBool,
}

impl ModelProviderAdapter for SuccessorProseChange {
    const ADAPTERS: &'static [ModelAdapter] = &[ModelAdapter::VolcengineAgentPlanResponses];
    type Prepared = Option<Vec<NativeStreamItem>>;

    async fn prepare(
        &self,
        request: &DestinationRequest,
    ) -> Result<PreparedRequest<Self::Prepared>, PreDispatchRefusal> {
        let proposed = |calls: ProposeEditCalls, targets, block| {
            Some(calls.items("call_1d", &prose_changes(targets, block)))
        };
        let (digest, prepared) = match request {
            DestinationRequest::Create(create) if create.successor_of.is_some() => (
                "sha256:create",
                proposed(
                    self.successor_calls,
                    &create.declared_targets,
                    self.successor_block,
                ),
            ),
            DestinationRequest::Create(_)
                if !self.created.swap(true, std::sync::atomic::Ordering::SeqCst) =>
            {
                ("sha256:create", None)
            }
            DestinationRequest::Create(create) => (
                "sha256:create",
                Some(match create.tool_choice {
                    storyos_core::ToolChoice::None => vec![text_item("Shorter.")],
                    _ => answer_items("call_finish_2", "The answer."),
                }),
            ),
            DestinationRequest::Retrieve(retrieve)
                if retrieve.purpose == storyos_application::RetrievePurpose::LateResult =>
            {
                (
                    "sha256:retrieve",
                    proposed(
                        ProposeEditCalls::One,
                        &retrieve.declared_targets,
                        /*block*/ None,
                    ),
                )
            }
            DestinationRequest::Retrieve(_) => ("sha256:retrieve", None),
            DestinationRequest::Abort(_) => return Err(PreDispatchRefusal::UnsupportedRequest),
        };
        Ok(PreparedRequest {
            projection: WirePayloadProjection {
                execution_profile: "storyos.volcengine-agent-plan.execution.v1".to_owned(),
                mapping_revision: AGENT_PLAN_REGISTRATION.mapping_revision.to_owned(),
                digest: digest.to_owned(),
                serialized_payload: None,
                cache_setting: None,
            },
            prepared,
        })
    }

    async fn exchange(
        &self,
        prepared: Self::Prepared,
        _sink: &mut impl ModelStreamSink,
    ) -> Observation {
        let Some(items) = prepared else {
            return Observation::OutcomeUnknown {
                response_reference: Some(stored_reference("resp_1d")),
            };
        };
        complete(items, "resp_1d")
    }
}

/// Claims one queued Run of the Agent Plan route and completes it on `route`. Gives the admin
/// client and the Run.
async fn completed_plan_run(route: &impl ModelProviderAdapter, prefix: &str) -> (Client, String) {
    let (store, admin) = stores().await;
    let (scope, _, run_id) = queued_run(&store, prefix, plan()).await;
    let claim = claim_run(&admin, scope, run_id.clone()).await;
    complete_agent_run(&store, route, &NoContractFaults, &RuntimeClock, &claim)
        .await
        .unwrap();
    (admin, run_id)
}

/// Completes one Run on `route` and returns its facts. Each Proposal of the Run shows if its
/// source is the successor decision.
async fn successor_proposal_facts(
    route: &SuccessorProseChange,
    prefix: &str,
) -> [Option<String>; 5] {
    let (admin, run_id) = completed_plan_run(route, prefix).await;
    let row = admin
        .query_one(
            "SELECT run.status, successor.payload->'decision'->>'kind',
                    (SELECT string_agg(
                              (proposal.source_decision_id = successor.decision_id)::text, ',')
                       FROM storyos.proposals AS proposal
                      WHERE proposal.source_run_id = run.run_id),
                    decision.payload->'unknown_create_successor'->>'late_evidence_applied',
                    (SELECT string_agg(attempt.attempt_role, ',' ORDER BY attempt.model_attempt_id)
                       FROM storyos.model_attempts AS attempt
                      WHERE attempt.run_id = run.run_id)
               FROM storyos.agent_runs AS run
               JOIN storyos.model_attempts AS decision
                 ON decision.run_id = run.run_id AND decision.attempt_role = 'decision'
                AND decision.decision_position = 0
               JOIN storyos.model_attempts AS successor
                 ON successor.run_id = run.run_id AND successor.attempt_role = 'successor'
              WHERE run.run_id = $1::text::uuid",
            &[&run_id],
        )
        .await
        .unwrap();
    [0, 1, 2, 3, 4].map(|index| row.get(index))
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_successor_prose_change_opens_one_proposal_and_a_late_result_opens_none() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let route = SuccessorProseChange {
        successor_block: None,
        successor_calls: ProposeEditCalls::One,
        created: Default::default(),
    };

    assert_eq!(
        successor_proposal_facts(&route, "1d1").await,
        [
            Some("completed".to_owned()),
            Some("tool_request".to_owned()),
            Some("true".to_owned()),
            Some("true".to_owned()),
            Some("decision,retrieval,successor,late_retrieval".to_owned()),
        ]
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_successor_prose_change_of_an_undeclared_target_opens_no_proposal() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let route = SuccessorProseChange {
        successor_block: Some("018f0000-0000-7000-8000-0000000001d2"),
        successor_calls: ProposeEditCalls::One,
        created: Default::default(),
    };

    assert_eq!(
        successor_proposal_facts(&route, "1d2").await,
        // The refused call keeps the `finish` call from counting, so the Run continues.
        [
            Some("completed".to_owned()),
            Some("tool_request".to_owned()),
            None,
            Some("true".to_owned()),
            Some("decision,retrieval,successor,late_retrieval,decision".to_owned()),
        ]
    );
}

/// The `propose_edit` calls of the Run in RunStep and item order, after the Run completes on
/// `route`.
async fn completed_propose_edit_calls(
    route: &impl ModelProviderAdapter,
    prefix: &str,
) -> Vec<serde_json::Value> {
    let (admin, run_id) = completed_plan_run(route, prefix).await;
    propose_edit_calls(&admin, &run_id).await
}

/// The second `propose_edit` call of one response, which only the screen of the batch refuses.
fn second_in_response(position: u64) -> serde_json::Value {
    let refusal = ProposeEditRefusal::SecondInResponse;
    serde_json::json!([position, "refused", refusal.label(), refusal.result_text()])
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_retrieved_original_result_refuses_a_second_propose_edit_call() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let route = StoredProseChange {
        declared: Mutex::default(),
        calls: ProposeEditCalls::Two,
        read: None,
    };

    assert_eq!(
        completed_propose_edit_calls(&route, "c4b").await,
        vec![opened(0), second_in_response(0)]
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_successor_response_refuses_a_second_propose_edit_call() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let route = SuccessorProseChange {
        successor_block: None,
        successor_calls: ProposeEditCalls::Two,
        created: Default::default(),
    };

    assert_eq!(
        completed_propose_edit_calls(&route, "1d3").await,
        vec![opened(0), second_in_response(0)]
    );
}
