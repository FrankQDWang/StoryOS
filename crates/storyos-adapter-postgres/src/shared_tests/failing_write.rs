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
    let event = format!("BEFORE {event} ON {table}");
    let action = "RAISE EXCEPTION 'storyos_issue_2065_fail' USING ERRCODE = 'check_violation';";
    let trigger = ["storyos_issue_2065_fail", &event, when, action];
    with_trigger(admin, trigger, body).await
}

/// Runs `body` while each update of a row of `table` for which `when` is true changes no row.
pub(crate) async fn with_skipped_update<T>(
    admin: &Client,
    table: &str,
    when: &str,
    body: impl Future<Output = T>,
) -> T {
    let event = format!("BEFORE UPDATE ON {table}");
    let trigger = ["storyos_skip_update", &event, when, "RETURN NULL;"];
    with_trigger(admin, trigger, body).await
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
    let event = "AFTER INSERT ON storyos.project_snapshots";
    let action =
        format!("ALTER TABLE {table} RENAME COLUMN {column} TO storyos_hidden; RETURN NULL;");
    with_trigger(admin, ["storyos_hide_column", event, when, &action], body).await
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

/// Moves the counters of the Project between the read of a command and its write of them.
pub(crate) const MOVES_THE_COUNTERS: [&str; 4] = [
    "storyos_move_counters",
    "BEFORE INSERT ON storyos.domain_receipts",
    "true",
    "UPDATE storyos.scope_counters SET author_action_sequence = author_action_sequence + 1
      WHERE project_id = NEW.project_id;
     RETURN NEW;",
];

/// Runs `body` while a trigger exists, with a function of the same name. A panic of `body` also
/// removes it.
pub(crate) async fn with_trigger<T>(
    admin: &Client,
    [name, event, when, action]: [&str; 4],
    body: impl Future<Output = T>,
) -> T {
    // The drop of the function also drops its trigger.
    let remove = format!("DROP FUNCTION IF EXISTS public.{name}() CASCADE");
    let kind = if event.contains("DEFERRABLE") {
        "CONSTRAINT TRIGGER"
    } else {
        "TRIGGER"
    };
    admin
        .batch_execute(&format!(
            "{remove};
             CREATE FUNCTION public.{name}() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
             AS $$ BEGIN {action} END $$;
             CREATE {kind} {name} {event}
             FOR EACH ROW WHEN ({when}) EXECUTE FUNCTION public.{name}();"
        ))
        .await
        .unwrap();
    let result = caught(body).await;
    admin.batch_execute(&remove).await.unwrap();
    result.unwrap_or_else(|panic| std::panic::resume_unwind(panic))
}

/// Runs `body` while the sequence `public.{name}` exists, and gives the count of its calls. A
/// sequence keeps its value after a rollback. A panic of `body` also removes it.
pub(crate) async fn with_sequence<T>(
    admin: &Client,
    name: &str,
    body: impl Future<Output = T>,
) -> (T, i64) {
    let remove = format!("DROP SEQUENCE IF EXISTS public.{name}");
    let create = format!("{remove}; CREATE SEQUENCE public.{name}");
    admin.batch_execute(&create).await.unwrap();
    let result = caught(body).await;
    let calls = format!("SELECT CASE WHEN is_called THEN last_value ELSE 0 END FROM public.{name}");
    let calls = admin.query_one(&calls, &[]).await;
    admin.batch_execute(&remove).await.unwrap();
    let result = result.unwrap_or_else(|panic| std::panic::resume_unwind(panic));
    (result, calls.unwrap().get(/*idx*/ 0))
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
