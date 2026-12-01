//! The Run Preview of the Run read (ADR 0109 section 1). Test prefix `e8b`.

use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use storyos_application::{
    AgentRunReadSelection, AgentRunReadStore, CacheUse, DestinationRequest, ModelProviderAdapter,
    ModelResponse, ModelStreamSink, ModelUsage, NoContractFaults, Observation, PreDispatchRefusal,
    PreparedRequest, ProjectScope, ReferenceRetrieval, ReportedBinding, ResponseReference,
    WirePayloadProjection, complete_agent_run,
};
use storyos_contracts::RunPreviewInspect;
use storyos_core::{
    AGENT_PLAN_REGISTRATION, AgentRunStatus, DeploymentDestination, ModelAdapter, NativeStreamItem,
    RetrievalBounds, StreamItemState, ToolChoice,
};

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_finish_rule::{finish_item, text_item};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::model_gateway::{RuntimeClock, claim_run, queued_run};

fn message(item_id: &str, text: &str) -> NativeStreamItem {
    NativeStreamItem {
        item_id: item_id.to_owned(),
        state: StreamItemState::Provisional,
        ..text_item(text)
    }
}

fn reasoning(item_id: &str, summary: &str) -> NativeStreamItem {
    NativeStreamItem {
        text: None,
        summary: Some(summary.to_owned()),
        ..message(item_id, "")
    }
}

fn call(call_id: &str, name: &str, arguments: &str) -> NativeStreamItem {
    NativeStreamItem {
        state: StreamItemState::Provisional,
        arguments: Some(arguments.to_owned()),
        name: Some(name.to_owned()),
        ..finish_item(call_id)
    }
}

/// The items that the first Create commits before its outcome stays unknown. A committed Tool
/// item would pause the successor.
fn predecessor_stream() -> Vec<NativeStreamItem> {
    vec![
        reasoning("rs_01", "I read the request."),
        message("msg_01", "Before the cut."),
    ]
}

/// The arguments of the newest `propose_edit` call of the successor. They hold U+0000, so their
/// stored form is escaped.
const NEW_ARGUMENTS: &str = "{\"summary\":\"Shorter.\",\"changes\":[{\"block_id\":\"b1\",\"candidate_text\":\"Rain\0 hit\\\\ the roof.\",\"explanation\":\"Shorter.\"},{\"block_id\":\"b2\",\"candidate_text\":\"Wind.\",\"explanation\":\"Shorter.\"}]}";

/// The items of the successor response, with the newest `propose_edit` arguments up to `end`.
/// The text holds U+0000 too.
fn successor_items(end: usize) -> Vec<NativeStreamItem> {
    vec![
        reasoning("rs_02", "I plan the change."),
        message("msg_02", "Kept\\ the\0 voice."),
        call(
            "call_search",
            "web_search",
            r#"{"query":"\"candidate_text\":\"Sea\"","result_count":null}"#,
        ),
        call(
            "call_old",
            "propose_edit",
            r#"{"summary":"Old.","changes":[{"block_id":"b0","candidate_text":"Old.","explanation":"Old."}]}"#,
        ),
        call("call_new", "propose_edit", &NEW_ARGUMENTS[..end]),
    ]
}

/// The items that the successor Create commits before it completes: the arguments stop in the
/// second change.
fn successor_stream() -> Vec<NativeStreamItem> {
    successor_items(NEW_ARGUMENTS.find("Wind").unwrap() + "Wi".len())
}

/// The complete successor response, with a `finish` call. The Tool Gateway refuses its other
/// calls, so the next request is not the closing request.
fn successor_response() -> Vec<NativeStreamItem> {
    let mut items: Vec<_> = successor_items(NEW_ARGUMENTS.len())
        .into_iter()
        .map(|item| NativeStreamItem {
            state: StreamItemState::Complete,
            ..item
        })
        .collect();
    items.push(finish_item("call_finish"));
    items
}

/// An Agent Plan route whose first Create outcome stays unknown, so that a successor Create runs
/// at the same decision position. Each of these two Creates commits its stream and then reads the
/// Run before its outcome. A later request gives a `finish` call, and the closing request a text.
struct PreviewRoute<'a> {
    store: &'a PostgresProjectReader,
    scope: ProjectScope,
    run_id: String,
    created: AtomicBool,
    previews: Mutex<Vec<Option<RunPreviewInspect>>>,
}

impl PreviewRoute<'_> {
    async fn preview(&self) -> Option<RunPreviewInspect> {
        self.store
            .read_agent_run(&self.scope, &self.run_id, &AgentRunReadSelection::Current)
            .await
            .unwrap()
            .unwrap()
            .run_preview
    }
}

impl ModelProviderAdapter for PreviewRoute<'_> {
    const ADAPTERS: &'static [ModelAdapter] = &[ModelAdapter::VolcengineAgentPlanResponses];
    /// The streamed items, and the items of the complete response or `None` for an unknown
    /// outcome.
    type Prepared = (Vec<NativeStreamItem>, Option<Vec<NativeStreamItem>>);

    async fn prepare(
        &self,
        request: &DestinationRequest,
    ) -> Result<PreparedRequest<Self::Prepared>, PreDispatchRefusal> {
        let prepared = match request {
            DestinationRequest::Create(create) if create.successor_of.is_some() => {
                (successor_stream(), Some(successor_response()))
            }
            DestinationRequest::Create(_) if !self.created.swap(true, Ordering::SeqCst) => {
                (predecessor_stream(), None)
            }
            DestinationRequest::Create(create) => (
                Vec::new(),
                Some(match create.tool_choice {
                    ToolChoice::None => vec![text_item("Shorter.")],
                    ToolChoice::Required => vec![finish_item("call_finish_2")],
                }),
            ),
            DestinationRequest::Retrieve(_) => (Vec::new(), None),
            DestinationRequest::Abort(_) => return Err(PreDispatchRefusal::UnsupportedRequest),
        };
        Ok(PreparedRequest {
            projection: WirePayloadProjection {
                execution_profile: "storyos.volcengine-agent-plan.execution.v1".to_owned(),
                mapping_revision: AGENT_PLAN_REGISTRATION.mapping_revision.to_owned(),
                digest: "sha256:create".to_owned(),
                serialized_payload: None,
                cache_setting: None,
            },
            prepared,
        })
    }

    async fn exchange(
        &self,
        (streamed, complete): Self::Prepared,
        sink: &mut impl ModelStreamSink,
    ) -> Observation {
        if !streamed.is_empty() {
            sink.append(&streamed).await;
            let preview = self.preview().await;
            self.previews.lock().unwrap().push(preview);
        }
        let Some(items) = complete else {
            return Observation::OutcomeUnknown {
                response_reference: Some(ResponseReference {
                    reference_id: "resp_e8b".to_owned(),
                    retrieval: ReferenceRetrieval::Supported {
                        bounds: RetrievalBounds::DeclaredReadOnly,
                    },
                    reported_binding: ReportedBinding {
                        owner_user_id: None,
                        conversation_id: None,
                        destination_identity: None,
                        mapping_revision: AGENT_PLAN_REGISTRATION.mapping_revision.to_owned(),
                    },
                }),
            };
        };
        Observation::Terminal(ModelResponse {
            state: StreamItemState::Complete,
            items,
            usage: ModelUsage::Unknown,
            cache_use: CacheUse::Unknown,
            response_reference: Some("resp_e8b".to_owned()),
        })
    }
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_run_read_gives_the_texts_of_the_attempt_that_runs_now_until_the_run_settles() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, _, run_id) = queued_run(
        &store,
        "e8b",
        DeploymentDestination::VolcengineAgentPlan {
            qualification_authorization: None,
        },
    )
    .await;
    let route = PreviewRoute {
        store: &store,
        scope: scope.clone(),
        run_id: run_id.clone(),
        created: AtomicBool::new(false),
        previews: Mutex::new(Vec::new()),
    };
    let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;

    complete_agent_run(&store, &route, &NoContractFaults, &RuntimeClock, &claim)
        .await
        .unwrap();

    let settled = store
        .read_agent_run(&scope, &run_id, &AgentRunReadSelection::Current)
        .await
        .unwrap()
        .unwrap();
    let mut previews = route.previews.into_inner().unwrap();
    previews.push(settled.run_preview);
    // The successor gives only its own texts. No preview has a reasoning summary or the
    // arguments of another Tool.
    assert_eq!(
        (settled.status, previews),
        (
            AgentRunStatus::Completed,
            vec![
                Some(RunPreviewInspect {
                    answer_text: Some("Before the cut.".to_owned()),
                    change_texts: None,
                }),
                Some(RunPreviewInspect {
                    answer_text: Some("Kept\\ the\0 voice.".to_owned()),
                    change_texts: Some(vec!["Rain\0 hit\\ the roof.".to_owned(), "Wi".to_owned(),]),
                }),
                None,
            ]
        )
    );
}
