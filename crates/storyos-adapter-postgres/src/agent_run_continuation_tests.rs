//! The Provider conversation of a later RunStep whose current input changed (ADR 0085), with the
//! fake model of the tool loop profile.

use crate::statement_cache::Client;
use serde_json::{Value, json};
use storyos_adapter_fake_destination::FakeDestination;
use storyos_application::{
    ClaimedAgentRun, ConversationSelection, NoContractFaults, ProjectScope, RequestAttempt,
    complete_agent_run,
};
use storyos_core::DeploymentDestination;

use crate::PostgresProjectReader;
use crate::agent_run_continued_reads::continued_reads;
use crate::agent_run_create_dispatch::{PriorContext, create_request};
use crate::create_agent_run::earlier_turns::TurnsBefore;
use crate::shared_tests::agent_run_finish_rule::conversation_of;
use crate::shared_tests::agent_run_propose_edit::REVISE;
use crate::shared_tests::agent_run_propose_edit_revise::{CandidateChange, Fixture};
use crate::shared_tests::agent_run_steering::{
    AuthorAction, AuthorAt, Moment, queued, settle, steering,
};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::chapter_list_context::admitted;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::model_gateway::conversation;
use crate::shared_tests::model_gateway::{Admission, RuntimeClock, claim_run};
use crate::shared_tests::open_blocks::Fixture as OpenBlocks;

async fn complete(
    store: &PostgresProjectReader,
    admin: &Client,
    scope: &ProjectScope,
    run_id: &str,
) {
    let claim = claim_run(admin, scope.clone(), run_id.to_owned()).await;
    complete_agent_run(
        store,
        &FakeDestination,
        &NoContractFaults,
        &RuntimeClock,
        &claim,
    )
    .await
    .unwrap();
}

/// For each decision Model Attempt of the Run in RunStep order: its position, its input mapping,
/// the prior response that its request named, its own response, the target blocks with their kinds
/// and the working text that its request sent, and the working text of its Context Assembly record.
async fn requests(admin: &Client, run_id: &str) -> Vec<Value> {
    admin
        .query(
            "SELECT jsonb_build_array(
                      attempt.decision_position,
                      attempt.payload #>> '{continuation,input_mapping}',
                      wire ->> 'previous_response_reference',
                      attempt.payload ->> 'response_reference',
                      wire -> 'declared_targets',
                      jsonb_path_query_array(wire,
                        '$.context[*] ? (@.source_class == \"working_target\").content'),
                      (SELECT jsonb_path_query_array(manifest.payload,
                                '$.selected[*] ? (@.source_class == \"working_target\").content')
                         FROM storyos.context_assembly_manifests AS manifest
                        WHERE manifest.run_id = attempt.run_id
                          AND manifest.decision_position = attempt.decision_position
                          AND manifest.manifest_role = 'decision'))::text
               FROM storyos.model_attempts AS attempt,
                    LATERAL (SELECT (attempt.payload #>> '{wire,serialized_payload}')::jsonb)
                      AS w(wire)
              WHERE attempt.run_id = $1::text::uuid AND attempt.attempt_role = 'decision'
              ORDER BY attempt.decision_position",
            &[&run_id],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| serde_json::from_str(row.get(/*idx*/ 0)).unwrap())
        .collect()
}

/// Each block that a Proposal of the Run reserves.
async fn reserved_blocks(admin: &Client, run_id: &str) -> Vec<Value> {
    admin
        .query(
            "SELECT operation.manuscript_block_id::text
               FROM storyos.proposals AS proposal
               JOIN storyos.proposal_operations AS operation USING (owner_user_id, project_id, proposal_id)
              WHERE proposal.source_run_id = $1::text::uuid",
            &[&run_id],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| json!(row.get::<_, String>(/*idx*/ 0)))
        .collect()
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_request_after_an_opened_proposal_continues_the_prior_response_with_the_current_input()
{
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let tool_loop = DeploymentDestination::HostFakeToolLoop;
    let fixture = Fixture::new(&store, &admin, 0xcd0, tool_loop.clone()).await;
    let (scope, first) = (&fixture.scope, &fixture.source_run);
    // RunStep 0 calls `propose_edit` alone, and RunStep 1 calls `finish`.
    let message = format!("{REVISE} SCRIPT:propose_alone");
    let edit = Admission {
        destination: tool_loop,
        message: &message,
        conversation: ConversationSelection::Existing {
            conversation_id: conversation(&admin, first).await,
        },
        ..Default::default()
    }
    .admit(&store, scope, &fixture.chapter_id, "cd8")
    .await;
    complete(&store, &admin, scope, &edit).await;
    let first_finish = requests(&admin, first).await.last().unwrap()[3].clone();
    let steps = requests(&admin, &edit).await;
    let reserved = reserved_blocks(&admin, &edit).await;
    let targets = steps[0][4].as_array().unwrap().clone();
    let changed = |target: &Value| reserved.contains(&target["block_id"]);
    let mut current_targets = targets.clone();
    for target in current_targets.iter_mut().filter(|it| changed(it)) {
        target["kind"] = json!("pending_candidate");
    }

    // The `propose_edit` call of RunStep 0 makes a suggestion for its block, so the request of
    // RunStep 1 has other targets. It still continues the response of RunStep 0, and it sends the
    // current input.
    assert_eq!(
        (
            steps.clone(),
            targets.iter().filter(|it| changed(it)).count() == reserved.len(),
            current_targets != targets,
        ),
        (
            vec![
                json!([
                    0,
                    "incremental",
                    first_finish,
                    steps[0][3],
                    targets,
                    steps[0][6],
                    steps[0][6],
                ]),
                json!([
                    1,
                    "incremental",
                    steps[0][3],
                    steps[1][3],
                    current_targets,
                    steps[1][6],
                    steps[1][6],
                ]),
            ],
            true,
            true,
        )
    );
    assert_ne!(steps[1][6], json!([]));
}

/// For the RunStep at `position`: its input mapping, whether its request named the response of
/// the RunStep before it, whether the request says that its input replaces the earlier input, and
/// whether the request sent `text`.
async fn continued(admin: &Client, run_id: &str, position: u64, text: &str) -> Value {
    let steps = requests(admin, run_id).await;
    let wire: Value = json_of(
        admin,
        "SELECT payload #>> '{wire,serialized_payload}'
               FROM storyos.model_attempts
              WHERE run_id = $1::text::uuid AND attempt_role = 'decision'
                AND decision_position = $2::text::numeric",
        &[&run_id, &position.to_string()],
    )
    .await;
    let index = usize::try_from(position).unwrap();
    json!([
        steps[index][1],
        steps[index][2] == steps[index - 1][3],
        wire["replaces_earlier_input"],
        wire.to_string().contains(text),
    ])
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_run_step_after_a_steering_input_an_author_edit_or_a_head_move_continues_the_prior_response()
 {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let tool_loop = DeploymentDestination::HostFakeToolLoop;
    // The first response of each Run with an Author Edit has no text and no function call, so
    // the Run has a next RunStep. A `finish` call that counted or a text would end the Run (ADR
    // 0111).
    let message = "SCRIPT:blank_first";
    let edited = "Still, ";
    // A steering input while the first request is out.
    let (scope, _, steered) = queued(&store, "cca").await;
    let input = steering(&store, &scope, 0xccb0, &steered, "Keep the voice.", None).await;
    let author = AuthorAt::new(
        &store,
        Moment::DuringRequest(1),
        AuthorAction::Steer(vec![input]),
    );
    settle(&store, &admin, &scope, &steered, &author)
        .await
        .unwrap();
    // An Author Edit of the referenced candidate while the first request is out.
    let candidate = Fixture::new(&store, &admin, 0xce0, tool_loop.clone()).await;
    let reference = candidate.candidates(&admin).await.remove(0);
    let candidate_run = Admission {
        destination: tool_loop.clone(),
        message,
        references: Some(vec![reference.clone()]),
        ..Default::default()
    }
    .admit(&store, &candidate.scope, &candidate.chapter_id, "ce8")
    .await;
    let edit = candidate
        .candidate_edit(
            &store,
            &admin,
            &reference,
            2,
            CandidateChange::Prefix(edited),
        )
        .await;
    let author = AuthorAt::new(
        &store,
        Moment::DuringRequest(1),
        AuthorAction::Edit(Box::new(edit)),
    );
    settle(&store, &admin, &candidate.scope, &candidate_run, &author)
        .await
        .unwrap();
    // An Author Edit of a referenced Chapter Block, which moves the head, while the first request
    // is out.
    let chapter = Fixture::new(&store, &admin, 0xcc0, tool_loop.clone()).await;
    let chapter_run = Admission {
        destination: tool_loop,
        message,
        references: Some(vec![chapter.chapter_text(1, 2)]),
        ..Default::default()
    }
    .admit(&store, &chapter.scope, &chapter.chapter_id, "cc8")
    .await;
    let edit = chapter
        .chapter_edit(
            &store,
            2,
            vec![storyos_core::AuthorEditPrimitive::ReplaceBlockSelection {
                manuscript_block_id: chapter.block(1).to_owned(),
                from: 0,
                to: 0,
                text: edited.to_owned(),
            }],
        )
        .await;
    let author = AuthorAt::new(
        &store,
        Moment::DuringRequest(1),
        AuthorAction::Edit(Box::new(edit)),
    );
    settle(&store, &admin, &chapter.scope, &chapter_run, &author)
        .await
        .unwrap();

    // The next RunStep of each Run continues the response of the first RunStep, and it sends the
    // changed input.
    assert_eq!(
        [
            continued(&admin, &steered, 1, "Keep the voice.").await,
            continued(&admin, &candidate_run, 1, edited).await,
            continued(&admin, &chapter_run, 1, "Still, Wind rose.").await,
        ],
        [
            json!(["incremental", true, true, true]),
            json!(["incremental", true, true, true]),
            json!(["incremental", true, true, true]),
        ]
    );
}

/// Each query that a request makes for the response that it continues reads the Attempts by an index: no
/// index has the binding of a response, and a Project has the Attempts of all its Runs. The counter of
/// PostgreSQL gives the sequential scans of this transaction.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_request_that_continues_a_response_scans_no_attempt_of_another_conversation() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let fixture = OpenBlocks::new(&store, &admin, "c7d", 0xc8c0).await;
    let scope = &fixture.scope;
    let message = "SCRIPT:read_chapter 2";
    let first = fixture.run(&store, "c8d", message).await;
    complete(&store, &admin, scope, &first).await;
    let next = async |prefix| {
        let conversation = conversation_of("c8d");
        admitted(
            &store,
            scope,
            &fixture.chapter_a,
            prefix,
            message,
            conversation,
        )
        .await
    };
    let second = next("c8e").await;
    complete(&store, &admin, scope, &second).await;
    let claim = claim_run(&admin, scope.clone(), next("c8f").await).await;
    let settled = ClaimedAgentRun {
        run_id: second,
        ..claim.clone()
    };
    (admin.batch_execute(&format!(
        "BEGIN; SET LOCAL session_replication_role = replica;
         CREATE TEMPORARY TABLE made ON COMMIT DROP AS
         SELECT gen_random_uuid() AS run_id, gen_random_uuid() AS conversation_id
           FROM generate_series(1, 5000);
         INSERT INTO storyos.agent_runs
         SELECT (jsonb_populate_record(run, to_jsonb(made))).*
           FROM storyos.agent_runs AS run, made WHERE run.run_id = '{first}';
         INSERT INTO storyos.model_attempts
         SELECT (jsonb_populate_record(attempt, to_jsonb(made) || jsonb_build_object(
                   'model_attempt_id', gen_random_uuid(), 'continuation_binding_id', gen_random_uuid()))).*
           FROM storyos.model_attempts AS attempt, made
          WHERE attempt.run_id = '{first}' AND attempt.decision_position = 0;
         ANALYZE storyos.agent_runs; ANALYZE storyos.model_attempts;
         SET LOCAL ROLE storyos_runtime"
    )))
    .await
    .unwrap();
    crate::set_scope(&admin, scope).await.unwrap();

    let run = crate::agent_run_work::load_run_phase(&admin, &claim)
        .await
        .unwrap();
    let record: Value = serde_json::from_str(&run.assembly_payload).unwrap();
    let binding = super::load_prior_binding(&admin, &claim, run.conversation().unwrap())
        .await
        .unwrap()
        .expect("the response of the second Run")
        .binding_id;
    let mut claimed = crate::agent_run_work::load_run_phase(&admin, &claim)
        .await
        .unwrap();
    claimed.attempt_payload =
        Some(json!({"wire": {"prior_continuation_binding_id": binding}}).to_string());
    let scans = async || -> i64 {
        let counter = "SELECT seq_scan FROM pg_stat_xact_user_tables
                        WHERE relid = 'storyos.model_attempts'::regclass";
        admin.query_one(counter, &[]).await.unwrap().get(/*idx*/ 0)
    };
    let request = async |run| {
        let (attempt, context) = (RequestAttempt::New, PriorContext::Continue);
        let request = create_request(&admin, &claim, run, &record, attempt, context, None).await;
        request.unwrap().previous_response_reference.is_some()
    };
    let mut observed = Vec::new();
    for reader in [
        "the continued reads",
        "a new request",
        "a request sent again",
        "the prior chain of a compaction",
        "the lineage of a Proposal",
    ] {
        let before = scans().await;
        let found = match reader {
            "the continued reads" => {
                let run = TurnsBefore::Run(&claim.run_id);
                let reads = continued_reads(&admin, scope, run).await.unwrap();
                !reads.is_empty()
            }
            "a new request" => request(&run).await,
            "a request sent again" => request(&claimed).await,
            "the prior chain of a compaction" => {
                let chain = crate::agent_run_compaction::summary::prior_chain(&admin, &claim, &run);
                chain.await.unwrap().is_some()
            }
            // No Run has a research result, so the query ends with no row.
            _ => crate::research_artifact::proposal_lineage(&admin, &settled)
                .await
                .unwrap()
                .is_none(),
        };
        observed.push((reader, found, scans().await - before));
    }
    admin.batch_execute("ROLLBACK").await.unwrap();
    assert_eq!(
        observed,
        [
            ("the continued reads", true, 0),
            ("a new request", true, 0),
            ("a request sent again", true, 0),
            ("the prior chain of a compaction", true, 0),
            ("the lineage of a Proposal", true, 0),
        ]
    );
}
