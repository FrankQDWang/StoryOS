use super::*;
use storyos_application::{CreateAgentRunOutcome, ProjectCommandError};

const PROJECT: &str = "018f0000-0000-7001-8000-0000000002b2";
const CHAPTER: &str = "018f0000-0000-7001-8000-0000000002bc";
const WAIT_PROJECT: &str = "018f0000-0000-7001-8000-0000000002bb";
const WAIT_CHAPTER: &str = "018f0000-0000-7001-8000-0000000002bd";

/// The message of `ids_suffix`, the first one of a new Conversation.
fn message(project: &str, chapter: &str, ids_suffix: &str) -> CommandCall<CreateAgentRunInput> {
    run_command(
        issue_run(project, ids_suffix),
        ids_suffix,
        ConversationSelection::New,
        &format!("018f0000-0000-7001-8000-00000006{ids_suffix}"),
        chapter,
    )
}

fn committed(settlement: &CreateAgentRunSettlement) -> CreateAgentRunOutcome {
    let run = admitted(settlement);
    CreateAgentRunOutcome::Committed {
        run_id: run.run_id.clone(),
        conversation_id: run.conversation_id.clone(),
    }
}

async fn runs(admin: &Client) -> i64 {
    admin
        .query_one(
            "SELECT count(*) FROM storyos.agent_runs WHERE project_id = $1::text::uuid",
            &[&PROJECT],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0)
}

/// The author stopped a message with no answer, so its key closes. A copy that arrives later makes
/// no Run. A message that was admitted first gives its Run at each close.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_close_of_a_message_key_gives_its_run_or_stops_each_later_copy() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (runtime_url, mut admin) = connect_admin().await;
    let store = PostgresProjectReader::new(runtime_url.clone());
    prepare_project(&mut admin, &store, PROJECT, CHAPTER, "2b0").await;
    let [stopped, sent] = ["2b31", "2b32"].map(|suffix| message(PROJECT, CHAPTER, suffix));
    let key = &stopped.envelope.command_binding;

    let closes = [
        store.close_agent_run_key(key).await.unwrap(),
        store.close_agent_run_key(key).await.unwrap(),
    ];
    let late = create(&store, stopped).await;

    assert_eq!(closes, [const { CreateAgentRunOutcome::Closed }; 2]);
    assert!(
        matches!(
            late,
            Err(RefusableCommandError::Command(
                ProjectCommandError::NotApplied
            ))
        ),
        "{late:?}"
    );
    assert_eq!(runs(&admin).await, 0);

    let key = sent.envelope.command_binding.clone();
    let mut other = key.clone();
    other.canonical_command_digest = format!(
        "sha256:storyos.command.createAgentRun.jcs.v1:{}",
        "e".repeat(64)
    );
    let run = create(&store, sent).await.unwrap();
    assert_eq!(
        store.close_agent_run_key(&key).await.unwrap(),
        committed(&run)
    );
    let refused = store.close_agent_run_key(&other).await;
    assert!(
        matches!(refused, Err(ProjectCommandError::BindingConflict)),
        "{refused:?}"
    );
}

/// A close during the admission of its message waits for it, and gives its Run.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_close_during_the_admission_of_its_message_gives_the_run() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (runtime_url, mut admin) = connect_admin().await;
    let store = PostgresProjectReader::new(runtime_url.clone());
    prepare_project(&mut admin, &store, WAIT_PROJECT, WAIT_CHAPTER, "2b4").await;
    let sent = message(WAIT_PROJECT, WAIT_CHAPTER, "2ba1");
    let key = sent.envelope.command_binding.clone();
    let (_, gate) = connect_admin().await;
    gate.batch_execute(&format!(
        "BEGIN; SELECT 1 FROM storyos.scope_counters WHERE project_id = '{WAIT_PROJECT}' FOR UPDATE"
    ))
    .await
    .unwrap();
    let gate_pid: i32 = gate
        .query_one("SELECT pg_backend_pid()", &[])
        .await
        .unwrap()
        .get(/*idx*/ 0);
    let sending = named_store(&runtime_url, "storyos_message_of_a_close");
    let close_after_the_claim = async {
        let counters = "storyos.scope_counters";
        let message_pid =
            wait_for_row_lock_of(&admin, "storyos_message_of_a_close", gate_pid, counters).await;
        let open_gate = async {
            wait_until_blocked_by(&admin, message_pid).await;
            gate.batch_execute("ROLLBACK").await.unwrap();
        };
        tokio::join!(store.close_agent_run_key(&key), open_gate).0
    };

    let (sent, closed) = tokio::join!(create(&sending, sent), close_after_the_claim);

    assert_eq!(closed.unwrap(), committed(&sent.unwrap()));
}

/// Waits until a backend waits for `holder`.
async fn wait_until_blocked_by(monitor: &Client, holder: i32) {
    tokio::time::timeout(Duration::from_secs(/*secs*/ 10), async {
        loop {
            let blocked: bool = monitor
                .query_one(
                    "SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_locks
                      WHERE $1::int = ANY(pg_catalog.pg_blocking_pids(pid)))",
                    &[&holder],
                )
                .await
                .unwrap()
                .get(/*idx*/ 0);
            if blocked {
                return;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("the close must wait for the message");
}
