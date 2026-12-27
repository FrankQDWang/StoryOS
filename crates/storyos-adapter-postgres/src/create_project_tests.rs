use super::*;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::{
    create_project_command, create_project_issue, stores,
};
use storyos_application::{CreateProjectCommand, CreateProjectError, FirstChapterTitles, UserId};
use tokio_postgres::NoTls;

const USER_A: &str = "018f0000-0000-7001-8000-000000000001";
const USER_B: &str = "018f0000-0000-7001-8000-000000000101";
const TITLE: &str = "Empty Novel";

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn create_project_is_atomic_empty_replayable_and_fail_closed() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let runtime_url = std::env::var("STORYOS_TEST_DATABASE_URL")
        .expect("run through scripts/verify-project-scope.sh");
    let admin_url = std::env::var("STORYOS_TEST_ADMIN_DATABASE_URL")
        .expect("run through scripts/verify-project-scope.sh");
    let store = PostgresProjectReader::new(runtime_url.clone());
    let first_binding =
        create_project_issue(USER_A, "018f0000-0000-7001-8000-000000000401", "0401");
    let first = store
        .create_project(&create_project_command(first_binding.clone(), "0402"))
        .await
        .unwrap();
    assert_eq!(first.title, TITLE);
    assert_eq!(first.project_activity_position, 1);
    let replay = store
        .create_project(&create_project_command(first_binding.clone(), "0499"))
        .await
        .unwrap();
    assert_eq!(replay, first);

    let mut changed_digest = first_binding.clone();
    changed_digest.canonical_command_digest =
        "sha256:storyos.command.createProject.jcs.v1:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff"
            .to_owned();
    // The key has another body, and a key of the User or of another User has the Project ID.
    let taken = create_project_issue(USER_A, "018f0000-0000-7001-8000-000000000404", "0401");
    let taken_by_another_user =
        create_project_issue(USER_B, "018f0000-0000-7001-8000-000000000404", "0401");
    let refusals = [
        store
            .create_project(&create_project_command(changed_digest, "0403"))
            .await,
        store
            .create_project(&create_project_command(taken, "0404"))
            .await,
        store
            .create_project(&create_project_command(taken_by_another_user, "0404"))
            .await,
    ];
    assert!(matches!(
        refusals,
        [
            Err(CreateProjectError::BindingConflict),
            Err(CreateProjectError::ExistingProject),
            Err(CreateProjectError::ExistingProject)
        ]
    ));

    let existing_binding =
        create_project_issue(USER_A, "018f0000-0000-7001-8000-000000000405", "0405");
    let (admin, admin_connection) = tokio_postgres::connect(&admin_url, NoTls).await.unwrap();
    let admin = crate::statement_cache::Client::new(admin);
    tokio::spawn(async move {
        admin_connection.await.unwrap();
    });
    admin
        .execute(
            "INSERT INTO storyos.projects (owner_user_id, project_id, title, current_chapter_id)
             VALUES ($1::text::uuid, $2::text::uuid, 'Existing', NULL)",
            &[&USER_A, &existing_binding.prospective_project_id.as_ref()],
        )
        .await
        .unwrap();
    assert!(matches!(
        store
            .create_project(&create_project_command(existing_binding, "0406"))
            .await,
        Err(CreateProjectError::ExistingProject)
    ));

    let project_id = first_binding.prospective_project_id.as_ref();
    let counts = admin
        .query_one(
            "SELECT
               (SELECT count(*) FROM storyos.projects WHERE project_id = $1::text::uuid),
               (SELECT current_chapter_id::text FROM storyos.projects WHERE project_id = $1::text::uuid),
               (SELECT count(*) FROM storyos.manuscript_objects WHERE project_id = $1::text::uuid),
               (SELECT count(*) FROM storyos.author_command_admissions WHERE project_id = $1::text::uuid),
               (SELECT count(*) FROM storyos.domain_receipts WHERE project_id = $1::text::uuid),
               (SELECT count(*) FROM storyos.project_activity_event_payloads WHERE project_id = $1::text::uuid),
               (SELECT count(*) FROM storyos.project_activity_events WHERE project_id = $1::text::uuid),
               (SELECT count(*) FROM storyos.authoritative_commits WHERE project_id = $1::text::uuid)",
            &[&project_id],
        )
        .await
        .unwrap();
    assert_eq!(
        (
            counts.get::<_, i64>(0),
            counts.get::<_, Option<String>>(1),
            counts.get::<_, i64>(2),
            counts.get::<_, i64>(3),
            counts.get::<_, i64>(4),
            counts.get::<_, i64>(5),
            counts.get::<_, i64>(6),
            counts.get::<_, i64>(7)
        ),
        (1, None, 0, 1, 1, 1, 0, 0)
    );

    let (runtime, connection) = tokio_postgres::connect(&runtime_url, NoTls).await.unwrap();
    let mut runtime = crate::statement_cache::Client::new(runtime);
    tokio::spawn(async move {
        connection.await.unwrap();
    });
    let foreign = runtime.transaction().await.unwrap();
    foreign
        .execute("SELECT set_config('storyos.user_id', $1, true)", &[&USER_B])
        .await
        .unwrap();
    let hidden = foreign
        .query_one(
            "SELECT
               (SELECT count(*) FROM storyos.projects WHERE project_id = $1::text::uuid),
               (SELECT count(*) FROM storyos.create_project_idempotency
                 WHERE idempotency_key = '018f0000-0000-7001-8000-000000000401'::uuid)",
            &[&project_id],
        )
        .await
        .unwrap();
    assert_eq!((hidden.get::<_, i64>(0), hidden.get::<_, i64>(1)), (0, 0));
    foreign.rollback().await.unwrap();

    let payloads = "SELECT count(*) FROM storyos.project_activity_event_payloads
                     WHERE project_id = $1::text::uuid AND event_kind = 'project_created'";
    admin
        .batch_execute(&format!(
            "BEGIN; SET LOCAL session_replication_role = replica;
             UPDATE storyos.project_activity_event_payloads
                SET payload = jsonb_set(payload, '{{title}}', '\"Damaged original title\"'::jsonb)
              WHERE project_id = '{project_id}'::uuid AND event_kind = 'project_created';
             COMMIT"
        ))
        .await
        .unwrap();
    assert!(matches!(
        store
            .create_project(&create_project_command(first_binding.clone(), "0498"))
            .await,
        Err(CreateProjectError::Unavailable(_))
    ));
    let damaged = admin.query_one(payloads, &[&project_id]).await.unwrap();
    assert_eq!(damaged.get::<_, i64>(0), 1);
    admin
        .batch_execute(&format!(
            "BEGIN; SET LOCAL session_replication_role = replica;
             DELETE FROM storyos.project_activity_event_payloads
              WHERE project_id = '{project_id}'::uuid AND event_kind = 'project_created';
             COMMIT"
        ))
        .await
        .unwrap();
    assert!(matches!(
        store
            .create_project(&create_project_command(first_binding.clone(), "0497"))
            .await,
        Err(CreateProjectError::BindingConflict)
    ));
    let removed = admin.query_one(payloads, &[&project_id]).await.unwrap();
    assert_eq!(removed.get::<_, i64>(0), 0);
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_first_chapter_is_a_record_of_the_project_and_no_act_of_the_author() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let binding = create_project_issue(USER_A, "018f0000-0000-7001-8000-00000000f600", "f600");
    let command = |ids_suffix: &str| CreateProjectCommand {
        first_chapter: Some(FirstChapterTitles {
            volume: "Volume One".to_owned(),
            chapter: "Chapter One".to_owned(),
        }),
        ..create_project_command(binding.clone(), ids_suffix)
    };
    let first = store.create_project(&command("f601")).await.unwrap();
    assert_eq!(store.create_project(&command("f602")).await.unwrap(), first);

    let project_id = binding.prospective_project_id.as_ref();
    let records = admin
        .query_one(
            "SELECT jsonb_build_object(
               'objects', (SELECT jsonb_agg(jsonb_build_array(object_kind, title, tree_order) ORDER BY object_kind)
                             FROM storyos.manuscript_objects WHERE project_id = $1::text::uuid),
               'current', (SELECT current_chapter_id FROM storyos.projects WHERE project_id = $1::text::uuid),
               'revisions', (SELECT count(*) FROM storyos.authoritative_revisions WHERE project_id = $1::text::uuid),
               'blocks', (SELECT count(*) FROM storyos.manuscript_blocks WHERE project_id = $1::text::uuid),
               'receipts', (SELECT count(*) FROM storyos.domain_receipts WHERE project_id = $1::text::uuid),
               'events', (SELECT count(*) FROM storyos.project_activity_event_payloads WHERE project_id = $1::text::uuid),
               'actions', (SELECT count(*) FROM storyos.author_action_entries WHERE project_id = $1::text::uuid),
               'commits', (SELECT count(*) FROM storyos.authoritative_commits WHERE project_id = $1::text::uuid),
               'envelopes', (SELECT count(*) FROM storyos.authoritative_revision_envelopes
                              WHERE project_id = $1::text::uuid))::text",
            &[&project_id],
        )
        .await
        .unwrap()
        .get::<_, String>(0);
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&records).unwrap(),
        serde_json::json!({
            "objects": [["chapter", "Chapter One", 1], ["volume", "Volume One", 1]],
            "current": first.first_chapter_id.as_ref().unwrap().as_ref(),
            "revisions": 1, "blocks": 1, "receipts": 1, "events": 1,
            "actions": 0, "commits": 0, "envelopes": 0,
        })
    );

    for wrong in [
        "payload - 'chapter_id'",
        "payload || '{\"open_kind\": \"empty\"}'",
        "payload || '{\"other\": 1}'",
    ] {
        let refused = admin
            .execute(
                &format!(
                    "UPDATE storyos.project_activity_event_payloads SET payload = {wrong}
                      WHERE project_id = $1::text::uuid"
                ),
                &[&project_id],
            )
            .await
            .unwrap_err();
        assert_eq!(
            refused.as_db_error().unwrap().constraint(),
            Some("project_activity_event_payloads_shape"),
            "{wrong}"
        );
    }

    admin
        .execute(
            "UPDATE storyos.project_activity_event_payloads
                SET payload = payload || '{\"chapter_id\": \"damaged\"}'
              WHERE project_id = $1::text::uuid",
            &[&project_id],
        )
        .await
        .unwrap();
    assert!(matches!(
        store.create_project(&command("f603")).await,
        Err(CreateProjectError::Unavailable(_))
    ));
}

/// The store refuses each command that its binding does not describe, and it writes nothing.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_binding_of_another_command_creates_no_project() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, _) = stores().await;
    let binding = create_project_issue(USER_A, "018f0000-0000-7001-8000-000000002400", "2400");
    let command = create_project_command(binding, "2401");
    let faults: [fn(&mut CreateProjectCommand); 6] = [
        |command| command.command_binding.owner_user_id = UserId::new(USER_B),
        |command| {
            command.command_binding.prospective_project_id =
                ProjectId::new("018f0000-0000-7001-8000-000000002402");
        },
        |command| command.command_binding.method = "PATCH".to_owned(),
        |command| command.command_binding.route_template = "/api/v1/project".to_owned(),
        |command| command.command_binding.command_schema.push('0'),
        |command| command.title.clear(),
    ];
    for (index, fault) in faults.into_iter().enumerate() {
        let mut wrong = command.clone();
        fault(&mut wrong);
        let refused = store.create_project(&wrong).await;
        assert!(
            matches!(refused, Err(CreateProjectError::BindingConflict)),
            "{index}: {refused:?}"
        );
    }
    let created = store.create_project(&command).await.unwrap();
    assert_eq!(created.project_activity_position, 1);
}
