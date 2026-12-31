//! The Run Preview of the Run read (ADR 0109). Test prefixes `e8b`, `e8d`, `e8f`, `35b`, and `35e`.

use std::sync::Mutex;

use storyos_application::{
    AgentRunDecisionInspect, AgentRunReadSelection, AgentRunRecord, CacheUse, CreatePurpose,
    DestinationRequest, DispatchClaim, DispatchRecord, ModelDispatchStore, ModelProviderAdapter,
    ModelResponse, ModelStreamSink, ModelUsage, NextDispatchWork, NoContractFaults, Observation,
    PreDispatchRefusal, PreparedRequest, ProjectScope, ReferenceRetrieval, ReportedBinding,
    RequestAttempt, RequestRoute, ResponseReference, RetrievePurpose, RunTimelineItem,
    StreamControl, WirePayloadProjection, complete_agent_run,
};
use storyos_contracts::RunPreviewInspect;
use storyos_core::{
    AGENT_PLAN_MAPPING_REVISION, AGENT_PLAN_REGISTRATION, AgentRunStatus, DeploymentDestination,
    ModelAdapter, NativeStreamItem, RetrievalBounds, RunStepLimit, StreamItemState, ToolChoice,
};

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_compaction_summary::{SPACE_TEXT, streamed};
use crate::shared_tests::agent_run_finish_rule::{answer_item, finish_item, text_item};
use crate::shared_tests::agent_run_retrieval::{complete_plan, plan_run};
use crate::shared_tests::agent_run_tool_exposure::sse;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::model_gateway::{RuntimeClock, claim_run, queued_run};

/// The requests of the Run, in order: the first Create, whose outcome stays unknown, the
/// Retrieve of its original result, the successor Create at the same decision position, the
/// Retrieve of the late result of the first Create, and the next request after the refused
/// `propose_edit` call, whose `finish` call ends the Run (ADR 0111).
const REQUESTS: [&str; 5] = [
    "create",
    "original_result",
    "successor",
    "late_result",
    "required",
];

/// The response reference that the route reports.
const REFERENCE: &str = "resp_e8b";

/// The response reference `REFERENCE`, whose original result the route can retrieve.
pub(super) fn reference() -> ResponseReference {
    ResponseReference {
        reference_id: REFERENCE.to_owned(),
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

fn message(item_id: &str, text: &str) -> NativeStreamItem {
    NativeStreamItem {
        item_id: item_id.to_owned(),
        state: StreamItemState::Provisional,
        ..text_item(text)
    }
}

/// The arguments of the `propose_edit` call of the successor. They hold U+0000, so their stored
/// form is escaped. The Tool Gateway refuses the call.
const ARGUMENTS: &str = "{\"summary\":\"Shorter.\",\"changes\":[{\"block_id\":\"b1\",\"candidate_text\":\"Rain\0 hit\\\\ the roof.\",\"explanation\":\"Shorter.\"},{\"block_id\":\"b2\",\"candidate_text\":\"Wind.\",\"explanation\":\"Shorter.\"}]}";

/// The successor items in `state`, with the `propose_edit` arguments up to `end`. The text holds
/// U+0000 too.
fn successor_items(end: usize, state: StreamItemState) -> Vec<NativeStreamItem> {
    let call = NativeStreamItem {
        arguments: Some(ARGUMENTS[..end].to_owned()),
        name: Some("propose_edit".to_owned()),
        ..finish_item("call_propose")
    };
    [message("msg_02", "Kept\\ the\0 voice."), call]
        .map(|item| NativeStreamItem { state, ..item })
        .into()
}

/// The prepared form of one request: the streamed items, and the complete items or `None` for
/// an unknown outcome.
type Planned = (Vec<NativeStreamItem>, Option<Vec<NativeStreamItem>>);

/// An Agent Plan route that serves only the requests of `REQUESTS`, in order, and refuses each
/// other request. The first Create and the successor Create commit their streams and then read
/// the Run before their outcome.
struct PreviewRoute<'a> {
    store: &'a PostgresProjectReader,
    scope: ProjectScope,
    run_id: String,
    requests: Mutex<Vec<&'static str>>,
    /// Each request that the Run sent.
    sent: Mutex<Vec<DestinationRequest>>,
    previews: Mutex<Vec<[Option<RunPreviewInspect>; 2]>>,
}

impl PreviewRoute<'_> {
    /// The Run Preview of the Run read, and of the read of the current Model Attempt.
    async fn previews(&self) -> [Option<RunPreviewInspect>; 2] {
        let read = |selection| async move {
            (self.store)
                .read_agent_run(&self.scope, &self.run_id, &selection)
                .await
                .unwrap()
                .unwrap()
        };
        let run = read(AgentRunReadSelection::Current).await;
        let attempt = run.model.as_ref().unwrap().model_attempt_id.clone();
        let attempt = read(AgentRunReadSelection::ModelAttempt(attempt)).await;
        [run.run_preview, attempt.run_preview]
    }
}

/// The plan of the request `name` of `REQUESTS`.
fn plan(name: &'static str) -> Planned {
    let end = ARGUMENTS.find("Wind").unwrap() + "Wi".len();
    match name {
        "create" => (vec![message("msg_01", "Before\\ the\0 cut.")], None),
        "successor" => {
            let mut complete = successor_items(ARGUMENTS.len(), StreamItemState::Complete);
            complete.push(finish_item("call_finish"));
            (
                successor_items(end, StreamItemState::Provisional),
                Some(complete),
            )
        }
        // The `answer` argument grows. Its stream ends in an escape sequence that is not
        // complete, so the preview shows the text up to the last complete character (ADR 0111).
        "required" => (
            vec![NativeStreamItem {
                arguments: Some(r#"{"answer":"Keep \"the\" voi\"#.to_owned()),
                state: StreamItemState::Provisional,
                ..finish_item("call_finish_2")
            }],
            Some(vec![finish_item("call_finish_2")]),
        ),
        _ => (Vec::new(), None),
    }
}

/// The name of `request` in `REQUESTS`, or `None` for a request that the real route refuses or
/// cannot answer with a new stream, or that the Run must not send: a Create that is not a
/// decision, a successor that is a closing request, a Retrieve of another reference, an Abort, a
/// claimed attempt, or a route that is not current or has no endpoint, bounds, or credential
/// reference (ADR 0097).
pub(super) fn request_name(request: &DestinationRequest) -> Option<&'static str> {
    let (name, route, attempt) = match request {
        DestinationRequest::Create(create) if create.purpose == CreatePurpose::Decision => (
            match (create.successor_of.is_some(), create.tool_choice) {
                (true, ToolChoice::Required) => "successor",
                (true, ToolChoice::None) => return None,
                (false, ToolChoice::None) => "closing",
                (false, ToolChoice::Required) if create.tool_outputs.is_empty() => "create",
                (false, ToolChoice::Required) => "required",
            },
            &create.route,
            &create.attempt,
        ),
        DestinationRequest::Retrieve(retrieve) if retrieve.response_reference == REFERENCE => (
            match retrieve.purpose {
                RetrievePurpose::OriginalResult => "original_result",
                RetrievePurpose::LateResult => "late_result",
            },
            &retrieve.route,
            &retrieve.attempt,
        ),
        DestinationRequest::Create(_)
        | DestinationRequest::Retrieve(_)
        | DestinationRequest::Abort(_) => return None,
    };
    let served = matches!(attempt, RequestAttempt::New)
        && route.mapping_revision == AGENT_PLAN_MAPPING_REVISION
        && route.endpoint.is_some()
        && route.bounds.is_some()
        && route.credential_reference.is_some();
    served.then_some(name)
}

/// The names of the copies of `request` that the route must refuse: the copy as a claimed
/// attempt, the copy with no credential reference, and for a successor, the copy as a closing
/// request.
fn refused_copies(request: &DestinationRequest) -> Vec<Option<&'static str>> {
    let copy =
        |change: &dyn Fn(&mut RequestAttempt, &mut RequestRoute, Option<&mut ToolChoice>)| {
            let mut copy = request.clone();
            match &mut copy {
                DestinationRequest::Create(create) => {
                    let successor = create.successor_of.is_some();
                    change(
                        &mut create.attempt,
                        &mut create.route,
                        successor.then_some(&mut create.tool_choice),
                    );
                }
                DestinationRequest::Retrieve(retrieve) => {
                    change(&mut retrieve.attempt, &mut retrieve.route, None);
                }
                DestinationRequest::Abort(_) => {}
            }
            request_name(&copy)
        };
    let mut copies = vec![
        copy(&|attempt, _, _| {
            *attempt = RequestAttempt::Claimed(DispatchClaim {
                model_attempt_id: "attempt_e8b".to_owned(),
            });
        }),
        copy(&|_, route, _| route.credential_reference = None),
    ];
    if matches!(request, DestinationRequest::Create(create) if create.successor_of.is_some()) {
        copies.push(copy(&|_, _, choice| {
            if let Some(choice) = choice {
                *choice = ToolChoice::None;
            }
        }));
    }
    copies
}

impl ModelProviderAdapter for PreviewRoute<'_> {
    const ADAPTERS: &'static [ModelAdapter] = &[ModelAdapter::VolcengineAgentPlanResponses];
    type Prepared = Planned;

    async fn prepare(
        &self,
        request: &DestinationRequest,
    ) -> Result<PreparedRequest<Self::Prepared>, PreDispatchRefusal> {
        let name = request_name(request);
        self.sent.lock().unwrap().push(request.clone());
        let mut requests = self.requests.lock().unwrap();
        let expected = REQUESTS.get(requests.len()).copied();
        requests.push(name.unwrap_or("refused"));
        let Some(name) = name.filter(|name| Some(*name) == expected) else {
            return Err(PreDispatchRefusal::UnsupportedRequest);
        };
        Ok(PreparedRequest {
            projection: WirePayloadProjection {
                execution_profile: "storyos.volcengine-agent-plan.execution.v1".to_owned(),
                mapping_revision: AGENT_PLAN_REGISTRATION.mapping_revision.to_owned(),
                digest: "sha256:create".to_owned(),
                serialized_payload: None,
                cache_setting: None,
            },
            prepared: plan(name),
        })
    }

    async fn exchange(
        &self,
        (streamed, complete): Self::Prepared,
        sink: &mut impl ModelStreamSink,
    ) -> Observation {
        if !streamed.is_empty() {
            if sink.append(&streamed).await == StreamControl::Stop {
                return Observation::OutcomeUnknown {
                    response_reference: None,
                };
            }
            let previews = self.previews().await;
            self.previews.lock().unwrap().push(previews);
        }
        let reference = reference();
        let Some(items) = complete else {
            return Observation::OutcomeUnknown {
                response_reference: Some(reference),
            };
        };
        Observation::Terminal(ModelResponse {
            state: StreamItemState::Complete,
            items,
            usage: ModelUsage::Unknown,
            cache_use: CacheUse::Unknown,
            response_reference: Some(reference.reference_id),
        })
    }
}

/// The Run read gives the texts of the attempt that runs now: the decision attempt, then its
/// successor at the same position, which gives only its own texts: its message text is its Work Note
/// (ADR 0172). A text with U+0000 and a backslash comes back decoded, and a Work Note has U+FFFD in
/// the place of U+0000, as its stored form. The read of
/// one Model Attempt gives none, and the read of the settled Run gives none, though the stored
/// items of the successor, whose Decision is stored, still give its change texts.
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
        requests: Mutex::new(Vec::new()),
        sent: Mutex::new(Vec::new()),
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
    let (items, stored): (Option<String>, bool) = admin
        .query_one(
            "SELECT (payload->'items')::text, decision_id IS NOT NULL
               FROM storyos.model_attempts
              WHERE run_id = $1::text::uuid AND attempt_role = 'successor'",
            &[&run_id],
        )
        .await
        .map(|row| (row.get(/*idx*/ 0), row.get(/*idx*/ 1)))
        .unwrap();
    let items: serde_json::Value = serde_json::from_str(&items.unwrap()).unwrap();
    let items = super::preview_items(Some(&items));
    let preview = |note: Option<&str>, answer: Option<&str>, changes: Option<Vec<&str>>| {
        Some(RunPreviewInspect {
            answer_text: answer.map(str::to_owned),
            change_texts: changes.map(|texts| texts.into_iter().map(str::to_owned).collect()),
            work_notes: note.map(|note| vec![note.to_owned()]),
        })
    };
    assert_eq!(
        (
            route.requests.into_inner().unwrap(),
            (route.sent.into_inner().unwrap().iter())
                .map(refused_copies)
                .collect::<Vec<_>>()
                .try_into()
                .ok(),
            route.previews.into_inner().unwrap(),
            settled.status,
            settled.run_preview,
        ),
        (
            REQUESTS.to_vec(),
            Some(REQUESTS.map(|name| match name {
                "successor" => vec![None; 3],
                _ => vec![None; 2],
            })),
            vec![
                [preview(Some("Before\\ the\u{fffd} cut."), None, None), None],
                [
                    preview(
                        Some("Kept\\ the\u{fffd} voice."),
                        None,
                        Some(vec!["Rain\0 hit\\ the roof.", "Wi"])
                    ),
                    None,
                ],
                [preview(None, Some("Keep \"the\" voi"), None), None],
            ],
            AgentRunStatus::Completed,
            None,
        )
    );
    assert_eq!(
        (
            stored,
            storyos_core::RunPreview::of_attempt(
                &items,
                RunStepLimit::Open,
                &[],
                &[],
                storyos_core::DecisionShows::Nothing
            )
            .and_then(|preview| preview.change_texts),
        ),
        (
            true,
            Some(vec![
                "Rain\0 hit\\ the roof.".to_owned(),
                "Wind.".to_owned()
            ]),
        )
    );
}

/// The texts of the Run read `run`: the status, the kind and the answer of the Decision, and the
/// answer and the started Work Note of the Run Preview.
fn texts(
    run: AgentRunRecord,
) -> (
    AgentRunStatus,
    &'static str,
    Option<String>,
    Option<String>,
    Option<Vec<String>>,
) {
    let (kind, text) = match run.decision {
        AgentRunDecisionInspect::Advisory { text, .. } => ("advisory", Some(text)),
        AgentRunDecisionInspect::ToolRequest { .. } => ("tool_request", None),
        AgentRunDecisionInspect::Absent => ("absent", None),
        _ => ("other", None),
    };
    let (answer, notes) = (run.run_preview)
        .map(|preview| (preview.answer_text, preview.work_notes))
        .unwrap_or_default();
    (run.status, kind, text, answer, notes)
}

/// The Run reads of a Run whose one response has `items`: while the model writes them, after the
/// commit of its Decision, and after the next work of the Run, with whether that work settles the
/// Run.
async fn reads_between_the_store_and_the_settlement(
    lead: &str,
    items: Vec<NativeStreamItem>,
) -> ([AgentRunRecord; 3], bool) {
    let (store, admin) = stores().await;
    let destination = DeploymentDestination::VolcengineAgentPlan {
        qualification_authorization: None,
    };
    let (scope, _, run_id) = queued_run(&store, lead, destination).await;
    let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
    let adapters = &[ModelAdapter::VolcengineAgentPlanResponses];
    let NextDispatchWork::Request(request) =
        store.next_dispatch_work(&claim, adapters).await.unwrap()
    else {
        panic!("the Run has a request");
    };
    let projection = WirePayloadProjection {
        execution_profile: "storyos.volcengine-agent-plan.execution.v1".to_owned(),
        mapping_revision: AGENT_PLAN_REGISTRATION.mapping_revision.to_owned(),
        digest: "sha256:create".to_owned(),
        serialized_payload: None,
        cache_setting: None,
    };
    let dispatch = (store
        .commit_dispatch_claim(&claim, &request, &projection)
        .await)
        .unwrap()
        .unwrap();
    let written: Vec<_> = (items.iter().cloned())
        .map(|item| NativeStreamItem {
            state: StreamItemState::Provisional,
            ..item
        })
        .collect();
    (store
        .append_model_stream_events(&claim, &dispatch, &written, None)
        .await)
        .unwrap();
    let read = || async {
        store
            .read_agent_run(&scope, &run_id, &AgentRunReadSelection::Current)
            .await
            .unwrap()
            .unwrap()
    };
    let writing = read().await;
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
    let stored = read().await;
    let settled = store.next_dispatch_work(&claim, adapters).await.unwrap();
    (
        [writing, stored, read().await],
        matches!(settled, NextDispatchWork::Settled(_)),
    )
}

/// Issue 2524, finding 1 of the review of pull request 2529: the answer of a `finish` call is in
/// the Run Preview between the commit of its Decision and the settlement. The Decision of the read
/// is then a `tool_request`, which shows no answer, and the answer result comes only when the Run
/// is `completed` (ADR 0111). Issue 2752, row 9: the text beside the call shows in no read.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_answer_of_finish_is_in_the_run_preview_between_the_decision_and_the_settlement() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let answer = "雾港在海湾最北端。";

    let items = vec![text_item("我写完了。"), answer_item("call_finish", answer)];
    let (reads, settled) = reads_between_the_store_and_the_settlement("e8f", items).await;
    let read = |kind| {
        let answer = Some(answer.to_owned());
        (AgentRunStatus::Claimed, kind, None, answer, None)
    };

    assert_eq!(
        (reads.map(texts), settled),
        (
            [read("absent"), read("tool_request"), read("tool_request")],
            false,
        )
    );
}

/// Issue 2752, rows 1 to 3: the text beside a call that is not `finish` is the started Work Note of
/// the Run Preview. The read after the store of the call gives the same text in the Run Timeline,
/// and not in the Run Preview.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_started_work_note_goes_to_the_run_timeline_with_its_stored_call() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let note = "先读第一章。";
    let read_chapter = NativeStreamItem {
        name: Some("read_chapter".to_owned()),
        arguments: Some(r#"{"chapter":1,"first_block":null,"last_block":null}"#.to_owned()),
        ..finish_item("call_read")
    };
    let items = vec![text_item(note), read_chapter];
    let (reads, settled) = reads_between_the_store_and_the_settlement("35b", items).await;
    let notes = reads.map(|run| {
        let stored: Vec<_> = (run.timeline.iter().flatten())
            .filter_map(|item| match item {
                RunTimelineItem::WorkNote { text, .. } => Some(text.clone()),
                _ => None,
            })
            .collect();
        (texts(run).4.unwrap_or_default(), stored)
    });
    let (started, stored) = (vec![note.to_owned()], vec![note.to_owned()]);

    assert_eq!(
        (notes, settled),
        (
            [
                (started, Vec::new()),
                (Vec::new(), stored.clone()),
                (Vec::new(), stored),
            ],
            false,
        )
    );
}

/// Issue 2524: the Run Preview gives no answer that the Decision of the same read gives. The
/// `advisory` of the attempt gives its answer; a Decision of an earlier attempt (for example the
/// `prose_change` of an earlier Proposal of the Run) and a `tool_request` do not, so the Run
/// Preview keeps it. Issue 2530: the change texts go only when their call is resolved, also beside
/// the `prose_change` of the attempt.
#[test]
fn the_run_preview_keeps_each_text_that_the_decision_of_the_read_does_not_give() {
    let edit = NativeStreamItem {
        arguments: Some(r#"{"changes":[{"block_id":"b1","candidate_text":"Rain."}]}"#.to_owned()),
        name: Some("propose_edit".to_owned()),
        ..finish_item("call_propose")
    };
    let loaded = |(limit, items, resolved)| super::LoadedPreview {
        limit,
        items,
        stored_calls: vec!["call_propose".to_owned(), "call_finish".to_owned()],
        resolved_calls: if resolved {
            vec!["call_propose".to_owned()]
        } else {
            Vec::new()
        },
        decision_id: Some("decision-of-the-attempt".to_owned()),
    };
    let advisory = |decision_id: &str| AgentRunDecisionInspect::Advisory {
        decision_id: decision_id.to_owned(),
        selected: true,
        text: "Done.".to_owned(),
        continuation_binding_id: None,
    };
    let prose_change = |decision_id: &str| AgentRunDecisionInspect::ProseChange {
        decision_id: decision_id.to_owned(),
        selected: true,
        text: String::new(),
        producer_input: String::new(),
        locations: None,
        continuation_binding_id: None,
        opened_proposal_id: None,
    };
    let text = || (RunStepLimit::Last, vec![text_item("Done.")], false);
    let both = |resolved| {
        (
            RunStepLimit::Open,
            vec![edit.clone(), answer_item("call_finish", "Done.")],
            resolved,
        )
    };
    let shown = |items, decision: &AgentRunDecisionInspect| {
        super::inspect(loaded(items), decision)
            .map(|preview| (preview.answer_text, preview.change_texts))
    };
    let answer = Some("Done.".to_owned());
    let changes = Some(vec!["Rain.".to_owned()]);

    assert_eq!(
        [
            shown(text(), &advisory("decision-of-the-attempt")),
            shown(text(), &prose_change("decision-of-an-earlier-attempt")),
            shown(text(), &advisory("decision-of-an-earlier-attempt")),
            shown(both(true), &prose_change("decision-of-the-attempt")),
            shown(both(false), &prose_change("decision-of-the-attempt")),
            shown(both(false), &AgentRunDecisionInspect::Absent),
        ],
        [
            None,
            Some((answer.clone(), None)),
            Some((answer.clone(), None)),
            Some((answer.clone(), None)),
            Some((answer.clone(), changes.clone())),
            Some((answer, changes)),
        ]
    );
}

/// Issue 2524, finding 1: the answer of a text with no function call is in one field of each Run
/// read. While the model writes, the Run Preview has it as the started Work Note, because a call can
/// follow (issue 2752, row 7). After the commit of the Decision and before the settlement, the Run
/// is `claimed`, the Decision has the text, and the Run Preview has none. After the settlement, only
/// the Decision has it.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_text_answer_is_in_one_field_between_the_decision_and_the_settlement() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let answer = "雾港在海湾最北端。";
    let items = vec![text_item(answer)];
    let (reads, settled) = reads_between_the_store_and_the_settlement("e8d", items).await;
    let read = |status| (status, "advisory", Some(answer.to_owned()), None, None);

    assert_eq!(
        (reads.map(texts), settled),
        (
            [
                (
                    AgentRunStatus::Claimed,
                    "absent",
                    None,
                    None,
                    Some(vec![answer.to_owned()])
                ),
                read(AgentRunStatus::Claimed),
                read(AgentRunStatus::Completed),
            ],
            true,
        )
    );
}

/// Issue 2752, row 8: the request of the last RunStep permits no call, so its text is the answer of
/// the Run Preview from its first character, and no Work Note. The Run writes only a space in each
/// RunStep before it. The read has no Decision, as while the model writes.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_text_of_the_last_run_step_is_the_answer_of_the_run_preview() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let answer = "雾港在海湾最北端。";
    let last = usize::try_from(storyos_core::MAX_RUN_STEPS).unwrap() - 1;
    let replies: Vec<_> = (0..=last)
        .map(|step| {
            let text = if step == last { answer } else { SPACE_TEXT };
            sse(&streamed(&format!("resp_35e_{step}"), text))
        })
        .collect();
    let (scope, _, run_id, served) = plan_run(&store, &admin, "35e", replies).await;
    complete_plan(&store, &admin, &scope, &run_id).await;
    let loaded = super::load(&admin, &scope, &run_id, &last.to_string())
        .await
        .unwrap()
        .unwrap();

    assert_eq!(served.await.unwrap().len(), last + 1);
    assert_eq!(
        super::inspect(loaded, &AgentRunDecisionInspect::Absent),
        Some(RunPreviewInspect {
            answer_text: Some(answer.to_owned()),
            change_texts: None,
            work_notes: None,
        })
    );
}
