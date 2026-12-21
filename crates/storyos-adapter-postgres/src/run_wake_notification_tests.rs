//! The Wake Notification on `storyos_run` (ADR 0112): the trigger of each table of the
//! Run read and of the Subrun read, one test for each transaction site that changes them while a
//! Run works, and a rollback. Test prefix leads `24` and `25`: the prefixes `241` to `24f` and
//! `25a` to `25d`, and the bases `0x2500` to `0x259a` and `0x25e0` to `0x25fa`.

use std::sync::Mutex;
use std::time::Duration;

use serde_json::json;
use storyos_adapter_fake_destination::{FakeDestination, FakeEmbeddings, START_SUBRUN_SCRIPT};
use storyos_application::{
    ChapterId, ClaimedAgentRun, CompleteAgentRunError, ConversationSelection, DestinationRequest,
    DispatchClaim, DispatchRecord, EmbeddingClaim, EmbeddingDispatchStore, EmbeddingProjection,
    EmbeddingRecord, EmbeddingResult, EmbeddingRoute, ModelDispatchStore, NextDispatchWork,
    NoContractFaults, NoToolDestination, OpenChapter, ProjectReadError, ProjectScope,
    QuestionSearch, ResponseReference, StreamStop, SubrunWork, ToolCallRequest, ToolDispatchClaim,
    ToolDispatchRecord, ToolDispatchStore, ToolWork, WirePayloadProjection, complete_agent_run,
    complete_agent_run_with_destinations, complete_agent_run_with_tools, open_chapter,
};
use storyos_core::{
    EmbeddingInput, EmbeddingRefusal, EmbeddingRegistration, ModelAdapter, NativeStreamItem,
    TransitionOutcome,
};

use crate::PostgresProjectReader;
use crate::command_sequence::{ProjectCommand, settle_project_command};
use crate::listener_connection::RUN_CHANNEL;
use crate::shared_tests::agent_run_retrieval::adapter;
use crate::shared_tests::agent_run_steering::{cancellation, queued, steering};
use crate::shared_tests::agent_run_tool_dispatch::{
    Hooked, RESULT, checked_destination, exa_tools, mcp_replies, reply, tool_run,
    web_search_requests,
};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::chapter_capture_schedule::fixture;
use crate::shared_tests::chapter_list_context::admitted;
use crate::shared_tests::command_sequence_acceptance::accept_proposal_call;
use crate::shared_tests::command_sequence_agent_run::pause_agent_run_call;
use crate::shared_tests::command_sequence_background_run::claim_in_project;
use crate::shared_tests::command_sequence_proposal_decision::{
    reject_proposal_operations_call, withdraw_proposal_call,
};
use crate::shared_tests::command_sequence_proposal_undo_chain::undo_latest;
use crate::shared_tests::command_sequence_secondary_operation::{
    edit_secondary_candidate, two_operation_proposal,
};
use crate::shared_tests::command_sequence_support::{
    CommandCall, SequenceError, applied, seed_project, stores, undo_named,
};
use crate::shared_tests::command_sequence_undo::{Case, undo_call};
use crate::shared_tests::delete_structure::settle_delete_chapter;
use crate::shared_tests::memory_capture::park_queued_author_runs;
use crate::shared_tests::model_gateway::{Admission, RuntimeClock, assisted_chapter, claim_run};
use crate::shared_tests::passage_vectors::{chapter, index, texts};
use crate::shared_tests::project_embedding_binding::FAKE;
use crate::shared_tests::set_current_chapter_authority::open_session;
use crate::shared_tests::test_leads::block_suffix;
use crate::shared_tests::update_structure::{Seeded, Sibling};
use crate::shared_tests::wake_probe::{WakeProbe, park_work_of};
use crate::statement_cache::Client;

/// The tables of the Run read and of the Subrun read that a transaction can change while a Run
/// works (the list of the migration `0006`).
const RUN_TABLES: [&str; 19] = [
    "agent_runs",
    "model_attempts",
    "tool_calls",
    "subrun_requests",
    "context_assembly_manifests",
    "active_context_compactions",
    "context_reference_recoveries",
    "research_artifacts",
    "memory_entry_versions",
    "project_activity_event_payloads",
    "proposals",
    "proposal_heads",
    "proposal_revisions",
    "proposal_operations",
    "proposal_generations",
    "proposal_stream_events",
    "manuscript_objects",
    "authoritative_heads",
    "chapter_removal_decisions",
];

/// The tables of `RUN_TABLES` that have no trigger of `storyos.notify_storyos_run()` that fires
/// for an ordinary insert, update, and delete.
async fn tables_without_run_trigger(admin: &Client) -> Vec<String> {
    admin
        .query(
            "SELECT watched.name FROM unnest($1::text[]) AS watched(name)
              WHERE NOT EXISTS (
                SELECT 1 FROM pg_trigger AS trigger
                  JOIN pg_class AS class ON class.oid = trigger.tgrelid
                  JOIN pg_namespace AS namespace ON namespace.oid = class.relnamespace
                 WHERE namespace.nspname = 'storyos' AND class.relname = watched.name
                   AND trigger.tgfoid = 'storyos.notify_storyos_run()'::regprocedure
                   AND trigger.tgenabled IN ('O', 'A') AND NOT trigger.tgisinternal
                   -- A row trigger (1) for insert (4), delete (8), and update (16).
                   AND trigger.tgtype & 29 = 29)",
            &[&RUN_TABLES.as_slice()],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| row.get(/*idx*/ 0))
        .collect()
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_table_of_the_two_reads_has_a_storyos_run_trigger() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (_store, admin) = stores().await;

    assert_eq!(
        tables_without_run_trigger(&admin).await,
        Vec::<String>::new()
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_run_trigger_guard_refuses_a_table_with_no_trigger() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (_store, admin) = stores().await;
    admin
        .batch_execute(
            "BEGIN;
             DROP TRIGGER tool_calls_storyos_run ON storyos.tool_calls;
             ALTER TABLE storyos.agent_runs ENABLE REPLICA TRIGGER agent_runs_storyos_run;
             DROP TRIGGER model_attempts_storyos_run ON storyos.model_attempts;
             CREATE TRIGGER model_attempts_storyos_run AFTER UPDATE ON storyos.model_attempts
               FOR EACH ROW EXECUTE FUNCTION storyos.notify_storyos_run();",
        )
        .await
        .unwrap();

    let refused = tables_without_run_trigger(&admin).await;
    admin.batch_execute("ROLLBACK").await.unwrap();

    assert_eq!(refused, ["agent_runs", "model_attempts", "tool_calls"]);
}

/// The same write sends a Wake Notification on `storyos_run` when it commits, and none when it
/// rolls back.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_transaction_that_rolls_back_sends_no_run_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, _chapter_id, run_id) = queued(&store, "241").await;
    let claim = claim_run(&admin, scope.clone(), run_id).await;
    let mut probe = WakeProbe::listen_to(RUN_CHANNEL).await;
    let renew = |end: &str| {
        format!(
            "BEGIN;
             UPDATE storyos.agent_runs SET lease_expires_at = clock_timestamp()
              WHERE run_id = '{}';
             {end};",
            claim.run_id
        )
    };

    admin.batch_execute(&renew("ROLLBACK")).await.unwrap();
    let rolled_back = probe.arrived().await;
    admin.batch_execute(&renew("COMMIT")).await.unwrap();

    let committed = probe.arrived().await;
    park_work_of(&admin, &[&scope]).await;
    assert_eq!(
        (rolled_back, committed),
        (vec![], vec![RUN_CHANNEL.to_owned()])
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_claim_of_a_run_sends_a_run_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    park_queued_author_runs(&admin).await;
    let (scope, _chapter_id, run_id) = queued(&store, "242").await;
    let mut probe = WakeProbe::listen_to(RUN_CHANNEL).await;

    let claimed = claim_in_project(&store, &scope)
        .await
        .map(|claim| claim.run_id);

    let arrived = probe.arrived().await;
    park_work_of(&admin, &[&scope]).await;
    assert_eq!(
        (claimed, arrived),
        (Some(run_id), vec![RUN_CHANNEL.to_owned()])
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_renewal_of_the_run_lease_sends_a_run_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, _chapter_id, run_id) = queued(&store, "243").await;
    let claim = claim_run(&admin, scope.clone(), run_id).await;
    let mut probe = WakeProbe::listen_to(RUN_CHANNEL).await;

    let renewed = store.renew_agent_run_lease(&claim).await.unwrap().is_some();

    let arrived = probe.arrived().await;
    park_work_of(&admin, &[&scope]).await;
    assert_eq!((renewed, arrived), (true, vec![RUN_CHANNEL.to_owned()]));
}

/// One call of the gateway: its name, the Run of its claim, and the channels of the notifications
/// that arrived after it.
type Call = (&'static str, String, Vec<String>);

/// A store of the gateway that reads the probe after each call, and keeps each call.
struct Probed<'a> {
    store: &'a PostgresProjectReader,
    probe: tokio::sync::Mutex<WakeProbe>,
    calls: Mutex<Vec<Call>>,
}

impl<'a> Probed<'a> {
    async fn new(store: &'a PostgresProjectReader) -> Self {
        let probe = tokio::sync::Mutex::new(WakeProbe::listen_to(RUN_CHANNEL).await);
        Self {
            store,
            probe,
            calls: Mutex::default(),
        }
    }

    async fn after<T>(&self, name: &'static str, claim: &ClaimedAgentRun, result: T) -> T {
        let arrived = self.probe.lock().await.arrived().await;
        let call = (name, claim.run_id.clone(), arrived);
        self.calls.lock().unwrap().push(call);
        result
    }
}

impl ModelDispatchStore for Probed<'_> {
    async fn next_dispatch_work(
        &self,
        claim: &ClaimedAgentRun,
        adapters: &'static [ModelAdapter],
    ) -> Result<NextDispatchWork, CompleteAgentRunError> {
        let work = self.store.next_dispatch_work(claim, adapters).await;
        self.after("next_dispatch_work", claim, work).await
    }

    async fn commit_dispatch_claim(
        &self,
        claim: &ClaimedAgentRun,
        request: &DestinationRequest,
        projection: &WirePayloadProjection,
    ) -> Result<Option<DispatchClaim>, CompleteAgentRunError> {
        let claimed = self
            .store
            .commit_dispatch_claim(claim, request, projection)
            .await;
        self.after("commit_dispatch_claim", claim, claimed).await
    }

    async fn append_model_stream_events(
        &self,
        claim: &ClaimedAgentRun,
        dispatch: &DispatchClaim,
        events: &[NativeStreamItem],
        reference: Option<&ResponseReference>,
    ) -> Result<Option<StreamStop>, CompleteAgentRunError> {
        let appended = self
            .store
            .append_model_stream_events(claim, dispatch, events, reference)
            .await;
        self.after("append_model_stream_events", claim, appended)
            .await
    }

    async fn renew_agent_run_lease(
        &self,
        claim: &ClaimedAgentRun,
    ) -> Result<Option<Duration>, CompleteAgentRunError> {
        let renewed = self.store.renew_agent_run_lease(claim).await;
        self.after("renew_agent_run_lease", claim, renewed).await
    }

    async fn record(
        &self,
        claim: &ClaimedAgentRun,
        record: DispatchRecord<'_>,
    ) -> Result<(), CompleteAgentRunError> {
        let recorded = ModelDispatchStore::record(self.store, claim, record).await;
        self.after("record", claim, recorded).await
    }
}

impl EmbeddingDispatchStore for Probed<'_> {
    async fn embedding_route(
        &self,
        scope: &ProjectScope,
    ) -> Result<Option<EmbeddingRoute>, ProjectReadError> {
        self.store.embedding_route(scope).await
    }

    async fn commit_embedding_claim(
        &self,
        scope: &ProjectScope,
        registration: Option<&'static EmbeddingRegistration>,
        input: &EmbeddingInput,
        projection: &EmbeddingProjection,
    ) -> Result<Result<EmbeddingClaim, EmbeddingRefusal>, ProjectReadError> {
        (self.store)
            .commit_embedding_claim(scope, registration, input, projection)
            .await
    }

    async fn record_embedding(
        &self,
        scope: &ProjectScope,
        claim: &EmbeddingClaim,
        record: &EmbeddingRecord<'_>,
    ) -> Result<(), ProjectReadError> {
        self.store.record_embedding(scope, claim, record).await
    }
}

impl ToolDispatchStore for Probed<'_> {
    async fn next_tool_call(
        &self,
        claim: &ClaimedAgentRun,
    ) -> Result<Option<ToolWork>, CompleteAgentRunError> {
        let work = self.store.next_tool_call(claim).await;
        self.after("next_tool_call", claim, work).await
    }

    async fn record_question_search(
        &self,
        claim: &ClaimedAgentRun,
        search: &QuestionSearch,
        result: EmbeddingResult,
    ) -> Result<(), CompleteAgentRunError> {
        let recorded = self
            .store
            .record_question_search(claim, search, result)
            .await;
        self.after("record_question_search", claim, recorded).await
    }

    async fn take_subrun(
        &self,
        claim: &ClaimedAgentRun,
        work: &SubrunWork,
    ) -> Result<Option<ClaimedAgentRun>, CompleteAgentRunError> {
        let taken = self.store.take_subrun(claim, work).await;
        self.after("take_subrun", claim, taken).await
    }

    async fn commit_tool_dispatch_claim(
        &self,
        claim: &ClaimedAgentRun,
        request: &ToolCallRequest,
        projection: &WirePayloadProjection,
    ) -> Result<Option<ToolDispatchClaim>, CompleteAgentRunError> {
        let claimed = self
            .store
            .commit_tool_dispatch_claim(claim, request, projection)
            .await;
        self.after("commit_tool_dispatch_claim", claim, claimed)
            .await
    }

    async fn record_tool_call(
        &self,
        claim: &ClaimedAgentRun,
        record: ToolDispatchRecord<'_>,
    ) -> Result<(), CompleteAgentRunError> {
        let recorded = self.store.record_tool_call(claim, record).await;
        self.after("record_tool_call", claim, recorded).await
    }
}

/// The calls of the gateway for one Run of the Subrun script of the fake model, in a new Project
/// of `prefix`, with the parent Run and its Subrun.
async fn probed_run(prefix: &str) -> (Vec<Call>, String, String) {
    let (store, admin) = stores().await;
    let (scope, chapter_id) = assisted_chapter(&store, prefix).await;
    let message = START_SUBRUN_SCRIPT;
    let admission = Admission {
        message,
        ..Default::default()
    };
    let run_id = admission.admit(&store, &scope, &chapter_id, prefix).await;
    let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
    let probed = Probed::new(&store).await;

    let completed = complete_agent_run(
        &probed,
        &FakeDestination,
        &NoContractFaults,
        &RuntimeClock,
        &claim,
    )
    .await;

    park_work_of(&admin, &[&scope]).await;
    assert!(completed.is_ok(), "{completed:?}");
    let calls = probed.calls.into_inner().unwrap();
    let subrun_id = calls
        .iter()
        .map(|(_, run, _)| run.clone())
        .find(|run| *run != run_id)
        .expect("a call of the Subrun");
    (calls, run_id, subrun_id)
}

/// The channels of each call of `run` with a name of `names`.
fn arrivals_of(calls: &[Call], run: &str, names: &[&str]) -> Vec<Vec<String>> {
    calls
        .iter()
        .filter(|(name, of, _)| of == run && names.contains(name))
        .map(|(_, _, arrived)| arrived.clone())
        .collect()
}

fn each_one(count: usize) -> Vec<Vec<String>> {
    vec![vec![RUN_CHANNEL.to_owned()]; count]
}

/// Asserts that each name of `names` has at least one call for `run`, and that each such call
/// gave one Wake Notification on `storyos_run`.
fn assert_each_call_notifies(calls: &[Call], run: &str, names: &[&str]) {
    for name in names {
        let arrived = arrivals_of(calls, run, &[name]);
        assert_eq!(
            arrived,
            each_one(arrived.len().max(1)),
            "{name} of {run}: {calls:?}"
        );
    }
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_new_model_attempt_of_a_dispatch_sends_a_run_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (calls, run_id, _subrun_id) = probed_run("244").await;

    assert_each_call_notifies(&calls, &run_id, &["commit_dispatch_claim"]);
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_progress_commit_of_a_model_attempt_sends_a_run_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (calls, run_id, _subrun_id) = probed_run("245").await;

    assert_each_call_notifies(&calls, &run_id, &["append_model_stream_events"]);
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_record_of_a_run_step_sends_a_run_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (calls, run_id, _subrun_id) = probed_run("246").await;

    assert_each_call_notifies(&calls, &run_id, &["record"]);
}

/// The store settles each call of a Host Tool (`start_subrun`, `read_chapter`, `finish`) in
/// `next_tool_call`.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_write_of_a_host_tool_call_sends_a_run_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (calls, run_id, subrun_id) = probed_run("247").await;

    assert_each_call_notifies(&calls, &run_id, &["next_tool_call"]);
    assert_each_call_notifies(&calls, &subrun_id, &["next_tool_call"]);
}

/// The claim and the record of one `web_search` call at the fake MCP server.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_write_of_a_destination_tool_call_sends_a_run_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let text = json!({"content": [{"type": "text", "text": RESULT}], "isError": false});
    let replies = mcp_replies(exa_tools(|_| {}), Some(reply(0, text)));
    let (mcp_base, (received, mcp)) = checked_destination(web_search_requests(), replies).await;
    let (scope, run_id) = tool_run(&store, &admin, "24d", &mcp_base).await;
    let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
    let probed = Probed::new(&store).await;
    let tools = Hooked {
        admin: &admin,
        after_prepare: String::new(),
        after_exchange: String::new(),
    };

    let completed = complete_agent_run_with_tools(
        &probed,
        &adapter(),
        &tools,
        &NoContractFaults,
        &RuntimeClock,
        &claim,
    )
    .await;

    park_work_of(&admin, &[&scope]).await;
    assert!(completed.is_ok(), "{completed:?}");
    mcp.abort();
    assert_eq!(*received.lock().unwrap(), web_search_requests());
    let calls = probed.calls.into_inner().unwrap();
    for write in ["commit_tool_dispatch_claim", "record_tool_call"] {
        assert_eq!(
            arrivals_of(&calls, &run_id, &[write]),
            each_one(1),
            "{calls:?}"
        );
    }
}

/// The settlement of one `hybrid_search_manuscript` call with the vector of its question.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_record_of_a_question_search_sends_a_run_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let store = store.with_embedding_registration(FAKE);
    let ours = chapter(&store, &admin, ["25a", "25b"], "25c", &texts()).await;
    index(&store, &admin, &ours).await;
    let message = "SCRIPT:hybrid_search_manuscript 谁在早上回到了港口？|渔船";
    let new = ConversationSelection::New;
    let run_id = admitted(&store, &ours.scope, &ours.chapter_id, "25d", message, new).await;
    let claim = claim_run(&admin, ours.scope.clone(), run_id.clone()).await;
    let probed = Probed::new(&store).await;

    let completed = complete_agent_run_with_destinations(
        &probed,
        &FakeDestination,
        &NoToolDestination,
        &FakeEmbeddings,
        &NoContractFaults,
        &RuntimeClock,
        &claim,
    )
    .await;

    park_work_of(&admin, &[&ours.scope]).await;
    assert!(completed.is_ok(), "{completed:?}");
    let calls = probed.calls.into_inner().unwrap();
    assert_eq!(
        arrivals_of(&calls, &run_id, &["record_question_search"]),
        each_one(1),
        "{calls:?}"
    );
}

/// The take of the Subrun by its parent, and each write of the Subrun.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_start_and_the_progress_of_a_subrun_send_a_run_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (calls, run_id, subrun_id) = probed_run("248").await;

    assert_each_call_notifies(&calls, &run_id, &["take_subrun"]);
    let writes = [
        "commit_dispatch_claim",
        "append_model_stream_events",
        "record",
    ];
    assert_each_call_notifies(&calls, &subrun_id, &writes);
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_settlement_of_the_run_sends_a_run_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (calls, run_id, _subrun_id) = probed_run("249").await;

    let last = calls.iter().rev().find(|(_, of, _)| *of == run_id);
    let (_, _, arrived) = last.expect("a call of the parent");
    assert_eq!(arrived, &[RUN_CHANNEL]);
}

/// The channels of the notifications of the settlement of `call`, an author command in a new
/// Project.
async fn command_arrivals<C: ProjectCommand<Error: SequenceError>>(
    store: &PostgresProjectReader,
    admin: &Client,
    call: &CommandCall<C>,
) -> Vec<String> {
    let mut probe = WakeProbe::listen_to(RUN_CHANNEL).await;
    let settled = settle_project_command(store, &call.envelope, &call.input).await;
    let arrived = probe.arrived().await;
    park_work_of(admin, &[&call.envelope.project_scope]).await;
    assert!(settled.map_err(SequenceError::sequence).is_ok());
    arrived
}

/// A Run of a new Project of `prefix` that the Worker claimed.
async fn claimed(store: &PostgresProjectReader, admin: &Client, prefix: &str) -> ClaimedAgentRun {
    let (scope, _chapter_id, run_id) = queued(store, prefix).await;
    claim_run(admin, scope, run_id).await
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_steering_input_for_a_working_run_sends_a_run_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let claim = claimed(&store, &admin, "24a").await;
    let (scope, run_id) = (&claim.project_scope, &claim.run_id);
    let call = steering(&store, scope, 0x2500, run_id, "再短一点。", None).await;

    assert_eq!(command_arrivals(&store, &admin, &call).await, [RUN_CHANNEL]);
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_cancellation_of_a_working_run_sends_a_run_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let claim = claimed(&store, &admin, "24b").await;
    let call = cancellation(&store, &claim.project_scope, 0x2510, &claim.run_id).await;

    assert_eq!(command_arrivals(&store, &admin, &call).await, [RUN_CHANNEL]);
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_pause_sends_a_run_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let call = pause_agent_run_call(&store, &admin, /*base*/ 0x2520).await;

    assert_eq!(command_arrivals(&store, &admin, &call).await, [RUN_CHANNEL]);
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_decision_on_a_proposal_sends_a_run_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let accept = accept_proposal_call(&store, &admin, /*base*/ 0x2530).await;
    let reject = reject_proposal_operations_call(&store, &admin, /*base*/ 0x2540).await;

    let arrived = [
        command_arrivals(&store, &admin, &accept).await,
        command_arrivals(&store, &admin, &reject).await,
    ];
    assert_eq!(arrived, [[RUN_CHANNEL], [RUN_CHANNEL]]);
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_withdrawal_of_a_proposal_sends_a_run_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let call = withdraw_proposal_call(&store, &admin, /*base*/ 0x2550).await;

    assert_eq!(command_arrivals(&store, &admin, &call).await, [RUN_CHANNEL]);
}

/// The deletion of a Chapter changes the availability of the target Chapter of a Run, and its
/// Author Undo restores the Chapter.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_chapter_deletion_and_its_undo_send_a_run_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let suffix = |offset: u16| format!("{:04x}", block_suffix(0x2570, offset));
    let scope = seed_project(&store, &suffix(0)).await;
    let Seeded { a, b, .. } = Sibling::Chapter.seed(&store, &scope, 0x2570).await;
    let editor_session_id = open_session(&store, &scope, &suffix(5)).await;
    let mut probe = WakeProbe::listen_to(RUN_CHANNEL).await;

    let deleted = settle_delete_chapter(&store, &scope, &suffix(4), &a, 4).await;
    let at_deletion = probe.arrived().await;
    let OpenChapter::Found(kept) = open_chapter(&store, &scope, &ChapterId::new(b))
        .await
        .unwrap()
    else {
        panic!("the kept Chapter opens");
    };
    let (_, authority) = applied(&deleted);
    let revision_id = kept.chapter.revision_id.as_ref();
    let sequence = authority.author_action_sequence;
    let undo_suffix = suffix(6);
    let undone = undo_named(
        &store,
        &scope,
        &editor_session_id,
        sequence,
        revision_id,
        &undo_suffix,
    )
    .await;
    let at_undo = probe.arrived().await;

    park_work_of(&admin, &[&scope]).await;
    assert!(matches!(undone.outcome, TransitionOutcome::Applied(_)));
    assert_eq!([at_deletion, at_undo], [[RUN_CHANNEL], [RUN_CHANNEL]]);
}

/// The Author Undo of a withdrawal moves the head of the Proposal back.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_undo_of_a_withdrawal_sends_a_run_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let call = undo_call(&store, &admin, Case::WithdrawProposal, /*base*/ 0x2580).await;

    assert_eq!(command_arrivals(&store, &admin, &call).await, [RUN_CHANNEL]);
}

/// An Author Edit of a Proposal candidate moves the head of the Proposal, and its Author Undo
/// moves it back.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_candidate_edit_and_its_undo_send_a_run_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let proposal = two_operation_proposal(&store, &admin, /*base*/ 0x2590).await;
    let mut probe = WakeProbe::listen_to(RUN_CHANNEL).await;

    edit_secondary_candidate(&store, &admin, &proposal, /*suffix*/ 0x2599).await;
    let at_edit = probe.arrived().await;
    undo_latest(&store, &admin, &proposal, /*suffix*/ 0x259a).await;
    let at_undo = probe.arrived().await;

    park_work_of(&admin, &[&proposal.scope]).await;
    assert_eq!([at_edit, at_undo], [[RUN_CHANNEL], [RUN_CHANNEL]]);
}

/// The Author Undo of an Acceptance opens the accepted Operation again, and the Author Undo of an
/// Author Edit writes a new Chapter revision.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_undo_of_an_acceptance_or_an_edit_sends_a_run_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    for (case, base) in [
        (Case::AcceptProposal, 0x25e0),
        (Case::ApplyAuthorEdit, 0x25f0),
    ] {
        let call = undo_call(&store, &admin, case, base).await;

        assert_eq!(command_arrivals(&store, &admin, &call).await, [RUN_CHANNEL]);
    }
}

/// The context of a Run reads the current Chapter, so an Author Edit can change the Run read.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_author_edit_sends_a_run_wake_notification() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (f, chapter_id, _fog) = fixture("24c", 0x2560, &["潮水。"]).await;
    let mut probe = WakeProbe::listen_to(RUN_CHANNEL).await;

    f.edit((1, 0x2563), &chapter_id, &["雨。"]).await;

    let arrived = probe.arrived().await;
    park_work_of(&f.admin, &[&f.scope]).await;
    assert_eq!(arrived, [RUN_CHANNEL]);
}
