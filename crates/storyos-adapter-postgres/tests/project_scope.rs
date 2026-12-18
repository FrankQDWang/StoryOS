use storyos_adapter_postgres::PostgresProjectReader;
use storyos_application::{
    Chapter, ChapterId, FirstLine, OpenChapter, OpenedProject, Project, ProjectId, ProjectListItem,
    ProjectReadError, ProjectReader, ProjectScope, RevisionId, UserId, list_owned_projects,
    open_chapter, open_project,
};
use storyos_core::{ManuscriptBlock, ManuscriptBlockKind};
use tokio_postgres::NoTls;

const USER_A: &str = "018f0000-0000-7001-8000-000000000001";
const PROJECT_A: &str = "018f0000-0000-7001-8000-000000000002";
const CHAPTER_A: &str = "018f0000-0000-7001-8000-000000000003";
const REVISION_A: &str = "018f0000-0000-7001-8000-000000000005";
const BLOCK_A: &str = "018f0000-0000-7001-8000-0000000000b1";
const STALE_CHAPTER_A: &str = "018f0000-0000-7001-8000-000000000006";
const USER_B: &str = "018f0000-0000-7001-8000-000000000101";
const PROJECT_B: &str = "018f0000-0000-7001-8000-000000000102";
const CHAPTER_B: &str = "018f0000-0000-7001-8000-000000000103";

/// The Chapter `chapter_id` when it is the current Chapter of the Project of `scope`.
async fn current_chapter(
    reader: &impl ProjectReader,
    scope: &ProjectScope,
    chapter_id: &ChapterId,
) -> Result<Option<Chapter>, ProjectReadError> {
    let Some(project) = reader.read_project(scope).await? else {
        return Ok(None);
    };
    if project.project.current_chapter_id.as_ref() != Some(chapter_id) {
        return Ok(None);
    }
    reader.read_chapter(scope, chapter_id).await
}

#[tokio::test]
async fn database_error_keeps_its_cause_without_exposing_it_in_display() {
    let reader = PostgresProjectReader::new("postgres://[");
    let scope = ProjectScope::new(UserId::new(USER_A), ProjectId::new(PROJECT_A));

    let error = reader.read_project(&scope).await.unwrap_err();

    assert_eq!(error.to_string(), "Project read is unavailable");
    let source = std::error::Error::source(&error).expect("PostgreSQL cause is retained");
    assert!(!source.to_string().is_empty());
    assert_ne!(source.to_string(), error.to_string());
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn two_users_and_projects_are_isolated_at_application_and_rls_boundaries() {
    let runtime_url = std::env::var("STORYOS_TEST_DATABASE_URL")
        .expect("run through scripts/verify-project-scope.sh");
    let reader = PostgresProjectReader::new(&runtime_url);
    let scope_a = ProjectScope::new(UserId::new(USER_A), ProjectId::new(PROJECT_A));
    let scope_b = ProjectScope::new(UserId::new(USER_B), ProjectId::new(PROJECT_B));

    assert_eq!(
        open_project(&reader, &scope_a).await.unwrap(),
        Some(OpenedProject {
            project: Project {
                project_id: ProjectId::new(PROJECT_A),
                title: "Project A".to_owned(),
                current_chapter_id: Some(ChapterId::new(CHAPTER_A)),
            },
            revision: 1,
            paragraph_first_line: FirstLine::Indented,
        })
    );
    assert_eq!(
        current_chapter(&reader, &scope_a, &ChapterId::new(CHAPTER_A))
            .await
            .unwrap(),
        Some(Chapter {
            chapter_id: ChapterId::new(CHAPTER_A),
            title: "Chapter A".to_owned(),
            revision_id: RevisionId::new(REVISION_A),
            body: "Authoritative A".to_owned(),
            blocks: vec![ManuscriptBlock {
                manuscript_block_id: BLOCK_A.to_owned(),
                block_kind: ManuscriptBlockKind::Paragraph,
                text: "Authoritative A".to_owned(),
                first_line: None,
            }],
            project_activity_position: 0,
        })
    );
    assert_eq!(
        reader
            .read_project(&ProjectScope::new(
                UserId::new(USER_A),
                ProjectId::new(PROJECT_B),
            ))
            .await
            .unwrap(),
        None
    );
    assert_eq!(
        reader
            .read_project(&ProjectScope::new(
                UserId::new(USER_B),
                ProjectId::new(PROJECT_A),
            ))
            .await
            .unwrap(),
        None
    );
    assert_eq!(
        current_chapter(&reader, &scope_a, &ChapterId::new(STALE_CHAPTER_A))
            .await
            .unwrap(),
        None
    );
    assert_eq!(
        current_chapter(&reader, &scope_b, &ChapterId::new(CHAPTER_A))
            .await
            .unwrap(),
        None
    );
    let OpenChapter::Found(stale) =
        open_chapter(&reader, &scope_a, &ChapterId::new(STALE_CHAPTER_A))
            .await
            .unwrap()
    else {
        panic!("an in-scope non-current Chapter must open from its Snapshot and Head");
    };
    assert_eq!(stale.chapter.chapter_id, ChapterId::new(STALE_CHAPTER_A));
    assert_eq!(stale.chapter.title, "Stale Chapter A");
    assert_eq!(stale.chapter.body, "Stale A");
    let OpenChapter::Found(chapter_b) = open_chapter(&reader, &scope_b, &ChapterId::new(CHAPTER_B))
        .await
        .unwrap()
    else {
        panic!("the owner of Project B must open the in-scope Chapter Head");
    };
    assert_eq!(chapter_b.chapter.chapter_id, ChapterId::new(CHAPTER_B));
    assert_eq!(chapter_b.chapter.body, "Authoritative B secret");
    assert_eq!(
        open_chapter(&reader, &scope_a, &ChapterId::new(CHAPTER_B))
            .await
            .unwrap(),
        OpenChapter::Missing
    );

    let (mut client, connection) = tokio_postgres::connect(&runtime_url, NoTls).await.unwrap();
    tokio::spawn(async move { connection.await.unwrap() });
    let transaction = client.transaction().await.unwrap();
    transaction
        .execute(
            "SELECT set_config('storyos.user_id', $1, true), \
             set_config('storyos.owner_user_id', $1, true), \
             set_config('storyos.project_id', $2, true)",
            &[&USER_A, &PROJECT_A],
        )
        .await
        .unwrap();
    let visible_titles = transaction
        .query("SELECT title FROM storyos.projects ORDER BY title", &[])
        .await
        .unwrap()
        .into_iter()
        .map(|row| row.get::<_, String>(0))
        .collect::<Vec<_>>();
    assert_eq!(visible_titles, vec!["Project A"]);
    let posture = transaction
        .query_one(
            "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
            &[],
        )
        .await
        .unwrap();
    assert_eq!(
        (posture.get::<_, bool>(0), posture.get::<_, bool>(1)),
        (false, false)
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn composite_identity_rejects_a_foreign_revision_reference() {
    let admin_url = std::env::var("STORYOS_TEST_ADMIN_DATABASE_URL")
        .expect("run through scripts/verify-project-scope.sh");
    let (mut client, connection) = tokio_postgres::connect(&admin_url, NoTls).await.unwrap();
    tokio::spawn(async move { connection.await.unwrap() });
    let transaction = client.transaction().await.unwrap();
    transaction
        .execute(
            "INSERT INTO storyos.manuscript_objects \
             (owner_user_id, project_id, manuscript_object_id, object_kind, title) \
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, 'chapter', 'Composite probe')",
            &[&USER_A, &PROJECT_A, &"018f0000-0000-7001-8000-000000000099"],
        )
        .await
        .unwrap();
    let result = transaction
        .execute(
            "INSERT INTO storyos.authoritative_heads \
             (owner_user_id, project_id, manuscript_object_id, current_revision_id) \
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid)",
            &[
                &USER_A,
                &PROJECT_A,
                &"018f0000-0000-7001-8000-000000000099",
                &"018f0000-0000-7001-8000-000000000105",
            ],
        )
        .await;
    assert!(result.is_err());
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn editor_session_tables_force_scope_and_composite_references() {
    let runtime_url = std::env::var("STORYOS_TEST_DATABASE_URL")
        .expect("run through scripts/verify-project-scope.sh");
    let (mut client, connection) = tokio_postgres::connect(&runtime_url, NoTls).await.unwrap();
    tokio::spawn(async move { connection.await.unwrap() });
    let transaction = client.transaction().await.unwrap();
    transaction
        .execute(
            "SELECT set_config('storyos.user_id', $1, true), \
             set_config('storyos.owner_user_id', $1, true), \
             set_config('storyos.project_id', $2, true)",
            &[&USER_A, &PROJECT_A],
        )
        .await
        .unwrap();
    let session_id = "018f0000-0000-7001-8000-000000000081";
    transaction
        .execute(
            "INSERT INTO storyos.editor_sessions
             (owner_user_id, project_id, editor_session_id, client_session_binding_ref,
              client_session_generation, client_contract_revision, security_policy_revision)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, 'binding', 1, 'client', 'security')",
            &[&USER_A, &PROJECT_A, &session_id],
        )
        .await
        .unwrap();
    transaction
        .batch_execute("SAVEPOINT wrong_scope")
        .await
        .unwrap();
    assert!(
        transaction
            .execute(
                "INSERT INTO storyos.editor_sessions
                 (owner_user_id, project_id, editor_session_id, client_session_binding_ref,
                  client_session_generation, client_contract_revision, security_policy_revision)
                 VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, 'binding', 1, 'client', 'security')",
                &[&USER_B, &PROJECT_B, &"018f0000-0000-7001-8000-000000000181"],
            )
            .await
            .is_err()
    );
    transaction
        .batch_execute("ROLLBACK TO SAVEPOINT wrong_scope")
        .await
        .unwrap();
    transaction
        .batch_execute("SAVEPOINT foreign_revision")
        .await
        .unwrap();
    assert!(
        transaction
            .execute(
                "INSERT INTO storyos.editor_session_base_snapshots
                 (owner_user_id, project_id, snapshot_id, editor_session_id,
                  chapter_object_id, authoritative_revision_id)
                 VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid,
                         $5::text::uuid, $6::text::uuid)",
                &[
                    &USER_A,
                    &PROJECT_A,
                    &"018f0000-0000-7001-8000-000000000082",
                    &session_id,
                    &CHAPTER_A,
                    &"018f0000-0000-7001-8000-000000000105",
                ],
            )
            .await
            .is_err()
    );
    transaction
        .batch_execute("ROLLBACK TO SAVEPOINT foreign_revision")
        .await
        .unwrap();

    let admin_url = std::env::var("STORYOS_TEST_ADMIN_DATABASE_URL")
        .expect("run through scripts/verify-project-scope.sh");
    let (client, connection) = tokio_postgres::connect(&admin_url, NoTls).await.unwrap();
    tokio::spawn(async move { connection.await.unwrap() });
    let posture = client
        .query(
            "SELECT relname, relrowsecurity, relforcerowsecurity
             FROM pg_class WHERE relname IN
               ('authority_history_floors', 'editor_session_base_snapshots', 'editor_sessions',
                'project_snapshots', 'replay_floors', 'replay_generations')
             ORDER BY relname",
            &[],
        )
        .await
        .unwrap()
        .into_iter()
        .map(|row| {
            (
                row.get::<_, String>(0),
                row.get::<_, bool>(1),
                row.get::<_, bool>(2),
            )
        })
        .collect::<Vec<_>>();
    assert_eq!(
        posture,
        [
            "authority_history_floors",
            "editor_session_base_snapshots",
            "editor_sessions",
            "project_snapshots",
            "replay_floors",
            "replay_generations",
        ]
        .map(|name| (name.to_owned(), true, true))
    );
}

const EMPTY_A: &str = "018f0000-0000-7001-8000-000000000012";

async fn project_titles(transaction: &tokio_postgres::Transaction<'_>) -> Vec<String> {
    transaction
        .query("SELECT title FROM storyos.projects ORDER BY title", &[])
        .await
        .unwrap()
        .into_iter()
        .map(|row| row.get::<_, String>(0))
        .collect()
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn user_level_list_is_isolated_from_exact_project_scope_reads() {
    let runtime_url = std::env::var("STORYOS_TEST_DATABASE_URL")
        .expect("run through scripts/verify-project-scope.sh");
    let admin_url = std::env::var("STORYOS_TEST_ADMIN_DATABASE_URL")
        .expect("run through scripts/verify-project-scope.sh");
    let reader = PostgresProjectReader::new(&runtime_url);
    let owner_a = UserId::new(USER_A);
    let owner_b = UserId::new(USER_B);
    let (admin, admin_connection) = tokio_postgres::connect(&admin_url, NoTls).await.unwrap();
    tokio::spawn(async move {
        admin_connection.await.unwrap();
    });
    admin
        .execute(
            "INSERT INTO storyos.projects (owner_user_id, project_id, title, current_chapter_id, archived)
             VALUES ($1::text::uuid, $2::text::uuid, 'Empty Novel', NULL, true)",
            &[&USER_A, &EMPTY_A],
        )
        .await
        .unwrap();

    let listed_a = list_owned_projects(&reader, &owner_a).await.unwrap();
    assert_eq!(
        listed_a,
        vec![
            ProjectListItem {
                project_scope: ProjectScope::new(owner_a.clone(), ProjectId::new(PROJECT_A)),
                title: "Project A".to_owned(),
                revision: 1,
                current_chapter_id: Some(ChapterId::new(CHAPTER_A)),
                archived: false,
            },
            ProjectListItem {
                project_scope: ProjectScope::new(owner_a.clone(), ProjectId::new(EMPTY_A)),
                title: "Empty Novel".to_owned(),
                revision: 1,
                current_chapter_id: None,
                archived: true,
            },
        ]
    );
    assert_eq!(
        list_owned_projects(&reader, &owner_b).await.unwrap(),
        vec![ProjectListItem {
            project_scope: ProjectScope::new(owner_b.clone(), ProjectId::new(PROJECT_B)),
            title: "Project B secret".to_owned(),
            revision: 1,
            current_chapter_id: Some(ChapterId::new("018f0000-0000-7001-8000-000000000103")),
            archived: false,
        }]
    );
    assert_eq!(
        reader
            .read_project(&ProjectScope::new(
                owner_a.clone(),
                ProjectId::new(PROJECT_B),
            ))
            .await
            .unwrap(),
        None
    );
    assert_eq!(
        open_project(
            &reader,
            &ProjectScope::new(owner_a.clone(), ProjectId::new(EMPTY_A)),
        )
        .await
        .unwrap(),
        Some(OpenedProject {
            project: Project {
                project_id: ProjectId::new(EMPTY_A),
                title: "Empty Novel".to_owned(),
                current_chapter_id: None,
            },
            revision: 1,
            paragraph_first_line: FirstLine::Indented,
        })
    );

    let (mut runtime, connection) = tokio_postgres::connect(&runtime_url, NoTls).await.unwrap();
    tokio::spawn(async move {
        connection.await.unwrap();
    });

    let user_list = runtime.transaction().await.unwrap();
    user_list
        .execute(
            "SELECT set_config('storyos.scope_mode', 'user', true),
                    set_config('storyos.user_id', $1, true)",
            &[&USER_A],
        )
        .await
        .unwrap();
    assert_eq!(
        project_titles(&user_list).await,
        vec!["Empty Novel".to_owned(), "Project A".to_owned()]
    );
    let hidden_objects = user_list
        .query_one("SELECT count(*) FROM storyos.manuscript_objects", &[])
        .await
        .unwrap()
        .get::<_, i64>(0);
    assert_eq!(hidden_objects, 0);
    user_list.commit().await.unwrap();

    let retained = runtime.transaction().await.unwrap();
    assert_eq!(project_titles(&retained).await, Vec::<String>::new());
    retained.rollback().await.unwrap();

    let missing = runtime.transaction().await.unwrap();
    assert_eq!(project_titles(&missing).await, Vec::<String>::new());
    missing.rollback().await.unwrap();

    let partial = runtime.transaction().await.unwrap();
    partial
        .execute("SELECT set_config('storyos.user_id', $1, true)", &[&USER_A])
        .await
        .unwrap();
    assert_eq!(project_titles(&partial).await, Vec::<String>::new());
    partial.rollback().await.unwrap();

    let malformed = runtime.transaction().await.unwrap();
    malformed
        .execute(
            "SELECT set_config('storyos.scope_mode', 'user', true),
                    set_config('storyos.user_id', 'not-a-uuid', true)",
            &[],
        )
        .await
        .unwrap();
    assert_eq!(project_titles(&malformed).await, Vec::<String>::new());
    malformed.rollback().await.unwrap();

    admin
        .execute(
            "DELETE FROM storyos.projects WHERE project_id = $1::text::uuid",
            &[&EMPTY_A],
        )
        .await
        .unwrap();
}
