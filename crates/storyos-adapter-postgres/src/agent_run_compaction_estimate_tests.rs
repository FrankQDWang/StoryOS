//! The facts that the compaction phase gives the estimate make the same input value as the
//! decision request that the phase then sends, and the work step of a background Run reads the
//! calls of its function outputs one time (#2156).

use std::sync::Mutex;

use storyos_adapter_fake_destination::FakeDestination;
use storyos_application::{
    ClaimedAgentRun, ConversationSelection, CreatePurpose, DestinationRequest,
    ModelProviderAdapter, ModelStreamSink, NoContractFaults, Observation, PreDispatchRefusal,
    PreparedRequest, ProjectScope, RequestAttempt, complete_agent_run,
};
use storyos_core::{
    CurrentPassageAssemblyRecord, InputEstimateFacts, RequestInput, RequestInputItem as Item,
};

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_finish_rule::{complete, conversation_of, tool_loop_run};
use crate::shared_tests::agent_run_steering::{
    AuthorAction, AuthorAt, Moment, cancellation, queued, steering,
};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::memory_capture::{project, run_capture, start};
use crate::shared_tests::memory_capture_loop::{record, requests, script};
use crate::shared_tests::message_counting_proxy::executing_proxy;
use crate::shared_tests::model_gateway::{Admission, RuntimeClock, assisted_chapter, claim_run};
use crate::shared_tests::skill_instruction_context::{selected, selected_run};
use crate::statement_cache::Client;

/// What one decision request sends: its input items, the text of each Context item that its
/// current input holds, in order, and whether it holds the earlier turns.
type Sent = (Vec<Item>, Vec<String>, bool);

/// For one decision request: what the facts of the estimate of the phase give, or `None` when the
/// decision Context Assembly does not decode, and what the request sends.
type Pair = (Option<Sent>, Sent);

/// For one decision request: whether the two sides of its `Pair` are equal, and the items that
/// the request sends.
type Agreement = (bool, Vec<Item>);

const CURRENT: Item = Item::CurrentInput {
    replaces_earlier: false,
};
const REPLACED: Item = Item::CurrentInput {
    replaces_earlier: true,
};

/// The first request of a Run with no prior response: a full input with no Tool output.
fn first() -> Agreement {
    agree(vec![CURRENT])
}

/// A request whose estimate facts give what it sends, with `items`.
fn agree(items: Vec<Item>) -> Agreement {
    (true, items)
}

/// The adapter `inner`, which also keeps the `Pair` of each new decision request. The phase
/// loads its facts before the request is prepared, and the dispatch claim commits after it, so
/// the loads here read the state that the phase read.
struct EstimateCheck<'c, A> {
    inner: A,
    admin: &'c Client,
    claim: ClaimedAgentRun,
    pairs: Mutex<Vec<Pair>>,
}

impl<A: ModelProviderAdapter + Sync> ModelProviderAdapter for EstimateCheck<'_, A> {
    const ADAPTERS: &'static [storyos_core::ModelAdapter] = A::ADAPTERS;
    type Prepared = A::Prepared;

    async fn prepare(
        &self,
        request: &DestinationRequest,
    ) -> Result<PreparedRequest<Self::Prepared>, PreDispatchRefusal> {
        if let DestinationRequest::Create(create) = request
            && create.purpose == CreatePurpose::Decision
            && matches!(create.attempt, RequestAttempt::New)
        {
            let (admin, claim) = (self.admin, &self.claim);
            let run = crate::agent_run_work::load_run_phase(admin, claim)
                .await
                .unwrap();
            let chain = super::summary::prior_chain(admin, claim, &run)
                .await
                .unwrap();
            let targets = super::declared_target_texts(admin, claim, &run)
                .await
                .unwrap();
            // As the phase: an ordinary request with a prior chain has the facts of the trigger.
            // A later request has the facts of the install check, and a request with no prior
            // chain the facts of the full check: both send the full input.
            let input = match (chain.as_ref(), run.disclosure_request.as_ref()) {
                (Some(chain), _) if !run.later_request => {
                    let facts = super::request_facts(claim, &run, chain, &targets, false);
                    facts.estimate().map(|estimate| estimate.input)
                }
                (_, Some(record)) => {
                    let calls = crate::agent_run_output_calls::output_calls(admin, claim, record)
                        .await
                        .unwrap();
                    let facts = InputEstimateFacts::full_input(record, &targets, &calls);
                    Some(storyos_core::estimate_input(&facts).input)
                }
                (_, None) => None,
            };
            let estimated = (input.zip(run.disclosure_request.as_ref()))
                .map(|(input, record)| held(&input, &context_of(record)));
            let sent = create.input();
            let context: Vec<String> = (create.context.iter())
                .map(|item| item.content.clone())
                .collect();
            let pair = (estimated, held(&sent, &context));
            self.pairs.lock().unwrap().push(pair);
        }
        self.inner.prepare(request).await
    }

    async fn exchange(
        &self,
        prepared: Self::Prepared,
        sink: &mut impl ModelStreamSink,
    ) -> Observation {
        self.inner.exchange(prepared, sink).await
    }
}

/// The text of each Context item of the current input of `record`, as the request has them: each
/// selected item other than a function output, an earlier turn, and an earlier author message.
fn context_of(record: &CurrentPassageAssemblyRecord) -> Vec<String> {
    (record.selected.iter())
        .filter(|item| {
            !storyos_core::is_function_output(record, item)
                && !storyos_core::is_earlier_turn(record, item)
                && !storyos_core::is_earlier_author_message(record, item)
        })
        .map(|item| item.content.clone())
        .collect()
}

/// What a request with `input` and the Context items `context` sends.
fn held(input: &RequestInput, context: &[String]) -> Sent {
    let texts = (input.context_items.iter())
        .map(|&position| context[position].clone())
        .collect();
    (input.items.clone(), texts, input.earlier_turns)
}

/// Claims and completes the Run `run_id` with `inner`, and gives the `Agreement` of each new
/// decision request.
async fn checked<A: ModelProviderAdapter + Sync>(
    store: &PostgresProjectReader,
    admin: &Client,
    scope: &ProjectScope,
    run_id: &str,
    inner: A,
) -> Vec<Agreement> {
    let claim = claim_run(admin, scope.clone(), run_id.to_owned()).await;
    let check = EstimateCheck {
        inner,
        admin,
        claim: claim.clone(),
        pairs: Mutex::new(Vec::new()),
    };
    // The limit of `settle`: when the Run keeps opening new RunSteps, it does not hold the test
    // lock.
    let gateway = complete_agent_run(store, &check, &NoContractFaults, &RuntimeClock, &claim);
    tokio::time::timeout(std::time::Duration::from_secs(/*secs*/ 120), gateway)
        .await
        .expect("the Run settles")
        .unwrap();
    let pairs = check.pairs.into_inner().unwrap().into_iter();
    pairs
        .map(|(estimated, sent)| (estimated.as_ref() == Some(&sent), sent.0))
        .collect()
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_estimate_facts_give_the_items_of_each_sent_decision_request() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut actual = Vec::new();

    // A tool loop: two reads in two RunSteps.
    {
        let (scope, chapter_id) = assisted_chapter(&store, "9a1").await;
        let run_id = Admission {
            message: "SCRIPT:read_chapter 1;1",
            ..Default::default()
        }
        .admit(&store, &scope, &chapter_id, "9a1")
        .await;
        let pairs = checked(&store, &admin, &scope, &run_id, FakeDestination).await;
        actual.push(("tool loop", pairs));
    }
    // A read, and then a full input after each lost response reference.
    {
        let (scope, chapter_id) = assisted_chapter(&store, "9ad").await;
        let run_id = Admission {
            message: "SCRIPT:read_chapter 1\nSCRIPT:step-reference-expires",
            ..Default::default()
        }
        .admit(&store, &scope, &chapter_id, "9ad")
        .await;
        let pairs = checked(&store, &admin, &scope, &run_id, FakeDestination).await;
        actual.push(("lost reference", pairs));
    }
    // A compaction at RunStep 1 of a new Conversation: the later request sends the outputs of
    // RunStep 0 with their calls.
    {
        let (scope, chapter_id) = assisted_chapter(&store, "0ba").await;
        let message = format!(
            "{} SCRIPT:refuse look_up_notes {{}}",
            storyos_core::ACTIVE_COMPACTION_REQUEST_PREFIX
        );
        let run_id = Admission {
            message: &message,
            ..Default::default()
        }
        .admit(&store, &scope, &chapter_id, "0ba")
        .await;
        let pairs = checked(&store, &admin, &scope, &run_id, FakeDestination).await;
        actual.push(("later request", pairs));
    }
    // A later Run of a Conversation with Skills: its first request continues and does not send
    // the `SKILL.md` text of the Skills of the Conversation, which come before the catalog.
    {
        let (_, skills, _) = selected();
        let message = "Help with this passage. SCRIPT:refuse look_up_notes {}";
        let new = ConversationSelection::New;
        let (scope, chapter_id, run_id) =
            selected_run(&store, &admin, ["0bb", "0bc"], message, new).await;
        complete(&store, &admin, &scope, &run_id).await;
        let later = Admission {
            message: "Help again.",
            conversation: conversation_of("0bc"),
            skills: (skills, Vec::new()),
            ..Default::default()
        }
        .admit(&store, &scope, &chapter_id, "0bd")
        .await;
        let pairs = checked(&store, &admin, &scope, &later, FakeDestination).await;
        actual.push(("skills of the Conversation", pairs));
    }
    // A response with no function call, and then a steering input before the request with the
    // Host sentence.
    {
        let (scope, chapter_id) = assisted_chapter(&store, "9a2").await;
        let run_id = Admission {
            message: "Revise these passages in the narrator voice. \
                      SCRIPT:propose_blank_before_finish",
            ..Default::default()
        }
        .admit(&store, &scope, &chapter_id, "9a2")
        .await;
        let input = steering(&store, &scope, 0x9a2f, &run_id, "Keep the voice.", None).await;
        let author = AuthorAt::new(
            &store,
            Moment::BeforeRequest(3),
            AuthorAction::Steer(vec![input]),
        );
        let pairs = checked(&store, &admin, &scope, &run_id, author).await;
        actual.push(("host sentence", pairs));
    }
    // A response with no function call of a Run with no settled ToolCall, and then a steering
    // input before the request with the Host sentence (#2158).
    {
        let (scope, chapter_id) = assisted_chapter(&store, "d01").await;
        let run_id = Admission {
            message: "SCRIPT:blank_first",
            ..Default::default()
        }
        .admit(&store, &scope, &chapter_id, "d01")
        .await;
        let input = steering(&store, &scope, 0xd01f, &run_id, "Keep the voice.", None).await;
        let author = AuthorAt::new(
            &store,
            Moment::BeforeRequest(2),
            AuthorAction::Steer(vec![input]),
        );
        let pairs = checked(&store, &admin, &scope, &run_id, author).await;
        actual.push(("host sentence with no ToolCall", pairs));
    }
    // A steering input while the response with the `finish` call is out: the Run opens again.
    {
        let (scope, _, run_id) = queued(&store, "9a3").await;
        let input = steering(&store, &scope, 0x9a3f, &run_id, "Keep the voice.", None).await;
        let author = AuthorAt::new(
            &store,
            Moment::DuringRequest(1),
            AuthorAction::Steer(vec![input]),
        );
        let pairs = checked(&store, &admin, &scope, &run_id, author).await;
        actual.push(("steering during the finish response", pairs));
    }
    // The next Run of a Conversation after a Run that stopped at its limit with two calls, after
    // a Run that stopped at its limit with no function call, after a Run that ended at a text with
    // no function call (ADR 0111), after a Run that ended with its `finish` call, and after such a
    // Run whose responses have no response reference.
    for (name, [first, limited, next], script, reference) in [
        (
            "after the limit",
            ["9a4", "9a5", "9a6"],
            "SCRIPT:never_finish",
            true,
        ),
        (
            "after no function call",
            ["9aa", "9ab", "9ac"],
            "SCRIPT:always_blank",
            true,
        ),
        (
            "after a text answer",
            ["2b5", "2b6", "2b7"],
            "SCRIPT:text_answer",
            true,
        ),
        (
            "after the finish call",
            ["9a7", "9a8", "9a9"],
            "Help with this passage.",
            true,
        ),
        (
            "after a response with no reference",
            ["0b1", "0b2", "0b3"],
            "Help with this passage.",
            false,
        ),
    ] {
        let (scope, chapter_id, _, _) =
            tool_loop_run(&store, &admin, [first, limited], script, None, false).await;
        if !reference {
            admin
                .execute(
                    "UPDATE storyos.model_attempts SET payload = payload - 'response_reference'
                      WHERE project_id = $1::text::uuid",
                    &[&scope.project_id.as_ref()],
                )
                .await
                .unwrap();
        }
        let run_id = Admission {
            message: "Help again.",
            conversation: ConversationSelection::Existing {
                conversation_id: format!("018f0000-0000-7001-8000-00000006{limited}6"),
            },
            ..Default::default()
        }
        .admit(&store, &scope, &chapter_id, next)
        .await;
        let pairs = checked(&store, &admin, &scope, &run_id, FakeDestination).await;
        actual.push((name, pairs));
    }
    // After a stopped turn, the first request continues the response of the completed Run and holds
    // the stopped turn. The request after it holds no earlier turn.
    {
        let (scope, chapter_id, first) = queued(&store, "0a8").await;
        complete(&store, &admin, &scope, &first).await;
        let admit = |message, prefix| {
            Admission {
                message,
                conversation: conversation_of("0a8"),
                ..Default::default()
            }
            .admit(&store, &scope, &chapter_id, prefix)
        };
        let stopped = admit("Name the inn.", "0a9").await;
        let cancel = cancellation(&store, &scope, 0x0fa0, &stopped).await;
        store
            .cancel_agent_run(&cancel.envelope, &cancel.input)
            .await
            .unwrap();
        let run_id = admit("SCRIPT:read_chapter 1", "0aa").await;
        let pairs = checked(&store, &admin, &scope, &run_id, FakeDestination).await;
        actual.push(("after a stopped turn", pairs));
    }

    let sentence = Item::HostSentence(storyos_core::NO_FUNCTION_CALL_INPUT);
    assert_eq!(
        actual,
        vec![
            (
                "tool loop",
                vec![
                    first(),
                    agree(vec![Item::CallOutput(0)]),
                    agree(vec![Item::CallOutput(1)]),
                ]
            ),
            (
                "lost reference",
                vec![
                    first(),
                    agree(vec![Item::CallOutput(0)]),
                    agree(vec![CURRENT, Item::FunctionCall(0), Item::CallOutput(0)]),
                ]
            ),
            (
                "later request",
                vec![
                    first(),
                    agree(vec![
                        CURRENT,
                        Item::FunctionCall(0),
                        Item::FunctionCall(1),
                        Item::CallOutput(0),
                        Item::CallOutput(1),
                    ]),
                ]
            ),
            (
                "skills of the Conversation",
                vec![agree(vec![CURRENT, Item::CallOutput(0)])]
            ),
            (
                "host sentence",
                vec![
                    first(),
                    agree(vec![REPLACED, Item::CallOutput(0)]),
                    agree(vec![sentence]),
                    agree(vec![REPLACED, sentence]),
                ]
            ),
            (
                "host sentence with no ToolCall",
                vec![
                    first(),
                    agree(vec![sentence]),
                    agree(vec![REPLACED, sentence]),
                ]
            ),
            (
                "steering during the finish response",
                vec![first(), agree(vec![REPLACED, Item::CallOutput(0)])]
            ),
            (
                "after the limit",
                vec![agree(vec![
                    CURRENT,
                    Item::UnexecutedCallOutput(0),
                    Item::UnexecutedCallOutput(1),
                ])]
            ),
            ("after no function call", vec![agree(vec![CURRENT])]),
            ("after a text answer", vec![agree(vec![CURRENT])]),
            (
                "after the finish call",
                vec![agree(vec![CURRENT, Item::CallOutput(0)])]
            ),
            (
                "after a response with no reference",
                vec![agree(vec![CURRENT])]
            ),
            (
                "after a stopped turn",
                vec![
                    agree(vec![CURRENT, Item::CallOutput(0)]),
                    agree(vec![Item::CallOutput(0)]),
                ]
            ),
        ]
    );
}

/// Each RunStep of a background Run whose request has a function output reads the calls of those
/// outputs one time: the full-request check and the request use the same read.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_run_step_of_a_background_run_reads_the_calls_of_its_outputs_one_time() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (_store, admin) = stores().await;
    let (proxy_url, executed) = executing_proxy(
        &std::env::var("STORYOS_TEST_DATABASE_URL")
            .expect("run through scripts/verify-project-scope.sh"),
    );
    let store = PostgresProjectReader::new(proxy_url);
    let (scope, _, source) = project(&store, &admin, "9ae").await;
    // Two refused calls, then the settled list: the second and the third request have outputs.
    let edit = ("propose_edit", serde_json::json!({"reason": "Revise."}));
    let observation = serde_json::json!({"type": "other", "title": "Mara", "text": "Rain."});
    let input = script(&[edit.clone(), edit, record(serde_json::json!([observation]))]);
    let started = start(&store, &scope, &source, &input).await.unwrap();
    executed.lock().unwrap().clear();
    run_capture(&store, &admin, &scope, &started.run_id).await;

    let reads = (executed.lock().unwrap().iter())
        .filter(|text| *text == crate::agent_run_output_calls::OUTPUT_CALLS_QUERY)
        .count();
    let sent = requests(&admin, &started.run_id).await;
    assert_eq!((sent.as_array().map(Vec::len), reads), (Some(3), 2));
}

/// A prior binding with no response reference continues nothing, so the Host fake request to
/// compact starts no compaction there, and the request sends the full input that the full check
/// decides (ADR 0102). The same request after a binding with a reference compacts.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_prior_binding_with_no_reference_starts_no_compaction() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let message = format!(
        "{} Help again.",
        storyos_core::ACTIVE_COMPACTION_REQUEST_PREFIX
    );
    let mut compactions = Vec::new();
    for ([first, prior, next], reference) in [
        (["0b4", "0b5", "0b6"], true),
        (["0b7", "0b8", "0b9"], false),
    ] {
        let (scope, chapter_id, _, _) = tool_loop_run(
            &store,
            &admin,
            [first, prior],
            "Help with this passage.",
            None,
            false,
        )
        .await;
        if !reference {
            admin
                .execute(
                    "UPDATE storyos.model_attempts SET payload = payload - 'response_reference'
                      WHERE project_id = $1::text::uuid",
                    &[&scope.project_id.as_ref()],
                )
                .await
                .unwrap();
        }
        let run_id = Admission {
            message: &message,
            conversation: ConversationSelection::Existing {
                conversation_id: format!("018f0000-0000-7001-8000-00000006{prior}6"),
            },
            ..Default::default()
        }
        .admit(&store, &scope, &chapter_id, next)
        .await;
        complete(&store, &admin, &scope, &run_id).await;
        let count: i64 = admin
            .query_one(
                "SELECT count(*) FROM storyos.active_context_compactions
                  WHERE run_id = $1::text::uuid",
                &[&run_id],
            )
            .await
            .unwrap()
            .get(/*idx*/ 0);
        compactions.push((reference, count));
    }

    assert_eq!(compactions, [(true, 1), (false, 0)]);
}
