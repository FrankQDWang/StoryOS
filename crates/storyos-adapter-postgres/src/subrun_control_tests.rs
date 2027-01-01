//! The cancellation, the pause, and the lost lease of the parent Run while its Subrun works, and
//! the selection of the Worker, at the dispatch seam with the fake destination (ADR 0103).
//! Test prefix lead `76`.

use crate::create_agent_run::earlier_turns::{self, TurnsBefore};
use crate::statement_cache::Client;
use serde_json::{Value, json};
use storyos_adapter_fake_destination::{FakeDestination, START_SUBRUN_SCRIPT};
use storyos_application::{
    AgentRunReadSelection, CancelAgentRunInput, ClaimedAgentRun, CompleteAgentRunError,
    ContractFaultObserver, ContractFaultPoint, DispatchClaim, ModelDispatchStore, NoContractFaults,
    PauseAgentRunInput, ProjectScope, StreamStop, complete_agent_run,
};

use super::tests::{parent, records, scripted, start, subrun_calls, subrun_states};
use crate::shared_tests::writing_boundary::subruns;

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_finish_rule::conversation_of;
use crate::shared_tests::agent_run_steering::{cancellation, steering};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_agent_run::PAUSE_AGENT_RUN;
use crate::shared_tests::command_sequence_background_run::claim_in_project;
use crate::shared_tests::command_sequence_support::{CommandCall, issued, stores};
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::memory_work_schedule::{claim_due, due};
use crate::shared_tests::model_gateway::{Admission, RuntimeClock, claim_run};
use crate::statement_cache::waits::counted_groups;

/// The command that the author sends to the parent Run while its Subrun works.
pub(super) enum Command {
    Cancel(CommandCall<CancelAgentRunInput>),
    Pause(CommandCall<PauseAgentRunInput>),
}

/// The Contract Fault Point observer that settles `command` at the second dispatch claim: the
/// first dispatch claim of the Subrun.
struct CommandAtSubrun<'a> {
    store: &'a PostgresProjectReader,
    command: Command,
    reached: std::sync::Mutex<usize>,
}

impl ContractFaultObserver for CommandAtSubrun<'_> {
    async fn reached(&self, point: ContractFaultPoint) {
        if point != ContractFaultPoint::DispatchClaimed {
            return;
        }
        let count = {
            let mut reached = self.reached.lock().unwrap();
            *reached += 1;
            *reached
        };
        if count != 2 {
            return;
        }
        match &self.command {
            Command::Cancel(call) => {
                (self.store.cancel_agent_run(&call.envelope, &call.input))
                    .await
                    .unwrap();
            }
            Command::Pause(call) => {
                (self.store.pause_agent_run(&call.envelope, &call.input))
                    .await
                    .unwrap();
            }
        }
    }
}

/// Runs the parent Run `run_id` of `scope` with `command` at the first dispatch claim of its
/// Subrun, and gives whether the claim of the parent stopped with a stale fence.
pub(super) async fn commanded(
    store: &PostgresProjectReader,
    admin: &Client,
    (scope, run_id): (&ProjectScope, &str),
    command: Command,
) -> bool {
    let observer = CommandAtSubrun {
        store,
        command,
        reached: std::sync::Mutex::default(),
    };
    let claim = claim_run(admin, scope.clone(), run_id.to_owned()).await;
    let stopped = complete_agent_run(store, &FakeDestination, &observer, &RuntimeClock, &claim);
    matches!(stopped.await, Err(CompleteAgentRunError::StaleFence))
}

/// Completes the Run `run_id` of `scope` with the claim of the Worker, which must select it.
async fn by_worker(store: &PostgresProjectReader, scope: &ProjectScope, run_id: &str) {
    let claim = claim_in_project(store, scope).await.unwrap();
    assert_eq!(claim.run_id, run_id);
    let end = complete_agent_run(
        store,
        &FakeDestination,
        &NoContractFaults,
        &RuntimeClock,
        &claim,
    );
    Box::pin(end).await.unwrap();
}

/// The status and the Run Wakeup of the Run, and the role and the dispatch state of each of its
/// Model Attempts of each role, in the order of their creation. A recorded response makes the
/// dispatch state `settled`. An `abort` Attempt gives whether it names the first Attempt.
async fn run_state(admin: &Client, run_id: &str) -> Value {
    json_of(
        admin,
        "SELECT jsonb_build_array(run.status, run.wakeup_pending,
                  (SELECT jsonb_agg(jsonb_build_array(attempt.attempt_role, attempt.dispatch_state)
                            || CASE WHEN attempt.attempt_role = 'abort' THEN jsonb_build_array(
                                 attempt.payload->>'original_model_attempt_id' =
                                 (SELECT min(first.model_attempt_id::text)
                                    FROM storyos.model_attempts AS first
                                   WHERE first.run_id = run.run_id)) ELSE '[]' END
                            ORDER BY attempt.model_attempt_id)
                     FROM storyos.model_attempts AS attempt WHERE attempt.run_id = run.run_id))::text
           FROM storyos.agent_runs AS run WHERE run.run_id = $1::text::uuid",
        &[&run_id],
    )
    .await
}

/// Items 7 and 8 of #436: a cancellation of the parent while its Subrun works refuses the call of
/// the parent with `run_cancelled` and cancels the Subrun in the same transaction. The Model
/// Attempt of the Subrun in flight gets the wake-up. The Worker then selects the cancelled
/// Subrun and does the duties of a cancelled Run: one `abort` Attempt for the Attempt in flight,
/// and the wake-up is clear. No decision or successor Attempt of the Subrun starts after the
/// cancellation (criterion 5).
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_cancellation_of_the_parent_cancels_its_subrun() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, run_id) = scripted(&store, &admin, "760", "761", START_SUBRUN_SCRIPT).await;
    let cancel = Command::Cancel(cancellation(&store, &scope, 0x76f0, &run_id).await);
    let stopped = commanded(&store, &admin, (&scope, &run_id), cancel).await;
    let subrun = subruns(&admin, &run_id).await.remove(0);
    let cancelled = run_state(&admin, &subrun).await;
    let duties = claim_in_project(&store, &scope).await.map(|claim| {
        let selected = claim.run_id == subrun;
        (claim, selected)
    });
    if let Some((claim, _)) = &duties {
        (complete_agent_run(
            &store,
            &FakeDestination,
            &NoContractFaults,
            &RuntimeClock,
            claim,
        ))
        .await
        .unwrap();
    }

    assert_eq!(
        (
            stopped,
            subrun_calls(&admin, &run_id).await,
            records(&admin, &run_id).await[1].clone(),
            cancelled,
            duties.map(|(_, selected)| selected),
            run_state(&admin, &subrun).await,
        ),
        (
            true,
            json!([["refused", "run_cancelled", null]]),
            json!("cancelled"),
            json!(["cancelled", true, [["decision", "uncertain"]]]),
            Some(true),
            json!([
                "cancelled",
                false,
                [["decision", "uncertain"], ["abort", "settled", true]]
            ]),
        )
    );
}

/// Cancels the parent at the first dispatch claim of its first Subrun, on the one connection of
/// `store`, and keeps the count of the round trips. Its second Subrun is then queued, and the due
/// time of its Conversation is empty.
struct CancelTwoSubruns<'a> {
    store: &'a PostgresProjectReader,
    admin: &'a Client,
    parent: &'a ClaimedAgentRun,
    cancel: CommandCall<CancelAgentRunInput>,
    dispatches: std::sync::atomic::AtomicUsize,
    round_trips: std::sync::OnceLock<usize>,
}

impl ContractFaultObserver for CancelTwoSubruns<'_> {
    async fn reached(&self, point: ContractFaultPoint) {
        let relaxed = std::sync::atomic::Ordering::Relaxed;
        if point != ContractFaultPoint::DispatchClaimed
            || self.dispatches.fetch_add(1, relaxed) != 1
        {
            return;
        }
        let (scope, run_id) = (&self.parent.project_scope, &self.parent.run_id);
        let second = "SELECT tool_call_id::text FROM storyos.tool_calls
                       WHERE run_id = $1::text::uuid ORDER BY call_position DESC LIMIT 1";
        let second = self.admin.query_one(second, &[run_id]).await.unwrap();
        let transaction = (self.store)
            .begin_serializable_project_command_transaction(scope)
            .await
            .unwrap();
        super::start(
            &transaction.client,
            self.parent,
            second.get(/*idx*/ 0),
            super::SubrunTask {
                title: "读",
                brief: "读第一章",
                whole_book: false,
            },
        )
        .await
        .unwrap();
        transaction.commit().await.unwrap();
        let empty = "INSERT INTO storyos.memory_work_schedules
               (owner_user_id, project_id, work_kind, source_id, conversation_id, due_at)
             SELECT owner_user_id, project_id, 'conversation_capture', conversation_id,
                    conversation_id, NULL
               FROM storyos.agent_runs WHERE run_id = $1::text::uuid
             ON CONFLICT (owner_user_id, project_id, work_kind, source_id)
             DO UPDATE SET due_at = NULL";
        self.admin.execute(empty, &[run_id]).await.unwrap();
        let cancelled = (self.store).cancel_agent_run(&self.cancel.envelope, &self.cancel.input);
        let (cancelled, waits) = counted_groups(cancelled).await;
        cancelled.unwrap();
        self.round_trips.set(waits).unwrap();
    }
}

/// A cancellation of a parent whose two `start_subrun` ToolCalls did not end, with an empty due
/// time, has three round trips (#2700). Each Run gets one fence. Only the Subrun with a Model
/// Attempt in flight gets the wakeup. Each ToolCall refuses, and the due time is set.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_cancellation_of_a_parent_with_two_subruns_has_three_round_trips() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    // The first pass prepares each statement on the connection of the cancellation.
    let (counted, _) = stores().await;
    let mut observed = Vec::new();
    for (prefix, next, key) in [("1f0", "21d", 0x21f1), ("230", "237", 0x23b1)] {
        observed.clear();
        let script = format!("{START_SUBRUN_SCRIPT} 2");
        let (scope, run_id) = scripted(&store, &admin, prefix, next, &script).await;
        let cancel = cancellation(&store, &scope, key, &run_id).await;
        let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
        let observer = CancelTwoSubruns {
            store: &counted,
            admin: &admin,
            parent: &claim,
            cancel,
            dispatches: Default::default(),
            round_trips: Default::default(),
        };
        let end = complete_agent_run(&store, &FakeDestination, &observer, &RuntimeClock, &claim);
        let stopped = matches!(Box::pin(end).await, Err(CompleteAgentRunError::StaleFence));
        let mut runs = subruns(&admin, &run_id).await;
        runs.insert(0, run_id.clone());
        let states = json_of(
            &admin,
            "SELECT jsonb_agg(jsonb_build_array(status, fence_token, wakeup_pending)
                              ORDER BY array_position($1::text[], run_id::text))::text
               FROM storyos.agent_runs WHERE run_id = ANY($1::text[]::uuid[])",
            &[&runs],
        )
        .await;
        let conversation = "SELECT conversation_id::text FROM storyos.agent_runs
                             WHERE run_id = $1::text::uuid";
        let conversation = admin.query_one(conversation, &[&run_id]).await.unwrap();
        observed.push((
            stopped,
            observer.round_trips.get().copied(),
            states,
            subrun_calls(&admin, &run_id).await,
            due(&admin, conversation.get(/*idx*/ 0)).await,
        ));
        // Later files drain all queued work.
        crate::shared_tests::wake_probe::park_work_of(&admin, &[&scope]).await;
    }

    assert_eq!(
        observed,
        [(
            true,
            Some(3),
            json!([
                ["cancelled", 2, false],
                // The claim of the Worker gave the first fence.
                ["cancelled", 2, true],
                ["cancelled", 1, false]
            ]),
            json!([
                ["refused", "run_cancelled", null],
                ["refused", "run_cancelled", null]
            ]),
            Some(Some(true)),
        )]
    );
}

/// Item 7 of #436: a pause of the parent while its Subrun works changes no record of the Subrun,
/// and the stopped work records no response. After a steering input, the next claim of the parent
/// continues the same Subrun, and the call settles with its answer (criterion 6).
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_pause_of_the_parent_continues_the_same_subrun_after_the_steering_input() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, run_id) = scripted(&store, &admin, "762", "763", START_SUBRUN_SCRIPT).await;
    let input = PauseAgentRunInput {
        run_id: run_id.clone(),
    };
    let pause = Command::Pause(issued(&store, &scope, 0x76f1, &PAUSE_AGENT_RUN, input).await);
    let stopped = commanded(&store, &admin, (&scope, &run_id), pause).await;
    let subrun = subruns(&admin, &run_id).await.remove(0);
    let paused = (
        run_state(&admin, &run_id).await,
        run_state(&admin, &subrun).await,
    );
    let steer = steering(&store, &scope, 0x76f2, &run_id, "继续。", None).await;
    (store.steer_agent_run(&steer.envelope, &steer.input))
        .await
        .unwrap();
    by_worker(&store, &scope, &run_id).await;
    // The fake destination answers the brief of the Subrun with its advice text.
    let answer = storyos_core::ADVISORY_TEXT;

    assert_eq!(
        (
            stopped,
            paused,
            subruns(&admin, &run_id).await,
            subrun_calls(&admin, &run_id).await,
            records(&admin, &run_id).await[1].clone(),
        ),
        (
            true,
            // The stopped work of the Subrun recorded no response.
            (
                json!(["paused", false, [["decision", "settled"]]]),
                json!(["claimed", false, [["decision", "uncertain"]]])
            ),
            vec![subrun],
            json!([["settled", null, answer]]),
            json!("completed"),
        )
    );
}

/// Expire the parent lease at the first dispatch of the fourth Subrun.
struct AtDispatch<'a> {
    store: &'a PostgresProjectReader,
    admin: &'a Client,
    parent: &'a ClaimedAgentRun,
    reached: std::sync::Mutex<usize>,
    takeover: std::sync::Mutex<Option<ClaimedAgentRun>>,
}

impl AtDispatch<'_> {
    async fn quiet_commit(&self, claim: &ClaimedAgentRun) -> Option<StreamStop> {
        let row = self
            .admin
            .query_one(
                "SELECT attempt.model_attempt_id::text
               FROM storyos.agent_runs AS run
               JOIN storyos.model_attempts AS attempt USING (owner_user_id, project_id, run_id)
              WHERE run.run_id = $1::text::uuid AND run.status = 'claimed'
                AND attempt.attempt_role = 'decision'
                AND attempt.decision_position = run.active_decision_position",
                &[&claim.run_id],
            )
            .await
            .unwrap();
        let dispatch = DispatchClaim {
            model_attempt_id: row.get(0),
        };
        self.store
            .append_model_stream_events(claim, &dispatch, &[], /*reference*/ None)
            .await
            .unwrap()
    }
}

impl ContractFaultObserver for AtDispatch<'_> {
    async fn reached(&self, point: ContractFaultPoint) {
        if point != ContractFaultPoint::DispatchClaimed {
            return;
        }
        let count = {
            let mut reached = self.reached.lock().unwrap();
            *reached += 1;
            *reached
        };
        // The parent makes one request. Each of the first three Subruns makes two.
        if count != 8 {
            return;
        }
        let row = self
            .admin
            .query_one(
                "SELECT child.run_id::text, child.fence_token
               FROM storyos.subrun_requests AS request
               JOIN storyos.agent_runs AS child
                 ON (child.owner_user_id, child.project_id, child.run_id) =
                    (request.owner_user_id, request.project_id, request.subrun_run_id)
              WHERE request.parent_run_id = $1::text::uuid AND child.status = 'claimed'",
                &[&self.parent.run_id],
            )
            .await
            .unwrap();
        let child = ClaimedAgentRun {
            project_scope: self.parent.project_scope.clone(),
            run_id: row.get(0),
            fence_token: row.get(1),
        };
        // The parent has a Decision. Its Subrun still accepts an empty batch until the
        // parent lease expires. Check the same child fence before the next claim.
        assert_eq!(
            self.quiet_commit(self.parent).await,
            Some(StreamStop::StaleFence)
        );
        assert_eq!(self.quiet_commit(&child).await, None);
        self.admin.execute(
            "UPDATE storyos.agent_runs SET lease_expires_at = clock_timestamp() - interval '1 second'
              WHERE run_id = $1::text::uuid",
            &[&self.parent.run_id],
        ).await.unwrap();
        assert_eq!(
            self.quiet_commit(&child).await,
            Some(StreamStop::StaleFence)
        );
        let takeover = claim_in_project(self.store, &self.parent.project_scope)
            .await
            .unwrap();
        assert_eq!(takeover.run_id, self.parent.run_id);
        *self.takeover.lock().unwrap() = Some(takeover);
    }
}

/// The old Subrun must stop even at a quiet interval. The next Worker continues the same
/// fourth Subrun. The limit of four Subrun Requests must not refuse that existing request.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_lost_lease_of_the_parent_continues_the_same_fourth_subrun() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, run_id) = scripted(&store, &admin, "764", "765", "SCRIPT:start_subrun 4").await;
    let claim = claim_run(&admin, scope, run_id.clone()).await;
    let observer = AtDispatch {
        store: &store,
        admin: &admin,
        parent: &claim,
        reached: std::sync::Mutex::default(),
        takeover: std::sync::Mutex::default(),
    };
    let stopped = complete_agent_run(&store, &FakeDestination, &observer, &RuntimeClock, &claim);
    assert!(matches!(
        stopped.await,
        Err(CompleteAgentRunError::StaleFence)
    ));
    let before = subruns(&admin, &run_id).await;
    let states = subrun_states(&admin, &run_id).await;
    let takeover = observer.takeover.into_inner().unwrap().unwrap();
    let end = complete_agent_run(
        &store,
        &FakeDestination,
        &NoContractFaults,
        &RuntimeClock,
        &takeover,
    );
    Box::pin(end).await.unwrap();
    assert_eq!(subruns(&admin, &run_id).await, before);
    // The fake destination answers the brief of each Subrun with its advice text.
    let answer = storyos_core::ADVISORY_TEXT;

    assert_eq!(
        (
            states,
            subrun_calls(&admin, &run_id).await,
            records(&admin, &run_id).await[1].clone()
        ),
        (
            json!([
                ["completed", 2],
                ["completed", 2],
                ["completed", 2],
                ["claimed", 1]
            ]),
            json!([
                ["settled", null, answer],
                ["settled", null, answer],
                ["settled", null, answer],
                ["settled", null, answer]
            ]),
            json!("completed"),
        )
    );
}

/// Items 3 and 7 of #436: the Worker never selects a queued Subrun, or a claimed Subrun whose
/// lease expired, also when no other work exists (criterion 8). `getAgentRun` with the identity
/// of a Subrun answers as for a Run that does not exist, the earlier turns of the Conversation of
/// the parent and the input of its capture do not read the Subrun (criterion 11). Test
/// prefix lead `75`.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn no_worker_claim_no_run_read_and_no_earlier_turn_gives_a_subrun() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    // A lease of one second, so that the lease of the claimed Subrun expires in the test.
    let store = store.with_readable_export_lease_ttl(std::time::Duration::from_secs(1));
    let (scope, run_id) = parent(&store, &admin, "750", "751").await;
    start(&store, &admin, &scope, &run_id, "读第一章").await;
    let queued_claim = claim_in_project(&store, &scope).await;
    // A pause of the parent keeps its Subrun `claimed`.
    let (scope, parent_run_id) = scripted(&store, &admin, "752", "753", START_SUBRUN_SCRIPT).await;
    let input = PauseAgentRunInput {
        run_id: parent_run_id.clone(),
    };
    let pause = Command::Pause(issued(&store, &scope, 0x75f0, &PAUSE_AGENT_RUN, input).await);
    commanded(&store, &admin, (&scope, &parent_run_id), pause).await;
    let subrun = subruns(&admin, &parent_run_id).await.remove(0);
    tokio::time::sleep(std::time::Duration::from_millis(1100)).await;
    let lease = "SELECT to_jsonb(lease_expires_at < clock_timestamp())::text
                   FROM storyos.agent_runs WHERE run_id = $1::text::uuid";
    let expired = (
        run_state(&admin, &subrun).await,
        json_of(&admin, lease, &[&subrun]).await,
        claim_in_project(&store, &scope).await.is_none(),
    );
    let steer = steering(&store, &scope, 0x75f1, &parent_run_id, "继续。", None).await;
    (store.steer_agent_run(&steer.envelope, &steer.input))
        .await
        .unwrap();
    by_worker(&store, &scope, &parent_run_id).await;
    let read = |run_id: String| {
        let (store, scope) = (&store, &scope);
        async move {
            (store.read_agent_run(scope, &run_id, &AgentRunReadSelection::Current))
                .await
                .unwrap()
                .is_some()
        }
    };
    let parent = admin
        .query_one(
            "SELECT chapter_id::text, conversation_id::text FROM storyos.agent_runs
              WHERE run_id = $1::text::uuid",
            &[&parent_run_id],
        )
        .await
        .unwrap();
    let (chapter_id, conversation): (String, String) = (parent.get(0), parent.get(1));
    // The capture of the Conversation of the parent starts. Each message of its saved input
    // names its Run: the distinct Runs of those messages.
    claim_due(&store, &admin, &scope, &conversation).await;
    let capture = json_of(
        &admin,
        r#"SELECT jsonb_agg(DISTINCT found[1])::text
             FROM storyos.memory_captures AS capture
             JOIN storyos.context_assembly_manifests AS manifest ON manifest.run_id = capture.run_id,
                  jsonb_array_elements(manifest.payload->'selected') AS item,
                  regexp_matches(item->>'content', '"run_id":"([0-9a-f-]+)"', 'g') AS found
            WHERE capture.conversation_id = $1::text::uuid
              AND item->>'source_class' = 'memory_capture_input'"#,
        &[&conversation],
    )
    .await;
    let next = Admission {
        conversation: conversation_of("753"),
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, "754")
    .await;
    let turns = earlier_turns::read(&admin, &scope, TurnsBefore::Run(&next))
        .await
        .unwrap();

    assert_eq!(
        (
            queued_claim.is_none(),
            expired,
            read(subrun.clone()).await,
            read(parent_run_id.clone()).await,
            (turns.iter())
                .map(|turn| turn.messages[0].source.run_id.clone())
                .collect::<Vec<_>>(),
            capture,
        ),
        (
            true,
            (
                json!(["claimed", false, [["decision", "uncertain"]]]),
                json!(true),
                true
            ),
            false,
            true,
            vec![parent_run_id.clone()],
            // The input of the capture has only the parent: the Subrun is not in it.
            json!([parent_run_id]),
        )
    );
}

/// ADR 0112: a cancellation of the parent while its Subrun has a Model Attempt in flight
/// sends a Wake Notification on `storyos_work`. The parent waits for its Subrun and has no Attempt
/// in flight, so the Subrun alone makes the cancelled Run claimable. The writes of the claims and
/// of the work before it send none.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_cancellation_of_a_working_subrun_with_a_model_attempt_in_flight_sends_a_wake_notification()
 {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, run_id) = scripted(&store, &admin, "424", "428", START_SUBRUN_SCRIPT).await;
    let cancel = Command::Cancel(cancellation(&store, &scope, 0x42f2, &run_id).await);
    let mut probe = crate::shared_tests::wake_probe::WakeProbe::listen().await;

    let stopped = commanded(&store, &admin, (&scope, &run_id), cancel).await;

    let arrived = probe.arrived().await;
    crate::shared_tests::wake_probe::park_work_of(&admin, &[&scope]).await;
    assert_eq!(
        (stopped, arrived),
        (
            true,
            vec![crate::listener_connection::WORK_CHANNEL.to_owned()]
        )
    );
}
