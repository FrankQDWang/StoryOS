//! The put-back of a row with no Project scope that a store test changes.

use std::future::Future;

/// Runs `body`, then `put_back`, also when `body` fails, and then gives the failure of `body`.
pub(crate) async fn put_back_after(
    body: impl Future<Output = ()> + Send + 'static,
    put_back: impl Future<Output = ()>,
) {
    let outcome = tokio::spawn(body).await;
    put_back.await;
    if let Err(failure) = outcome {
        std::panic::resume_unwind(failure.into_panic());
    }
}
