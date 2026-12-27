//! The count of waits of the client in the test build (#2061).
//!
//! A wait is a request that the task sends while no earlier request of the task waits for its
//! answer: the code read each earlier answer before it sent this request. Requests that the task
//! sends together, with no read of an answer between them, are one wait. The order of the program
//! gives this count, so it is the same in each run.

use std::cell::Cell;
use std::future::Future;

#[derive(Default)]
struct Count {
    waits: Cell<usize>,
    unanswered: Cell<usize>,
    /// The task read an answer of the present wait.
    answered: Cell<bool>,
    /// The times that the task sent requests after such an answer, with another one unanswered.
    late: Cell<usize>,
}

tokio::task_local! {
    static COUNT: Count;
}

/// Runs `future` and gives its result with the count of its waits.
pub(crate) async fn counted<T>(future: impl Future<Output = T>) -> (T, usize) {
    COUNT
        .scope(Count::default(), async {
            let result = future.await;
            (result, COUNT.with(|count| count.waits.get()))
        })
        .await
}

/// As [`counted`], for a command that sends its statements in groups: each request of a group goes
/// before the first answer of the group. A later request is a wait that the count does not show, so
/// it fails the test.
pub(crate) async fn counted_groups<T>(future: impl Future<Output = T>) -> (T, usize) {
    COUNT
        .scope(Count::default(), async {
            let result = future.await;
            COUNT.with(|count| {
                assert_eq!(
                    count.late.get(),
                    0,
                    "a request waited for an answer of its group"
                );
                (result, count.waits.get())
            })
        })
        .await
}

/// As [`counted`], with the waits inside a group: the round trips of the client at most.
pub(crate) async fn counted_round_trips<T>(future: impl Future<Output = T>) -> (T, usize) {
    COUNT
        .scope(Count::default(), async {
            let result = future.await;
            let trips = COUNT.with(|count| count.waits.get() + count.late.get());
            (result, trips)
        })
        .await
}

/// Counts one request that the task sends. The request has its answer when the result drops.
pub(crate) fn sent() -> Answer {
    let counted = COUNT
        .try_with(|count| {
            if count.unanswered.get() == 0 {
                count.waits.set(count.waits.get() + 1);
                count.answered.set(false);
            } else if count.answered.replace(false) {
                count.late.set(count.late.get() + 1);
            }
            count.unanswered.set(count.unanswered.get() + 1);
        })
        .is_ok();
    Answer { counted }
}

/// The answer of one counted request.
pub(crate) struct Answer {
    counted: bool,
}

impl Drop for Answer {
    fn drop(&mut self) {
        if self.counted {
            let _outside = COUNT.try_with(|count| {
                count.unanswered.set(count.unanswered.get() - 1);
                count.answered.set(true);
            });
        }
    }
}
