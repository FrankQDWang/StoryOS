use super::*;
use crate::shared_tests::command_sequence_project_session::UPDATE_PROJECT_INSTRUCTION;
use crate::shared_tests::command_sequence_support::issued;
use storyos_application::UpdateProjectInstructionInput;

/// Starts the Run of `binding` while a serializable transaction of another command reads the row
/// of its idempotency key, which is not there, and keeps the Project lock. When the Run start waits
/// for that lock, the other transaction sends `write` and commits. Then the first statement of the
/// Run start that meets the write of the other transaction gets 40001.
async fn run_start_after_other_write(
    store_url: &str,
    admin: &Client,
    project: &str,
    chapter: &str,
    binding: &ProjectCommandChallengeBinding,
    ids_suffix: &str,
    write: (&str, &[&(dyn tokio_postgres::types::ToSql + Sync)]),
) -> Result<CreateAgentRunSettlement, CreateAgentRunCommandError> {
    let call = run_command(
        binding.clone(),
        ids_suffix,
        ConversationSelection::New,
        &format!("018f0000-0000-7001-8000-00000006{ids_suffix}"),
        chapter,
    );
    let (_, other) = connect_admin().await;
    other
        .batch_execute("BEGIN ISOLATION LEVEL SERIALIZABLE")
        .await
        .unwrap();
    other
        .query_one(
            "SELECT count(*) FROM storyos.command_idempotency
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND command_kind = $3 AND idempotency_key = $4::text::uuid",
            &[
                &USER_A,
                &project,
                &binding.command_kind,
                &binding.idempotency_key,
            ],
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
    let other_commits_after_the_wait = async {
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
    tokio::join!(create(&run_start_store, call), other_commits_after_the_wait).0
}

/// Asserts that the Run start of `binding` left its key with no row and wrote no Run.
async fn assert_nothing_written(
    admin: &Client,
    project: &str,
    binding: &ProjectCommandChallengeBinding,
) {
    let rows = admin
        .query_one(
            "SELECT (SELECT count(*) FROM storyos.command_idempotency
                      WHERE idempotency_key = $1::text::uuid),
                    (SELECT count(*) FROM storyos.agent_runs WHERE project_id = $2::text::uuid)",
            &[&binding.idempotency_key, &project],
        )
        .await
        .unwrap();
    assert_eq!((rows.get::<_, i64>(0), rows.get::<_, i64>(1)), (0, 0));
}

/// A repeat with the same key waits for the Project lock of the first request, which is still at
/// its write of the counters. Its claim then cannot serialize, so it runs one more time and gives
/// the answer of the first request, not a refusal.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_repeat_during_the_first_request_gives_the_answer_of_the_first_request() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    const PROJECT: &str = "018f0000-0000-7001-8000-000000000cb2";
    const CHAPTER: &str = "018f0000-0000-7001-8000-000000000cbc";
    let (runtime_url, mut admin) = connect_admin().await;
    let store = PostgresProjectReader::new(runtime_url.clone());
    prepare_project(&mut admin, &store, PROJECT, CHAPTER, "cb0").await;
    let binding = issue_run(PROJECT, "cb11");
    let [first, repeat] = ["cb12", "cb22"].map(|ids_suffix| {
        run_command(
            binding.clone(),
            ids_suffix,
            ConversationSelection::New,
            &format!("018f0000-0000-7001-8000-00000006{ids_suffix}"),
            CHAPTER,
        )
    });
    let (_, gate) = connect_admin().await;
    gate.batch_execute(&format!(
        "BEGIN; SELECT 1 FROM storyos.scope_counters WHERE project_id = '{PROJECT}' FOR UPDATE"
    ))
    .await
    .unwrap();
    let gate_pid: i32 = gate
        .query_one("SELECT pg_backend_pid()", &[])
        .await
        .unwrap()
        .get(/*idx*/ 0);
    let first_store = named_store(&runtime_url, "storyos_first_request");
    let repeat_store = named_store(&runtime_url, "storyos_repeat_request");
    let repeat_after_first_waits = async {
        let counters = "storyos.scope_counters";
        let first_pid =
            wait_for_row_lock_of(&admin, "storyos_first_request", gate_pid, counters).await;
        let open_gate = async {
            let projects = "storyos.projects";
            wait_for_row_lock_of(&admin, "storyos_repeat_request", first_pid, projects).await;
            gate.batch_execute("ROLLBACK").await.unwrap();
        };
        tokio::join!(create(&repeat_store, repeat), open_gate).0
    };

    let (first, repeated) = tokio::join!(create(&first_store, first), repeat_after_first_waits);

    assert_eq!(repeated.unwrap(), first.unwrap());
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
