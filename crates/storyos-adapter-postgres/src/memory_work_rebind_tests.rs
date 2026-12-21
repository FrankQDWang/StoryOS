//! Issue 2522: the start of a background Run is refused on a route that does not admit a Create
//! submission, and the Run of the author that binds a new route makes the rows due again. A Run
//! of the author that does not complete makes the empty row of its Conversation due, except after
//! a capture that failed or stopped at its step limit.

use serde_json::{Value, json};
use storyos_application::{
    ConversationSelection, MemoryCaptureSource, MemoryWorkOutcome, MemoryWorkScheduleStore,
    MemoryWorkSource, ProjectScope,
};
use storyos_core::{AGENT_PLAN_REGISTRATION, CaptureRefusal, HOST_FAKE_TOOL_LOOP_REGISTRATION};

use crate::PostgresProjectReader;
use crate::intent_pass::tests::{change, character, consolidate};
use crate::shared_tests::agent_run_finish_rule::complete;
use crate::shared_tests::agent_run_steering::cancellation;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::memory_capture::run_capture;
use crate::shared_tests::memory_consolidation::{capture, scripted, start_pass};
use crate::shared_tests::memory_work_schedule::{due, make_due};
use crate::shared_tests::model_gateway::Admission;
use crate::shared_tests::model_registration::keeping_agent_plan_head;
use crate::statement_cache::Client;

/// The Agent Plan Registration of the instance that the upgrade to `fa38` removed (ADR 0144).
const REMOVED_HEAD: &str = "018f0000-0000-7001-8000-00000000fa36";

/// The most claims that one step of a test expects.
const CLAIMS_MAX: usize = 8;

/// Makes `REMOVED_HEAD` the head Registration of the Agent Plan adapter, as on the instance before
/// the upgrade. The build does not know it.
async fn make_removed_head_current(admin: &Client) {
    admin
        .execute(
            "INSERT INTO storyos.model_registration_heads (model_kind, model_registration_revision)
             VALUES ('volcengine_agent_plan_responses', $1::text::uuid)
             ON CONFLICT (model_kind)
             DO UPDATE SET model_registration_revision = EXCLUDED.model_registration_revision",
            &[&REMOVED_HEAD],
        )
        .await
        .unwrap();
}

/// Writes the Registration `REMOVED_HEAD`, binds the Project to it, and makes it the head.
async fn bind_removed_head(admin: &Client, scope: &ProjectScope) {
    let profile = &storyos_core::AGENT_PLAN_CAPABILITY_PROFILE;
    admin
        .execute(
            "INSERT INTO storyos.model_capability_profiles (capability_profile_revision, profile)
             VALUES ($1, $2::text::jsonb) ON CONFLICT DO NOTHING",
            &[&profile.revision, &serde_json::to_string(profile).unwrap()],
        )
        .await
        .unwrap();
    admin
        .execute(
            "INSERT INTO storyos.model_registration_revisions
               (model_registration_revision, model_kind, api_surface, provider_model_id,
                capability_profile_revision)
             VALUES ($1::text::uuid, 'volcengine_agent_plan_responses', $2,
                     'doubao-seed-2-1-pro-260915', $3)
             ON CONFLICT DO NOTHING",
            &[
                &REMOVED_HEAD,
                &AGENT_PLAN_REGISTRATION.api_surface,
                &profile.revision,
            ],
        )
        .await
        .unwrap();
    // The earlier Runs of the Project reference the binding with its Registration, so one
    // statement changes both, and the foreign keys hold at its end.
    admin
        .execute(
            "WITH runs AS (
                 UPDATE storyos.agent_runs SET model_registration_revision = $2::text::uuid
                  WHERE project_id = $1::text::uuid)
             UPDATE storyos.project_external_use_binding_revisions
                SET model_registration_revision = $2::text::uuid
              WHERE project_id = $1::text::uuid",
            &[&scope.project_id.as_ref(), &REMOVED_HEAD],
        )
        .await
        .unwrap();
    make_removed_head_current(admin).await;
}

/// Claims each due row, at most `CLAIMS_MAX`, and returns each source and outcome in order. The
/// next claim finds no due row. `conversations` names the Conversations of the Project.
async fn claim_each(
    store: &PostgresProjectReader,
    scope: &ProjectScope,
    conversations: &[(&str, &str)],
) -> Vec<(String, String)> {
    let mut claimed = Vec::new();
    for _ in 0..CLAIMS_MAX {
        let Some(work) = store.claim_due_memory_work().await.unwrap() else {
            break;
        };
        assert_eq!(&work.project_scope, scope);
        let source = match &work.source {
            MemoryWorkSource::Conversation(id) => {
                let (_, name) = conversations.iter().find(|(known, _)| known == id).unwrap();
                format!("conversation {name}")
            }
            MemoryWorkSource::Chapter(_) => "chapter".to_owned(),
            MemoryWorkSource::Project => "consolidation".to_owned(),
            MemoryWorkSource::ProjectIntents => "intent_pass".to_owned(),
        };
        let outcome = match work.outcome {
            MemoryWorkOutcome::Started(_)
            | MemoryWorkOutcome::PassStarted(_)
            | MemoryWorkOutcome::IntentPassStarted(_) => "started".to_owned(),
            MemoryWorkOutcome::Skipped(skip) => skip.label().to_owned(),
            MemoryWorkOutcome::PassSkipped(skip) => skip.label().to_owned(),
            MemoryWorkOutcome::ChapterSkipped(skip) => skip.label().to_owned(),
            MemoryWorkOutcome::IntentPassSkipped(skip) => skip.label().to_owned(),
        };
        claimed.push((source, outcome));
    }
    assert!(store.claim_due_memory_work().await.unwrap().is_none());
    claimed.sort();
    claimed
}

fn pairs(rows: &[(&str, &str)]) -> Vec<(String, String)> {
    rows.iter()
        .map(|(source, outcome)| ((*source).to_owned(), (*outcome).to_owned()))
        .collect()
}

/// The background Runs of the Project: their kind, status, and Registration.
async fn background_runs(admin: &Client, scope: &ProjectScope) -> Value {
    json_of(
        admin,
        "SELECT COALESCE(jsonb_agg(jsonb_build_array(run_kind, status,
                  model_registration_revision::text)
                  ORDER BY run_kind, status, model_registration_revision, run_id), '[]')::text
           FROM storyos.agent_runs
          WHERE project_id = $1::text::uuid AND run_kind <> 'author'",
        &[&scope.project_id.as_ref()],
    )
    .await
}

/// The kind of each background Run of the Project on the head Registration of the fake adapter.
async fn runs_on_head(admin: &Client, scope: &ProjectScope) -> Value {
    json_of(
        admin,
        "SELECT COALESCE(jsonb_agg(run_kind ORDER BY run_kind, run_id), '[]')::text
           FROM storyos.agent_runs
          WHERE project_id = $1::text::uuid AND run_kind <> 'author'
            AND model_registration_revision = $2::text::uuid",
        &[
            &scope.project_id.as_ref(),
            &HOST_FAKE_TOOL_LOOP_REGISTRATION.revision,
        ],
    )
    .await
}

/// Each row of the Project in the order of the kind and of `order`: the kind, whether it is due
/// now, and `held`.
async fn rows(admin: &Client, scope: &ProjectScope, order: &[&str]) -> Value {
    json_of(
        admin,
        "SELECT jsonb_agg(jsonb_build_array(work_kind, due_at <= clock_timestamp(), held)
                          ORDER BY work_kind, array_position($2::text[], source_id::text))::text
           FROM storyos.memory_work_schedules WHERE project_id = $1::text::uuid",
        &[&scope.project_id.as_ref(), &order],
    )
    .await
}

/// The Conversation and the first Run of the author of the Project, as a capture source.
async fn first_source(admin: &Client, scope: &ProjectScope) -> MemoryCaptureSource {
    let first = admin
        .query_one(
            "SELECT conversation_id::text, run_id::text FROM storyos.agent_runs
              WHERE project_id = $1::text::uuid AND run_kind = 'author'",
            &[&scope.project_id.as_ref()],
        )
        .await
        .unwrap();
    MemoryCaptureSource::Conversation {
        conversation_id: first.get(/*idx*/ 0),
        first_run_id: first.get(/*idx*/ 1),
        last_run_id: first.get(/*idx*/ 1),
    }
}

fn conversation(source: &MemoryCaptureSource) -> String {
    match source {
        MemoryCaptureSource::Conversation {
            conversation_id, ..
        } => conversation_id.clone(),
        MemoryCaptureSource::Chapter { .. } => unreachable!(),
    }
}

/// A new completed Run of the author in a new Conversation, as a capture source.
async fn new_conversation(
    store: &PostgresProjectReader,
    admin: &Client,
    scope: &ProjectScope,
    chapter: &str,
    lead: &str,
) -> MemoryCaptureSource {
    let run = Admission::default()
        .admit(store, scope, chapter, lead)
        .await;
    complete(store, admin, scope, &run).await;
    let conversation_id: String = admin
        .query_one(
            "SELECT conversation_id::text FROM storyos.agent_runs WHERE run_id = $1::text::uuid",
            &[&run],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    MemoryCaptureSource::Conversation {
        conversation_id,
        first_run_id: run.clone(),
        last_run_id: run,
    }
}

/// The Run of the author in Conversation `conversation_id` that binds the deployment destination.
async fn rebind(
    store: &PostgresProjectReader,
    scope: &ProjectScope,
    chapter: &str,
    conversation_id: &str,
    lead: &str,
) -> String {
    Admission {
        conversation: ConversationSelection::Existing {
            conversation_id: conversation_id.to_owned(),
        },
        ..Default::default()
    }
    .admit(store, scope, chapter, lead)
    .await
}

/// A Project of the instance before the upgrade is bound to the removed head `fa36`. It has a
/// character entry of a pass, an observation that waits, Conversation Y with an unread Run,
/// Conversation Z whose newest capture failed with no later Run, and a Chapter whose last commit
/// is an hour old. The start of a pass is refused for the unknown Registration, and for drift when
/// the head moves. Each claim starts no Run, and each row stays not due. The next Run of the
/// author in Conversation X binds the head `fa32`, and each row starts on it with no other event.
/// The consolidation row is claimed before the intent pass row, so the intent pass waits for the
/// pass and starts after its settlement. Z stays empty. When the Run of the author completes, X is
/// due after its quiet time.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_background_row_of_each_kind_waits_for_the_rebind_of_the_author_and_then_starts() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    keeping_agent_plan_head(a_rebind_test_body()).await;
}

async fn a_rebind_test_body() {
    let (store, admin) = stores().await;
    let (scope, chapter, _, _) = crate::shared_tests::agent_run_read_chapter::project(
        &store,
        &admin,
        "9d5",
        0x9d30,
        &["林舟站在渡口。"],
    )
    .await;
    let x = first_source(&admin, &scope).await;
    consolidate(
        &store,
        &admin,
        &scope,
        &x,
        &[character("林舟", "林舟是渡口的船夫。")],
    )
    .await;
    let waiting = scripted("脚本", &[change(1, "林舟", "林舟在渡口撑船。")]);
    capture(&store, &admin, &scope, &x, json!([waiting])).await;
    let y = new_conversation(&store, &admin, &scope, &chapter, "9d6").await;
    let z = new_conversation(&store, &admin, &scope, &chapter, "9d2").await;
    capture(&store, &admin, &scope, &z, json!([])).await;
    admin
        .execute(
            "UPDATE storyos.memory_captures
                SET outcome = 'failed', failure_reason = 'model_request_failed'
              WHERE conversation_id = $1::text::uuid",
            &[&conversation(&z)],
        )
        .await
        .unwrap();
    bind_removed_head(&admin, &scope).await;
    let unknown = start_pass(&store, &scope).await.map(|_| ());
    crate::model_registration::insert_model_registration(&admin, &AGENT_PLAN_REGISTRATION)
        .await
        .unwrap();
    let drift = start_pass(&store, &scope).await.map(|_| ());
    make_removed_head_current(&admin).await;
    // Each row of the Project is due, and each other row is not due. The commits and the first
    // pass are an hour old, so the quiet time of the Chapter and the pass interval have passed.
    make_due(&admin, &conversation(&y)).await;
    admin
        .execute(
            "WITH commits AS (
                 UPDATE storyos.authoritative_commits
                    SET committed_at = committed_at - interval '1 hour'
                  WHERE project_id = $1::text::uuid),
             passes AS (
                 UPDATE storyos.memory_consolidation_passes
                    SET started_at = started_at - interval '1 hour'
                  WHERE project_id = $1::text::uuid)
             UPDATE storyos.memory_work_schedules SET due_at = clock_timestamp()
              WHERE project_id = $1::text::uuid
                AND work_kind IN ('consolidation', 'intent_pass', 'chapter_capture')",
            &[&scope.project_id.as_ref()],
        )
        .await
        .unwrap();
    let (x_id, y_id, z_id) = (conversation(&x), conversation(&y), conversation(&z));
    let names = [
        (x_id.as_str(), "X"),
        (y_id.as_str(), "Y"),
        (z_id.as_str(), "Z"),
    ];
    let order = [x_id.as_str(), y_id.as_str(), z_id.as_str()];
    let runs_before = background_runs(&admin, &scope).await;
    let before = claim_each(&store, &scope, &names).await;
    let after_refusals = (
        background_runs(&admin, &scope).await,
        rows(&admin, &scope, &order).await,
    );

    let rebinding = rebind(&store, &scope, &chapter, &x_id, "9d7").await;
    let after = claim_each(&store, &scope, &names).await;
    let z_row = rows(&admin, &scope, &order).await[4].clone();
    let open_passes = admin
        .query(
            "SELECT run_id::text FROM storyos.memory_consolidation_passes
              WHERE project_id = $1::text::uuid AND outcome IS NULL",
            &[&scope.project_id.as_ref()],
        )
        .await
        .unwrap();
    for pass in open_passes {
        let pass_run: String = pass.get(/*idx*/ 0);
        run_capture(&store, &admin, &scope, &pass_run).await;
    }
    let after_pass = claim_each(&store, &scope, &names).await;
    let started = runs_on_head(&admin, &scope).await;
    complete(&store, &admin, &scope, &rebinding).await;

    assert_eq!(
        (unknown, drift),
        (
            Err(CaptureRefusal::RouteRefused("model_registration_unknown")),
            Err(CaptureRefusal::RouteRefused("model_registration_drift"))
        )
    );
    assert_eq!(
        (before, after_refusals),
        (
            pairs(&[
                ("chapter", "start_refused"),
                ("consolidation", "start_refused"),
                ("conversation Y", "start_refused"),
                ("intent_pass", "observation_waits"),
            ]),
            (
                runs_before,
                json!([
                    ["chapter_capture", null, true],
                    ["consolidation", null, false],
                    ["conversation_capture", null, false],
                    ["conversation_capture", null, false],
                    ["conversation_capture", null, false],
                    ["intent_pass", null, false],
                ])
            )
        )
    );
    assert_eq!(
        (after, z_row, after_pass, started),
        (
            pairs(&[
                ("chapter", "started"),
                ("consolidation", "started"),
                ("conversation X", "author_run_unsettled"),
                ("conversation Y", "started"),
                ("intent_pass", "observation_waits"),
            ]),
            json!(["conversation_capture", null, false]),
            pairs(&[("intent_pass", "started")]),
            json!([
                "intent_pass",
                "memory_capture",
                "memory_capture",
                "memory_consolidation"
            ])
        )
    );
    assert_eq!(due(&admin, &x_id).await, Some(Some(true)));
}

/// With no item that waits, the intent pass row of a Project bound to the removed head is refused
/// at its start, and the Run of the author that binds the head `fa32` starts it with no pass.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_intent_pass_with_no_waiting_item_starts_at_the_rebind_with_no_pass() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    keeping_agent_plan_head(an_intent_rebind_test_body()).await;
}

async fn an_intent_rebind_test_body() {
    let (store, admin) = stores().await;
    let (scope, chapter, _, _) = crate::shared_tests::agent_run_read_chapter::project(
        &store,
        &admin,
        "b5c",
        0xb5d0,
        &["林舟站在渡口。"],
    )
    .await;
    let x = first_source(&admin, &scope).await;
    consolidate(
        &store,
        &admin,
        &scope,
        &x,
        &[character("林舟", "林舟是渡口的船夫。")],
    )
    .await;
    bind_removed_head(&admin, &scope).await;
    admin
        .execute(
            "UPDATE storyos.memory_work_schedules SET due_at = CASE
                WHEN project_id = $1::text::uuid AND work_kind = 'intent_pass'
                THEN clock_timestamp() END
              WHERE due_at IS NOT NULL
                 OR (project_id = $1::text::uuid AND work_kind = 'intent_pass')",
            &[&scope.project_id.as_ref()],
        )
        .await
        .unwrap();
    let x_id = conversation(&x);
    let names = [(x_id.as_str(), "X")];
    let before = claim_each(&store, &scope, &names).await;
    let rebinding = rebind(&store, &scope, &chapter, &x_id, "b5e").await;
    let after = claim_each(&store, &scope, &names).await;
    let started = runs_on_head(&admin, &scope).await;
    complete(&store, &admin, &scope, &rebinding).await;

    assert_eq!(
        (before, after, started),
        (
            pairs(&[("intent_pass", "start_refused")]),
            pairs(&[
                ("conversation X", "author_run_unsettled"),
                ("intent_pass", "started"),
            ]),
            json!(["intent_pass"])
        )
    );
}

/// A claim of the row of a Conversation while a Run of the author in it works empties the due
/// time. When the author cancels that Run, the row is due after the quiet time, so the unread Run
/// before it gets a capture.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_cancelled_run_of_the_author_makes_the_empty_row_of_its_conversation_due() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter, _, _) = crate::shared_tests::agent_run_read_chapter::project(
        &store,
        &admin,
        "c9d",
        0xc9f0,
        &["林舟站在渡口。"],
    )
    .await;
    let x_id = conversation(&first_source(&admin, &scope).await);
    let working = rebind(&store, &scope, &chapter, &x_id, "c9e").await;
    make_due(&admin, &x_id).await;
    let claimed = claim_each(&store, &scope, &[(x_id.as_str(), "X")]).await;
    let emptied = due(&admin, &x_id).await;
    let cancel = cancellation(&store, &scope, 0xc9f4, &working).await;
    store
        .cancel_agent_run(&cancel.envelope, &cancel.input)
        .await
        .unwrap();

    assert_eq!(
        (claimed, emptied, due(&admin, &x_id).await),
        (
            pairs(&[("conversation X", "author_run_unsettled")]),
            Some(None),
            Some(Some(true))
        )
    );
}

/// The newest capture of Conversation X failed, and its row is empty, as the claim that started
/// the capture left it. A Run of the author in X that the author cancels completes nothing after
/// the last Run that the capture read, so the row stays empty, and no capture starts again for the
/// same messages. The test makes no global claim, because it does not make the rows of other
/// Projects not due, as `make_due` does before the claims of the other tests.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_cancelled_run_of_the_author_leaves_the_row_of_a_failed_capture_empty() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter, _, _) = crate::shared_tests::agent_run_read_chapter::project(
        &store,
        &admin,
        "e70",
        0xe720,
        &["林舟站在渡口。"],
    )
    .await;
    let x = first_source(&admin, &scope).await;
    let x_id = conversation(&x);
    capture(&store, &admin, &scope, &x, json!([])).await;
    admin
        .execute(
            "WITH captures AS (
                 UPDATE storyos.memory_captures
                    SET outcome = 'failed', failure_reason = 'model_request_failed'
                  WHERE conversation_id = $1::text::uuid)
             UPDATE storyos.memory_work_schedules SET due_at = NULL
              WHERE source_id = $1::text::uuid",
            &[&x_id],
        )
        .await
        .unwrap();
    let working = rebind(&store, &scope, &chapter, &x_id, "e71").await;
    let cancel = cancellation(&store, &scope, 0xe724, &working).await;
    store
        .cancel_agent_run(&cancel.envelope, &cancel.input)
        .await
        .unwrap();

    assert_eq!(due(&admin, &x_id).await, Some(None));
}
