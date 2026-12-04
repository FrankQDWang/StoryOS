//! The listener connection. With a real database: the delivery after the commit, the loss and the
//! new session, the liveness statement, and the listen command. With the fake server of
//! `shared_tests::listener_fake` and paused time: each time limit and each concurrent path.

use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

use tokio::sync::mpsc;
use tracing::Instrument as _;
use tracing_subscriber::fmt::format::FmtSpan;

use super::*;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::listener_fake::{Action, FakeServer, Open, OpenFuture, Request, Startup};
use crate::statement_cache::Client;

/// The application name that the tests give to the listener connection, so that the admin
/// connection finds only that session.
const LISTENER_NAME: &str = "storyos_listener_test";
const ZERO: Duration = Duration::ZERO;
/// The time in which a test against a real database expects each signal.
const SIGNAL_LIMIT: Duration = Duration::from_secs(10);

/// Keeps the tests that reach the diagnostic events of the listener apart. While the process has
/// one subscriber, `tracing` decides the interest of a callsite from the thread that reaches it
/// first, and it keeps that decision. A thread with no subscriber must not be first while the
/// test of the events has its subscriber, or that test gets no event.
static EVENT_TEST_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn listener_url() -> String {
    let runtime_url = std::env::var("STORYOS_TEST_DATABASE_URL")
        .expect("run through scripts/verify-project-scope.sh");
    let separator = if runtime_url.contains('?') { '&' } else { '?' };
    format!("{runtime_url}{separator}application_name={LISTENER_NAME}")
}

/// The kind of a signal, without its time: the channel of a Wake Notification, or `none`.
fn kind(signal: Option<WakeSignal>) -> &'static str {
    match signal {
        Some(WakeSignal::ListenCompleted { .. }) => "listen_completed",
        Some(WakeSignal::Notification { channel, .. }) => channel.name(),
        None => "none",
    }
}

fn at(signal: WakeSignal) -> SystemTime {
    match signal {
        WakeSignal::ListenCompleted { at } | WakeSignal::Notification { at, .. } => at,
    }
}

type Events = Arc<Mutex<Vec<ListenerEvent>>>;

/// A listener of `channels` that keeps each event.
fn listener_of(
    open: Open,
    channels: Vec<ListenerChannel>,
    liveness: Liveness,
) -> (tokio::task::JoinHandle<()>, Events) {
    let events = Arc::new(Mutex::new(Vec::new()));
    let recorded = Arc::clone(&events);
    let event = move |event| recorded.lock().unwrap().push(event);
    let listener = tokio::spawn(keep(open, channels, liveness, event));
    (listener, events)
}

/// A listener on `storyos_work` that keeps each signal and each event.
fn listener(
    open: Open,
    liveness: Liveness,
) -> (
    tokio::task::JoinHandle<()>,
    mpsc::UnboundedReceiver<WakeSignal>,
    Events,
) {
    let (channel, wake) = ListenerChannel::each(WakeChannel::Work);
    let (listener, events) = listener_of(open, vec![channel], liveness);
    (listener, wake, events)
}

fn events_of(events: &Events) -> Vec<ListenerEvent> {
    events.lock().unwrap().clone()
}

/// The next signal in `SIGNAL_LIMIT` of real time, so that a missing signal fails the test and
/// releases the test lock.
async fn signal_in_time(wake: &mut mpsc::UnboundedReceiver<WakeSignal>) -> WakeSignal {
    tokio::time::timeout(SIGNAL_LIMIT, wake.recv())
        .await
        .expect("a signal in 10 seconds")
        .expect("an open signal channel")
}

/// ADR 0112 section 3, with two connections: the listener gives a signal for a Wake Notification
/// on its channel after the commit, with its arrival time, and none for a transaction that rolls
/// back. After the end of its session, it opens a new connection, completes `LISTEN`, gives the
/// signal of a completed `LISTEN`, and gets a later Wake Notification. The events record the loss
/// and each `LISTEN`. The signals come in order, so a signal of the rollback would show before
/// the second `LISTEN`. The liveness statement reads the queue use as a `double precision`.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_listener_gives_each_committed_notification_and_listens_again_after_a_loss() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (_store, admin) = stores().await;
    let url = listener_url();
    let open: Open = Box::new(move |arrivals| -> OpenFuture {
        let url = url.clone();
        Box::pin(async move { crate::connection_pool::listener(&url, arrivals).await })
    });
    let (listener, mut wake, events) = listener(open, Liveness::NoStatement);

    let mut signals = vec![kind(Some(signal_in_time(&mut wake).await))];
    let rolled_back = "BEGIN; NOTIFY storyos_work; ROLLBACK";
    admin.batch_execute(rolled_back).await.unwrap();
    let before = SystemTime::now();
    admin.batch_execute("NOTIFY storyos_work").await.unwrap();
    let committed = signal_in_time(&mut wake).await;
    let in_window = (before..=SystemTime::now()).contains(&at(committed));
    signals.push(kind(Some(committed)));
    let ended: i64 = admin
        .query_one(
            "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity
              WHERE application_name = $1",
            &[&LISTENER_NAME],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    signals.push(kind(Some(signal_in_time(&mut wake).await)));
    admin.batch_execute("NOTIFY storyos_work").await.unwrap();
    signals.push(kind(Some(signal_in_time(&mut wake).await)));
    listener.abort();
    let (arrivals, _arrived) = mpsc::unbounded_channel();
    let (client, _driver) = crate::connection_pool::listener(&listener_url(), arrivals)
        .await
        .unwrap();
    let usage = liveness_statement(&client).await.unwrap();

    assert_eq!(
        (
            signals,
            in_window,
            ended,
            events_of(&events),
            (0.0..1.0).contains(&usage)
        ),
        (
            vec![
                "listen_completed",
                "storyos_work",
                "listen_completed",
                "storyos_work"
            ],
            true,
            1,
            vec![
                ListenerEvent::Listens(WakeChannel::Work),
                ListenerEvent::Lost(Loss::ConnectionClosed),
                ListenerEvent::Listens(WakeChannel::Work)
            ],
            true
        )
    );
}

/// A connect or a `LISTEN` with no answer in 10 seconds is a loss: no event, no signal of a
/// completed `LISTEN`, and the end of the session closes the connection that answered.
#[tokio::test(start_paused = true)]
async fn a_connect_or_a_listen_with_no_answer_in_10_seconds_is_a_loss() {
    let mut results = Vec::new();
    for startup in [Startup::Silent, Startup::Answered] {
        let mut server = FakeServer::new(startup);
        let (channel, mut wake) = ListenerChannel::each(WakeChannel::Work);
        let mut events = Vec::new();
        let start = tokio::time::Instant::now();
        let open = server.open();
        let loss = session(&open, &[channel], Liveness::NoStatement, &mut |event| {
            events.push(event);
        })
        .await;
        let ended = start.elapsed();
        let mut requests = Vec::new();
        while let Some(request) = server.request_in(Duration::from_secs(1)).await {
            requests.push(request);
        }
        results.push((loss, ended, events, kind(wake.recv().await), requests));
    }

    let ten = Duration::from_secs(10);
    assert_eq!(
        results,
        [
            (
                Loss::ConnectFailed,
                ten,
                vec![],
                "none",
                vec![(Request::Connect, ZERO)]
            ),
            (
                Loss::ListenFailed,
                ten,
                vec![],
                "none",
                vec![
                    (Request::Connect, ZERO),
                    (Request::Listen, ZERO),
                    (Request::End, ten)
                ]
            )
        ]
    );
}

/// Each `LISTEN` that completes gives its event and the signal of its channel before the next
/// `LISTEN`: with two channels and the second answer held, the first user has its signal and the
/// event, and the second user has no signal.
#[tokio::test(start_paused = true)]
async fn each_completed_listen_gives_its_signal_before_the_next_listen() {
    let mut server = FakeServer::new(Startup::Answered);
    let (first, mut first_wake) = ListenerChannel::each(WakeChannel::Work);
    let (second, mut second_wake) = ListenerChannel::each(WakeChannel::Work);
    let channels = vec![first, second];
    let (listener, events) = listener_of(server.open(), channels, Liveness::NoStatement);
    let mut requests = vec![server.request().await.0, server.request().await.0];
    server.act(Action::AnswerListen);
    requests.push(server.request().await.0);

    let signals = [first_wake.try_recv().ok(), second_wake.try_recv().ok()];
    let events = events_of(&events);
    listener.abort();

    assert_eq!(
        (requests, signals.map(kind), events),
        (
            vec![Request::Connect, Request::Listen, Request::Listen],
            ["listen_completed", "none"],
            vec![ListenerEvent::Listens(WakeChannel::Work)]
        )
    );
}

/// A Wake Notification that arrives before the answer of `LISTEN` gives its signal before the
/// signal of the completed `LISTEN`, so the signals keep the order of their times. With
/// `Liveness::NoStatement`, the listener sends no liveness statement.
#[tokio::test(start_paused = true)]
async fn a_notification_before_the_answer_of_listen_gives_its_signal_first() {
    let mut server = FakeServer::new(Startup::Answered);
    let (listener, mut wake, events) = listener(server.open(), Liveness::NoStatement);
    let requests = [server.request().await.0, server.request().await.0];
    server.act(Action::Notify);
    server.act(Action::AnswerListen);

    let (first, second) = (wake.recv().await.unwrap(), wake.recv().await.unwrap());
    let later = server.request_in(Duration::from_secs(95)).await;
    listener.abort();

    assert_eq!(
        (
            requests,
            [kind(Some(first)), kind(Some(second))],
            at(first) <= at(second),
            later,
            events_of(&events)
        ),
        (
            [Request::Connect, Request::Listen],
            ["storyos_work", "listen_completed"],
            true,
            None,
            vec![ListenerEvent::Listens(WakeChannel::Work)]
        )
    );
}

/// The listener completes `LISTEN`, gives its signal, and with `Liveness::Statements` starts the
/// liveness statement 30 seconds later.
async fn listen_and_wait_for_the_liveness_statement(
    server: &mut FakeServer,
    wake: &mut mpsc::UnboundedReceiver<WakeSignal>,
) {
    let requests = [server.request().await.0, server.request().await.0];
    assert_eq!(requests, [Request::Connect, Request::Listen]);
    server.act(Action::AnswerListen);
    assert_eq!(kind(wake.recv().await), "listen_completed");
    let liveness = server.request().await;
    assert_eq!(liveness, (Request::Liveness, Duration::from_secs(30)));
}

/// A Wake Notification while the liveness statement waits for its answer gives its signal at
/// once, and the answer then records a queue use above 0.1 (ADR 0112 section 3). For the next
/// liveness statement, 30 seconds after the first, the answer comes before a Wake Notification,
/// which then gives its signal, and a use of exactly 0.1 records no event. A use of 0.5 records an
/// event, and a use of 0 records none. No loss occurs.
#[tokio::test(start_paused = true)]
async fn a_notification_and_a_liveness_answer_in_each_order() {
    let mut server = FakeServer::new(Startup::Answered);
    let (listener, mut wake, events) = listener(server.open(), Liveness::Statements);
    listen_and_wait_for_the_liveness_statement(&mut server, &mut wake).await;
    let start = tokio::time::Instant::now();

    server.act(Action::Notify);
    let while_waiting = (kind(wake.recv().await), start.elapsed());
    server.act(Action::AnswerLiveness(0.1004));
    let second = server.request().await;
    server.act(Action::AnswerLiveness(0.1));
    server.act(Action::Notify);
    let after_answer = kind(wake.recv().await);
    let mut later = vec![server.request().await];
    server.act(Action::AnswerLiveness(0.5));
    later.push(server.request().await);
    server.act(Action::AnswerLiveness(0.0));
    later.push(server.request().await);
    listener.abort();

    let liveness = |seconds| (Request::Liveness, Duration::from_secs(seconds));
    assert_eq!(
        (
            while_waiting,
            second,
            after_answer,
            later,
            events_of(&events)
        ),
        (
            ("storyos_work", ZERO),
            liveness(60),
            "storyos_work",
            vec![liveness(90), liveness(120), liveness(150)],
            vec![
                ListenerEvent::Listens(WakeChannel::Work),
                ListenerEvent::QueueUseHigh(0.1004),
                ListenerEvent::QueueUseHigh(0.5)
            ]
        )
    );
}

/// ADR 0112 section 3: a liveness statement with no answer in 10 seconds is a loss. The listener
/// closes that connection and opens a new one 1 second later.
#[tokio::test(start_paused = true)]
async fn a_liveness_statement_with_no_answer_in_10_seconds_is_a_loss() {
    let mut server = FakeServer::new(Startup::Answered);
    let (listener, mut wake, events) = listener(server.open(), Liveness::Statements);
    listen_and_wait_for_the_liveness_statement(&mut server, &mut wake).await;

    let ended = server.request().await;
    let reopened = server.request().await;
    listener.abort();

    assert_eq!(
        (ended, reopened, events_of(&events)),
        (
            (Request::End, Duration::from_secs(40)),
            (Request::Connect, Duration::from_secs(41)),
            vec![
                ListenerEvent::Listens(WakeChannel::Work),
                ListenerEvent::Lost(Loss::LivenessTimeout)
            ]
        )
    );
}

/// A Wake Notification that arrives in one read with a failed answer of the liveness statement
/// gives its signal before the loss ends the session. The driver accepts both before the session
/// runs, and the session takes the answer first, so the loss finds the arrival still in its queue.
#[tokio::test(start_paused = true)]
async fn a_notification_with_a_failed_liveness_answer_gives_its_signal() {
    let mut server = FakeServer::new(Startup::Answered);
    let (listener, mut wake, events) = listener(server.open(), Liveness::Statements);
    listen_and_wait_for_the_liveness_statement(&mut server, &mut wake).await;

    server.act(Action::FailLiveness);
    let ended = server.request().await;
    listener.abort();

    assert_eq!(
        (ended, kind(wake.try_recv().ok()), events_of(&events)),
        (
            (Request::End, Duration::from_secs(30)),
            "storyos_work",
            vec![
                ListenerEvent::Listens(WakeChannel::Work),
                ListenerEvent::Lost(Loss::LivenessFailed)
            ]
        )
    );
}

/// Collects the JSON lines of the diagnostic events in memory.
#[derive(Clone, Default)]
struct Projection(Arc<Mutex<Vec<u8>>>);

impl std::io::Write for Projection {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// The level and the fields of each line of `target`, and whether the line has a span.
fn lines_of(projection: &Projection, target: &str) -> Vec<(String, bool)> {
    let text = String::from_utf8(projection.0.lock().unwrap().clone()).unwrap();
    let lines = text.lines().map(serde_json::from_str::<serde_json::Value>);
    lines
        .map(Result::unwrap)
        .filter(|line| line["target"] == target)
        .map(|line| {
            let has_span = line.get("span").is_some() || line.get("spans").is_some();
            (format!("{} {}", line["level"], line["fields"]), has_span)
        })
        .collect()
}

/// ADR 0047: the three events of the listener connection, as the JSON formatter of the binaries
/// writes them, have their fields and no span, also when the caller starts the listener inside a
/// span. The line of the span of the caller shows that the formatter writes spans.
#[tokio::test(start_paused = true)]
async fn the_events_of_the_listener_connection_have_their_fields_and_no_span() {
    let _test_guard = EVENT_TEST_LOCK.lock().await;
    let projection = Projection::default();
    let writer = projection.clone();
    let subscriber = tracing_subscriber::fmt()
        .json()
        .with_span_events(FmtSpan::CLOSE)
        .with_writer(move || writer.clone())
        .finish();
    let _default = tracing::subscriber::set_default(subscriber);

    async {
        let mut server = FakeServer::new(Startup::Answered);
        let (channel, mut wake) = ListenerChannel::each(WakeChannel::Work);
        let listener = spawn_listener(server.open(), vec![channel], Liveness::Statements);
        listen_and_wait_for_the_liveness_statement(&mut server, &mut wake).await;
        server.act(Action::AnswerLiveness(0.5));
        let requests = [server.request().await, server.request().await];
        let reopened = server.request().await;
        listener.abort();
        assert_eq!(
            (requests, reopened),
            (
                [
                    (Request::Liveness, Duration::from_secs(60)),
                    (Request::End, Duration::from_secs(70))
                ],
                (Request::Connect, Duration::from_secs(71))
            )
        );
    }
    .instrument(tracing::info_span!("caller"))
    .await;

    let caller = lines_of(&projection, module_path!());
    let listener = lines_of(&projection, "storyos_adapter_postgres::listener_connection");
    assert_eq!(
        (listener, caller.iter().all(|(_, has_span)| *has_span) && !caller.is_empty()),
        (
            vec![
                (r#""INFO" {"channel":"storyos_work","message":"listener connection listens"}"#.to_owned(), false),
                (r#""WARN" {"message":"notification queue use is high","queue_usage_permille":500}"#.to_owned(), false),
                (r#""WARN" {"message":"listener connection lost","reason":"liveness_timeout"}"#.to_owned(), false)
            ],
            true
        )
    );
}

/// The drop of the driver closes the listener connection, also while its client stays.
#[tokio::test(start_paused = true)]
async fn the_drop_of_the_listener_driver_closes_its_connection() {
    let mut server = FakeServer::new(Startup::Answered);
    let (arrivals, mut arrived) = mpsc::unbounded_channel();
    let (_client, driver) = (server.open())(arrivals).await.unwrap();

    drop(driver);

    assert_eq!(
        (
            server.request().await.0,
            server.request().await.0,
            arrived.recv().await
        ),
        (Request::Connect, Request::End, None)
    );
}

/// A coalesced channel owns one slot: three signals before the user waits give one signal.
#[test]
fn a_coalesced_channel_gives_one_signal_to_a_user_that_was_not_waiting() {
    let (channel, mut wake) = ListenerChannel::coalesced(WakeChannel::Work);
    let at = SystemTime::UNIX_EPOCH;

    (0..3).for_each(|_| channel.give(WakeSignal::ListenCompleted { at }));

    let signals = [wake.try_recv().ok(), wake.try_recv().ok()];
    assert_eq!(signals, [Some(WakeSignal::ListenCompleted { at }), None]);
}

/// The line of a Wake Notification has its arrival time, also when the read of the queue use
/// takes time.
#[tokio::test(start_paused = true)]
async fn the_line_of_a_wake_notification_has_its_arrival_time() {
    let at = SystemTime::UNIX_EPOCH + Duration::from_millis(1_700_000_000_250);
    let channel = WakeChannel::Work;
    let slow_read = || async {
        tokio::time::sleep(Duration::from_secs(5)).await;
        Ok::<_, std::io::Error>("0.25".to_owned())
    };

    let line = signal_line(WakeSignal::Notification { channel, at }, slow_read).await;

    let expected = "wake_notification at=2023-11-14T22:13:20.250Z queue_usage=0.25";
    assert_eq!(line.ok().as_deref(), Some(expected));
}

/// Starts the listen command on a fake server for `duration` with `read` as the read of the queue
/// use. The lines have no time.
fn listen_on_fake<Q, E>(
    duration: Duration,
    read: impl Fn() -> Q + Send + Sync + 'static,
) -> (
    FakeServer,
    mpsc::UnboundedReceiver<String>,
    tokio::task::JoinHandle<Result<(), ListenFailure>>,
)
where
    Q: Future<Output = Result<String, E>> + Send,
    E: Into<Box<dyn std::error::Error + Send + Sync>> + Send,
{
    let server = FakeServer::new(Startup::Answered);
    let open = server.open();
    let (printed, lines) = mpsc::unbounded_channel();
    let command = tokio::spawn(async move {
        let line = move |line: String| {
            let kind = line.split(" at=").next().unwrap_or_default();
            printed.send(kind.to_owned()).unwrap();
        };
        let start = |channels| spawn_listener(open, channels, Liveness::NoStatement);
        listen(start, tokio::time::sleep(duration), read, line).await
    });
    (server, lines, command)
}

/// Answers the `LISTEN` of the listen command and waits for its line.
async fn listen_completes(server: &mut FakeServer, lines: &mut mpsc::UnboundedReceiver<String>) {
    let requests = [server.request().await.0, server.request().await.0];
    assert_eq!(requests, [Request::Connect, Request::Listen]);
    server.act(Action::AnswerListen);
    assert_eq!(lines.recv().await.as_deref(), Some("listen_completed"));
}

/// At the end of its time, the listen command stops the listener and gives the line of a Wake
/// Notification that arrived before, also when the read of its queue use ends after that time.
/// The command ends when that read ends.
#[tokio::test(start_paused = true)]
async fn the_listen_command_gives_the_lines_of_the_signals_before_its_end() {
    let _test_guard = EVENT_TEST_LOCK.lock().await;
    let read = || async {
        tokio::time::sleep(Duration::from_secs(8)).await;
        Ok::<_, std::io::Error>("0".to_owned())
    };
    let (mut server, mut lines, command) = listen_on_fake(Duration::from_secs(5), read);
    listen_completes(&mut server, &mut lines).await;
    let start = tokio::time::Instant::now();
    server.act(Action::Notify);

    let result = tokio::time::timeout(Duration::from_secs(60), command).await;
    let result = result.expect("the command ends").unwrap();

    assert_eq!(
        (
            result.is_ok(),
            start.elapsed(),
            [lines.recv().await, lines.recv().await],
            server.request().await
        ),
        (
            true,
            Duration::from_secs(8),
            [Some("wake_notification".to_owned()), None],
            (Request::End, Duration::from_secs(5))
        )
    );
}

/// At the end of its time, the listen command gives the line of a Wake Notification that the
/// listener connection accepted while its `LISTEN` waited for the answer.
#[tokio::test(start_paused = true)]
async fn the_listen_command_gives_the_line_of_an_arrival_before_the_answer_of_listen() {
    let _test_guard = EVENT_TEST_LOCK.lock().await;
    let read = || async { Ok::<_, std::io::Error>("0".to_owned()) };
    let (mut server, mut lines, command) = listen_on_fake(Duration::from_secs(5), read);
    let requests = [server.request().await.0, server.request().await.0];
    server.act(Action::Notify);

    let result = tokio::time::timeout(Duration::from_secs(60), command).await;
    let result = result.expect("the command ends").unwrap();

    assert_eq!(
        (
            requests,
            result.is_ok(),
            [lines.recv().await, lines.recv().await],
            server.request().await
        ),
        (
            [Request::Connect, Request::Listen],
            true,
            [Some("wake_notification".to_owned()), None],
            (Request::End, Duration::from_secs(5))
        )
    );
}

/// A queue use that the listen command cannot read stops the command with an error: at once for
/// a failed read, with that error as its source, and after 10 seconds for a read with no answer.
#[tokio::test(start_paused = true)]
async fn a_queue_use_that_the_listen_command_cannot_read_stops_it() {
    let _test_guard = EVENT_TEST_LOCK.lock().await;
    let mut results = Vec::new();
    for answers in [true, false] {
        let read = move || async move {
            if !answers {
                std::future::pending::<()>().await;
            }
            Err::<String, _>(std::io::Error::other("refused"))
        };
        let (mut server, mut lines, command) = listen_on_fake(Duration::from_secs(60), read);
        listen_completes(&mut server, &mut lines).await;
        let start = tokio::time::Instant::now();
        server.act(Action::Notify);
        let failure = match command.await.unwrap() {
            Err(ListenFailure::QueueUseRead(error)) => format!("read: {error}"),
            Err(ListenFailure::QueueUseTimeout) => "timeout".to_owned(),
            Ok(()) => "none".to_owned(),
        };
        results.push((failure, start.elapsed(), lines.recv().await));
    }
    let failure = ListenFailure::QueueUseRead("refused".into());
    let source = std::error::Error::source(&failure);

    assert_eq!(
        (results, source.map(ToString::to_string)),
        (
            vec![
                ("read: refused".to_owned(), ZERO, None),
                ("timeout".to_owned(), Duration::from_secs(10), None)
            ],
            Some("refused".to_owned())
        )
    );
}

/// The lines of the listen command until the line of the last of `count` Wake Notifications after
/// its first line. The end of the command waits for those lines, and a deadline of 60 seconds
/// stops a test that does not get them.
async fn listen_lines(admin: &Client, liveness: Liveness, count: usize) -> Vec<String> {
    let url = listener_url();
    let store = PostgresProjectReader::new(&url);
    let (printed, mut lines) = mpsc::unbounded_channel();
    let (all_printed, end) = tokio::sync::oneshot::channel();
    let mut all_printed = Some(all_printed);
    let mut seen = 0;
    let line = move |line| {
        printed.send(line).unwrap();
        seen += 1;
        if seen == count + 1 {
            all_printed.take().map(|all_printed| all_printed.send(()));
        }
    };
    let start = |channels| start_listener_connection(url, channels, liveness);
    let end = async {
        let _all_printed = end.await;
    };
    let command = listen(start, end, || queue_usage(&store), line);
    let notifications = async {
        let first = tokio::time::timeout(SIGNAL_LIMIT, lines.recv())
            .await
            .expect("the first line in 10 seconds")
            .expect("an open line channel");
        for _ in 0..count {
            admin.batch_execute("NOTIFY storyos_work").await.unwrap();
        }
        first
    };
    let both = async { tokio::join!(command, notifications) };
    let (result, first) = tokio::time::timeout(Duration::from_secs(60), both)
        .await
        .expect("the command ends in 60 seconds");
    result.unwrap();
    let mut received = vec![first];
    while let Ok(line) = lines.try_recv() {
        received.push(line);
    }
    received
}

/// The kind of a line, its arrival time, and whether it has a queue use in `[0, 1)` exactly when
/// it is the line of a Wake Notification.
fn parts(line: &str) -> (&str, &str, bool) {
    let words: Vec<&str> = line.split(' ').collect();
    let usage = |word: &str| word.strip_prefix("queue_usage=")?.parse::<f64>().ok();
    let checked = match words.as_slice() {
        ["listen_completed", _] => true,
        ["wake_notification", _, last] => {
            usage(last).is_some_and(|usage| (0.0..1.0).contains(&usage))
        }
        _ => false,
    };
    let time = words.get(1).and_then(|word| word.strip_prefix("at="));
    (words[0], time.unwrap_or_default(), checked)
}

/// The listen command gives one line for the completed `LISTEN` and one line for each of 100 Wake
/// Notifications in separate transactions, with and without the liveness statement, and no other
/// line until it ends after the last of these lines. Each line has an arrival time in the time of the run, the times do not go
/// back, and each line of a Wake Notification has the use of the queue.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_listen_command_prints_one_line_for_each_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let _event_guard = EVENT_TEST_LOCK.lock().await;
    let (_store, admin) = stores().await;
    let mut runs = Vec::new();
    for liveness in [Liveness::Statements, Liveness::NoStatement] {
        let start = utc_milliseconds(SystemTime::now());
        let lines = listen_lines(&admin, liveness, 100).await;
        let window = start..=utc_milliseconds(SystemTime::now());
        let parts: Vec<_> = lines.iter().map(|line| parts(line)).collect();
        let times_ok = parts.windows(2).all(|pair| pair[0].1 <= pair[1].1)
            && parts.iter().all(|part| window.contains(&part.1.to_owned()));
        let kinds: Vec<_> = parts
            .iter()
            .map(|(kind, _, checked)| ((*kind).to_owned(), *checked))
            .collect();
        runs.push((kinds, times_ok));
    }

    let mut kinds = vec![("listen_completed".to_owned(), true)];
    kinds.extend(vec![("wake_notification".to_owned(), true); 100]);
    assert_eq!(runs, [(kinds.clone(), true), (kinds, true)]);
}
