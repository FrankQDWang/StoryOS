//! The listener connection. With a real database: the delivery after the commit, the loss and the
//! new session, the liveness statement, and the listen command. With the fake server of
//! `shared_tests::listener_fake` and paused time: each time limit and each concurrent path.

use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

use tokio::sync::mpsc;

use super::*;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::listener_fake::{Action, FakeServer, Open, OpenFuture, Request, Startup};
use crate::statement_cache::Client;

/// The application name that the tests give to the listener connection, so that the admin
/// connection finds only that session.
const LISTENER_NAME: &str = "storyos_listener_test";
/// The time in which a test against a real database expects each signal.
const SIGNAL_LIMIT: Duration = Duration::from_secs(10);

fn listener_url() -> String {
    let runtime_url = std::env::var("STORYOS_TEST_DATABASE_URL")
        .expect("run through scripts/verify-project-scope.sh");
    let separator = if runtime_url.contains('?') { '&' } else { '?' };
    format!("{runtime_url}{separator}application_name={LISTENER_NAME}")
}

/// The kind of a signal, without its time: the channel of a Wake Notification.
fn kind(signal: Option<WakeSignal>) -> &'static str {
    match signal {
        Some(WakeSignal::ListenCompleted { .. }) => "listen_completed",
        Some(WakeSignal::Notification { channel, .. }) => channel.name(),
        None => "closed",
    }
}

fn at(signal: WakeSignal) -> SystemTime {
    match signal {
        WakeSignal::ListenCompleted { at } | WakeSignal::Notification { at, .. } => at,
    }
}

/// A listener on `storyos_work` that keeps each signal and each event.
fn listener(
    open: Open,
    liveness: Liveness,
) -> (
    tokio::task::JoinHandle<()>,
    mpsc::UnboundedReceiver<WakeSignal>,
    Arc<Mutex<Vec<ListenerEvent>>>,
) {
    let (channel, wake) = ListenerChannel::each(WakeChannel::Work);
    let events = Arc::new(Mutex::new(Vec::new()));
    let recorded = Arc::clone(&events);
    let event = move |event| recorded.lock().unwrap().push(event);
    let listener = tokio::spawn(keep(open, vec![channel], liveness, event));
    (listener, wake, events)
}

fn events_of(events: &Arc<Mutex<Vec<ListenerEvent>>>) -> Vec<ListenerEvent> {
    events.lock().unwrap().clone()
}

/// Opens a listener connection to the test database.
fn open_database(url: String) -> Open {
    Box::new(move |arrivals| -> OpenFuture {
        let url = url.clone();
        Box::pin(async move { crate::connection_pool::listener(&url, arrivals).await })
    })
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
/// the second `LISTEN`.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_listener_gives_each_committed_notification_and_listens_again_after_a_loss() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (_store, admin) = stores().await;
    let (listener, mut wake, events) =
        listener(open_database(listener_url()), Liveness::NoStatement);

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

    assert_eq!(
        (signals, in_window, ended, events_of(&events)),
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
            ]
        )
    );
}

/// The liveness statement reads the use of the notification queue on a real listener
/// connection: the server gives a `double precision` that the statement reads.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_liveness_statement_reads_the_queue_use_of_a_real_database() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (arrivals, _arrived) = mpsc::unbounded_channel();
    let (client, _driver) = crate::connection_pool::listener(&listener_url(), arrivals)
        .await
        .unwrap();

    let usage = liveness_statement(&client).await.unwrap();

    assert!((0.0..1.0).contains(&usage), "{usage}");
}

/// A connect with no answer in 10 seconds is a loss.
#[tokio::test(start_paused = true)]
async fn a_connect_with_no_answer_in_10_seconds_is_a_loss() {
    let mut server = FakeServer::new(Startup::Silent);
    let (channel, _wake) = ListenerChannel::each(WakeChannel::Work);
    let start = tokio::time::Instant::now();

    let loss = session(
        &server.open(),
        &[channel],
        Liveness::NoStatement,
        &mut |_| {},
    )
    .await;

    assert_eq!(
        (loss, start.elapsed(), server.request().await),
        (
            Loss::ConnectFailed,
            Duration::from_secs(10),
            (Request::Connect, Duration::ZERO)
        )
    );
}

/// A `LISTEN` with no answer in 10 seconds is a loss: no event and no signal of a completed
/// `LISTEN`, and the end of the session closes the connection.
#[tokio::test(start_paused = true)]
async fn a_listen_with_no_answer_in_10_seconds_is_a_loss() {
    let mut server = FakeServer::new(Startup::Answered);
    let (channel, mut wake) = ListenerChannel::each(WakeChannel::Work);
    let mut events = Vec::new();

    let open = server.open();
    let loss = session(&open, &[channel], Liveness::NoStatement, &mut |event| {
        events.push(event);
    })
    .await;
    let requests = [
        server.request().await,
        server.request().await,
        server.request().await,
    ];

    assert_eq!(
        (loss, events, kind(wake.recv().await), requests),
        (
            Loss::ListenFailed,
            vec![],
            "closed",
            [
                (Request::Connect, Duration::ZERO),
                (Request::Listen, Duration::ZERO),
                (Request::End, Duration::from_secs(10))
            ]
        )
    );
}

/// A Wake Notification that arrives before the answer of `LISTEN` gives its signal before the
/// signal of the completed `LISTEN`, so the signals keep the order of their times.
#[tokio::test(start_paused = true)]
async fn a_notification_before_the_answer_of_listen_gives_its_signal_first() {
    let mut server = FakeServer::new(Startup::Answered);
    let (listener, mut wake, events) = listener(server.open(), Liveness::NoStatement);
    let requests = [server.request().await.0, server.request().await.0];
    server.act(Action::Notify);
    server.act(Action::AnswerListen);

    let (first, second) = (wake.recv().await.unwrap(), wake.recv().await.unwrap());
    listener.abort();

    assert_eq!(
        (
            requests,
            [kind(Some(first)), kind(Some(second))],
            at(first) <= at(second),
            events_of(&events)
        ),
        (
            [Request::Connect, Request::Listen],
            ["storyos_work", "listen_completed"],
            true,
            vec![ListenerEvent::Listens(WakeChannel::Work)]
        )
    );
}

/// The listener completes `LISTEN` and gives its signal. With `Liveness::Statements`, the
/// liveness statement starts 30 seconds later.
async fn listen_and_wait_for_the_liveness_statement(
    server: &mut FakeServer,
    wake: &mut mpsc::UnboundedReceiver<WakeSignal>,
) -> ([(Request, Duration); 3], &'static str) {
    let connect = server.request().await;
    let listen = server.request().await;
    server.act(Action::AnswerListen);
    let signal = kind(wake.recv().await);
    ([connect, listen, server.request().await], signal)
}

fn opened_with_liveness() -> ([(Request, Duration); 3], &'static str) {
    let requests = [
        (Request::Connect, Duration::ZERO),
        (Request::Listen, Duration::ZERO),
        (Request::Liveness, Duration::from_secs(30)),
    ];
    (requests, "listen_completed")
}

/// A Wake Notification that arrives while the liveness statement waits for its answer gives its
/// signal at once. After the answer, the next liveness statement starts 30 seconds after the
/// first one, and no loss occurs.
#[tokio::test(start_paused = true)]
async fn a_notification_arrives_while_the_liveness_statement_waits() {
    let mut server = FakeServer::new(Startup::Answered);
    let (listener, mut wake, events) = listener(server.open(), Liveness::Statements);
    let opened = listen_and_wait_for_the_liveness_statement(&mut server, &mut wake).await;
    let start = tokio::time::Instant::now();

    server.act(Action::Notify);
    let signal = kind(wake.recv().await);
    let signal_wait = start.elapsed();
    server.act(Action::AnswerLiveness(0.0));
    let next = server.request().await;
    listener.abort();

    assert_eq!(
        (opened, signal, signal_wait, next, events_of(&events)),
        (
            opened_with_liveness(),
            "storyos_work",
            Duration::ZERO,
            (Request::Liveness, Duration::from_secs(60)),
            vec![ListenerEvent::Listens(WakeChannel::Work)]
        )
    );
}

/// The answer of the liveness statement before a Wake Notification: the listener records the
/// high queue use, and the later Wake Notification gives its signal.
#[tokio::test(start_paused = true)]
async fn the_answer_of_the_liveness_statement_before_a_notification() {
    let mut server = FakeServer::new(Startup::Answered);
    let (listener, mut wake, events) = listener(server.open(), Liveness::Statements);
    let opened = listen_and_wait_for_the_liveness_statement(&mut server, &mut wake).await;

    server.act(Action::AnswerLiveness(0.5));
    server.act(Action::Notify);
    let signal = kind(wake.recv().await);
    let next = server.request().await;
    listener.abort();

    assert_eq!(
        (opened, signal, next, events_of(&events)),
        (
            opened_with_liveness(),
            "storyos_work",
            (Request::Liveness, Duration::from_secs(60)),
            vec![
                ListenerEvent::Listens(WakeChannel::Work),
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
    let opened = listen_and_wait_for_the_liveness_statement(&mut server, &mut wake).await;

    let ended = server.request().await;
    let reopened = server.request().await;
    listener.abort();

    assert_eq!(
        (opened, ended, reopened, events_of(&events)),
        (
            opened_with_liveness(),
            (Request::End, Duration::from_secs(40)),
            (Request::Connect, Duration::from_secs(41)),
            vec![
                ListenerEvent::Listens(WakeChannel::Work),
                ListenerEvent::Lost(Loss::LivenessTimeout)
            ]
        )
    );
}

/// With `Liveness::Statements` the listener sends the liveness statement 30 seconds after
/// `LISTEN`, and with `Liveness::NoStatement` it sends none.
#[tokio::test(start_paused = true)]
async fn the_listener_sends_the_liveness_statement_only_with_statements() {
    let mut first = Vec::new();
    for liveness in [Liveness::Statements, Liveness::NoStatement] {
        let mut server = FakeServer::new(Startup::Answered);
        let (listener, mut wake, _events) = listener(server.open(), liveness);
        server.request().await;
        server.request().await;
        server.act(Action::AnswerListen);
        wake.recv().await;
        first.push(server.request_in(Duration::from_secs(95)).await);
        listener.abort();
    }

    assert_eq!(
        first,
        [Some((Request::Liveness, Duration::from_secs(30))), None]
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
    let signal = WakeSignal::Notification {
        channel: WakeChannel::Work,
        at: SystemTime::UNIX_EPOCH,
    };

    for _ in 0..3 {
        channel.give(signal);
    }

    assert_eq!(
        (wake.try_recv().ok(), wake.try_recv().ok()),
        (Some(signal), None)
    );
}

/// ADR 0112 section 3: each measured use of the notification queue above 0.1 gives an event.
#[test]
fn each_queue_use_above_0_1_gives_an_event() {
    let events: Vec<_> = [0.0, 0.1, 0.1004, 0.5]
        .into_iter()
        .map(queue_use_event)
        .collect();

    assert_eq!(
        events,
        [
            None,
            None,
            Some(ListenerEvent::QueueUseHigh(0.1004)),
            Some(ListenerEvent::QueueUseHigh(0.5))
        ]
    );
}

/// The line of a Wake Notification has its arrival time, also when the read of the queue use
/// takes time.
#[tokio::test(start_paused = true)]
async fn the_line_of_a_wake_notification_has_its_arrival_time() {
    let at = SystemTime::UNIX_EPOCH + Duration::from_millis(1_700_000_000_250);
    let signal = WakeSignal::Notification {
        channel: WakeChannel::Work,
        at,
    };
    let slow_read = || async {
        tokio::time::sleep(Duration::from_secs(5)).await;
        Some("0.25".to_owned())
    };

    let line = signal_line(signal, slow_read).await;

    assert_eq!(
        line.ok().as_deref(),
        Some("wake_notification at=2023-11-14T22:13:20.250Z queue_usage=0.25")
    );
}

/// The kind of each line of the listen command, without its time.
fn line_kind(line: &str) -> String {
    line.split(" at=").next().unwrap_or_default().to_owned()
}

/// At the end of its time, the listen command stops the listener and gives the line of a Wake
/// Notification that arrived before, also when the read of its queue use ends after that time.
#[tokio::test(start_paused = true)]
async fn the_listen_command_gives_the_lines_of_the_signals_before_its_end() {
    let mut server = FakeServer::new(Startup::Answered);
    let open = server.open();
    let read = || async {
        tokio::time::sleep(Duration::from_secs(8)).await;
        Some("0".to_owned())
    };
    let (printed, mut lines) = mpsc::unbounded_channel();
    let start = tokio::time::Instant::now();
    let command = tokio::spawn(async move {
        let line = move |line: String| printed.send(line_kind(&line)).unwrap();
        listen(
            open,
            Duration::from_secs(5),
            Liveness::NoStatement,
            read,
            line,
        )
        .await
    });
    server.request().await;
    server.request().await;
    server.act(Action::AnswerListen);
    let first = lines.recv().await;
    server.act(Action::Notify);

    let result = tokio::time::timeout(Duration::from_secs(60), command).await;
    let result = result.expect("the command ends").unwrap();
    let ended = start.elapsed();

    assert_eq!(
        (
            result.is_ok(),
            ended,
            [first, lines.recv().await, lines.recv().await],
            server.request().await
        ),
        (
            true,
            Duration::from_secs(8),
            [
                Some("listen_completed".to_owned()),
                Some("wake_notification".to_owned()),
                None
            ],
            (Request::End, Duration::from_secs(5))
        )
    );
}

/// A queue use that the listen command cannot read stops the command with an error: at once for
/// a failed read, and after 10 seconds for a read with no answer.
#[tokio::test(start_paused = true)]
async fn a_queue_use_that_the_listen_command_cannot_read_stops_it() {
    let mut results = Vec::new();
    for answers in [true, false] {
        let mut server = FakeServer::new(Startup::Answered);
        let open = server.open();
        let read = move || async move {
            if !answers {
                std::future::pending::<()>().await;
            }
            None::<String>
        };
        let (printed, mut lines) = mpsc::unbounded_channel();
        let command = tokio::spawn(async move {
            let line = move |line: String| printed.send(line_kind(&line)).unwrap();
            listen(
                open,
                Duration::from_secs(60),
                Liveness::NoStatement,
                read,
                line,
            )
            .await
        });
        server.request().await;
        server.request().await;
        server.act(Action::AnswerListen);
        lines.recv().await;
        let start = tokio::time::Instant::now();
        server.act(Action::Notify);
        let result = command.await.unwrap();
        results.push((result.is_err(), start.elapsed(), lines.recv().await));
    }

    assert_eq!(
        results,
        [
            (true, Duration::ZERO, None),
            (true, Duration::from_secs(10), None)
        ]
    );
}

/// The lines of the listen command for 3 seconds, with `count` Wake Notifications after its
/// first line.
async fn listen_lines(admin: &Client, liveness: Liveness, count: usize) -> Vec<String> {
    let url = listener_url();
    let (printed, mut lines) = mpsc::unbounded_channel();
    let command = listen_command(&url, Duration::from_secs(3), liveness, move |line| {
        printed.send(line).unwrap();
    });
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
    let (result, first) = tokio::join!(command, notifications);
    result.unwrap();
    let mut received = vec![first];
    while let Ok(line) = lines.try_recv() {
        received.push(line);
    }
    received
}

/// The kind of a line, and whether its arrival time is in `window` and it has a queue use in
/// `[0, 1)` exactly when it is the line of a Wake Notification.
fn checked(line: &str, window: &std::ops::RangeInclusive<String>) -> (String, bool) {
    let (kind, rest) = line.split_once(" at=").unwrap_or((line, ""));
    let (time, usage) = rest
        .split_once(" queue_usage=")
        .map_or((rest, None), |(time, usage)| (time, Some(usage)));
    let usage_ok = match usage {
        Some(usage) => {
            kind == "wake_notification"
                && usage
                    .parse::<f64>()
                    .is_ok_and(|usage| (0.0..1.0).contains(&usage))
        }
        None => kind == "listen_completed",
    };
    (
        kind.to_owned(),
        window.contains(&time.to_owned()) && usage_ok,
    )
}

/// The arrival time of a line.
fn line_time(line: &str) -> &str {
    let rest = line.split_once(" at=").map_or("", |(_, rest)| rest);
    rest.split(' ').next().unwrap_or_default()
}

/// The listen command gives one line for the completed `LISTEN` and one line for each of 100 Wake
/// Notifications in separate transactions, with and without the liveness statement, and no other
/// line until it ends. Each line has an arrival time in the time of the run, the times do not go
/// back, and each line of a Wake Notification has the use of the queue.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_listen_command_prints_one_line_for_each_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (_store, admin) = stores().await;
    let mut runs = Vec::new();
    for liveness in [Liveness::Statements, Liveness::NoStatement] {
        let start = utc_milliseconds(SystemTime::now());
        let lines = listen_lines(&admin, liveness, 100).await;
        let window = start..=utc_milliseconds(SystemTime::now());
        let times: Vec<&str> = lines.iter().map(|line| line_time(line)).collect();
        let in_order = times.windows(2).all(|pair| pair[0] <= pair[1]);
        let mut counted: Vec<((String, bool), usize)> = Vec::new();
        for line in &lines {
            let checked = checked(line, &window);
            match counted.last_mut() {
                Some((last, count)) if *last == checked => *count += 1,
                _ => counted.push((checked, 1)),
            }
        }
        runs.push((counted, in_order));
    }

    let lines = vec![
        (("listen_completed".to_owned(), true), 1),
        (("wake_notification".to_owned(), true), 100),
    ];
    assert_eq!(runs, [(lines.clone(), true), (lines, true)]);
}
