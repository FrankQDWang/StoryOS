//! The Wake Notification on `storyos_work` (ADR 0112 section 2): the trigger of each table from
//! which the Worker claims, one test for each write that makes a row claimable at once, the
//! writes that make work due later, a rollback, and the idle turn of the Worker, also on
//! `storyos_run`. Test prefix lead `42`, and `411` and `412`.

use storyos_application::{
    DestinationRequest, MemoryCaptureSource, MemoryWorkOutcome, MemoryWorkScheduleStore as _,
    ModelProviderAdapter, ModelStreamSink, NoContractFaults, NoToolDestination, Observation,
    PassageIndexWorkStore as _, PreDispatchRefusal, PreparedRequest, ProjectScope,
};
use storyos_core::HOST_FAKE_EMBEDDING_REGISTRATION;
use storyos_worker::ModelDestination;

use std::time::Duration;

use crate::PostgresProjectReader;
use crate::listener_connection::{RUN_CHANNEL, WORK_CHANNEL, start_work_listener};
use crate::passage_index_work::{MarkedChapters, mark_passage_index_work};
use crate::shared_tests::agent_run_steering::{
    AuthorAction, AuthorAt, Moment, cancellation, queued, settle,
};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::chapter_capture_schedule::fixture;
use crate::shared_tests::command_sequence_agent_run::{create_agent_run_call, seed_run};
use crate::shared_tests::command_sequence_steer_agent_run::{STEER_AGENT_RUN, steering};
use crate::shared_tests::command_sequence_support::{issued, seed_project, stores};
use crate::shared_tests::delete_memory_entry::delete;
use crate::shared_tests::export_work::{admit_readable_export, remove_export_work_rows};
use crate::shared_tests::memory_capture::{park_queued_author_runs, project};
use crate::shared_tests::memory_consolidation_merge::seed;
use crate::shared_tests::memory_work_schedule::make_due;
use crate::shared_tests::model_gateway::{NoEmbeddings, claim_run};
use crate::shared_tests::passage_index_work::{configured, deploy};
use crate::shared_tests::project_embedding_binding::{FAKE, embedding_project};
use crate::shared_tests::wake_probe::{WakeProbe, park_work_of};
use crate::statement_cache::Client;

/// The tables from which the Worker claims: the claims of `claim_next_work` (readable export,
/// archive export, AgentRun, Memory work schedule and Chapter capture schedule) and of
/// `passage_index_step`.
const CLAIM_TABLES: [&str; 5] = [
    "human_readable_manuscript_export_operations",
    "project_export_operations",
    "agent_runs",
    "memory_work_schedules",
    "passage_index_work",
];

/// The tables of `CLAIM_TABLES` that have no trigger of `storyos.notify_storyos_work()` that fires
/// for an ordinary write.
async fn tables_without_work_trigger(admin: &Client) -> Vec<String> {
    admin
        .query(
            "SELECT claim.name FROM unnest($1::text[]) AS claim(name)
              WHERE NOT EXISTS (
                SELECT 1 FROM pg_trigger AS trigger
                  JOIN pg_class AS class ON class.oid = trigger.tgrelid
                  JOIN pg_namespace AS namespace ON namespace.oid = class.relnamespace
                 WHERE namespace.nspname = 'storyos' AND class.relname = claim.name
                   AND trigger.tgfoid = 'storyos.notify_storyos_work()'::regprocedure
                   AND trigger.tgenabled IN ('O', 'A') AND NOT trigger.tgisinternal)",
            &[&CLAIM_TABLES.as_slice()],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| row.get(/*idx*/ 0))
        .collect()
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_table_of_a_worker_claim_has_a_storyos_work_trigger() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (_store, admin) = stores().await;

    assert_eq!(
        tables_without_work_trigger(&admin).await,
        Vec::<String>::new()
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_trigger_guard_refuses_a_claim_table_with_no_trigger() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (_store, admin) = stores().await;
    admin
        .batch_execute(
            "BEGIN;
             DROP TRIGGER passage_index_work_storyos_work ON storyos.passage_index_work;
             ALTER TABLE storyos.agent_runs ENABLE REPLICA TRIGGER agent_runs_storyos_work;",
        )
        .await
        .unwrap();

    let refused = tables_without_work_trigger(&admin).await;
    admin.batch_execute("ROLLBACK").await.unwrap();

    assert_eq!(refused, ["agent_runs", "passage_index_work"]);
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_run_start_sends_a_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let call = create_agent_run_call(&store, /*base*/ 0x42a0).await;
    let mut probe = WakeProbe::listen().await;

    store
        .create_agent_run(&call.envelope, &call.input)
        .await
        .unwrap();

    let arrived = probe.arrived().await;
    park_work_of(&admin, &[&call.envelope.project_scope]).await;
    assert_eq!(arrived, [WORK_CHANNEL]);
}

/// The same write sends a Wake Notification when it commits, and none when it rolls back.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_transaction_that_rolls_back_sends_no_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, _chapter_id, run_id) = queued(&store, "423").await;
    park_queued_author_runs(&admin).await;
    let mut probe = WakeProbe::listen().await;
    let queue = |end: &str| {
        format!(
            "BEGIN;
             UPDATE storyos.agent_runs SET status = 'queued' WHERE run_id = '{run_id}';
             {end};"
        )
    };

    admin.batch_execute(&queue("ROLLBACK")).await.unwrap();
    let rolled_back = probe.arrived().await;
    admin.batch_execute(&queue("COMMIT")).await.unwrap();

    let committed = probe.arrived().await;
    park_work_of(&admin, &[&scope]).await;
    assert_eq!(
        (rolled_back, committed),
        (vec![], vec![WORK_CHANNEL.to_owned()])
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_steering_input_for_a_paused_run_sends_a_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let scope = seed_project(&store, "42f3").await;
    let run_id = uuid::Uuid::now_v7().to_string();
    seed_run(&admin, &scope, &run_id, "paused").await;
    let input = steering(&admin, &run_id, /*characters*/ 12).await;
    let call = issued(&store, &scope, 0x42f4, &STEER_AGENT_RUN, input).await;
    let mut probe = WakeProbe::listen().await;

    store
        .steer_agent_run(&call.envelope, &call.input)
        .await
        .unwrap();

    let arrived = probe.arrived().await;
    park_work_of(&admin, &[&scope]).await;
    assert_eq!(arrived, [WORK_CHANNEL]);
}

/// The author cancels while the request of RunStep 1 is out. The claim of the Worker and its
/// writes before the cancellation send none.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_cancellation_with_a_model_attempt_in_flight_sends_a_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, _, run_id) = queued(&store, "425").await;
    let cancel = Box::new(cancellation(&store, &scope, 0x42f1, &run_id).await);
    let author = AuthorAt::new(
        &store,
        Moment::DuringRequest(1),
        AuthorAction::Cancel(cancel),
    );
    let mut probe = WakeProbe::listen().await;

    let _fenced = settle(&store, &admin, &scope, &run_id, &author).await;

    let arrived = probe.arrived().await;
    park_work_of(&admin, &[&scope]).await;
    assert_eq!(arrived, [WORK_CHANNEL]);
}

/// The claim of a due Conversation row starts a capture: a new background Run.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_new_background_run_sends_a_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, _) = due_conversation(&store, &admin, "426").await;
    let mut probe = WakeProbe::listen().await;

    store.claim_due_memory_work().await.unwrap().unwrap();

    let arrived = probe.arrived().await;
    park_work_of(&admin, &[&scope]).await;
    assert_eq!(arrived, [WORK_CHANNEL]);
}

/// A Project of `prefix` with one completed Run of the author, and its Conversation row due now.
async fn due_conversation(
    store: &PostgresProjectReader,
    admin: &Client,
    prefix: &str,
) -> (ProjectScope, String) {
    let (scope, _, source) = project(store, admin, prefix).await;
    let MemoryCaptureSource::Conversation {
        conversation_id, ..
    } = source
    else {
        unreachable!("the source of a Run of the author is its Conversation")
    };
    make_due(admin, &conversation_id).await;
    (scope, conversation_id)
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_background_run_that_gives_way_sends_a_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, _) = due_conversation(&store, &admin, "427").await;
    let claimed = store.claim_due_memory_work().await.unwrap().unwrap();
    let MemoryWorkOutcome::Started(capture) = claimed.outcome else {
        unreachable!("the due row starts a capture")
    };
    let claim = claim_run(&admin, scope.clone(), capture.run_id).await;
    let mut probe = WakeProbe::listen().await;
    let mut run_probe = WakeProbe::listen_to(RUN_CHANNEL).await;

    store.give_back(&claim).await.unwrap();

    let arrived = [probe.arrived().await, run_probe.arrived().await];
    park_work_of(&admin, &[&scope]).await;
    assert_eq!(arrived, [[WORK_CHANNEL], [RUN_CHANNEL]]);
}

/// The delete of a character entry of the Project makes the intent pass of the Project due now
/// (ADR 0101 section 4).
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_memory_entry_delete_that_makes_the_intent_pass_due_sends_a_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let scope = seed_project(&store, "42f5").await;
    let rows = [
        (1, "character", "chapter", "林舟"),
        (2, "character", "author_request", "林舟"),
    ];
    seed(&admin, &scope, &rows).await;
    let entry_id = uuid_of(&admin, &format!("{}:2", scope.project_id.as_ref())).await;
    let mut probe = WakeProbe::listen().await;

    delete(&store, &scope, 0x42f6, &entry_id, 1).await.unwrap();

    let arrived = probe.arrived().await;
    park_work_of(&admin, &[&scope]).await;
    assert_eq!(arrived, [WORK_CHANNEL]);
}

/// The id that the seed of Memory entries gives to `key`.
async fn uuid_of(admin: &Client, key: &str) -> String {
    admin
        .query_one("SELECT md5($1)::uuid::text", &[&key])
        .await
        .unwrap()
        .get(/*idx*/ 0)
}

/// A Chapter capture settles after the Chapter changed. The commit with the quiet time of 1 hour,
/// and the capture start with the interval of 6 hours, are before the settlement, so the row of
/// the Chapter is due at once.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_chapter_row_due_at_the_capture_settlement_sends_a_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (f, chapter_a, _fog) = fixture("429", 0x4200, &["潮水。"]).await;
    let capture = f.start_capture(&chapter_a).await;
    f.edit((1, 0x4203), &chapter_a, &["雨。"]).await;
    let moved = "UPDATE storyos.authoritative_commits
                    SET committed_at = committed_at - interval '8 hours'
                  WHERE project_id = $1::text::uuid;
                 UPDATE storyos.memory_captures
                    SET started_at = started_at - interval '7 hours'
                  WHERE project_id = $1::text::uuid";
    let project_id = f.scope.project_id.as_ref();
    for statement in moved.split_inclusive(';') {
        f.admin.execute(statement, &[&project_id]).await.unwrap();
    }
    park_queued_author_runs(&f.admin).await;
    let mut probe = WakeProbe::listen().await;

    f.run_capture(&capture).await;

    let arrived = probe.arrived().await;
    park_work_of(&f.admin, &[&f.scope]).await;
    assert_eq!(arrived, [WORK_CHANNEL]);
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_memory_work_row_due_later_sends_no_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let scope = seed_project(&store, "42f7").await;
    let mut probe = WakeProbe::listen().await;
    let later = std::time::SystemTime::now() + std::time::Duration::from_secs(3600);

    admin.batch_execute("BEGIN").await.unwrap();
    crate::memory_work_schedule::mark_intent_pass_due(&admin, &scope, later)
        .await
        .unwrap();
    admin.batch_execute("COMMIT").await.unwrap();

    let arrived = probe.arrived().await;
    park_work_of(&admin, &[&scope]).await;
    assert_eq!(arrived, Vec::<String>::new());
}

/// The Live mark of a new embedding binding, the rebuild of the index, and the mark of a change
/// with its quiet time.
pub(crate) async fn index_marks(admin: &Client, scope: &ProjectScope, marks: MarkedChapters<'_>) {
    admin.batch_execute("BEGIN").await.unwrap();
    deploy(admin).await;
    mark_passage_index_work(admin, scope, marks).await.unwrap();
    admin.batch_execute("COMMIT").await.unwrap();
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_live_passage_index_mark_sends_a_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = configured().await;
    let (scope, _, _) = embedding_project(&store, &admin, ["42b", "42c"], FAKE).await;
    let mut probe = WakeProbe::listen().await;

    index_marks(&admin, &scope, MarkedChapters::Live).await;

    let arrived = probe.arrived().await;
    park_work_of(&admin, &[&scope]).await;
    assert_eq!(arrived, [WORK_CHANNEL]);
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_passage_index_mark_with_a_quiet_time_sends_no_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = configured().await;
    let (scope, chapter_id, _) = embedding_project(&store, &admin, ["42d", "42e"], FAKE).await;
    let mut probe = WakeProbe::listen().await;

    index_marks(&admin, &scope, MarkedChapters::Changed(&[&chapter_id])).await;

    let arrived = probe.arrived().await;
    park_work_of(&admin, &[&scope]).await;
    assert_eq!(arrived, Vec::<String>::new());
}

/// The Projects in which the Live mark of the rebuild makes a row claimable: a Project with a
/// Run, the binding of the deployed Embedding Registration `$1`, and a Chapter that is not removed
/// and has no work row with a running lease.
const REBUILD_CLAIMABLE: &str = "
    SELECT count(*) FROM (SELECT DISTINCT owner_user_id, project_id FROM storyos.agent_runs) AS p
     WHERE (SELECT b.embedding_registration_revision::text
              FROM storyos.project_external_use_binding_revisions AS b
             WHERE (b.owner_user_id, b.project_id) = (p.owner_user_id, p.project_id)
               AND b.embedding_registration_revision IS NOT NULL
             ORDER BY b.project_model_use_binding_revision DESC LIMIT 1) = $1
       AND EXISTS (
         SELECT 1 FROM storyos.manuscript_objects AS c
          WHERE (c.owner_user_id, c.project_id) = (p.owner_user_id, p.project_id)
            AND c.object_kind = 'chapter'
            AND NOT EXISTS (SELECT 1 FROM storyos.chapter_removal_decisions AS r
                             WHERE (r.owner_user_id, r.project_id, r.chapter_id)
                                 = (c.owner_user_id, c.project_id, c.manuscript_object_id))
            AND NOT EXISTS (SELECT 1 FROM storyos.passage_index_work AS w
                             WHERE (w.owner_user_id, w.project_id, w.chapter_id)
                                 = (c.owner_user_id, c.project_id, c.manuscript_object_id)
                               AND w.lease_expires_at > clock_timestamp()))";

/// The rebuild commits one transaction for each Project. Each Project in which it makes a row
/// claimable sends one Wake Notification. The count comes before the rebuild, and the two
/// Projects of the test are in it. Each running lease stays running through the rebuild, so the
/// count does not change. The lease of the third Project would end before the rebuild. The
/// rebuild marks each of the three Projects.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_rebuild_of_the_passage_index_sends_a_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = configured().await;
    let first = embedding_project(&store, &admin, ["421", "422"], FAKE)
        .await
        .0;
    let second = embedding_project(&store, &admin, ["411", "412"], FAKE)
        .await
        .0;
    let (leased, chapter_id, _) = embedding_project(&store, &admin, ["413", "414"], FAKE).await;
    index_marks(&admin, &leased, MarkedChapters::Changed(&[&chapter_id])).await;
    let ends_soon = "UPDATE storyos.passage_index_work
                        SET claim_generation = claim_generation + 1,
                            fence_token = claim_generation + 1,
                            lease_expires_at = clock_timestamp() + interval '1 second'
                      WHERE project_id = $1::text::uuid";
    let project_id = leased.project_id.as_ref();
    admin.execute(ends_soon, &[&project_id]).await.unwrap();
    let running = "UPDATE storyos.passage_index_work
                      SET lease_expires_at = clock_timestamp() + interval '1 hour'
                    WHERE lease_expires_at > clock_timestamp()";
    admin.execute(running, &[]).await.unwrap();
    let admin = &admin;
    let revision = HOST_FAKE_EMBEDDING_REGISTRATION.revision;
    let claimable = admin
        .query_one(REBUILD_CLAIMABLE, &[&revision])
        .await
        .unwrap();
    let claimable = usize::try_from(claimable.get::<_, i64>(/*idx*/ 0)).unwrap();
    let generation = "SELECT sum(mark_generation)::bigint FROM storyos.passage_index_work
                       WHERE project_id = $1::text::uuid";
    let marks = |scope: &ProjectScope| {
        let project_id = scope.project_id.as_ref().to_owned();
        async move {
            let row = admin.query_one(generation, &[&project_id]).await.unwrap();
            row.get::<_, i64>(/*idx*/ 0)
        }
    };
    let projects = [&first, &second, &leased];
    let mut before = Vec::new();
    for project in projects {
        before.push(marks(project).await);
    }
    let snapshot = "CREATE TEMPORARY TABLE marks_before AS
                    SELECT project_id, chapter_id, mark_generation FROM storyos.passage_index_work";
    admin.batch_execute(snapshot).await.unwrap();
    let mut probe = WakeProbe::listen().await;
    tokio::time::sleep(Duration::from_millis(1100)).await;

    store.mark_each_passage_index_work().await.unwrap();

    let mut rose = Vec::new();
    for (project, before) in projects.into_iter().zip(before) {
        rose.push(marks(project).await > before);
    }
    assert_eq!((claimable >= 2, rose), (true, vec![true; 3]));
    let arrived = probe.arrived().await;
    park_work_of(admin, &projects).await;
    // The rebuild also marks the rows of the Projects of other tests.
    let marked = "UPDATE storyos.passage_index_work AS work
                     SET not_before = clock_timestamp() + interval '1 day'
                   WHERE NOT EXISTS (SELECT 1 FROM marks_before AS b
                                      WHERE (b.project_id, b.chapter_id, b.mark_generation)
                                          = (work.project_id, work.chapter_id, work.mark_generation));
                  DROP TABLE marks_before";
    admin.batch_execute(marked).await.unwrap();
    assert_eq!(arrived, vec![WORK_CHANNEL; claimable]);
}

/// The model destination of a Worker that serves no Model Registration, so that its turns claim
/// no Run of another test.
struct NoModelKinds;

impl ModelProviderAdapter for NoModelKinds {
    const ADAPTERS: &'static [storyos_core::ModelAdapter] = &[];
    type Prepared = std::convert::Infallible;

    async fn prepare(
        &self,
        _request: &DestinationRequest,
    ) -> Result<PreparedRequest<Self::Prepared>, PreDispatchRefusal> {
        Err(PreDispatchRefusal::CredentialUnavailable)
    }

    async fn exchange(
        &self,
        prepared: Self::Prepared,
        _sink: &mut impl ModelStreamSink,
    ) -> Observation {
        match prepared {}
    }
}

/// The URL of the Worker in the test, with an application name, so that the admin connection
/// finds its sessions.
fn worker_url() -> String {
    let runtime_url = std::env::var("STORYOS_TEST_DATABASE_URL")
        .expect("run through scripts/verify-project-scope.sh");
    let separator = if runtime_url.contains('?') { '&' } else { '?' };
    format!("{runtime_url}{separator}application_name=storyos_worker_test")
}

/// Whether the Worker in the test waits: its listener connection completed `LISTEN`, the Worker
/// started a statement after the connect of the listener and after `$1`, and no session of the
/// Worker sent a statement for 1 second.
const WORKER_WAITS: &str = "
    SELECT coalesce(count(*) FILTER (WHERE listener) = 1
             AND bool_and(state = 'idle' AND state_change < clock_timestamp() - interval '1 second')
             AND max(query_start) FILTER (WHERE NOT listener)
                 > greatest(max(backend_start) FILTER (WHERE listener), $1::text::timestamptz),
           false)
      FROM (SELECT state, state_change, query_start, backend_start,
                   query IN ('LISTEN storyos_work', 'SELECT pg_notification_queue_usage()') AS listener
              FROM pg_stat_activity WHERE application_name = 'storyos_worker_test') AS session";

/// Waits until the Worker in the test waits after a turn that started after `after`. A Worker
/// that never turns, or that does not wait, stops the test after 10 seconds.
async fn worker_waits(admin: &Client, after: &str) {
    let waits = async {
        while !admin
            .query_one(WORKER_WAITS, &[&after])
            .await
            .unwrap()
            .get::<_, bool>(/*idx*/ 0)
        {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(10), waits)
        .await
        .expect("the Worker reaches its wait");
}

/// ADR 0112 section 4 and parent D1: the Worker of the binary and of the Server
/// (`start_work_listener` and `storyos_worker::run`) waits while idle. The Wake Notification of an
/// export request wakes it at once, much before its turn after 30 seconds. Its turns send no Wake
/// Notification, so it reaches its wait again, and the next request wakes it again.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_idle_worker_wakes_at_an_export_request_and_reaches_its_wait_again() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    remove_export_work_rows(&admin).await;
    let not_due = "UPDATE storyos.memory_work_schedules SET due_at = NULL WHERE due_at IS NOT NULL";
    admin.execute(not_due, &[]).await.unwrap();
    let scope = seed_project(&store, "42f8").await;
    let destination = ModelDestination {
        adapter: NoModelKinds,
        observer: NoContractFaults,
        tools: NoToolDestination,
        embeddings: NoEmbeddings,
    };
    let url = worker_url();
    let wake = start_work_listener(&url);
    let worker = tokio::spawn(storyos_worker::run(
        PostgresProjectReader::new(url),
        destination,
        wake,
    ));
    worker_waits(&admin, "-infinity").await;
    let mut probe = WakeProbe::listen().await;

    // The second request settles only when the Worker took its next turn after the first
    // settlement and then waited again.
    for _ in 0..2 {
        let now = admin.query_one("SELECT clock_timestamp()::text", &[]).await;
        let requested_at: String = now.unwrap().get(/*idx*/ 0);
        let requested = tokio::time::Instant::now();
        let export_id = admit_readable_export(&store, &scope).await;
        let settled = "SELECT settled_result IS NOT NULL
                         FROM storyos.human_readable_manuscript_export_operations
                        WHERE export_id = $1::text::uuid";
        while !admin
            .query_one(settled, &[&export_id])
            .await
            .unwrap()
            .get::<_, bool>(/*idx*/ 0)
        {
            assert!(
                requested.elapsed() < Duration::from_secs(5),
                "the Worker woke"
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        worker_waits(&admin, &requested_at).await;
    }
    let running = !worker.is_finished();
    worker.abort();

    assert_eq!(
        (running, probe.arrived().await),
        (true, vec![WORK_CHANNEL.to_owned(); 2])
    );
}

/// ADR 0112 section 2: a turn of the Worker that finds no work changes no row, so it sends no Wake
/// Notification on `storyos_run`.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_worker_turn_that_finds_no_work_sends_no_run_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    remove_export_work_rows(&admin).await;
    let not_due = "UPDATE storyos.memory_work_schedules SET due_at = NULL WHERE due_at IS NOT NULL";
    admin.execute(not_due, &[]).await.unwrap();
    let destination = ModelDestination {
        adapter: NoModelKinds,
        observer: NoContractFaults,
        tools: NoToolDestination,
        embeddings: NoEmbeddings,
    };
    let mut probe = WakeProbe::listen_to(RUN_CHANNEL).await;

    storyos_worker::run_once(&store, &destination)
        .await
        .unwrap();

    assert_eq!(probe.arrived().await, Vec::<String>::new());
}
