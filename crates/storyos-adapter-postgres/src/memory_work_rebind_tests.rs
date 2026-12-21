//! Issue 2522: the start of a background Run is refused on a route that does not admit a Create
//! submission, and the Run of the author that binds a new route makes the rows due again.

use serde_json::json;
use storyos_application::{
    ConversationSelection, MemoryWorkOutcome, MemoryWorkScheduleStore, MemoryWorkSource,
    ProjectScope,
};
use storyos_core::HOST_FAKE_TOOL_LOOP_REGISTRATION;

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_finish_rule::complete;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::memory_consolidation::capture;
use crate::shared_tests::memory_entries::write_versions;
use crate::shared_tests::memory_work_schedule::{due, make_due};
use crate::shared_tests::model_gateway::Admission;
use crate::shared_tests::model_registration::keeping_agent_plan_head;
use crate::statement_cache::Client;

/// The Agent Plan Registration of the instance that the upgrade to `fa38` removed (ADR 0144).
const REMOVED_HEAD: &str = "018f0000-0000-7001-8000-00000000fa36";

/// Writes the Registration `REMOVED_HEAD` as the head of the Agent Plan adapter, and binds the
/// Project to it, as on the instance before the upgrade. The build does not know it.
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
                &storyos_core::AGENT_PLAN_REGISTRATION.api_surface,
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

/// Claims rows until no row is due, and returns each source and outcome. `conversations` names
/// the Conversations of the Project.
async fn claim_each(
    store: &PostgresProjectReader,
    scope: &ProjectScope,
    conversations: [(&str, &str); 2],
) -> Vec<(String, String)> {
    let mut claimed = Vec::new();
    while let Some(work) = store.claim_due_memory_work().await.unwrap() {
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
    claimed.sort();
    claimed
}

/// The background Runs of the Project: their kind, status, and Registration.
async fn background_runs(admin: &Client, scope: &ProjectScope) -> serde_json::Value {
    json_of(
        admin,
        "SELECT COALESCE(jsonb_agg(jsonb_build_array(run_kind, status,
                  model_registration_revision::text) ORDER BY run_kind), '[]')::text
           FROM storyos.agent_runs
          WHERE project_id = $1::text::uuid AND run_kind <> 'author'",
        &[&scope.project_id.as_ref()],
    )
    .await
}

/// The rows of the Project: the kind, whether it is due now, and `held`.
async fn rows(admin: &Client, scope: &ProjectScope) -> serde_json::Value {
    json_of(
        admin,
        "SELECT jsonb_agg(jsonb_build_array(work_kind, due_at <= clock_timestamp(), held)
                          ORDER BY work_kind, source_id)::text
           FROM storyos.memory_work_schedules WHERE project_id = $1::text::uuid",
        &[&scope.project_id.as_ref()],
    )
    .await
}

/// A Project of the instance before the upgrade is bound to the removed head `fa36`, and it has a
/// due row of each kind: Conversation Y with an unread Run, a consolidation with a waiting
/// conflict, an intent pass for a character entry, and a Chapter whose last commit is an hour
/// old. Each start is refused with no Run row, and each row stays not due, so no row is claimed
/// again. The next Run of the author in Conversation X binds the head `fa32` of the deployment,
/// and each row starts on it with no other event, also while that Run is queued. When that Run
/// completes, Conversation X is due after its quiet time.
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
    let first = admin
        .query_one(
            "SELECT conversation_id::text, run_id::text FROM storyos.agent_runs
              WHERE project_id = $1::text::uuid AND run_kind = 'author'",
            &[&scope.project_id.as_ref()],
        )
        .await
        .unwrap();
    let conversation_x: String = first.get(/*idx*/ 0);
    let source = storyos_application::MemoryCaptureSource::Conversation {
        conversation_id: conversation_x.clone(),
        first_run_id: first.get(/*idx*/ 1),
        last_run_id: first.get(/*idx*/ 1),
    };
    let observation = json!([{ "type": "other", "title": "渡口", "text": "渡口在河边。" }]);
    capture(&store, &admin, &scope, &source, observation).await;
    write_versions(
        &admin,
        &scope,
        &[(
            1,
            1,
            1,
            "current",
            "character",
            "林舟",
            "林舟是渡口的船夫。",
        )],
    )
    .await;
    // The waiting item is a conflict, so the intent pass does not wait for an observation.
    admin
        .execute(
            "UPDATE storyos.memory_observations
                SET kind = 'conflict', entry_type = NULL, title = NULL, text = NULL,
                    entry_number = 1, reason = '渡口的位置不同。'
              WHERE project_id = $1::text::uuid",
            &[&scope.project_id.as_ref()],
        )
        .await
        .unwrap();
    let y_run = Admission::default()
        .admit(&store, &scope, &chapter, "9d6")
        .await;
    complete(&store, &admin, &scope, &y_run).await;
    let conversation_y: String = admin
        .query_one(
            "SELECT conversation_id::text FROM storyos.agent_runs WHERE run_id = $1::text::uuid",
            &[&y_run],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    bind_removed_head(&admin, &scope).await;
    // Each row of the Project is due, and each other row is not due.
    make_due(&admin, &conversation_y).await;
    admin
        .execute(
            "WITH commits AS (
                 UPDATE storyos.authoritative_commits
                    SET committed_at = committed_at - interval '1 hour'
                  WHERE project_id = $1::text::uuid)
             INSERT INTO storyos.memory_work_schedules
               (owner_user_id, project_id, work_kind, source_id, due_at)
             SELECT owner_user_id, project_id, kind, project_id, clock_timestamp()
               FROM storyos.projects, unnest(ARRAY['consolidation', 'intent_pass']) AS kind
              WHERE project_id = $1::text::uuid
             ON CONFLICT (owner_user_id, project_id, work_kind, source_id)
             DO UPDATE SET due_at = EXCLUDED.due_at",
            &[&scope.project_id.as_ref()],
        )
        .await
        .unwrap();
    admin
        .execute(
            "UPDATE storyos.memory_work_schedules SET due_at = clock_timestamp()
              WHERE project_id = $1::text::uuid AND work_kind = 'chapter_capture'",
            &[&scope.project_id.as_ref()],
        )
        .await
        .unwrap();
    let names = [
        (conversation_x.as_str(), "X"),
        (conversation_y.as_str(), "Y"),
    ];
    let before = claim_each(&store, &scope, names).await;
    let (runs_before, rows_before) = (
        background_runs(&admin, &scope).await,
        rows(&admin, &scope).await,
    );

    let rebind = Admission {
        conversation: ConversationSelection::Existing {
            conversation_id: conversation_x.clone(),
        },
        ..Default::default()
    }
    .admit(&store, &scope, &chapter, "9d7")
    .await;
    let after = claim_each(&store, &scope, names).await;
    let runs_after = background_runs(&admin, &scope).await;
    complete(&store, &admin, &scope, &rebind).await;

    let refused = "model_registration_unknown";
    assert_eq!(
        (before, runs_before, rows_before),
        (
            [
                ("chapter", "start_refused"),
                ("consolidation", "start_refused"),
                ("conversation Y", "start_refused"),
                ("intent_pass", "start_refused"),
            ]
            .map(|(source, outcome)| (source.to_owned(), outcome.to_owned()))
            .to_vec(),
            json!([["memory_capture", "completed", REMOVED_HEAD]]),
            json!([
                ["chapter_capture", null, true],
                ["consolidation", null, false],
                ["conversation_capture", null, false],
                ["conversation_capture", null, false],
                ["intent_pass", null, false],
            ])
        ),
        "the start refused the route with {refused}, and made no Run"
    );
    let head = HOST_FAKE_TOOL_LOOP_REGISTRATION.revision;
    assert_eq!(
        (after, runs_after, due(&admin, &conversation_x).await),
        (
            [
                ("chapter", "started"),
                ("consolidation", "started"),
                ("conversation X", "author_run_unsettled"),
                ("conversation Y", "started"),
                ("intent_pass", "started"),
            ]
            .map(|(source, outcome)| (source.to_owned(), outcome.to_owned()))
            .to_vec(),
            json!([
                ["intent_pass", "queued", head],
                ["memory_capture", "completed", REMOVED_HEAD],
                ["memory_capture", "queued", head],
                ["memory_capture", "queued", head],
                ["memory_consolidation", "queued", head],
            ]),
            Some(Some(true))
        )
    );
}
