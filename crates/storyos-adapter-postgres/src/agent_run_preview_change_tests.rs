//! The change texts of the Run Preview in each read between the commits of a request with a
//! `propose_edit` call (issue 2527). Test prefixes `e82`, `e84`, `e86`, `e88`, and `e89`.

use std::sync::Mutex;

use storyos_application::{
    AgentRunDecisionInspect, AgentRunReadSelection, AgentRunReadStore, CacheUse,
    DestinationRequest, DispatchRecord, EditorSessionStore, ModelDispatchStore,
    ModelProviderAdapter, ModelResponse, ModelStreamSink, ModelUsage, NextDispatchWork,
    NoContractFaults, Observation, PreDispatchRefusal, PreparedRequest, ProjectScope,
    StreamControl, ToolDispatchStore, WirePayloadProjection, complete_agent_run,
};
use storyos_core::{
    AGENT_PLAN_REGISTRATION, DeploymentDestination, ModelAdapter, NativeStreamItem,
    ProseChangeCandidate, StreamItemState,
};

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_finish_rule::{finish_item, propose_edit_item};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::chapter_list_context::replace_text;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::model_gateway::{RuntimeClock, claim_run, queued_run};
use crate::shared_tests::set_current_chapter_authority::open_session_request;

/// The kind of the Decision of one Run read, and the change texts of its Run Preview.
type Read = (&'static str, Option<Vec<String>>);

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

async fn read(store: &PostgresProjectReader, scope: &ProjectScope, run_id: &str) -> Read {
    let run = store
        .read_agent_run(scope, run_id, &AgentRunReadSelection::Current)
        .await
        .unwrap()
        .unwrap();
    let kind = match run.decision {
        AgentRunDecisionInspect::Absent => "absent",
        AgentRunDecisionInspect::ToolRequest { .. } => "tool_request",
        AgentRunDecisionInspect::ProseChange { .. } => "prose_change",
        _ => "other",
    };
    (
        kind,
        run.run_preview.and_then(|preview| preview.change_texts),
    )
}

fn projection() -> WirePayloadProjection {
    WirePayloadProjection {
        execution_profile: "storyos.volcengine-agent-plan.execution.v1".to_owned(),
        mapping_revision: AGENT_PLAN_REGISTRATION.mapping_revision.to_owned(),
        digest: "sha256:create".to_owned(),
        serialized_payload: None,
        cache_setting: None,
    }
}

/// The route of the request after the first one: it reads the Run when its exchange starts, when
/// the next attempt exists and has no item, and again after the first item of its `finish`
/// response. Then the Run completes. It answers only a request that the real route answers.
struct LaterRequest<'a> {
    store: &'a PostgresProjectReader,
    scope: ProjectScope,
    run_id: String,
    reads: Mutex<Vec<Read>>,
}

impl ModelProviderAdapter for LaterRequest<'_> {
    const ADAPTERS: &'static [ModelAdapter] = &[ModelAdapter::VolcengineAgentPlanResponses];
    type Prepared = ();

    async fn prepare(
        &self,
        request: &DestinationRequest,
    ) -> Result<PreparedRequest<Self::Prepared>, PreDispatchRefusal> {
        if super::tests::request_name(request).is_none() {
            return Err(PreDispatchRefusal::UnsupportedRequest);
        }
        Ok(PreparedRequest {
            projection: projection(),
            prepared: (),
        })
    }

    async fn exchange(&self, (): (), sink: &mut impl ModelStreamSink) -> Observation {
        let next = read(self.store, &self.scope, &self.run_id).await;
        self.reads.lock().unwrap().push(next);
        let item = finish_item("call_finish");
        let written = NativeStreamItem {
            state: StreamItemState::Provisional,
            ..item.clone()
        };
        assert_eq!(sink.append(&[written]).await, StreamControl::Continue);
        let writing = read(self.store, &self.scope, &self.run_id).await;
        self.reads.lock().unwrap().push(writing);
        Observation::Terminal(ModelResponse {
            state: StreamItemState::Complete,
            items: vec![item],
            usage: ModelUsage::Unknown,
            cache_use: CacheUse::Unknown,
            response_reference: None,
        })
    }
}

/// The reads of a Run whose first response has `calls`: R1 while the first response streams, R2
/// after the commit of its Decision, R3 after the commit of its calls, R4a when the next exchange
/// starts, and R4 while the next response streams.
async fn reads_of_a_propose_edit_request(lead: &str, calls: Calls) -> [Read; 5] {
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
    let adapters = &[ModelAdapter::VolcengineAgentPlanResponses];
    let NextDispatchWork::Request(request) =
        store.next_dispatch_work(&claim, adapters).await.unwrap()
    else {
        panic!("the Run has a request");
    };
    let DestinationRequest::Create(create) = request.as_ref() else {
        panic!("the first request is a Create");
    };
    let change = |block: &str, text: &str| {
        let target = &create.declared_targets[0];
        vec![ProseChangeCandidate {
            chapter_id: target.chapter_id.clone(),
            base_authoritative_revision_id: target.base_revision_id.clone(),
            manuscript_block_id: block.to_owned(),
            candidate_text: text.to_owned(),
            explanation: "Shorter.".to_owned(),
        }]
    };
    let target = create.declared_targets[0].block_id.clone();
    let items = match calls {
        Calls::Opens | Calls::MovedHead => {
            vec![propose_edit_item("call_edit", &change(&target, FIRST))]
        }
        Calls::Refused => vec![propose_edit_item(
            "call_edit",
            &change("00000000-0000-7000-8000-000000000000", FIRST),
        )],
        Calls::Two => vec![
            propose_edit_item("call_edit", &change(&target, FIRST)),
            propose_edit_item("call_edit_second", &change(&target, SECOND)),
        ],
    };
    let dispatch = (store
        .commit_dispatch_claim(&claim, &request, &projection())
        .await)
        .unwrap()
        .unwrap();
    let written: Vec<NativeStreamItem> = (items.iter().cloned())
        .map(|item| NativeStreamItem {
            state: StreamItemState::Provisional,
            ..item
        })
        .collect();
    (store
        .append_model_stream_events(&claim, &dispatch, &written, None)
        .await)
        .unwrap();
    let streaming = read(&store, &scope, &run_id).await;
    let observation = Observation::Terminal(ModelResponse {
        state: StreamItemState::Complete,
        items,
        usage: ModelUsage::Unknown,
        cache_use: CacheUse::Unknown,
        response_reference: None,
    });
    let record = DispatchRecord::Exchange {
        claim: &dispatch,
        request: &request,
        observation,
    };
    ModelDispatchStore::record(&store, &claim, record)
        .await
        .unwrap();
    let stored = read(&store, &scope, &run_id).await;
    if let Some(session) = &session {
        let edit = (session.as_str(), 1, "e892");
        let chapter = &create.declared_targets[0].chapter_id;
        let edit = replace_text(&store, &admin, &scope, edit, chapter, (0, "Mist. ")).await;
        store.apply_author_edit(&edit).await.unwrap();
    }
    // A Host call has no remote work, so the first look runs each call of the Decision.
    assert!(store.next_tool_call(&claim).await.unwrap().is_none());
    let resolved = read(&store, &scope, &run_id).await;
    let route = LaterRequest {
        store: &store,
        scope: scope.clone(),
        run_id: run_id.clone(),
        reads: Mutex::default(),
    };
    complete_agent_run(&store, &route, &NoContractFaults, &RuntimeClock, &claim)
        .await
        .unwrap();
    let [next, later] = <[Read; 2]>::try_from(route.reads.into_inner().unwrap()).unwrap();
    [streaming, stored, resolved, next, later]
}

fn texts(text: &str) -> Option<Vec<String>> {
    Some(vec![text.to_owned()])
}

/// Case A of the case table of issue 2527: the change texts are in the Run Preview in each read
/// until the read whose Decision is the `prose_change` of their attempt. No read between has
/// neither the change texts nor their Proposal.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_change_texts_stay_until_the_read_that_shows_their_proposal() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;

    assert_eq!(
        reads_of_a_propose_edit_request("e82", Calls::Opens).await,
        [
            ("absent", texts(FIRST)),
            ("tool_request", texts(FIRST)),
            ("tool_request", texts(FIRST)),
            ("prose_change", None),
            ("prose_change", None),
        ]
    );
}

/// Case C at the Decision: the change texts of a call that the Decision refuses go in the read in
/// which the Decision is stored.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_change_texts_of_a_refused_call_go_in_the_read_of_its_refusal() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;

    assert_eq!(
        reads_of_a_propose_edit_request("e84", Calls::Refused).await,
        [
            ("absent", texts(FIRST)),
            ("tool_request", None),
            ("tool_request", None),
            ("absent", None),
            ("absent", None),
        ]
    );
}

/// Case C at the open: the open refuses the call after its Decision is stored, so the change
/// texts go in the read in which the refusal of the open is stored.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_change_texts_of_a_call_that_the_open_refuses_go_in_the_read_of_its_refusal() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;

    assert_eq!(
        reads_of_a_propose_edit_request("e88", Calls::MovedHead).await,
        [
            ("absent", texts(FIRST)),
            ("tool_request", texts(FIRST)),
            ("tool_request", None),
            ("absent", None),
            ("absent", None),
        ]
    );
}

/// Case D: of two calls of one response, the second is refused, so the Run Preview gives the
/// change texts of the first from the read of the refusal until the read of its Proposal.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_change_texts_of_two_calls_are_of_the_newest_call_that_is_not_refused() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;

    assert_eq!(
        reads_of_a_propose_edit_request("e86", Calls::Two).await,
        [
            ("absent", texts(SECOND)),
            ("tool_request", texts(FIRST)),
            ("tool_request", texts(FIRST)),
            ("prose_change", None),
            ("prose_change", None),
        ]
    );
}
