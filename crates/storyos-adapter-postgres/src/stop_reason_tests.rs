//! The cause of the end of a Run with no final answer, in the Run read and in the Conversation read.

use std::sync::atomic::{AtomicUsize, Ordering};

use storyos_adapter_fake_destination::FakeDestination;
use storyos_application::{
    AgentRunDecisionInspect, AgentRunReadSelection, DestinationRequest, ModelProviderAdapter,
    ModelStreamSink, NoContractFaults, Observation, PreDispatchRefusal, PreparedRequest,
    ProjectConversationReader, RejectionCondition, complete_agent_run,
};
use storyos_core::{AgentRunStatus, DeploymentDestination, StopReason};

use crate::shared_tests::agent_run_finish_rule::complete;
use crate::shared_tests::agent_run_propose_edit::PROPOSE_ALONE;
use crate::shared_tests::agent_run_retrieval::{
    adapter, broken_stream, destination, real_run, stored,
};
use crate::shared_tests::agent_run_tool_exposure::items_stream;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::model_gateway::{
    Admission, RuntimeClock, assisted_chapter, claim_run, conversation,
};

/// A native refusal of a create, before any stream.
const REFUSAL: &str = "HTTP/1.1 400 Bad Request\r\ncontent-type: application/json\r\n\
    content-length: 2\r\nconnection: close\r\n\r\n{}";

/// The fake model whose first response is as usual, and whose next request the model service refuses.
struct RefusesSecond(AtomicUsize);

impl ModelProviderAdapter for RefusesSecond {
    const ADAPTERS: &'static [storyos_core::ModelAdapter] = FakeDestination::ADAPTERS;
    type Prepared = <FakeDestination as ModelProviderAdapter>::Prepared;

    async fn prepare(
        &self,
        request: &DestinationRequest,
    ) -> Result<PreparedRequest<Self::Prepared>, PreDispatchRefusal> {
        FakeDestination.prepare(request).await
    }

    async fn exchange(
        &self,
        prepared: Self::Prepared,
        sink: &mut impl ModelStreamSink,
    ) -> Observation {
        match self.0.fetch_add(1, Ordering::SeqCst) {
            0 => FakeDestination.exchange(prepared, sink).await,
            _ => Observation::Rejected {
                condition: RejectionCondition::NoCondition,
                detail: "invalid_request".to_owned(),
            },
        }
    }
}

/// Each end of a Run of the author on the real wire gives its cause in the two reads. A cut
/// response below its output limit proves no cause.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_end_of_a_run_with_no_answer_gives_its_cause_in_both_reads() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let cut = |reference, output_tokens| {
        vec![items_stream(
            reference,
            &[],
            "incomplete",
            (40, output_tokens),
        )]
    };
    let cases = [
        // No process listens at the address.
        ("d55", Vec::new()),
        (
            "d56",
            vec![
                broken_stream("resp_d56"),
                stored("resp_d56", "in_progress"),
                broken_stream("resp_d56_successor"),
                stored("resp_d56", "in_progress"),
            ],
        ),
        (
            "d57",
            vec![
                broken_stream("resp_d57"),
                stored("resp_d57", "in_progress"),
                REFUSAL.to_owned(),
            ],
        ),
        // The repeated request cannot connect, and the first one left.
        (
            "cb9",
            vec![broken_stream("resp_cb9"), stored("resp_cb9", "in_progress")],
        ),
        ("d58", cut("resp_d58", 32_768)),
        ("d59", cut("resp_d59", 30)),
    ];
    let mut runs = Vec::new();
    for (prefix, replies) in cases {
        let (base, served) = destination(replies).await;
        if prefix == "d55" {
            served.await.unwrap();
        }
        let (scope, run_id) = real_run(&store, &admin, prefix, &base).await;
        let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
        complete_agent_run(&store, &adapter(), &NoContractFaults, &RuntimeClock, &claim)
            .await
            .unwrap();
        runs.push((scope, run_id));
    }
    let (scope, chapter_id) = assisted_chapter(&store, "d38").await;
    // The model gives no text until the last RunStep.
    let quiet = Admission {
        destination: DeploymentDestination::HostFakeToolLoop,
        message: "SCRIPT:empty_final_answer",
        ..Default::default()
    };
    let quiet = quiet.admit(&store, &scope, &chapter_id, "d38").await;
    complete(&store, &admin, &scope, &quiet).await;
    runs.push((scope.clone(), quiet));
    // The model makes a suggestion, and then the model service refuses the next request.
    let refused = Admission {
        destination: DeploymentDestination::HostFakeToolLoop,
        message: PROPOSE_ALONE,
        ..Default::default()
    };
    let refused = refused.admit(&store, &scope, &chapter_id, "ead").await;
    let claim = claim_run(&admin, scope.clone(), refused.clone()).await;
    let model = RefusesSecond(AtomicUsize::new(0));
    complete_agent_run(&store, &model, &NoContractFaults, &RuntimeClock, &claim)
        .await
        .unwrap();
    let record = store
        .read_agent_run(&scope, &refused, &AgentRunReadSelection::Current)
        .await;
    // The Decision names the suggestion and not the refusal.
    assert!(matches!(
        record.unwrap().unwrap().decision,
        AgentRunDecisionInspect::ProseChange { .. }
    ));
    runs.push((scope, refused));

    let mut ends = Vec::new();
    for (scope, run_id) in &runs {
        let current = AgentRunReadSelection::Current;
        let run = store.read_agent_run(scope, run_id, &current).await;
        let run = run.unwrap().unwrap();
        let conversation_id = conversation(&admin, run_id).await;
        let read = store.read_project_conversation(scope, &conversation_id, None, 64);
        let row = read.await.unwrap().unwrap().newest_first.remove(0);
        ends.push((run.status, run.stop_reason, row.shown.stop_reason));
    }

    let end = |status, reason| (status, reason, reason);
    let completed = AgentRunStatus::Completed;
    assert_eq!(
        ends,
        [
            end(completed, Some(StopReason::NotSent)),
            end(AgentRunStatus::Waiting, Some(StopReason::NoCompleteAnswer)),
            end(completed, Some(StopReason::DestinationRefused)),
            end(completed, Some(StopReason::NoCompleteAnswer)),
            end(completed, Some(StopReason::OutputLimit)),
            end(completed, None),
            end(completed, Some(StopReason::StepLimit)),
            end(
                AgentRunStatus::Refused,
                Some(StopReason::DestinationRefused)
            ),
        ]
    );
}
