//! The maximum of the pool and the wait of a checkout (ADR 0114). The proxy counts the
//! connections outside the pool.

use std::future::Future;
use std::num::NonZeroU16;
use std::pin::pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::task::{Context, Wake, Waker};
use std::time::Duration;

use tokio::sync::Semaphore;

use super::tests::backend_identity;
use super::{ConnectionPool, DriverTask, Place};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::connection_counting_proxy::ConnectionCountingProxy;
use crate::{MaxConnections, PostgresProjectReader};

fn runtime_url() -> String {
    std::env::var("STORYOS_TEST_DATABASE_URL").expect("run through scripts/verify-project-scope.sh")
}

/// A store with `maximum` connections behind a proxy that counts them.
fn counted_store(maximum: u16) -> (PostgresProjectReader, ConnectionCountingProxy) {
    let proxy = ConnectionCountingProxy::new(&runtime_url());
    let maximum = MaxConnections::new(NonZeroU16::new(maximum).unwrap());
    let store = PostgresProjectReader::new(proxy.url()).with_max_connections(maximum);
    (store, proxy)
}

/// Polls `checkout` one time. True when it did not complete.
async fn pending<F: Future + Unpin>(checkout: &mut F) -> bool {
    tokio::select! {
        biased;
        _ = checkout => false,
        () = std::future::ready(()) => true,
    }
}

/// The output of `future`. A checkout that waits for a lost place stops here.
async fn within<T>(future: impl Future<Output = T>) -> T {
    tokio::time::timeout(Duration::from_secs(10), future)
        .await
        .expect("the checkout waited past its time limit")
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn below_the_maximum_a_checkout_opens_a_connection_and_then_takes_an_idle_one() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, connections) = counted_store(2);
    let first = within(store.connect()).await.unwrap();
    let second = within(store.connect()).await.unwrap();
    let mut opened = [
        backend_identity(&first).await,
        backend_identity(&second).await,
    ];
    let accepted_by_opens = connections.accepted();
    drop((first, second));

    let third = within(store.connect()).await.unwrap();
    let fourth = within(store.connect()).await.unwrap();
    let mut reused = [
        backend_identity(&third).await,
        backend_identity(&fourth).await,
    ];

    assert_ne!(opened[0], opened[1]);
    opened.sort();
    reused.sort();
    assert_eq!(
        (accepted_by_opens, reused, connections.accepted()),
        (2, opened, 2)
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_pool_keeps_each_returned_connection_up_to_its_maximum() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, connections) = counted_store(9);
    let mut opened = Vec::new();
    for _ in 0..9 {
        opened.push(within(store.connect()).await.unwrap());
    }
    drop(opened);

    let mut reused = Vec::new();
    for _ in 0..9 {
        reused.push(within(store.connect()).await.unwrap());
    }

    assert_eq!(connections.accepted(), 9);
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn at_the_maximum_checkouts_wait_and_get_the_returned_connections_in_their_order() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, connections) = counted_store(2);
    let first = within(store.connect()).await.unwrap();
    let second = within(store.connect()).await.unwrap();
    let first_backend = backend_identity(&first).await;
    let second_backend = backend_identity(&second).await;
    let mut earlier = pin!(store.connect());
    let mut later = pin!(store.connect());
    let both_wait = (pending(&mut earlier).await, pending(&mut later).await);

    drop(first);
    let earlier = within(earlier).await.unwrap();
    let later_still_waits = pending(&mut later).await;
    drop(second);
    let later = within(later).await.unwrap();

    assert_eq!(
        (
            both_wait,
            backend_identity(&earlier).await,
            later_still_waits,
            backend_identity(&later).await,
            connections.accepted(),
        ),
        ((true, true), first_backend, true, second_backend, 2)
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_waiting_checkout_that_finds_its_connection_closed_keeps_its_turn() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, connections) = counted_store(1);
    let terminator = within(PostgresProjectReader::new(runtime_url()).connect())
        .await
        .unwrap();
    let held = within(store.connect()).await.unwrap();
    let held_backend = backend_identity(&held).await;
    let mut earlier = pin!(store.connect());
    let mut later = pin!(store.connect());
    let both_wait = (pending(&mut earlier).await, pending(&mut later).await);

    // The connection comes back, and it closes before the earlier checkout runs again.
    drop(held);
    terminator
        .query_one("SELECT pg_terminate_backend($1)", &[&held_backend.0])
        .await
        .unwrap();
    within(async {
        while !super::lock(&store.pool.idle)
            .iter()
            .all(|driven| driven.client.is_closed())
        {
            tokio::task::yield_now().await;
        }
    })
    .await;
    let first = within(async {
        tokio::select! {
            biased;
            _ = &mut earlier => "earlier",
            _ = &mut later => "later",
        }
    })
    .await;

    assert_eq!(
        (both_wait, first, connections.accepted()),
        ((true, true), "earlier", 2)
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_failed_open_frees_its_place_at_once() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, connections) = counted_store(1);
    connections.refuse_new(true);
    let refused = within(store.connect()).await.is_err();
    connections.refuse_new(false);
    let held = within(store.connect()).await.unwrap();
    held.batch_execute("BEGIN").await.unwrap();
    let mut waiting = pin!(store.connect());
    let waits = pending(&mut waiting).await;
    // The connection in its transaction does not come back, so the waiting checkout gets its
    // place and opens a connection, and that open fails.
    connections.refuse_new(true);
    drop(held);
    let refused_after_wait = within(waiting).await.is_err();
    connections.refuse_new(false);
    let opened = within(store.connect()).await.is_ok();
    // An open that fails before a socket exists also frees its place: no listener is on the port.
    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let proxy_port = connections
        .url()
        .rsplit_once(':')
        .unwrap()
        .1
        .split_once('/')
        .unwrap()
        .0;
    let nowhere = PostgresProjectReader::new(connections.url().replacen(
        &format!(":{proxy_port}/"),
        &format!(":{port}/"),
        1,
    ))
    .with_max_connections(MaxConnections::new(NonZeroU16::MIN));
    let no_socket = (
        within(nowhere.connect()).await.is_err(),
        within(nowhere.connect()).await.is_err(),
    );

    assert_eq!(
        (
            refused,
            waits,
            refused_after_wait,
            opened,
            no_socket,
            connections.accepted()
        ),
        (true, true, true, true, (true, true), 4)
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_dropped_waiting_checkout_takes_no_connection_and_loses_no_place() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, connections) = counted_store(1);
    let held = within(store.connect()).await.unwrap();
    let held_backend = backend_identity(&held).await;
    let dropped_before_its_turn = {
        let mut dropped = pin!(store.connect());
        pending(&mut dropped).await
    };
    // The returned connection goes to this checkout, and its drop comes before it runs again.
    let mut dropped_after_its_turn = Box::pin(store.connect());
    let waits = pending(&mut dropped_after_its_turn).await;
    drop(held);
    drop(dropped_after_its_turn);

    let next = within(store.connect()).await.unwrap();

    assert_eq!(
        (
            dropped_before_its_turn,
            waits,
            backend_identity(&next).await,
            connections.accepted()
        ),
        (true, true, held_backend, 1)
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_checkout_dropped_during_its_open_closes_its_socket_and_frees_its_place() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, connections) = counted_store(1);
    connections.hold_new(true);
    let opening = tokio::spawn({
        let store = store.clone();
        async move { store.connect().await.map(drop) }
    });
    // The proxy sent the first message of the open on, and it holds the answer.
    within(async {
        while connections.answers_held() < 1 {
            tokio::task::yield_now().await;
        }
    })
    .await;
    let mut next = pin!(store.connect());
    let waits = pending(&mut next).await;

    // The open waits for the answer of the database, which the proxy holds.
    opening.abort();
    let cancelled = opening.await.unwrap_err().is_cancelled();
    // The drop of the open closes its socket and then frees the place, so the waiting checkout
    // opens the second connection.
    within(async {
        while connections.accepted() < 2 && pending(&mut next).await {
            tokio::task::yield_now().await;
        }
    })
    .await;
    connections.hold_new(false);
    let next = within(next).await.unwrap();
    let answered = next.query_one("SELECT 1", &[]).await.is_ok();

    assert_eq!(
        (
            waits,
            cancelled,
            answered,
            connections.most_open(),
            connections.accepted()
        ),
        (true, true, true, 1, 2)
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_connection_that_does_not_come_back_frees_its_place_at_once() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, connections) = counted_store(1);
    let in_transaction = within(store.connect()).await.unwrap();
    in_transaction.batch_execute("BEGIN").await.unwrap();
    let in_transaction_backend = backend_identity(&in_transaction).await;
    let mut after_transaction = pin!(store.connect());
    let waits_for_transaction = pending(&mut after_transaction).await;
    drop(in_transaction);
    let after_transaction = within(after_transaction).await.unwrap();
    let after_transaction_backend = backend_identity(&after_transaction).await;

    let terminator = within(PostgresProjectReader::new(runtime_url()).connect())
        .await
        .unwrap();
    terminator
        .query_one(
            "SELECT pg_terminate_backend($1)",
            &[&after_transaction_backend.0],
        )
        .await
        .unwrap();
    let refused = after_transaction.query_one("SELECT 1", &[]).await.is_err();
    within(async {
        while !after_transaction.is_closed() {
            tokio::task::yield_now().await;
        }
    })
    .await;
    let mut after_close = pin!(store.connect());
    let waits_for_close = pending(&mut after_close).await;
    drop(after_transaction);
    let after_close = within(after_close).await.unwrap();
    let after_close_backend = backend_identity(&after_close).await;

    // A connection that closes while it is idle also frees its place.
    drop(after_close);
    terminator
        .query_one("SELECT pg_terminate_backend($1)", &[&after_close_backend.0])
        .await
        .unwrap();
    within(async {
        while !super::lock(&store.pool.idle)
            .iter()
            .all(|driven| driven.client.is_closed())
        {
            tokio::task::yield_now().await;
        }
    })
    .await;
    let after_idle_close = within(store.connect()).await.unwrap();
    let after_idle_close_backend = backend_identity(&after_idle_close).await;

    assert_ne!(after_transaction_backend, in_transaction_backend);
    assert_ne!(after_close_backend, after_transaction_backend);
    assert_ne!(after_idle_close_backend, after_close_backend);
    assert_eq!(
        (
            waits_for_transaction,
            refused,
            waits_for_close,
            connections.accepted()
        ),
        (true, true, true, 4)
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_discarded_connection_closes_before_its_place_is_free() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, connections) = counted_store(1);
    // The task of the discarded connection runs on the runtime of another thread. That runtime
    // runs only when the test lets it, so the task cannot drop the connection before then.
    let (opened, discarded) = tokio::sync::oneshot::channel();
    let (run, may_run) = std::sync::mpsc::channel::<tokio::sync::oneshot::Receiver<()>>();
    let side_store = store.clone();
    let side = std::thread::spawn(move || {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let client = within(side_store.connect()).await.unwrap();
            client.batch_execute("BEGIN").await.unwrap();
            opened.send(client).ok().unwrap();
        });
        let end = may_run.recv().unwrap();
        runtime.block_on(end).unwrap();
    });
    let discarded = within(discarded).await.unwrap();

    // The client is in a transaction, so it does not come back. Its drop is on a thread with no
    // Tokio runtime.
    std::thread::spawn(move || drop(discarded)).join().unwrap();
    let free_before_the_close = store.pool.permits.available_permits();
    let mut next = pin!(store.connect());
    let waits = pending(&mut next).await;
    let (end, ended) = tokio::sync::oneshot::channel();
    run.send(ended).unwrap();
    let next = within(next).await.unwrap();
    let answered = next.query_one("SELECT 1", &[]).await.is_ok();
    end.send(()).unwrap();
    side.join().unwrap();

    assert_eq!(
        (
            free_before_the_close,
            waits,
            answered,
            connections.most_open(),
            connections.accepted()
        ),
        (0, true, true, 1, 2)
    );
}

/// A connection that keeps the free permits at its drop.
struct Connection {
    permits: Arc<Semaphore>,
    free_at_drop: Arc<AtomicUsize>,
}

impl Drop for Connection {
    fn drop(&mut self) {
        let free = self.permits.available_permits();
        self.free_at_drop.store(free, Ordering::SeqCst);
    }
}

#[test]
fn the_task_of_a_connection_drops_the_connection_while_its_permit_is_held() {
    let permits = Arc::new(Semaphore::new(1));
    let place = Place::default();
    *super::lock(&place) = Some(Arc::clone(&permits).try_acquire_owned().unwrap());
    let free_at_drop = Arc::new(AtomicUsize::new(usize::MAX));
    let connection = Connection {
        permits: Arc::clone(&permits),
        free_at_drop: Arc::clone(&free_at_drop),
    };
    let task = DriverTask {
        drive: Some(Box::pin(async move {
            let _connection = connection;
            std::future::pending::<()>().await;
        })),
        place: Some(place),
    };

    drop(task);

    assert_eq!(
        (
            free_at_drop.load(Ordering::SeqCst),
            permits.available_permits()
        ),
        (0, 1)
    );
}

/// A waker that keeps the number of idle connections of a pool at the wake.
struct IdleAtWake {
    pool: Arc<ConnectionPool>,
    idle: AtomicUsize,
}

impl Wake for IdleAtWake {
    fn wake(self: Arc<Self>) {
        self.wake_by_ref();
    }

    fn wake_by_ref(self: &Arc<Self>) {
        let idle = super::lock(&self.pool.idle).len();
        self.idle.store(idle, Ordering::SeqCst);
    }
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_returned_connection_is_idle_before_its_permit_is_free() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, _connections) = counted_store(1);
    let held = within(store.connect()).await.unwrap();
    let mut waiting = Box::pin(store.connect());
    let at_wake = Arc::new(IdleAtWake {
        pool: Arc::clone(&store.pool),
        idle: AtomicUsize::new(usize::MAX),
    });
    let waker = Waker::from(Arc::clone(&at_wake));
    let waits = waiting
        .as_mut()
        .poll(&mut Context::from_waker(&waker))
        .is_pending();

    // The free permit wakes the waiting checkout in the drop.
    drop(held);
    let next = within(waiting).await.is_ok();

    assert_eq!(
        (waits, at_wake.idle.load(Ordering::SeqCst), next),
        (true, 1, true)
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_checkout_that_goes_away_during_the_close_keeps_its_permit_until_the_task_ends() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, connections) = counted_store(1);
    let mut held = within(store.connect()).await.unwrap();
    let driven = held.client.take().unwrap();
    let permit = held.permit.take().unwrap();
    drop(held);
    let mut closing = Box::pin(super::Closing::new(driven, permit).closed());
    // The runtime of the test has one thread, so the task that `closed` stops cannot end before
    // the test polls again.
    let waits = pending(&mut closing).await;
    drop(closing);
    let free_at_drop = store.pool.permits.available_permits();
    let next = within(store.connect()).await.is_ok();

    assert_eq!(
        (
            waits,
            free_at_drop,
            next,
            connections.accepted(),
            connections.most_open()
        ),
        (true, 0, true, 2, 1)
    );
}
