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

/// A Run read that gives its scripted answers, each after `delay`. It records when each read starts
/// and how many watches the Server holds at that time.
struct ScriptedRead {
    answers: VecDeque<Result<contracts::GetAgentRunResponse, ApiError>>,
    delay: Duration,
    reads: Arc<StdMutex<Vec<(Duration, usize)>>>,
    watches: Arc<RunWatches>,
    origin: Instant,
}

impl RunRead for ScriptedRead {
    async fn read(&mut self) -> Result<contracts::GetAgentRunResponse, ApiError> {
        let registered = self.watches.watched().len();
        self.reads
            .lock()
            .expect("read record")
            .push((self.origin.elapsed(), registered));
        tokio::time::sleep(self.delay).await;
        self.answers.pop_front().expect("a scripted answer")
    }
}

/// The records of one watch: the reads, the ends, and the open watches of the Server.
struct Record {
    reads: Arc<StdMutex<Vec<(Duration, usize)>>>,
    ends: Arc<StdMutex<Vec<WatchEnd>>>,
    watches: Arc<RunWatches>,
}

impl Record {
    /// The start time of each read, and the count of the open watches at that time.
    fn reads(&self) -> Vec<(u64, usize)> {
        let reads = self.reads.lock().expect("read record");
        reads
            .iter()
            .map(|(at, open)| (at.as_secs(), *open))
            .collect()
    }

    fn ends(&self) -> Vec<WatchEnd> {
        std::mem::take(&mut *self.ends.lock().expect("end record"))
    }
}

impl RunWatches {
    fn watched(&self) -> Vec<(String, String)> {
        let open = self.open.lock().expect("run watches");
        open.values().cloned().collect()
    }
}

/// Opens a watch whose reads give `answers`: the first answer is the read of the open. With no
/// `end_record`, the end goes into the record of the test.
async fn open(
    answers: Vec<Result<contracts::GetAgentRunResponse, ApiError>>,
    delay: Duration,
    end_record: Option<EndRecord>,
) -> (Result<Events<ScriptedRead>, ApiError>, Record) {
    let watches = Arc::new(RunWatches::default());
    let record = Record {
        reads: Arc::default(),
        ends: Arc::default(),
        watches: Arc::clone(&watches),
    };
    let source = ScriptedRead {
        answers: answers.into(),
        delay,
        reads: Arc::clone(&record.reads),
        watches: Arc::clone(&watches),
        origin: Instant::now(),
    };
    let ends = Arc::clone(&record.ends);
    let end_record = end_record.unwrap_or_else(|| {
        Box::new(move |end: &WatchEnd| {
            ends.lock().expect("end record").push(WatchEnd {
                outcome: end.outcome,
                events: end.events,
                last_sent_at: end.last_sent_at.clone(),
            });
        })
    });
    let registration = RunWatches::register(&watches, PROJECT_ID, RUN_ID);
    let events = Watch::open(source, registration, end_record)
        .await
        .map(Events::new);
    (events, record)
}

/// The next event that the response body takes, or `None` at the end of the response.
async fn next(
    events: &mut Events<ScriptedRead>,
) -> Option<(SendTime, contracts::GetAgentRunResponse)> {
    use futures_core::Stream;
    std::future::poll_fn(|context| Pin::new(&mut *events).poll_next(context))
        .await
        .map(|event| decode(&event.expect("an event")))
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

/// Each event of the response until its end.
async fn all(events: &mut Events<ScriptedRead>) -> Vec<(SendTime, contracts::GetAgentRunResponse)> {
    let mut all = Vec::new();
    while let Some(event) = next(events).await {
        all.push(event);
    }
    all
}

/// `count` reads that each give `answer`.
fn oks(
    answer: &contracts::GetAgentRunResponse,
    count: usize,
) -> Vec<Result<contracts::GetAgentRunResponse, ApiError>> {
    std::iter::repeat_n(answer.clone(), count).map(Ok).collect()
}

fn opened(events: Result<Events<ScriptedRead>, ApiError>) -> Events<ScriptedRead> {
    events.ok().expect("the watch opens")
}

fn answers(
    events: &[(SendTime, contracts::GetAgentRunResponse)],
) -> Vec<&contracts::GetAgentRunResponse> {
    events.iter().map(|(_, answer)| answer).collect()
}

fn ended(outcome: WatchOutcome, events: &[(SendTime, contracts::GetAgentRunResponse)]) -> WatchEnd {
    WatchEnd {
        outcome,
        events: events.len() as u64,
        last_sent_at: events.last().map(|(sent_at, _)| sent_at.clone()),
    }
}

#[tokio::test(start_paused = true)]
async fn a_run_that_works_no_more_at_the_open_gives_one_event_and_the_end() {
    let settled = answer(contracts::AgentRunStatus::Completed);
    let (events, record) = open(oks(&settled, 2), Duration::ZERO, None).await;
    let sent = all(&mut opened(events)).await;
    assert_eq!(answers(&sent), [&settled]);
    // The Server holds the watch during the read of the open, and releases it at the end.
    assert_eq!(record.reads(), [(0, 1), (0, 1)]);
    assert_eq!(record.ends(), [ended(WatchOutcome::Settled, &sent)]);
    assert_eq!(record.watches.watched(), Vec::<(String, String)>::new());
}

#[tokio::test(start_paused = true)]
async fn a_refused_open_releases_the_watch_and_records_no_end() {
    let (events, record) = open(vec![Err(authentication_required())], Duration::ZERO, None).await;
    assert_eq!(
        events.err().map(problem_of),
        Some(problem_of(authentication_required()))
    );
    assert_eq!(record.reads(), [(0, 1)]);
    assert_eq!(record.ends(), []);
    assert_eq!(record.watches.watched(), Vec::<(String, String)>::new());
}

#[tokio::test(start_paused = true)]
async fn a_quiet_watch_reads_again_fifteen_seconds_after_its_last_event() {
    let works = answer(contracts::AgentRunStatus::Claimed);
    let settled = answer(contracts::AgentRunStatus::Completed);
    // Each read takes 2 seconds, so each event comes 2 seconds after the start of its read.
    let (events, record) = open(
        vec![
            Ok(works.clone()),
            Ok(works.clone()),
            Ok(works.clone()),
            Ok(settled.clone()),
        ],
        Duration::from_secs(2),
        None,
    )
    .await;
    let sent = all(&mut opened(events)).await;
    assert_eq!(record.reads(), [(0, 1), (2, 1), (19, 1), (36, 1)]);
    assert_eq!(answers(&sent), [&works, &works, &settled]);
    assert_eq!(record.ends(), [ended(WatchOutcome::Settled, &sent)]);
}

#[tokio::test(start_paused = true)]
async fn a_slow_response_body_keeps_the_quiet_time_from_the_last_event() {
    let works = answer(contracts::AgentRunStatus::Queued);
    let settled = answer(contracts::AgentRunStatus::Completed);
    let (events, record) = open(
        vec![Ok(works.clone()), Ok(works.clone()), Ok(settled.clone())],
        Duration::ZERO,
        None,
    )
    .await;
    let mut events = opened(events);
    let mut sent = vec![next(&mut events).await.expect("the first event")];
    // The body asks for the next event after 20 seconds, so the read starts at once.
    tokio::time::sleep(Duration::from_secs(20)).await;
    sent.extend(all(&mut events).await);
    assert_eq!(record.reads(), [(0, 1), (0, 1), (20, 1)]);
    assert_eq!(answers(&sent), [&works, &settled]);
    assert_eq!(record.ends(), [ended(WatchOutcome::Settled, &sent)]);
}

#[tokio::test(start_paused = true)]
async fn a_refused_read_before_a_later_event_ends_the_response_with_no_event() {
    let works = answer(contracts::AgentRunStatus::Queued);
    let refused = || Err(authentication_required());
    // The admission fails before the first event, and before the second event.
    let cases = [
        (vec![Ok(works.clone()), refused()], 0),
        (vec![Ok(works.clone()), Ok(works.clone()), refused()], 1),
    ];
    for (script, count) in cases {
        let (events, record) = open(script, Duration::ZERO, None).await;
        let sent = all(&mut opened(events)).await;
        assert_eq!(answers(&sent), vec![&works; count]);
        assert_eq!(
            record.ends(),
            [ended(WatchOutcome::AdmissionRefused, &sent)]
        );
        assert_eq!(record.watches.watched(), Vec::<(String, String)>::new());
    }
}

#[tokio::test(start_paused = true)]
async fn a_closed_response_starts_no_more_read() {
    let works = answer(contracts::AgentRunStatus::Queued);
    let (events, record) = open(oks(&works, 3), Duration::ZERO, None).await;
    let mut events = opened(events);
    let sent = vec![next(&mut events).await.expect("the first event")];
    // The time of the next read passes with no request of the body, and then the client closes.
    tokio::time::sleep(Duration::from_secs(20)).await;
    drop(events);
    tokio::time::sleep(Duration::from_secs(60)).await;
    assert_eq!(record.reads(), [(0, 1), (0, 1)]);
    assert_eq!(record.ends(), [ended(WatchOutcome::ClientClosed, &sent)]);
    assert_eq!(record.watches.watched(), Vec::<(String, String)>::new());
}

#[tokio::test(start_paused = true)]
async fn a_close_during_a_read_drops_that_read_and_sends_no_event() {
    let works = answer(contracts::AgentRunStatus::Queued);
    let (events, record) = open(oks(&works, 3), Duration::from_secs(2), None).await;
    let mut events = opened(events);
    let sent = vec![next(&mut events).await.expect("the first event")];
    // The next read starts at 19 seconds and takes 2 seconds. The client closes at 20 seconds.
    assert!(
        tokio::time::timeout(Duration::from_secs(16), next(&mut events))
            .await
            .is_err()
    );
    drop(events);
    tokio::time::sleep(Duration::from_secs(60)).await;
    assert_eq!(record.reads(), [(0, 1), (2, 1), (19, 1)]);
    assert_eq!(record.ends(), [ended(WatchOutcome::ClientClosed, &sent)]);
}

/// A writer that keeps each diagnostic line.
#[derive(Clone, Default)]
struct Lines(Arc<StdMutex<Vec<u8>>>);

impl std::io::Write for Lines {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.lock().expect("lines").extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

#[tokio::test(start_paused = true)]
async fn each_outcome_writes_one_diagnostic_line_with_its_count_and_last_send_time() {
    let lines = Lines::default();
    let writer = lines.clone();
    let subscriber = tracing_subscriber::fmt()
        .json()
        .with_writer(move || writer.clone())
        .finish();
    let _default = tracing::subscriber::set_default(subscriber);
    let works = answer(contracts::AgentRunStatus::Queued);
    let settled = answer(contracts::AgentRunStatus::Completed);
    let scripts = [
        vec![Ok(works.clone()), Ok(settled)],
        vec![
            Ok(works.clone()),
            Ok(works.clone()),
            Err(authentication_required()),
        ],
        vec![Ok(works)],
    ];
    let mut expected = Vec::new();
    for (script, outcome) in
        scripts
            .into_iter()
            .zip(["settled", "admission_refused", "client_closed"])
    {
        let record = diagnostic(PROJECT_ID.to_owned(), RUN_ID.to_owned());
        let (events, _) = open(script, Duration::ZERO, Some(record)).await;
        let mut events = opened(events);
        let sent = match outcome {
            "client_closed" => Vec::new(),
            _ => all(&mut events).await,
        };
        drop(events);
        expected.push(serde_json::json!({
            "message": "run watch ended", "project_id": PROJECT_ID, "run_id": RUN_ID,
            "events": sent.len(), "outcome": outcome,
            "last_sent_at": sent.last().map_or("none", |(sent_at, _)| sent_at.0.as_str()),
        }));
    }
    let text = String::from_utf8(lines.0.lock().expect("lines").clone()).expect("UTF-8 lines");
    let fields: Vec<serde_json::Value> = text
        .lines()
        .map(|line| {
            serde_json::from_str::<serde_json::Value>(line).expect("a JSON line")["fields"].clone()
        })
        .collect();
    assert_eq!(fields, expected);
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
