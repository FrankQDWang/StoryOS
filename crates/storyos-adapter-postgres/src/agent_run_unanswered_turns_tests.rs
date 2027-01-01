//! The next message after a turn with no answer (#2656): each such turn admits it. Its request
//! continues the response of the latest completed Run, and sends each turn after that Run from the
//! Host records.

use serde_json::{Value, json};
use storyos_adapter_fake_destination::FakeDestination;
use storyos_application::{
    AgentRunDecisionInspect, AgentRunReadSelection, DestinationRequest, ModelProviderAdapter,
    ModelStreamSink, NoContractFaults, Observation, PauseAgentRunInput, PreDispatchRefusal,
    PreparedRequest, ProjectScope, RefusableCommandError, ResponseReference, RunPlace,
    SteerAgentRunInput, StreamControl, complete_agent_run,
};
use storyos_core::{
    ACTIVE_COMPACTION_REQUEST_PREFIX, ADVISORY_TEXT, AgentRunStatus, CreateAgentRunRefusal,
    ModelAdapter, NativeStreamItem, ReceiptResult, SteerAgentRunConflict, TransitionOutcome,
};

use super::tests::{Refusing, next_run, sent, status, turns};
use crate::PostgresProjectReader;
use crate::create_agent_run_tests::{named_store, wait_for_row_lock_of};
use crate::shared_tests::agent_run_finish_rule::{complete, conversation_of};
use crate::shared_tests::agent_run_read_chapter::read_head;
use crate::shared_tests::agent_run_retrieval::{complete_plan, input_text, plan, plan_run};
use crate::shared_tests::agent_run_steering::{
    AuthorAction, AuthorAt, Moment, cancellation, claim_duties, queued, settle, steering,
};
use crate::shared_tests::agent_run_tool_exposure::finish_stream;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_agent_run::PAUSE_AGENT_RUN;
use crate::shared_tests::command_sequence_support::{CommandCall, issued, stores};
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::model_gateway::{Admission, RuntimeClock};
use crate::statement_cache::Client;

const FIRST: &str = "Help with this passage.";
const NEXT: &str = "Make Mara older.";

/// Admits a Run with `message` in the Conversation of the Project of `first`.
async fn admit(
    store: &PostgresProjectReader,
    (scope, chapter_id): (&ProjectScope, &str),
    (first, prefix): (&str, &str),
    message: &str,
) -> String {
    Admission {
        message,
        conversation: conversation_of(first),
        ..Default::default()
    }
    .admit(store, scope, chapter_id, prefix)
    .await
}

/// Cancels the Run, which no Worker claimed.
async fn cancel(store: &PostgresProjectReader, scope: &ProjectScope, suffix: u16, run_id: &str) {
    let call = cancellation(store, scope, suffix, run_id).await;
    store
        .cancel_agent_run(&call.envelope, &call.input)
        .await
        .unwrap();
}

/// Completes the Run with `author`, who stops it, so its Worker loses the fence.
async fn settle_stopped(author: &AuthorAt<'_>, admin: &Client, scope: &ProjectScope, run_id: &str) {
    let _fenced = settle(author.store, admin, scope, run_id, author).await;
}

/// The fake model whose response arrives complete, also after the stop of its Run.
struct Late;

struct NoCommit;

impl ModelStreamSink for NoCommit {
    async fn append(&mut self, _events: &[NativeStreamItem]) -> StreamControl {
        StreamControl::Continue
    }

    async fn retain_reference(&mut self, _reference: &ResponseReference) -> StreamControl {
        StreamControl::Continue
    }
}

impl ModelProviderAdapter for Late {
    const ADAPTERS: &'static [ModelAdapter] = FakeDestination::ADAPTERS;
    type Prepared = <FakeDestination as ModelProviderAdapter>::Prepared;

    async fn prepare(
        &self,
        request: &DestinationRequest,
    ) -> Result<PreparedRequest<Self::Prepared>, PreDispatchRefusal> {
        FakeDestination.prepare(request).await
    }

    async fn exchange(
        &self,
        prepared: Self::Prepared,
        _sink: &mut impl ModelStreamSink,
    ) -> Observation {
        FakeDestination.exchange(prepared, &mut NoCommit).await
    }
}

/// Does the cancellation duties of a stopped Run whose request was out: its late response arrives.
async fn late_response(
    store: &PostgresProjectReader,
    admin: &Client,
    scope: &ProjectScope,
    run_id: &str,
) {
    if let Some(claim) = claim_duties(admin, scope, run_id).await {
        complete_agent_run(store, &Late, &NoContractFaults, &RuntimeClock, &claim)
            .await
            .unwrap();
    }
}

/// The closure of each Proposal of the Run, and the calls of its late response, which is evidence.
async fn left(admin: &Client, run_id: &str) -> Value {
    json_of(
        admin,
        "SELECT jsonb_build_array(
                  (SELECT COALESCE(jsonb_agg(revision.closure), '[]')
                     FROM storyos.proposals AS proposal
                     JOIN storyos.proposal_revisions AS revision
                       USING (owner_user_id, project_id, proposal_id)
                    WHERE proposal.source_run_id = $1::text::uuid),
                  (SELECT jsonb_path_query_array(payload, '$.observed_items[*].name ? (@ != null)')
                     FROM storyos.model_attempts
                    WHERE run_id = $1::text::uuid
                      AND payload ? 'observed_after_cancellation'))::text",
        &[&run_id],
    )
    .await
}

/// After a stop at each moment of a Run, the next Run works. Its request continues the response of
/// the completed Run and sends only the stopped turn. An open Proposal stays open, and the `propose_edit`
/// call of a response that arrives after the stop is only evidence (ADR 0033). The Chapter does not change.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn after_a_stop_at_each_moment_the_next_run_sends_the_stopped_turn() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let revise = "Revise this passage: keep the voice.";
    let two_steps = format!("{revise} SCRIPT:propose_alone");
    let cases = [
        (
            "before the first request",
            ["030", "031", "032"],
            0x0f40,
            NEXT,
            None,
            [json!([]), json!(null)],
        ),
        (
            "during a request",
            ["033", "034", "035"],
            0x0f50,
            revise,
            Some(Moment::DuringRequest(1)),
            [json!([]), json!(["propose_edit", "finish"])],
        ),
        (
            "between two steps, after a Proposal opened",
            ["036", "037", "038"],
            0x0f60,
            &two_steps,
            Some(Moment::BeforeRequest(2)),
            [json!(["open"]), json!(null)],
        ),
    ];
    for (case, [first, stopped, next], suffix, message, moment, expected) in cases {
        let (scope, chapter_id, first_run) = queued(&store, first).await;
        complete(&store, &admin, &scope, &first_run).await;
        let project = (&scope, chapter_id.as_str());
        let chapter = read_head(&admin, &chapter_id).await.revision_id;
        let stopped_run = admit(&store, project, (first, stopped), message).await;
        match moment {
            None => cancel(&store, &scope, suffix, &stopped_run).await,
            Some(moment) => {
                let call = cancellation(&store, &scope, suffix, &stopped_run).await;
                let author = AuthorAt::new(&store, moment, AuthorAction::Cancel(Box::new(call)));
                settle_stopped(&author, &admin, &scope, &stopped_run).await;
            }
        }
        let next_run = next_run(&store, &admin, project, first, "Name the dog.", next).await;
        late_response(&store, &admin, &scope, &stopped_run).await;
        let after = read_head(&admin, &chapter_id).await.revision_id;
        assert_eq!(after, chapter, "{case}");
        let earlier = turns(&[&[("author", message), ("no_answer", "stopped")]]);

        assert_eq!(
            (
                [
                    status(&store, &scope, &stopped_run).await,
                    status(&store, &scope, &next_run).await,
                ],
                left(&admin, &stopped_run).await,
                sent(&admin, &next_run).await,
            ),
            (
                [AgentRunStatus::Cancelled, AgentRunStatus::Completed],
                json!(expected),
                json!([["decision", 0, true, earlier]]),
            ),
            "{case}"
        );
    }
}

/// The first turn is stopped, then a second one. The next Run sends the two turns, with each
/// steering input of the first one: the input that a RunStep read and the input that none read.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn two_stopped_turns_in_a_row_from_the_first_turn_are_sent_with_their_steering_inputs() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id, first) = queued(&store, "03a").await;
    let read = steering(&store, &scope, 0x0f70, &first, "Keep the voice.", None).await;
    store
        .steer_agent_run(&read.envelope, &read.input)
        .await
        .unwrap();
    let unread = steering(&store, &scope, 0x0f71, &first, "Only two lines.", None).await;
    let stop = cancellation(&store, &scope, 0x0f72, &first).await;
    let actions = vec![
        AuthorAction::Steer(vec![unread]),
        AuthorAction::Cancel(Box::new(stop)),
    ];
    let author = AuthorAt::new(
        &store,
        Moment::DuringRequest(1),
        AuthorAction::Sequence(actions),
    );
    settle_stopped(&author, &admin, &scope, &first).await;
    let project = (&scope, chapter_id.as_str());
    let second = admit(&store, project, ("03a", "03b"), "Name the inn.").await;
    cancel(&store, &scope, 0x0f73, &second).await;
    let next = next_run(&store, &admin, project, "03a", NEXT, "03c").await;
    late_response(&store, &admin, &scope, &first).await;

    assert_eq!(
        sent(&admin, &next).await,
        json!([[
            "decision",
            0,
            false,
            turns(&[
                &[
                    ("author", FIRST),
                    ("author", "Keep the voice."),
                    ("author", "Only two lines."),
                    ("no_answer", "stopped"),
                ],
                &[("author", "Name the inn."), ("no_answer", "stopped")],
            ])
        ]])
    );
}

/// A Run that stopped with no result, waiting or paused, holds its Conversation no more: a new
/// message and a new version of its turn get a Run. The record of the Run does not change. A
/// Run that a pause command paused still holds it.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_run_with_no_result_admits_the_next_message_and_a_new_version() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let row = async |run_id: &str| {
        json_of(
            &admin,
            "SELECT jsonb_build_array(status, settlement, fence_token)::text
               FROM storyos.agent_runs WHERE run_id = $1::text::uuid",
            &[&run_id],
        )
        .await
    };
    for (script, status_name, [first, next, version, last]) in [
        (
            "SCRIPT:retrieve-missing",
            "waiting",
            ["03d", "03e", "03f", "053"],
        ),
        (
            "SCRIPT:successor-budget",
            "paused",
            ["050", "051", "052", "054"],
        ),
    ] {
        let (scope, chapter_id, done) = queued(&store, first).await;
        complete(&store, &admin, &scope, &done).await;
        let project = (&scope, chapter_id.as_str());
        let stuck = admit(&store, project, (first, next), script).await;
        complete(&store, &admin, &scope, &stuck).await;
        let before = row(&stuck).await;
        let version_run = Admission {
            message: script,
            conversation: conversation_of(first),
            place: RunPlace::VersionOf {
                run_id: stuck.clone(),
            },
            ..Default::default()
        }
        .admit(&store, &scope, &chapter_id, version)
        .await;
        complete(&store, &admin, &scope, &version_run).await;
        let last = next_run(&store, &admin, project, first, NEXT, last).await;

        assert_eq!(
            (
                before[0].clone(),
                row(&stuck).await,
                row(&version_run).await[0].clone(),
                sent(&admin, &last).await,
            ),
            (
                json!(status_name),
                before,
                json!(status_name),
                // Only the new version of the turn is on the path.
                json!([[
                    "decision",
                    0,
                    true,
                    turns(&[&[("author", script), ("no_answer", "not_received")]])
                ]]),
            ),
            "{script}"
        );
    }
}

/// A new version of a completed turn and a branch at it send the stopped turn before it, and not
/// the version that the new one replaces. A new version of the stopped turn does not send the
/// stopped one, and it continues the response of the completed Run before it.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_version_and_a_branch_send_the_stopped_turn_of_their_path() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id, first) = queued(&store, "055").await;
    complete(&store, &admin, &scope, &first).await;
    let project = (&scope, chapter_id.as_str());
    let stopped = admit(&store, project, ("055", "056"), "Name the inn.").await;
    cancel(&store, &scope, 0x0f80, &stopped).await;
    let run = async |message, conversation, place, prefix: &str| {
        let run_id = Admission {
            message,
            conversation,
            place,
            ..Default::default()
        }
        .admit(&store, &scope, &chapter_id, prefix)
        .await;
        complete(&store, &admin, &scope, &run_id).await;
        run_id
    };
    let version_of = |run_id: &String| RunPlace::VersionOf {
        run_id: run_id.clone(),
    };
    let in_place = || conversation_of("055");
    let again = run("Name the inn.", in_place(), version_of(&stopped), "057").await;
    // The page shows the path of the stopped version, and the author writes after it.
    let after = RunPlace::After {
        run_id: stopped.clone(),
    };
    let next = run(NEXT, in_place(), after, "058").await;
    let next_again = run(NEXT, in_place(), version_of(&next), "059").await;
    let at_next = RunPlace::After {
        run_id: next_again.clone(),
    };
    let new = storyos_application::ConversationSelection::New;
    let branch = run("Name the dog.", new, at_next, "05a").await;
    let stopped_turns: [&[(&str, &str)]; 3] = [
        &[("author", FIRST), ("answer", ADVISORY_TEXT)],
        &[("author", "Name the inn."), ("no_answer", "stopped")],
        &[("author", NEXT), ("answer", ADVISORY_TEXT)],
    ];

    assert_eq!(
        [
            sent(&admin, &again).await,
            sent(&admin, &next).await,
            sent(&admin, &next_again).await,
            sent(&admin, &branch).await,
        ],
        [
            json!([["decision", 0, true, null]]),
            json!([["decision", 0, true, turns(&stopped_turns[1..2])]]),
            json!([["decision", 0, true, turns(&stopped_turns[1..2])]]),
            json!([["decision", 0, false, turns(&stopped_turns)]]),
        ]
    );
}

/// A stop before a compaction: the summary does not have the stopped turn, so the later request
/// sends it, and its earlier messages do not repeat it. A stop after a compaction: the next Run
/// continues the response that has the summary.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_stopped_turn_before_and_after_a_compaction_is_sent_one_time() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id, first) = queued(&store, "068").await;
    complete(&store, &admin, &scope, &first).await;
    let project = (&scope, chapter_id.as_str());
    let stopped = admit(&store, project, ("068", "069"), "Name the inn.").await;
    cancel(&store, &scope, 0x0f90, &stopped).await;
    let compacts = format!("{ACTIVE_COMPACTION_REQUEST_PREFIX} Keep the voice.");
    let compacted = next_run(&store, &admin, project, "068", &compacts, "06b").await;
    let stopped_after = admit(&store, project, ("068", "06c"), "Name the gull.").await;
    cancel(&store, &scope, 0x0f91, &stopped_after).await;
    let next = next_run(&store, &admin, project, "068", "Name the dog.", "06d").await;
    let later_request = json_of(
        &admin,
        "SELECT jsonb_build_array(wire -> 'earlier_author_messages',
                                  wire #> '{earlier_turns,turns}')::text
           FROM (SELECT (payload #>> '{wire,serialized_payload}')::jsonb AS wire
                   FROM storyos.model_attempts
                  WHERE run_id = $1::text::uuid AND attempt_role = 'decision'
                    AND decision_position = 0) AS request",
        &[&compacted],
    )
    .await;

    assert_eq!(
        (later_request, sent(&admin, &next).await),
        (
            json!([
                [FIRST],
                [[["author", "Name the inn."], ["no_answer", "stopped"]]]
            ]),
            json!([[
                "decision",
                0,
                true,
                turns(&[&[("author", "Name the gull."), ("no_answer", "stopped")]])
            ]]),
        )
    );
}

/// A steering input resumes a Run that a recovery paused only while it is the newest Run of its
/// Conversation. Beside a newer Run, it gets the answer of an ended Run, and no Run changes.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_steering_input_does_not_resume_a_paused_run_beside_a_newer_run() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id, paused) = queued(&store, "0a6").await;
    admin
        .execute(
            "UPDATE storyos.agent_runs SET status = 'paused',
                    settlement = '{\"kind\": \"unknown_create_successor\"}'
              WHERE run_id = $1::text::uuid",
            &[&paused],
        )
        .await
        .unwrap();
    let statuses = async || {
        json_of(
            &admin,
            "SELECT jsonb_agg(status ORDER BY run_id)::text FROM storyos.agent_runs
              WHERE project_id = $1::text::uuid",
            &[&scope.project_id.as_ref()],
        )
        .await
    };
    let project = (&scope, chapter_id.as_str());
    let newer = admit(&store, project, ("0a6", "0a7"), NEXT).await;
    let steer = async |call: CommandCall<SteerAgentRunInput>| {
        let answer = store.steer_agent_run(&call.envelope, &call.input).await;
        answer.unwrap().outcome
    };
    let input = steering(&store, &scope, 0x0f98, &paused, "Keep the voice.", None).await;
    let beside_live = (steer(input).await, statuses().await);
    complete(&store, &admin, &scope, &newer).await;
    let input = steering(&store, &scope, 0x0f99, &paused, "Keep the voice.", None).await;
    let after_newer = (steer(input).await, statuses().await);

    let ended = TransitionOutcome::Conflicted(SteerAgentRunConflict::TerminalRun);
    assert_eq!(
        (beside_live, after_newer),
        (
            (ended.clone(), json!(["paused", "queued"])),
            (ended, json!(["paused", "completed"]))
        )
    );
}

/// A stopped Run holds its Conversation only as the Run read tells it: a Run that waits with an
/// unknown outcome does not, also after it opened a Proposal, and a recovery that paused does not.
/// A Run that a command paused does, after a steering input started it again or after it waited. No
/// command pauses a waiting Run beside a newer Run.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn only_a_run_that_a_command_paused_holds_its_conversation() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    // The status, the kind of the Decision, and the reason of the paused recovery.
    let read = async |scope: &ProjectScope, run_id: &str| {
        let run = store
            .read_agent_run(scope, run_id, &AgentRunReadSelection::Current)
            .await
            .unwrap()
            .unwrap();
        let proposes = matches!(run.decision, AgentRunDecisionInspect::ProseChange { .. });
        let paused = (run.unknown_create_successor).and_then(|successor| successor.pause_reason);
        (run.status, proposes, paused)
    };
    let next = async |(scope, chapter_id): (&ProjectScope, &str), first, prefix| {
        let admission = Admission {
            message: NEXT,
            conversation: conversation_of(first),
            ..Default::default()
        };
        let call = admission.issued(&store, scope, chapter_id, prefix).await;
        match store.create_agent_run(&call.envelope, &call.input).await {
            Ok(_) => Ok(call.input.run_id),
            Err(RefusableCommandError::RefusedBeforeAdmission(refusal)) => Err(refusal),
            Err(error) => panic!("{error:?}"),
        }
    };
    let pause = async |scope: &ProjectScope, suffix, run_id: &str| {
        let run_id = run_id.to_owned();
        let input = PauseAgentRunInput { run_id };
        let call = issued(&store, scope, suffix, &PAUSE_AGENT_RUN, input).await;
        let answer = store.pause_agent_run(&call.envelope, &call.input).await;
        answer.unwrap().outcome.receipt_result()
    };
    let busy = Err(CreateAgentRunRefusal::ConversationBusy);

    // A Run opened a Proposal, and the outcome of its second request is not known.
    let (scope, chapter_id, first) = queued(&store, "001").await;
    complete(&store, &admin, &scope, &first).await;
    let project = (&scope, chapter_id.as_str());
    let two_steps = "Revise this passage: keep the voice. SCRIPT:propose_alone";
    let proposed = admit(&store, project, ("001", "002"), two_steps).await;
    let stop = cancellation(&store, &scope, 0x0fa8, &proposed).await;
    let author = AuthorAt::new(
        &store,
        Moment::BeforeRequest(2),
        AuthorAction::Cancel(Box::new(stop)),
    );
    settle_stopped(&author, &admin, &scope, &proposed).await;
    admin
        .execute(
            "UPDATE storyos.agent_runs
                SET status = 'waiting', settlement = '{\"kind\": \"outcome_unknown\"}'
              WHERE run_id = $1::text::uuid",
            &[&proposed],
        )
        .await
        .unwrap();
    let after_proposal = read(&scope, &proposed).await;
    let newer = next(project, "001", "003").await;
    let beside_newer = pause(&scope, 0x0fa9, &proposed).await;
    assert_eq!(
        (after_proposal, newer.is_ok(), beside_newer),
        (
            (AgentRunStatus::Waiting, true, None),
            true,
            ReceiptResult::Conflicted
        )
    );

    // A recovery paused the Run. A steering input starts it again, and a command pauses it.
    let (scope, chapter_id, first) = queued(&store, "004").await;
    complete(&store, &admin, &scope, &first).await;
    let project = (&scope, chapter_id.as_str());
    let recovery = admit(&store, project, ("004", "005"), "SCRIPT:successor-budget").await;
    complete(&store, &admin, &scope, &recovery).await;
    let paused_recovery = read(&scope, &recovery).await;
    // The Conversation has the identity of its first Run.
    let mut input = steering(&store, &scope, 0x0faa, &first, "Keep the voice.", None).await;
    input.input.run_id.clone_from(&recovery);
    store
        .steer_agent_run(&input.envelope, &input.input)
        .await
        .unwrap();
    let paused = pause(&scope, 0x0fab, &recovery).await;
    assert_eq!(
        (
            paused_recovery,
            paused,
            read(&scope, &recovery).await,
            next(project, "004", "006").await
        ),
        (
            (
                AgentRunStatus::Paused,
                false,
                Some("budget_insufficient".to_owned())
            ),
            ReceiptResult::AuthoritativeApplied,
            (AgentRunStatus::Paused, false, None),
            busy.clone()
        )
    );

    // A command pauses the newest Run, which waits with an unknown outcome.
    let (scope, chapter_id, first) = queued(&store, "007").await;
    complete(&store, &admin, &scope, &first).await;
    let project = (&scope, chapter_id.as_str());
    let waiting = admit(&store, project, ("007", "008"), "SCRIPT:retrieve-missing").await;
    complete(&store, &admin, &scope, &waiting).await;
    let paused = pause(&scope, 0x0fac, &waiting).await;
    assert_eq!(
        (
            paused,
            read(&scope, &waiting).await,
            next(project, "007", "009").await
        ),
        (
            ReceiptResult::AuthoritativeApplied,
            (AgentRunStatus::Paused, false, None),
            busy
        )
    );
}

/// The author sends right after a stop, and the Worker settles the late response of the stopped Run
/// while the command waits for its Project. The command loses that race. It then runs again and
/// gives the Run: the next message, and a new version of the stopped turn.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_message_that_loses_a_race_with_the_settlement_of_a_stopped_run_gets_its_run() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (_, gate) = stores().await;
    let gate_pid = gate.query_one("SELECT pg_backend_pid()", &[]).await;
    let gate_pid = gate_pid.unwrap().get(/*idx*/ 0);
    const STOPPED: &str = "Name the inn.";
    let name = "storyos_message_after_a_stop";
    let sending = named_store(&std::env::var("STORYOS_TEST_DATABASE_URL").unwrap(), name);
    for (case, message, [first, stopped, next], suffix) in [
        ("the next message", NEXT, ["044", "045", "046"], 0x0410),
        ("a new version", STOPPED, ["047", "048", "04a"], 0x0411),
    ] {
        let (scope, chapter_id, first_run) = queued(&store, first).await;
        complete(&store, &admin, &scope, &first_run).await;
        let project = (&scope, chapter_id.as_str());
        let stopped_run = admit(&store, project, (first, stopped), STOPPED).await;
        let stop = cancellation(&store, &scope, suffix, &stopped_run).await;
        let stop = AuthorAction::Cancel(Box::new(stop));
        let author = AuthorAt::new(&store, Moment::DuringRequest(1), stop);
        settle_stopped(&author, &admin, &scope, &stopped_run).await;
        let run_id = stopped_run.clone();
        let place = match message {
            NEXT => RunPlace::After { run_id },
            _ => RunPlace::VersionOf { run_id },
        };
        let admission = Admission {
            message,
            conversation: conversation_of(first),
            place,
            ..Default::default()
        };
        let call = admission.issued(&store, &scope, &chapter_id, next).await;
        // The lock stops the command, and not the writes of the Worker.
        let lock = format!(
            "BEGIN; SELECT 1 FROM storyos.projects WHERE project_id = '{}' FOR NO KEY UPDATE",
            scope.project_id.as_ref()
        );
        gate.batch_execute(&lock).await.unwrap();
        let (sent, ()) = tokio::join!(
            sending.create_agent_run(&call.envelope, &call.input),
            async {
                wait_for_row_lock_of(&admin, name, gate_pid, "storyos.projects").await;
                late_response(&store, &admin, &scope, &stopped_run).await;
                gate.batch_execute("ROLLBACK").await.unwrap();
            },
        );

        let late = left(&admin, &stopped_run).await[1].clone();
        assert_eq!(
            (sent.map(|_| ()).map_err(|error| format!("{error:?}")), late),
            (Ok(()), json!(["finish"])),
            "{case}"
        );
        assert_eq!(
            status(&store, &scope, &call.input.run_id).await,
            AgentRunStatus::Queued,
            "{case}"
        );
    }
}

/// The answer of the route that refuses a request with `status` and the error `code`.
fn refusal(status: &str, code: &str, message: &str) -> String {
    let body = format!(r#"{{"error":{{"code":"{code}","message":"{message}"}}}}"#);
    format!(
        "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\n\
         connection: close\r\n\r\n{body}",
        body.len()
    )
}

/// A text that the route refuses with HTTP 400 does not go again, because the route would refuse
/// each next request. The message of a turn with another refusal goes with its Host sentence, also
/// when the input was too long.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn only_a_turn_that_the_destination_refused_with_http_400_is_not_sent() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let replies = vec![
        finish_stream("resp_05b"),
        refusal(
            "400 Bad Request",
            "InputTextSensitiveContentDetected",
            "Refused.",
        ),
        refusal("429 Too Many Requests", "RateLimitExceeded", "Refused."),
        refusal(
            "400 Bad Request",
            "InvalidParameter",
            "Total tokens of image and text exceed max message tokens.",
        ),
        finish_stream("resp_05f"),
    ];
    let (scope, chapter_id, first, served) = plan_run(&store, &admin, "05b", replies).await;
    complete_plan(&store, &admin, &scope, &first).await;
    let mut runs = Vec::new();
    for (prefix, message) in [
        ("05c", "A text that it refuses."),
        ("05d", "Name the inn."),
        ("05e", "Name the dog."),
        ("05f", NEXT),
    ] {
        let run_id = Admission {
            destination: plan(),
            message,
            conversation: conversation_of("05b"),
            ..Default::default()
        }
        .admit(&store, &scope, &chapter_id, prefix)
        .await;
        complete_plan(&store, &admin, &scope, &run_id).await;
        runs.push((status(&store, &scope, &run_id).await, run_id));
    }
    let text = input_text(&admin, &runs[3].1).await;

    assert_eq!(
        runs.iter().map(|run| run.0).collect::<Vec<_>>(),
        [
            AgentRunStatus::Refused,
            AgentRunStatus::Refused,
            AgentRunStatus::Refused,
            AgentRunStatus::Completed
        ]
    );
    let unanswered = |turn, message| {
        format!(
            "[turn {turn}]\nAuthor:\n{message}\n\nStoryOS:\nStoryOS received no answer from you for \
             this turn.\n\n"
        )
    };
    let sent = format!(
        "are not here:\n{}{}Author request:\n{NEXT}",
        unanswered(1, "Name the inn."),
        unanswered(2, "Name the dog.")
    );
    assert!(text.contains(&sent), "{text}");
    assert_eq!(served.await.unwrap().len(), 5);
}

/// A refusal of before #2656 still gives its capability and its recovery, and the next Run works.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_old_refusal_of_an_unknown_create_still_shows_and_the_next_run_works() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id, first) = queued(&store, "062").await;
    complete(&store, &admin, &scope, &first).await;
    let project = (&scope, chapter_id.as_str());
    let refused = admit(&store, project, ("062", "063"), "Name the inn.").await;
    settle(&store, &admin, &scope, &refused, &Refusing)
        .await
        .unwrap();
    admin
        .execute(
            "WITH run AS (
               UPDATE storyos.agent_runs
                  SET settlement = jsonb_set(settlement, '{capability}',
                                             '\"expiry_rebuild_unknown_create\"')
                WHERE run_id = $1::text::uuid RETURNING *)
             INSERT INTO storyos.context_reference_recoveries
               (owner_user_id, project_id, recovery_id, conversation_id, predecessor_run_id,
                successor_run_id, predecessor_model_attempt_id, disposition,
                lossless_provider_reconstruction, semantic_erasure, opaque_reused,
                covered_content_included, predecessor_terminal)
             SELECT run.owner_user_id, run.project_id, $3::text::uuid, run.conversation_id,
                    $2::text::uuid, run.run_id, attempt.model_attempt_id, 'unknown_create',
                    false, false, false, false, false
               FROM run JOIN storyos.model_attempts AS attempt ON attempt.run_id = $2::text::uuid
              ORDER BY attempt.model_attempt_id LIMIT 1",
            &[&refused, &first, &uuid::Uuid::now_v7().to_string()],
        )
        .await
        .unwrap();
    let next = next_run(&store, &admin, project, "062", NEXT, "064").await;
    let read = (store.read_agent_run(&scope, &refused, &AgentRunReadSelection::Current))
        .await
        .unwrap()
        .unwrap();

    assert_eq!(
        (
            read.decision,
            read.reference_recovery.map(|recovery| recovery.disposition),
            status(&store, &scope, &next).await,
        ),
        (
            storyos_application::AgentRunDecisionInspect::ExecutionRefused {
                capability: "expiry_rebuild_unknown_create".to_owned(),
            },
            Some(storyos_application::ReferenceRecoveryDisposition::UnknownCreate),
            AgentRunStatus::Completed,
        )
    );
}
