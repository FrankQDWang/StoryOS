use super::*;
use crate::shared_tests::command_sequence_project_session::UPDATE_PROJECT_INSTRUCTION;
use crate::shared_tests::command_sequence_support::issued;
use storyos_application::UpdateProjectInstructionInput;

/// The key of the Command Challenge of `issue`.
fn challenge_key(issue: &IssueProjectCommandChallenge) -> [String; 2] {
    [
        issue.binding.command_kind.clone(),
        issue.binding.idempotency_key.clone(),
    ]
}

/// Starts the Run of `issue` while a serializable transaction of another command reads the
/// Challenge row of the Run start and keeps the Project lock. When the Run start waits for that
/// lock, after its Challenge read, the other transaction sends `write` and commits. Then the
/// first statement of the Run start that meets the write of the other transaction gets 40001.
async fn run_start_after_other_write(
    store_url: &str,
    admin: &Client,
    project: &str,
    chapter: &str,
    issue: &IssueProjectCommandChallenge,
    ids_suffix: &str,
    write: (&str, &[&(dyn tokio_postgres::types::ToSql + Sync)]),
) -> Result<CreateAgentRunSettlement, CreateAgentRunCommandError> {
    let call = run_command(
        issue.binding.clone(),
        &issue.nonce_digest,
        ids_suffix,
        ConversationSelection::New,
        &format!("018f0000-0000-7001-8000-00000006{ids_suffix}"),
        chapter,
    );
    let [kind, key] = challenge_key(issue);
    let (_, other) = connect_admin().await;
    other
        .batch_execute("BEGIN ISOLATION LEVEL SERIALIZABLE")
        .await
        .unwrap();
    other
        .query_one(
            "SELECT consumed_at IS NULL FROM storyos.project_command_challenges
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND command_kind = $3 AND idempotency_key = $4::text::uuid",
            &[&USER_A, &project, &kind, &key],
        )
        .await
        .unwrap();
    other
        .execute(
            "SELECT 1 FROM storyos.projects
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                FOR UPDATE",
            &[&USER_A, &project],
        )
        .await
        .unwrap();
    let other_pid: i32 = other
        .query_one("SELECT pg_backend_pid()", &[])
        .await
        .unwrap()
        .get(/*idx*/ 0);
    let run_start_store = named_store(store_url, "storyos_contended_run_start");
    let other_commits_after_the_challenge_read = async {
        wait_for_row_lock_of(
            admin,
            "storyos_contended_run_start",
            other_pid,
            "storyos.projects",
        )
        .await;
        let (statement, params) = write;
        assert_ne!(other.execute(statement, params).await.unwrap(), 0);
        other.batch_execute("COMMIT").await.unwrap();
    };
    tokio::join!(
        create(&run_start_store, call),
        other_commits_after_the_challenge_read
    )
    .0
}

/// Asserts that the Run start of `issue` left its Challenge unused and wrote no Run.
async fn assert_nothing_written(
    admin: &Client,
    project: &str,
    issue: &IssueProjectCommandChallenge,
) {
    let [kind, key] = challenge_key(issue);
    let challenge = admin
        .query_one(
            "SELECT challenge.consumed_at IS NULL, idempotency.outcome_kind
               FROM storyos.project_command_challenges AS challenge
               JOIN storyos.command_idempotency AS idempotency USING
                 (owner_user_id, project_id, command_kind, idempotency_key)
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND command_kind = $3 AND idempotency_key = $4::text::uuid",
            &[&USER_A, &project, &kind, &key],
        )
        .await
        .unwrap();
    let runs = admin
        .query_one(
            "SELECT count(*) FROM storyos.agent_runs WHERE project_id = $1::text::uuid",
            &[&project],
        )
        .await
        .unwrap()
        .get::<_, i64>(/*idx*/ 0);
    assert_eq!(
        (
            challenge.get::<_, bool>(0),
            challenge.get::<_, String>(1),
            runs
        ),
        (true, "pending".to_owned(), 0)
    );
}

/// The other transaction writes the Challenge rows next to the key of the Run start. Each write
/// adds index entries next to that key, because `consumed_at` is a column of a unique index. The
/// next statement of the Run start is `mark_consumed`, the only statement that writes its
/// Challenge row, and PostgreSQL makes the Run start the pivot of a read/write cycle there.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_serialization_failure_at_the_challenge_use_takes_the_contention_refusal() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    const PROJECT: &str = "018f0000-0000-7001-8000-000000000cb2";
    const CHAPTER: &str = "018f0000-0000-7001-8000-000000000cbc";
    let (runtime_url, mut admin) = connect_admin().await;
    let store = PostgresProjectReader::new(runtime_url.clone());
    prepare_project(&mut admin, &store, PROJECT, CHAPTER, "cb0").await;
    let mut issues = Vec::new();
    for suffix in ["cb11", "cb21", "cb31"] {
        let issue = issue_run(PROJECT, suffix);
        issue_project_command_challenge(&store, &issue)
            .await
            .unwrap();
        issues.push(issue);
    }
    let [below, run_start, above] = issues.try_into().ok().expect("three issues");
    let [kind, below_key] = challenge_key(&below);
    let [_, above_key] = challenge_key(&above);

    let result = run_start_after_other_write(
        &runtime_url,
        &admin,
        PROJECT,
        CHAPTER,
        &run_start,
        "cb22",
        (
            "UPDATE storyos.project_command_challenges SET consumed_at = clock_timestamp()
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND command_kind = $3 AND idempotency_key IN ($4::text::uuid, $5::text::uuid)",
            &[&USER_A, &PROJECT, &kind, &below_key, &above_key],
        ),
    )
    .await;

    assert_eq!(refused(result), CreateAgentRunRefusal::ConversationBusy);
    assert_nothing_written(&admin, PROJECT, &run_start).await;
}

/// The other transaction writes the current Project Instruction Revision. The Run start reads
/// that row first when it binds the Project Instruction, and PostgreSQL cancels it there.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_serialization_failure_at_the_instruction_read_takes_the_contention_refusal() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    const PROJECT: &str = "018f0000-0000-7001-8000-000000000cb4";
    const CHAPTER: &str = "018f0000-0000-7001-8000-000000000cbd";
    let (runtime_url, mut admin) = connect_admin().await;
    let store = PostgresProjectReader::new(runtime_url.clone());
    prepare_project(&mut admin, &store, PROJECT, CHAPTER, "cb4").await;
    let scope = ProjectScope::new(UserId::new(USER_A), ProjectId::new(PROJECT));
    let instruction = issued(
        &store,
        &scope,
        0xcb48,
        &UPDATE_PROJECT_INSTRUCTION,
        UpdateProjectInstructionInput {
            text: "Write in the past tense.".to_owned(),
            expected_revision: 0,
        },
    )
    .await;
    store
        .update_project_instruction(&instruction.envelope, &instruction.input)
        .await
        .unwrap();
    let run_start = issue_run(PROJECT, "cb51");
    issue_project_command_challenge(&store, &run_start)
        .await
        .unwrap();

    let result = run_start_after_other_write(
        &runtime_url,
        &admin,
        PROJECT,
        CHAPTER,
        &run_start,
        "cb52",
        (
            "UPDATE storyos.project_instruction_revisions SET text = text
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid",
            &[&USER_A, &PROJECT],
        ),
    )
    .await;

    assert_eq!(refused(result), CreateAgentRunRefusal::ConversationBusy);
    assert_nothing_written(&admin, PROJECT, &run_start).await;
}
