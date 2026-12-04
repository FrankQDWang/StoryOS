use std::collections::VecDeque;
use std::sync::Mutex as StdMutex;

use tokio::time::Instant;

use super::*;

const WORKS: &str =
    include_str!("../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json");
const USER_ID: &str = "018f0000-0000-7001-8000-000000000001";
const PROJECT_ID: &str = "018f0000-0000-7001-8000-000000000002";
const RUN_ID: &str = "018f0000-0000-7001-8000-000000000a34";
const HOST: &str = "127.0.0.1:3000";
const ORIGIN: &str = "http://127.0.0.1:3000";
const CLIENT_CONTRACT: &str = "storyos.web-client.release-1.v1";

fn answer(status: contracts::AgentRunStatus) -> contracts::GetAgentRunResponse {
    let mut answer: contracts::GetAgentRunResponse =
        serde_json::from_str(WORKS).expect("the Run read fixture decodes");
    answer.status = status;
    answer
}

/// A Run read that gives its scripted answers, each after `delay`, and records when each read starts.
struct ScriptedRead {
    answers: VecDeque<Result<contracts::GetAgentRunResponse, ApiError>>,
    delay: Duration,
    started: Arc<StdMutex<Vec<Duration>>>,
    origin: Instant,
}

impl RunRead for ScriptedRead {
    async fn read(&mut self) -> Result<contracts::GetAgentRunResponse, ApiError> {
        self.started
            .lock()
            .expect("read record")
            .push(self.origin.elapsed());
        tokio::time::sleep(self.delay).await;
        self.answers.pop_front().expect("a scripted answer")
    }
}

struct Started {
    receiver: mpsc::Receiver<Bytes>,
    end: tokio::task::JoinHandle<WatchEnd>,
    reads: Arc<StdMutex<Vec<Duration>>>,
}

fn start(
    first: contracts::GetAgentRunResponse,
    answers: Vec<Result<contracts::GetAgentRunResponse, ApiError>>,
    delay: Duration,
) -> Started {
    let reads = Arc::new(StdMutex::new(Vec::new()));
    let source = ScriptedRead {
        answers: answers.into(),
        delay,
        started: Arc::clone(&reads),
        origin: Instant::now(),
    };
    let (sender, receiver) = mpsc::channel(1);
    let end = tokio::spawn(watch(source, first, sender));
    Started {
        receiver,
        end,
        reads,
    }
}

/// The send time of the comment line and the answer of the data line of one event.
fn decode(event: &Bytes) -> (SendTime, contracts::GetAgentRunResponse) {
    let text = std::str::from_utf8(event).expect("an event is UTF-8");
    let (comment, rest) = text.split_once('\n').expect("a comment line first");
    let sent_at = comment.strip_prefix(": ").expect("a comment line");
    let data = rest
        .strip_prefix("data: ")
        .and_then(|data| data.strip_suffix("\n\n"))
        .expect("one data line ends the event");
    (
        SendTime(sent_at.to_owned()),
        serde_json::from_str(data).expect("the data is a Run read answer"),
    )
}

async fn events(
    receiver: &mut mpsc::Receiver<Bytes>,
) -> Vec<(SendTime, contracts::GetAgentRunResponse)> {
    let mut events = Vec::new();
    while let Some(event) = receiver.recv().await {
        events.push(decode(&event));
    }
    events
}

fn reads(record: &StdMutex<Vec<Duration>>) -> Vec<Duration> {
    record.lock().expect("read record").clone()
}

#[tokio::test(start_paused = true)]
async fn a_run_that_works_no_more_at_the_open_gives_one_event_and_the_end() {
    let settled = answer(contracts::AgentRunStatus::Completed);
    let mut started = start(settled.clone(), Vec::new(), Duration::ZERO);
    let events = events(&mut started.receiver).await;
    let end = started.end.await.expect("the watch ends");
    assert_eq!(
        events.iter().map(|(_, answer)| answer).collect::<Vec<_>>(),
        [&settled]
    );
    assert_eq!(
        end,
        WatchEnd {
            outcome: WatchOutcome::Settled,
            events: 1,
            last_sent_at: Some(events[0].0.clone()),
        }
    );
    assert_eq!(reads(&started.reads), Vec::<Duration>::new());
}

#[tokio::test(start_paused = true)]
async fn a_quiet_watch_reads_again_fifteen_seconds_after_its_last_event() {
    let works = answer(contracts::AgentRunStatus::Claimed);
    let settled = answer(contracts::AgentRunStatus::Completed);
    // Each read takes 2 seconds, so the second read starts 15 seconds after the second event.
    let mut started = start(
        works.clone(),
        vec![Ok(works.clone()), Ok(settled.clone())],
        Duration::from_secs(2),
    );
    let events = events(&mut started.receiver).await;
    let end = started.end.await.expect("the watch ends");
    assert_eq!(
        reads(&started.reads),
        [Duration::from_secs(15), Duration::from_secs(32)]
    );
    assert_eq!(
        events.iter().map(|(_, answer)| answer).collect::<Vec<_>>(),
        [&works, &works, &settled]
    );
    assert_eq!(
        end,
        WatchEnd {
            outcome: WatchOutcome::Settled,
            events: 3,
            last_sent_at: Some(events[2].0.clone()),
        }
    );
}

#[tokio::test(start_paused = true)]
async fn a_refused_read_before_a_later_event_ends_the_response_with_no_event() {
    let works = answer(contracts::AgentRunStatus::Queued);
    let mut started = start(
        works.clone(),
        vec![Err(authentication_required())],
        Duration::ZERO,
    );
    let events = events(&mut started.receiver).await;
    let end = started.end.await.expect("the watch ends");
    assert_eq!(
        events.iter().map(|(_, answer)| answer).collect::<Vec<_>>(),
        [&works]
    );
    assert_eq!(
        end,
        WatchEnd {
            outcome: WatchOutcome::AdmissionRefused,
            events: 1,
            last_sent_at: Some(events[0].0.clone()),
        }
    );
}

#[tokio::test(start_paused = true)]
async fn a_closed_response_starts_no_more_read() {
    let works = answer(contracts::AgentRunStatus::Queued);
    let mut started = start(
        works,
        vec![Ok(answer(contracts::AgentRunStatus::Queued))],
        Duration::ZERO,
    );
    let first = decode(&started.receiver.recv().await.expect("the first event"));
    drop(started.receiver);
    let end = started.end.await.expect("the watch ends");
    tokio::time::sleep(Duration::from_secs(60)).await;
    assert_eq!(
        end,
        WatchEnd {
            outcome: WatchOutcome::ClientClosed,
            events: 1,
            last_sent_at: Some(first.0),
        }
    );
    assert_eq!(reads(&started.reads), Vec::<Duration>::new());
}

#[test]
fn the_send_time_is_utc_with_milliseconds() {
    let at = |milliseconds| SendTime::at(UNIX_EPOCH + Duration::from_millis(milliseconds));
    assert_eq!(
        [at(0), at(951_782_400_007), at(1_796_386_215_123)],
        [
            SendTime("1970-01-01T00:00:00.000Z".to_owned()),
            SendTime("2000-02-29T00:00:00.007Z".to_owned()),
            SendTime("2026-12-04T12:10:15.123Z".to_owned()),
        ]
    );
}

#[test]
fn the_server_rule_of_a_run_that_works_no_more_is_the_rule_of_the_page() {
    use contracts::AgentRunStatus::{
        Cancelled, Claimed, Completed, Paused, Queued, Refused, Waiting,
    };
    let with_decision = |status| {
        let mut run = answer(status);
        run.decision = contracts::OptionalDecisionInspect::ExecutionRefused {
            capability: "write".to_owned(),
        };
        run
    };
    let with_successor = |status| {
        let mut run = answer(status);
        run.unknown_create_successor = serde_json::from_value(serde_json::json!({
            "kind": "present", "recovery_id": RUN_ID,
            "disposition": "fenced", "predecessor_model_attempt_id": RUN_ID,
            "model_invocation_id": RUN_ID, "predecessor_fenced": true, "allowance_consumed": false,
            "predecessor_usage_kind": "unknown", "predecessor_reservation_released": true,
            "successor_settles_predecessor": false, "supplies_tool_call": false,
            "advances_predecessor_continuation": false, "reuses_changed_context": false,
        }))
        .expect("a present successor decodes");
        run
    };
    let cases = [
        (answer(Queued), false),
        (answer(Claimed), false),
        (answer(Waiting), true),
        (with_decision(Waiting), false),
        (answer(Paused), false),
        (with_successor(Paused), true),
        (with_decision(Completed), true),
        (with_decision(Refused), true),
        (with_decision(Cancelled), true),
    ];
    for (run, settled) in cases {
        assert_eq!(works_no_more(&run), settled, "{:?}", run.status);
    }
}

/// A kept request whose Client Session Binding the Server holds.
fn kept_request() -> KeptRequest {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("test clock should be after the Unix epoch")
        .as_secs();
    let binding = ClientSessionBinding {
        owner_user_id: UserId::new(USER_ID),
        allowed_host: HOST.to_owned(),
        allowed_origin: ORIGIN.to_owned(),
        session_generation: 7,
        issued_at_unix_seconds: now.saturating_sub(60),
        expires_at_unix_seconds: now + 60,
        client_contract_revision: CLIENT_CONTRACT.to_owned(),
        security_policy_revision: RELEASE_1_SECURITY_POLICY_REVISION.to_owned(),
    };
    let state = Arc::new(ServerState::new(ServerConfig {
        session_bindings: HashMap::from([("opaque-a".to_owned(), binding)]),
        current_session_generation: 7,
        accepted_client_contract_revision: Some(CLIENT_CONTRACT.to_owned()),
        accepted_security_policy_revision: Some(RELEASE_1_SECURITY_POLICY_REVISION.to_owned()),
        allowed_host: Some(HOST.to_owned()),
        allowed_origin: Some(ORIGIN.to_owned()),
        ..ServerConfig::default()
    }));
    let mut headers = HeaderMap::new();
    for (name, value) in [
        ("host", HOST),
        ("origin", ORIGIN),
        ("cookie", "storyos_session=opaque-a"),
    ] {
        headers.insert(name, HeaderValue::from_static(value));
    }
    KeptRequest {
        state,
        headers,
        project_id: PROJECT_ID.to_owned(),
        run_id: RUN_ID.to_owned(),
    }
}

fn problem_of(refusal: ApiError) -> (StatusCode, String) {
    (refusal.0, refusal.1.1.0.code)
}

#[tokio::test]
async fn each_read_of_a_watch_admits_the_kept_request_again() {
    let mut kept = kept_request();
    // The admission passes, and the test Server has no Project store.
    let admitted = kept.read().await.err().map(problem_of);
    kept.state
        .live_session_bindings
        .lock()
        .expect("session bindings")
        .clear();
    let refused = kept.read().await.err().map(problem_of);
    let no_store = project_reader(&kept.state).await.err().map(problem_of);
    assert_eq!(
        [admitted, refused],
        [no_store, Some(problem_of(authentication_required()))]
    );
}
