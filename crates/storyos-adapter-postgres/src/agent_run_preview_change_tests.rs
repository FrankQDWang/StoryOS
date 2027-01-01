//! The change texts of the Run Preview and the Proposals of the Run read in each read between the
//! commits of a Run with a `propose_edit` call (issues 2527 and 2530), with the Tool Uses of its Run
//! Timeline (issue 2547). Each read of a call that opens its Proposal gives its change texts, or its
//! step with the Proposal: no read gives the two or neither of them. Test prefixes `e82`, `e84`,
//! `e86`, `e88`, `e89`, `ee8`, and `ef8`.

use std::sync::Mutex;

use storyos_application::{
    AgentRunDecisionInspect, AgentRunReadSelection, CacheUse, ClaimedAgentRun, DestinationRequest,
    DispatchClaim, DispatchRecord, ModelDispatchStore, ModelProviderAdapter, ModelResponse,
    ModelStreamSink, ModelUsage, NextDispatchWork, NoContractFaults, Observation,
    PreDispatchRefusal, PreparedRequest, ProjectScope, StreamControl, ToolDispatchStore,
    WirePayloadProjection, complete_agent_run,
};
use storyos_contracts::{AgentRunResultInspect, ProposalSourceInspect, ProseChangeLocationOutcome};
use storyos_core::{
    AGENT_PLAN_REGISTRATION, AgentRunStatus, DeploymentDestination, ModelAdapter, NativeStreamItem,
    ProseChangeCandidate, StreamItemState, ToolUse, ToolUseState,
};

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_finish_rule::{
    answer_items, finish_item, propose_edit_item, text_item,
};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::chapter_list_context::replace_text;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::model_gateway::{RuntimeClock, claim_run, queued_run};
use crate::shared_tests::run_timeline_items::tool_uses;
use crate::shared_tests::set_current_chapter_authority::open_session_request;

/// One Proposal result of a Run read: its Decision, its Proposal, and the Operation of each
/// location.
type Shown = (String, String, Vec<String>);

/// One Run read: the status of the Run, the kind of its Decision, the change texts of its Run
/// Preview, its Proposal results, and the Tool Uses of its Run Timeline.
#[derive(Debug, Eq, PartialEq)]
struct Read {
    status: AgentRunStatus,
    decision: &'static str,
    texts: Option<Vec<String>>,
    proposals: Vec<Shown>,
    steps: Vec<ToolUse>,
}

/// One expected read: the kind of the Decision, the change texts, and whether the results have
/// the Proposal that the Run opened, and the Run Timeline its step. The status is `claimed`, and `completed` in the last read.
type Row = (&'static str, Option<Vec<String>>, bool);

const FIRST: &str = "Rain hit the roof.";
const SECOND: &str = "Wind hit the roof.";

/// The `propose_edit` calls of the first response of a Run.
#[derive(Clone, Copy)]
enum Calls {
    /// One call that changes the declared target.
    Opens,
    /// One call that changes a block that the Run did not get: the Decision refuses it.
    Refused,
    /// One call that changes the declared target, and an Author Edit moves the head of its Chapter
    /// after the Decision is stored: the open refuses it.
    MovedHead,
    /// A call that changes the declared target, then a second call of the same response.
    Two,
}

/// The call of the second response of a Run.
#[derive(Clone, Copy)]
enum Later {
    /// An `update_plan` call.
    Plan,
    /// A `propose_edit` call that the Decision refuses, because the Run opened a Proposal.
    Edit,
}

async fn read(store: &PostgresProjectReader, scope: &ProjectScope, run_id: &str) -> Read {
    let run = store
        .read_agent_run(scope, run_id, &AgentRunReadSelection::Current)
        .await
        .unwrap()
        .unwrap();
    let decision = match run.decision {
        AgentRunDecisionInspect::Absent => "absent",
        AgentRunDecisionInspect::ToolRequest { .. } => "tool_request",
        AgentRunDecisionInspect::ProseChange { .. } => "prose_change",
        AgentRunDecisionInspect::Advisory { .. } => "advisory",
        _ => "other",
    };
    let proposals = (run.results.iter().flatten())
        .filter_map(|result| match result {
            AgentRunResultInspect::Proposal {
                decision_id,
                proposal_id,
                locations,
                ..
            } => Some((
                decision_id.clone(),
                proposal_id.clone(),
                (locations.iter())
                    .map(|location| match &location.outcome {
                        ProseChangeLocationOutcome::Opened { operation_id, .. }
                        | ProseChangeLocationOutcome::Revised { operation_id, .. } => {
                            operation_id.clone()
                        }
                        ProseChangeLocationOutcome::Refused { reason } => reason.clone(),
                    })
                    .collect(),
            )),
            _ => None,
        })
        .collect();
    Read {
        status: run.status,
        decision,
        texts: run.run_preview.and_then(|preview| preview.change_texts),
        proposals,
        steps: tool_uses(run.timeline.as_deref().unwrap_or_default()),
    }
}

/// The Proposal that the Run opened, as its own record gives it: the Decision of its source, its
/// identity, and its Operations. `None` when no read has a Proposal.
async fn opened(
    store: &PostgresProjectReader,
    scope: &ProjectScope,
    run_id: &str,
    reads: &[Read],
) -> Option<Shown> {
    let (decision_id, proposal_id, _) = reads.iter().find_map(|read| read.proposals.first())?;
    let record = (store.open_proposal(scope, proposal_id).await)
        .unwrap()
        .unwrap();
    assert_eq!(
        record.source,
        ProposalSourceInspect::AgentRunDecision {
            run_id: run_id.to_owned(),
            decision_id: decision_id.clone(),
        }
    );
    let operations = (record.operations.iter())
        .map(|operation| operation.operation_id.clone())
        .collect();
    Some((decision_id.clone(), proposal_id.clone(), operations))
}

/// The reads of `rows`, with the Proposal `shown` where a row has it.
fn expected(rows: Vec<Row>, shown: Option<&Shown>) -> Vec<Read> {
    let last = rows.len() - 1;
    (rows.into_iter().enumerate())
        .map(|(index, (decision, texts, proposal))| Read {
            status: if index == last {
                AgentRunStatus::Completed
            } else {
                AgentRunStatus::Claimed
            },
            decision,
            texts,
            proposals: if proposal {
                vec![shown.expect("the Run opened a Proposal").clone()]
            } else {
                Vec::new()
            },
            steps: (proposal.then_some(ToolUse::ChangeProposal {
                state: ToolUseState::Done,
            }))
            .into_iter()
            .collect(),
        })
        .collect()
}

pub(crate) fn projection() -> WirePayloadProjection {
    WirePayloadProjection {
        execution_profile: "storyos.volcengine-agent-plan.execution.v1".to_owned(),
        mapping_revision: AGENT_PLAN_REGISTRATION.mapping_revision.to_owned(),
        digest: "sha256:create".to_owned(),
        serialized_payload: None,
        cache_setting: None,
    }
}

pub(super) fn complete(items: Vec<NativeStreamItem>) -> Observation {
    Observation::Terminal(ModelResponse {
        state: StreamItemState::Complete,
        items,
        usage: ModelUsage::Unknown,
        cache_use: CacheUse::Unknown,
        response_reference: None,
    })
}

pub(crate) fn provisional(items: &[NativeStreamItem]) -> Vec<NativeStreamItem> {
    (items.iter().cloned())
        .map(|item| NativeStreamItem {
            state: StreamItemState::Provisional,
            ..item
        })
        .collect()
}

/// The next request of the Run.
pub(super) async fn next_request(
    store: &PostgresProjectReader,
    claim: &ClaimedAgentRun,
) -> Box<DestinationRequest> {
    let adapters = &[ModelAdapter::VolcengineAgentPlanResponses];
    match store.next_dispatch_work(claim, adapters).await.unwrap() {
        NextDispatchWork::Request(request) => request,
        other => panic!("the Run has no request: {other:?}"),
    }
}

pub(crate) async fn record(
    store: &PostgresProjectReader,
    claim: &ClaimedAgentRun,
    (dispatch, request): (&DispatchClaim, &DestinationRequest),
    observation: Observation,
) {
    let record = DispatchRecord::Exchange {
        claim: dispatch,
        request,
        observation,
    };
    ModelDispatchStore::record(store, claim, record)
        .await
        .unwrap();
}

/// The route of the last request of the Run: it reads the Run when the exchange of its `finish`
/// response starts and again after its first item. Then the Run completes. The Retrieve of the
/// late result of an earlier Create gets an unknown outcome. It answers only a request that the
/// real route answers.
struct LastRequest<'a> {
    store: &'a PostgresProjectReader,
    scope: ProjectScope,
    run_id: String,
    reads: Mutex<Vec<Read>>,
}

impl ModelProviderAdapter for LastRequest<'_> {
    const ADAPTERS: &'static [ModelAdapter] = &[ModelAdapter::VolcengineAgentPlanResponses];
    type Prepared = bool;

    async fn prepare(
        &self,
        request: &DestinationRequest,
    ) -> Result<PreparedRequest<Self::Prepared>, PreDispatchRefusal> {
        let Some(name) = super::tests::request_name(request) else {
            return Err(PreDispatchRefusal::UnsupportedRequest);
        };
        Ok(PreparedRequest {
            projection: projection(),
            prepared: name == "late_result",
        })
    }

    async fn exchange(&self, late: bool, sink: &mut impl ModelStreamSink) -> Observation {
        if late {
            return Observation::OutcomeUnknown {
                response_reference: Some(super::tests::reference()),
            };
        }
        let next = read(self.store, &self.scope, &self.run_id).await;
        self.reads.lock().unwrap().push(next);
        let items = answer_items("call_finish", "The answer.");
        assert_eq!(
            sink.append(&provisional(&items)).await,
            StreamControl::Continue
        );
        let writing = read(self.store, &self.scope, &self.run_id).await;
        self.reads.lock().unwrap().push(writing);
        complete(items)
    }
}

/// Completes the Run with the route `LastRequest`, and gives its two reads and the read of the
/// settled Run.
async fn last_request(
    store: &PostgresProjectReader,
    claim: &ClaimedAgentRun,
    scope: &ProjectScope,
    run_id: &str,
) -> [Read; 3] {
    let route = LastRequest {
        store,
        scope: scope.clone(),
        run_id: run_id.to_owned(),
        reads: Mutex::default(),
    };
    complete_agent_run(store, &route, &NoContractFaults, &RuntimeClock, claim)
        .await
        .unwrap();
    let [next, writing] = <[Read; 2]>::try_from(route.reads.into_inner().unwrap()).unwrap();
    [next, writing, read(store, scope, run_id).await]
}

/// The change of the block `block` of the declared target of `create` to `text`.
fn change(create: &DestinationRequest, block: &str, text: &str) -> Vec<ProseChangeCandidate> {
    let DestinationRequest::Create(create) = create else {
        panic!("the request is a Create");
    };
    let target = &create.declared_targets[0];
    vec![ProseChangeCandidate {
        chapter_id: target.chapter_id.clone(),
        base_authoritative_revision_id: target.base_revision_id.clone(),
        manuscript_block_id: block.to_owned(),
        candidate_text: text.to_owned(),
        explanation: "Shorter.".to_owned(),
    }]
}

fn target(request: &DestinationRequest) -> String {
    let DestinationRequest::Create(create) = request else {
        panic!("the request is a Create");
    };
    create.declared_targets[0].block_id.clone()
}

/// The next response of the Run has one `propose_edit` call of the declared target, and the call
/// opens its Proposal.
pub(super) async fn open_a_proposal(store: &PostgresProjectReader, claim: &ClaimedAgentRun) {
    let request = next_request(store, claim).await;
    let change = change(&request, &target(&request), FIRST);
    let dispatch = (store
        .commit_dispatch_claim(claim, &request, &projection())
        .await)
        .unwrap()
        .unwrap();
    let items = vec![propose_edit_item("call_edit", &change)];
    record(store, claim, (&dispatch, &request), complete(items)).await;
    // A Host call has no remote work, so the first look runs each call of the Decision.
    assert!(store.next_tool_call(claim).await.unwrap().is_none());
}

/// The reads of a Run whose first response has `calls` and whose second response has the call
/// `later`: R1 while the first response streams, R2 after the commit of its Decision, R3 after the
/// commit of its calls, R4a when the second exchange starts, R4 while the second response streams,
/// R5b after the commit of its Decision and again after the commit of its call, R5a when the last
/// exchange starts and while its `finish` response streams, and R6 after the Run completes. It
/// also gives the Proposal that the Run opened.
async fn reads_of_a_propose_edit_request(
    lead: &str,
    calls: Calls,
    later: Later,
) -> (Vec<Read>, Option<Shown>) {
    let (store, admin) = stores().await;
    let destination = DeploymentDestination::VolcengineAgentPlan {
        qualification_authorization: None,
    };
    let (scope, _, run_id) = queued_run(&store, lead, destination).await;
    // The Author Edit of the moved head needs an editor session, which opens before the claim.
    let session = if let Calls::MovedHead = calls {
        let request = open_session_request(&store, &scope, "e891").await;
        store.create_editor_session(&request).await.unwrap();
        Some(request.editor_session_id.as_ref().to_owned())
    } else {
        None
    };
    let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
    let request = next_request(&store, &claim).await;
    let target = target(&request);
    let items = match calls {
        Calls::Opens | Calls::MovedHead => {
            vec![propose_edit_item(
                "call_edit",
                &change(&request, &target, FIRST),
            )]
        }
        Calls::Refused => vec![propose_edit_item(
            "call_edit",
            &change(&request, "00000000-0000-7000-8000-000000000000", FIRST),
        )],
        Calls::Two => vec![
            propose_edit_item("call_edit", &change(&request, &target, FIRST)),
            propose_edit_item("call_edit_second", &change(&request, &target, SECOND)),
        ],
    };
    let mut reads = Vec::new();
    let dispatch = (store
        .commit_dispatch_claim(&claim, &request, &projection())
        .await)
        .unwrap()
        .unwrap();
    (store
        .append_model_stream_events(&claim, &dispatch, &provisional(&items), None)
        .await)
        .unwrap();
    reads.push(read(&store, &scope, &run_id).await);
    record(&store, &claim, (&dispatch, &request), complete(items)).await;
    reads.push(read(&store, &scope, &run_id).await);
    if let Some(session) = &session {
        let edit = (session.as_str(), 1, "e892");
        let DestinationRequest::Create(create) = request.as_ref() else {
            panic!("the first request is a Create");
        };
        let chapter = &create.declared_targets[0].chapter_id;
        let edit = replace_text(&store, &admin, &scope, edit, chapter, (0, "Mist. ")).await;
        store.apply_author_edit(&edit).await.unwrap();
    }
    // A Host call has no remote work, so the first look runs each call of the Decision.
    assert!(store.next_tool_call(&claim).await.unwrap().is_none());
    reads.push(read(&store, &scope, &run_id).await);
    let second = next_request(&store, &claim).await;
    let items = vec![match later {
        Later::Plan => NativeStreamItem {
            arguments: Some(r#"{"steps":[{"text":"Read","status":"in_progress"}]}"#.to_owned()),
            name: Some("update_plan".to_owned()),
            ..finish_item("call_plan")
        },
        Later::Edit => propose_edit_item("call_edit_later", &change(&request, &target, SECOND)),
    }];
    let dispatch = (store
        .commit_dispatch_claim(&claim, &second, &projection())
        .await)
        .unwrap()
        .unwrap();
    reads.push(read(&store, &scope, &run_id).await);
    (store
        .append_model_stream_events(&claim, &dispatch, &provisional(&items), None)
        .await)
        .unwrap();
    reads.push(read(&store, &scope, &run_id).await);
    record(&store, &claim, (&dispatch, &second), complete(items)).await;
    reads.push(read(&store, &scope, &run_id).await);
    assert!(store.next_tool_call(&claim).await.unwrap().is_none());
    reads.push(read(&store, &scope, &run_id).await);
    reads.extend(last_request(&store, &claim, &scope, &run_id).await);
    let shown = opened(&store, &scope, &run_id, &reads).await;
    (reads, shown)
}

/// Asserts that the reads of a Run whose first response has `calls` and whose second response has
/// the call `later` are `rows`.
async fn assert_reads(lead: &str, (calls, later): (Calls, Later), rows: Vec<Row>) {
    let (reads, shown) = reads_of_a_propose_edit_request(lead, calls, later).await;
    assert_eq!(reads, expected(rows, shown.as_ref()));
}

fn texts(text: &str) -> Option<Vec<String>> {
    Some(vec![text.to_owned()])
}

/// The reads R4a to R6 of a Run whose Proposal opened in R3: each has the Proposal and no change
/// texts, also while a later request works (issue 2530).
fn after_the_proposal(kind: &'static str) -> Vec<Row> {
    vec![
        ("prose_change", None, true),
        ("prose_change", None, true),
        (kind, None, true),
        (kind, None, true),
        ("prose_change", None, true),
        ("prose_change", None, true),
        ("prose_change", None, true),
    ]
}

/// The reads R4a to R6 of a Run with no Proposal.
const NO_PROPOSAL: [Row; 7] = [
    ("absent", None, false),
    ("absent", None, false),
    ("tool_request", None, false),
    ("tool_request", None, false),
    ("absent", None, false),
    ("absent", None, false),
    ("advisory", None, false),
];

/// Case A of the case table of issue 2530: the change texts are in the Run Preview in each read
/// until the read in which the call opens its Proposal, and from that read the results have the
/// Proposal. No read has the two or neither of them.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_change_texts_stay_until_the_read_that_has_their_proposal() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let mut rows = vec![
        ("absent", texts(FIRST), false),
        ("tool_request", texts(FIRST), false),
        ("tool_request", None, true),
    ];
    rows.extend(after_the_proposal("tool_request"));

    assert_reads("e82", (Calls::Opens, Later::Plan), rows).await;
}

/// A later `propose_edit` call of a Run that opened a Proposal: its change texts are in the Run
/// Preview while it streams, beside the Proposal of the earlier call, and go in the read in which
/// the Decision refuses it.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_change_texts_of_a_later_refused_call_go_and_the_proposal_stays() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let mut rows = vec![
        ("absent", texts(FIRST), false),
        ("tool_request", texts(FIRST), false),
        ("tool_request", None, true),
    ];
    rows.extend(after_the_proposal("tool_request"));
    rows[4].1 = texts(SECOND);

    assert_reads("ee8", (Calls::Opens, Later::Edit), rows).await;
}

/// Case C at the Decision: the change texts of a call that the Decision refuses go in the read in
/// which the Decision is stored.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_change_texts_of_a_refused_call_go_in_the_read_of_its_refusal() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let mut rows = vec![
        ("absent", texts(FIRST), false),
        ("tool_request", None, false),
        ("tool_request", None, false),
    ];
    rows.extend(NO_PROPOSAL);

    assert_reads("e84", (Calls::Refused, Later::Plan), rows).await;
}

/// Case C at the open: the open refuses the call after its Decision is stored, so the change
/// texts go in the read in which the refusal of the open is stored.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_change_texts_of_a_call_that_the_open_refuses_go_in_the_read_of_its_refusal() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let mut rows = vec![
        ("absent", texts(FIRST), false),
        ("tool_request", texts(FIRST), false),
        ("tool_request", None, false),
    ];
    rows.extend(NO_PROPOSAL);

    assert_reads("e88", (Calls::MovedHead, Later::Plan), rows).await;
}

/// Case D: the Run Preview gives the change texts of each of two calls of one response, in call
/// order (issue 2547). The Decision refuses the second call, so its texts go in that read, and the
/// texts of the first call stay at their place until the read of its Proposal.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_change_texts_of_two_calls_stay_until_each_call_is_resolved() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let mut rows = vec![
        (
            "absent",
            Some(vec![FIRST.to_owned(), SECOND.to_owned()]),
            false,
        ),
        ("tool_request", texts(FIRST), false),
        ("tool_request", None, true),
    ];
    rows.extend(after_the_proposal("tool_request"));

    assert_reads("e86", (Calls::Two, Later::Plan), rows).await;
}

/// A retry of the Model Attempt: the outcome of the first Create, which streamed only a message,
/// stays unknown, so a successor Create at the same decision position runs (ADR 0097). A first
/// Create that streamed a call gets no successor, because a Tool item is an effect (ADR 0033).
/// The Run Preview gives the texts of the attempt that runs now, and the call of the successor
/// opens its Proposal in the read in which its change texts go.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_call_of_a_successor_attempt_has_its_change_texts_or_its_proposal() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let destination = DeploymentDestination::VolcengineAgentPlan {
        qualification_authorization: None,
    };
    let (scope, _, run_id) = queued_run(&store, "ef8", destination).await;
    let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
    let mut reads = Vec::new();
    let mut names = Vec::new();
    let mut edit = Vec::new();
    // The Create streams a message, the Retrieve of its original result streams nothing, and the
    // successor streams the call and completes.
    for index in 0..3 {
        let request = next_request(&store, &claim).await;
        names.push(super::tests::request_name(&request));
        if index == 0 {
            let target = target(&request);
            edit = vec![propose_edit_item(
                "call_edit",
                &change(&request, &target, FIRST),
            )];
        }
        let dispatch = (store
            .commit_dispatch_claim(&claim, &request, &projection())
            .await)
            .unwrap()
            .unwrap();
        let streamed = match index {
            0 => vec![text_item("Before the cut.")],
            1 => Vec::new(),
            _ => edit.clone(),
        };
        if !streamed.is_empty() {
            (store.append_model_stream_events(&claim, &dispatch, &provisional(&streamed), None))
                .await
                .unwrap();
            reads.push(read(&store, &scope, &run_id).await);
        }
        let observation = if index == 2 {
            complete(edit.clone())
        } else {
            Observation::OutcomeUnknown {
                response_reference: Some(super::tests::reference()),
            }
        };
        record(&store, &claim, (&dispatch, &request), observation).await;
        reads.push(read(&store, &scope, &run_id).await);
    }
    assert!(store.next_tool_call(&claim).await.unwrap().is_none());
    reads.push(read(&store, &scope, &run_id).await);
    reads.extend(last_request(&store, &claim, &scope, &run_id).await);
    let shown = opened(&store, &scope, &run_id, &reads).await;
    let rows = vec![
        ("absent", None, false),
        ("absent", None, false),
        ("absent", None, false),
        ("absent", texts(FIRST), false),
        ("tool_request", texts(FIRST), false),
        ("tool_request", None, true),
        ("prose_change", None, true),
        ("prose_change", None, true),
        ("prose_change", None, true),
    ];

    assert_eq!(
        (names, reads),
        (
            vec![Some("create"), Some("original_result"), Some("successor")],
            expected(rows, shown.as_ref())
        )
    );
}
