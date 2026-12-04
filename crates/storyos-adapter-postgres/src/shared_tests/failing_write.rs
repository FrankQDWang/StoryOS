//! A test trigger that fails the writes of one table with a known SQLSTATE, to prove that a group
//! of statements sent together gives the error of its failed statement (#2065).

use crate::statement_cache::Client;

/// The SQLSTATE of each failed write: `check_violation`.
pub(crate) const FAILED_WRITE: tokio_postgres::error::SqlState =
    tokio_postgres::error::SqlState::CHECK_VIOLATION;

/// Runs `body` while each `event` (`INSERT` or `UPDATE`) of a row of `table` for which `when` is
/// true fails with [`FAILED_WRITE`]. `when` is the condition of the trigger, on `NEW`.
pub(crate) async fn with_failing_write<T>(
    admin: &Client,
    table: &str,
    event: &str,
    when: &str,
    body: impl Future<Output = T>,
) -> T {
    remove(admin).await;
    admin
        .batch_execute(&format!(
            "CREATE FUNCTION public.storyos_issue_2065_fail() RETURNS trigger LANGUAGE plpgsql AS $$
             BEGIN
               RAISE EXCEPTION 'storyos_issue_2065_fail' USING ERRCODE = 'check_violation';
             END $$;
             CREATE TRIGGER storyos_issue_2065_fail BEFORE {event} ON {table}
             FOR EACH ROW WHEN ({when}) EXECUTE FUNCTION public.storyos_issue_2065_fail();"
        ))
        .await
        .unwrap();
    let result = body.await;
    remove(admin).await;
    result
}

// The drop of the function also drops its trigger.
async fn remove(admin: &Client) {
    admin
        .batch_execute("DROP FUNCTION IF EXISTS public.storyos_issue_2065_fail() CASCADE")
        .await
        .unwrap();
}

/// The SQLSTATE of the database error in `error` and its sources.
pub(crate) fn sqlstate(
    error: &(dyn std::error::Error + 'static),
) -> Option<tokio_postgres::error::SqlState> {
    let mut source = Some(error);
    while let Some(error) = source {
        if let Some(code) = error
            .downcast_ref::<tokio_postgres::Error>()
            .and_then(tokio_postgres::Error::code)
        {
            return Some(code.clone());
        }
        source = error.source();
    }
    None
}
