//! Test triggers and hidden columns that fail one statement of a command with a known SQLSTATE, to
//! prove that a group of statements sent together gives the error of its failed statement (#2065).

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
    let trigger = Trigger {
        name: "storyos_issue_2065_fail",
        event: &format!("BEFORE {event} ON {table}"),
        when,
        action: "RAISE EXCEPTION 'storyos_issue_2065_fail' USING ERRCODE = 'check_violation';",
    };
    trigger.during(admin, body).await
}

/// Runs `body` while each update of a row of `table` for which `when` is true changes no row.
pub(crate) async fn with_skipped_update<T>(
    admin: &Client,
    table: &str,
    when: &str,
    body: impl Future<Output = T>,
) -> T {
    let trigger = Trigger {
        name: "storyos_skip_update",
        event: &format!("BEFORE UPDATE ON {table}"),
        when,
        action: "RETURN NULL;",
    };
    trigger.during(admin, body).await
}

/// Runs `body` while each insert into `storyos.project_snapshots` for which `when` is true hides the
/// column `column` of `table` for the rest of its transaction. So a read after the writes of a
/// command fails with `undefined_column`, and the writes of the same column do not.
pub(crate) async fn with_column_hidden_after_the_snapshot<T>(
    admin: &Client,
    (table, column): (&str, &str),
    when: &str,
    body: impl Future<Output = T>,
) -> T {
    let trigger = Trigger {
        name: "storyos_hide_column",
        event: "AFTER INSERT ON storyos.project_snapshots",
        when,
        action: &format!(
            "ALTER TABLE {table} RENAME COLUMN {column} TO storyos_hidden; RETURN NULL;"
        ),
    };
    trigger.during(admin, body).await
}

/// Runs `body` while the column `column` of `table` has another name, so each statement that names
/// it fails with `undefined_column`.
pub(crate) async fn with_hidden_column<T>(
    admin: &Client,
    (table, column): (&str, &str),
    body: impl Future<Output = T>,
) -> T {
    let rename = async |from: &str, to: &str| {
        let sql = format!("ALTER TABLE {table} RENAME COLUMN {from} TO {to}");
        admin.batch_execute(&sql).await.unwrap();
    };
    rename(column, "storyos_hidden").await;
    let result = caught(body).await;
    rename("storyos_hidden", column).await;
    result.unwrap_or_else(|panic| std::panic::resume_unwind(panic))
}

/// A trigger of a test, with a function of the same name.
struct Trigger<'a> {
    name: &'a str,
    event: &'a str,
    when: &'a str,
    action: &'a str,
}

impl Trigger<'_> {
    /// Runs `body` while the trigger exists. A panic of `body` also removes it.
    async fn during<T>(&self, admin: &Client, body: impl Future<Output = T>) -> T {
        let Self {
            name,
            event,
            when,
            action,
        } = self;
        // The drop of the function also drops its trigger.
        let remove = format!("DROP FUNCTION IF EXISTS public.{name}() CASCADE");
        admin
            .batch_execute(&format!(
                "{remove};
                 CREATE FUNCTION public.{name}() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
                 AS $$ BEGIN {action} END $$;
                 CREATE TRIGGER {name} {event}
                 FOR EACH ROW WHEN ({when}) EXECUTE FUNCTION public.{name}();"
            ))
            .await
            .unwrap();
        let result = caught(body).await;
        admin.batch_execute(&remove).await.unwrap();
        result.unwrap_or_else(|panic| std::panic::resume_unwind(panic))
    }
}

/// The output of `body`, or its panic. The box keeps the future of a nested use small on the stack.
async fn caught<T>(body: impl Future<Output = T>) -> std::thread::Result<T> {
    let mut body = Box::pin(body);
    std::future::poll_fn(|context| {
        let poll = std::panic::AssertUnwindSafe(|| body.as_mut().poll(context));
        match std::panic::catch_unwind(poll) {
            Ok(poll) => poll.map(Ok),
            Err(panic) => std::task::Poll::Ready(Err(panic)),
        }
    })
    .await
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
