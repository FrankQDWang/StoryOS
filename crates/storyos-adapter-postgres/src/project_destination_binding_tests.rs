use std::sync::Mutex;
use storyos_adapter_fake_destination::FakeDestination;

use crate::statement_cache::Client;
use storyos_application::{
    ContractFaultObserver, ContractFaultPoint, DestinationRequest, ModelProviderAdapter,
    ModelStreamSink, NoContractFaults, Observation, PreDispatchRefusal, PreparedRequest,
    ProjectAssistanceRecord, ProjectScope, complete_agent_run, open_project_assistance,
};
use storyos_core::{
    AGENT_PLAN_REGISTRATION, AssistanceAvailability, DeploymentDestination, DestinationKind,
    RuntimeQualification,
};

use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::model_gateway::RuntimeClock;
use crate::shared_tests::model_gateway::{Admission, claim_run, queued_run};
use crate::shared_tests::model_registration::{
    agent_plan, agent_plan_head, restore_agent_plan_head,
};

/// The non-secret binding facts that the Agent Plan binding of a Project records.
#[derive(Debug, PartialEq)]
struct BindingFacts {
    endpoint: Option<String>,
    account_boundary: Option<String>,
    eligibility_evidence: Option<String>,
    credential_source: String,
    credential_reference: Option<String>,
    budget_bounds: String,
    runtime_qualification: String,
}

async fn binding_facts(admin: &Client, decision: &str) -> BindingFacts {
    let row = admin
        .query_one(
            "SELECT evidence.endpoint, evidence.account_boundary, evidence.eligibility_evidence,
                    binding.credential_source, binding.credential_reference,
                    binding.budget_bounds, decision.runtime_qualification
               FROM storyos.external_contract_compatibility_decisions AS decision
               JOIN storyos.project_external_use_binding_revisions AS binding
                 USING (owner_user_id, project_id, project_model_use_binding_revision)
               JOIN storyos.processing_destination_identity_evidence_revisions AS evidence
                 USING (owner_user_id, project_id, processing_destination_identity,
                        evidence_revision)
              WHERE decision.external_compatibility_decision = $1::text::uuid",
            &[&decision],
        )
        .await
        .unwrap();
    BindingFacts {
        endpoint: row.get(/*idx*/ 0),
        account_boundary: row.get(/*idx*/ 1),
        eligibility_evidence: row.get(/*idx*/ 2),
        credential_source: row.get(/*idx*/ 3),
        credential_reference: row.get(/*idx*/ 4),
        budget_bounds: row.get(/*idx*/ 5),
        runtime_qualification: row.get(/*idx*/ 6),
    }
}

/// Claims and settles the run, and returns its recorded refusal.
async fn refusal(
    store: &crate::PostgresProjectReader,
    admin: &Client,
    scope: &ProjectScope,
    run_id: &str,
) -> Option<String> {
    let claim = claim_run(admin, scope.clone(), run_id.to_owned()).await;
    // The fake adapter is never reached: each of these runs is refused before preparation.
    complete_agent_run(
        store,
        &FakeDestination,
        &NoContractFaults,
        &RuntimeClock,
        &claim,
    )
    .await
    .unwrap();
    admin
        .query_one(
            "SELECT settlement->>'capability' FROM storyos.agent_runs
              WHERE run_id = $1::text::uuid",
            &[&run_id],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0)
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_new_deployment_destination_rebinds_the_project_and_refuses_stale_and_drifted_runs() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id, fake_run) =
        queued_run(&store, "e7a", DeploymentDestination::HostFakeToolLoop).await;
    let fake_binding = open_project_assistance(&store, &scope)
        .await
        .unwrap()
        .unwrap();

    let agent_plan_run = Admission {
        destination: agent_plan(),
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, "e7b")
    .await;
    let current = open_project_assistance(&store, &scope)
        .await
        .unwrap()
        .unwrap();

    assert_eq!(
        current,
        ProjectAssistanceRecord {
            availability: AssistanceAvailability::Available,
            revision: 2,
            model_registration_revision: AGENT_PLAN_REGISTRATION.revision.to_owned(),
            destination: DestinationKind::VolcengineAgentPlan,
            runtime_qualification: RuntimeQualification::Qualified,
            ..current.clone()
        }
    );
    assert_ne!(
        (
            &current.processing_destination_identity,
            &current.grant_id,
            &current.project_model_use_binding_revision,
            &current.external_compatibility_decision,
        ),
        (
            &fake_binding.processing_destination_identity,
            &fake_binding.grant_id,
            &fake_binding.project_model_use_binding_revision,
            &fake_binding.external_compatibility_decision,
        )
    );
    assert_eq!(
        binding_facts(&admin, &current.external_compatibility_decision).await,
        BindingFacts {
            endpoint: Some("https://ark.cn-beijing.volces.com/api/plan/v3".to_owned()),
            account_boundary: Some(storyos_core::AGENT_PLAN_ACCOUNT_BOUNDARY.to_owned()),
            eligibility_evidence: Some(storyos_core::AGENT_PLAN_ELIGIBILITY_EVIDENCE.to_owned()),
            credential_source: "operator_quota".to_owned(),
            credential_reference: Some(storyos_core::AGENT_PLAN_CREDENTIAL_REFERENCE.to_owned()),
            budget_bounds: "agent_plan_request_v4".to_owned(),
            runtime_qualification: "qualified".to_owned(),
        }
    );
    assert_eq!(
        binding_facts(&admin, &fake_binding.external_compatibility_decision).await,
        BindingFacts {
            endpoint: None,
            account_boundary: None,
            eligibility_evidence: None,
            credential_source: "none".to_owned(),
            credential_reference: None,
            budget_bounds: "not_required".to_owned(),
            runtime_qualification: "qualified".to_owned(),
        }
    );

    let stale = refusal(&store, &admin, &scope, &fake_run).await;
    admin
        .batch_execute(&format!(
            "INSERT INTO storyos.model_registration_revisions
               (model_registration_revision, model_kind, api_surface, provider_model_id,
                capability_profile_revision)
             SELECT '018f0000-0000-7001-8000-0000000b2fa0', model_kind, api_surface,
                    provider_model_id, capability_profile_revision
               FROM storyos.model_registration_revisions
              WHERE model_registration_revision = '{agent_plan}';
             UPDATE storyos.model_registration_heads
                SET model_registration_revision = '018f0000-0000-7001-8000-0000000b2fa0'
              WHERE model_kind = 'volcengine_agent_plan_responses';",
            agent_plan = AGENT_PLAN_REGISTRATION.revision,
        ))
        .await
        .unwrap();
    let drifted = refusal(&store, &admin, &scope, &agent_plan_run).await;
    admin
        .batch_execute(&format!(
            "UPDATE storyos.model_registration_heads
                SET model_registration_revision = '{agent_plan}'
              WHERE model_kind = 'volcengine_agent_plan_responses'",
            agent_plan = AGENT_PLAN_REGISTRATION.revision,
        ))
        .await
        .unwrap();

    assert_eq!(
        (stale.as_deref(), drifted.as_deref()),
        (
            Some("model_use_binding_stale"),
            Some("model_registration_drift")
        )
    );
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_binding_with_earlier_bounds_or_an_earlier_registration_gets_new_records() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id, _) = queued_run(&store, "e7f", agent_plan()).await;
    // The superseded reply form Registration, which the test makes with its revision (ADR 0097).
    let reply_form = "018f0000-0000-7001-8000-00000000fa17";
    admin
        .execute(
            "INSERT INTO storyos.model_registration_revisions
               (model_registration_revision, model_kind, api_surface, provider_model_id,
                capability_profile_revision)
             SELECT $1::text::uuid, model_kind, api_surface, provider_model_id,
                    capability_profile_revision
               FROM storyos.model_registration_revisions
              WHERE model_registration_revision = $2::text::uuid
             ON CONFLICT DO NOTHING",
            &[&reply_form, &AGENT_PLAN_REGISTRATION.revision],
        )
        .await
        .unwrap();
    // A binding from before migration 0091 has the bounds `agent_plan_request_v1`, and a binding from
    // before the tool loop has the reply form Registration with the bounds of its Tools.
    let earlier = [
        (
            "e80",
            AGENT_PLAN_REGISTRATION.revision,
            "agent_plan_request_v1",
        ),
        ("e81", reply_form, "agent_plan_request_v3"),
    ];
    let mut rebound = Vec::new();
    for (prefix, registration, bounds) in earlier {
        let before = open_project_assistance(&store, &scope)
            .await
            .unwrap()
            .unwrap();
        admin
            .batch_execute(&format!(
                "SET session_replication_role = replica;
                 UPDATE storyos.project_external_use_binding_revisions
                    SET budget_bounds = '{bounds}', model_registration_revision = '{registration}'
                  WHERE project_model_use_binding_revision = '{binding}';
                 SET session_replication_role = DEFAULT;",
                binding = before.project_model_use_binding_revision,
            ))
            .await
            .unwrap();
        Admission {
            destination: agent_plan(),
            ..Default::default()
        }
        .admit(&store, &scope, &chapter_id, prefix)
        .await;
        let current = open_project_assistance(&store, &scope)
            .await
            .unwrap()
            .unwrap();
        rebound.push((
            current.project_model_use_binding_revision != before.project_model_use_binding_revision,
            current.model_registration_revision.clone(),
            binding_facts(&admin, &current.external_compatibility_decision)
                .await
                .budget_bounds,
        ));
    }

    let head = (
        true,
        AGENT_PLAN_REGISTRATION.revision.to_owned(),
        "agent_plan_request_v4".to_owned(),
    );
    assert_eq!(rebound, vec![head.clone(), head]);
    // The HTTP phases drain the queued Runs of the shared database, so the test parks its Runs.
    admin
        .execute(
            "UPDATE storyos.agent_runs
                SET status = 'paused', lease_expires_at = NULL, wakeup_pending = false
              WHERE project_id = $1::text::uuid AND status = 'queued'",
            &[&scope.project_id.as_ref()],
        )
        .await
        .unwrap();
}

/// ADR 0094, ADR 0095, and ADR 0097: an AgentRun that pinned `fa21` refuses with Registration
/// drift after the deployment offers a later head, and with `model_use_binding_stale` after its
/// own Project binds that head at its next `createAgentRun`.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_run_that_pinned_fa21_refuses_with_drift_after_the_deployment_offers_a_later_head() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    // The head has no Project scope, so the test puts it back before it ends.
    let saved_head = agent_plan_head(&admin).await;
    let (scope, chapter_id, drifted_run) = queued_run(&store, "b03", agent_plan()).await;
    let stale_run = Admission {
        destination: agent_plan(),
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, "b04")
    .await;
    // The superseded Registration `fa21`, which the test makes with its revision (ADR 0097).
    let pinned = "018f0000-0000-7001-8000-00000000fa21";
    // The Project bound `fa21` before the deployment offered the later head.
    admin
        .batch_execute(&format!(
            "INSERT INTO storyos.model_registration_revisions
               (model_registration_revision, model_kind, api_surface, provider_model_id,
                capability_profile_revision)
             SELECT '{pinned}', model_kind, api_surface, provider_model_id,
                    capability_profile_revision
               FROM storyos.model_registration_revisions
              WHERE model_registration_revision = '{head}'
             ON CONFLICT DO NOTHING;
             SET session_replication_role = replica;
             UPDATE storyos.project_external_use_binding_revisions
                SET model_registration_revision = '{pinned}'
              WHERE project_id = '{project}';
             UPDATE storyos.agent_runs SET model_registration_revision = '{pinned}'
              WHERE project_id = '{project}';
             SET session_replication_role = DEFAULT;
             UPDATE storyos.model_registration_heads
                SET model_registration_revision = '{pinned}'
              WHERE model_kind = 'volcengine_agent_plan_responses';",
            head = AGENT_PLAN_REGISTRATION.revision,
            project = scope.project_id.as_ref(),
        ))
        .await
        .unwrap();
    let earlier = open_project_assistance(&store, &scope)
        .await
        .unwrap()
        .unwrap();

    // The first createAgentRun of another Project on the later head makes it the head.
    let (other_scope, _, _) = queued_run(&store, "b05", agent_plan()).await;
    let drifted = refusal(&store, &admin, &scope, &drifted_run).await;
    Admission {
        destination: agent_plan(),
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, "b06")
    .await;
    let stale = refusal(&store, &admin, &scope, &stale_run).await;
    let current = open_project_assistance(&store, &scope)
        .await
        .unwrap()
        .unwrap();

    restore_agent_plan_head(&admin, &saved_head).await;
    assert_eq!(
        (
            drifted.as_deref(),
            stale.as_deref(),
            earlier.model_registration_revision.as_str(),
            current.model_registration_revision.as_str(),
            current.project_model_use_binding_revision
                == earlier.project_model_use_binding_revision,
        ),
        (
            Some("model_registration_drift"),
            Some("model_use_binding_stale"),
            pinned,
            AGENT_PLAN_REGISTRATION.revision,
            false,
        )
    );
    // The HTTP phases drain the queued Runs of the shared database, so the test parks its Runs.
    admin
        .execute(
            "UPDATE storyos.agent_runs
                SET status = 'paused', lease_expires_at = NULL, wakeup_pending = false
              WHERE project_id IN ($1::text::uuid, $2::text::uuid) AND status = 'queued'",
            &[&scope.project_id.as_ref(), &other_scope.project_id.as_ref()],
        )
        .await
        .unwrap();
}

const AUTHORITY_PAUSE: &str =
    r#"{"kind": "unknown_create_successor", "reason": "authority_unavailable"}"#;

/// The status, settlement, successor allowance, and successor Attempt count of one AgentRun.
async fn successor_state(
    admin: &Client,
    run_id: &str,
) -> (String, Option<String>, Option<String>, i64) {
    let row = admin
        .query_one(
            "SELECT run.status, run.settlement::text,
                    attempt.payload->'unknown_create_successor'->>'allowance_consumed',
                    (SELECT count(*) FROM storyos.model_attempts AS successor
                      WHERE successor.run_id = run.run_id
                        AND successor.attempt_role = 'successor')
               FROM storyos.agent_runs AS run
               JOIN storyos.model_attempts AS attempt
                 ON attempt.run_id = run.run_id AND attempt.attempt_role = 'decision'
              WHERE run.run_id = $1::text::uuid",
            &[&run_id],
        )
        .await
        .unwrap();
    (
        row.get(/*idx*/ 0),
        row.get(/*idx*/ 1),
        row.get(/*idx*/ 2),
        row.get(/*idx*/ 3),
    )
}

/// Rebinds the Project to the Agent Plan destination when the first dispatch claim commits.
struct RebindAtFirstClaim<'a> {
    store: &'a crate::PostgresProjectReader,
    scope: &'a ProjectScope,
    chapter_id: &'a str,
    rebound: Mutex<bool>,
}

impl ContractFaultObserver for RebindAtFirstClaim<'_> {
    async fn reached(&self, point: ContractFaultPoint) {
        let first = point == ContractFaultPoint::DispatchClaimed
            && !std::mem::replace(&mut *self.rebound.lock().unwrap(), /*src*/ true);
        if first {
            Admission {
                destination: agent_plan(),
                ..Default::default()
            }
            .admit(self.store, self.scope, self.chapter_id, "e7e")
            .await;
        }
    }
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_rebinding_after_an_unknown_create_pauses_its_successor_without_dispatch() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id, _) =
        queued_run(&store, "e7c", DeploymentDestination::HostFakeToolLoop).await;
    let run_id = Admission {
        message: "SCRIPT:successor-once",
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, "e7d")
    .await;
    let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
    let observer = RebindAtFirstClaim {
        store: &store,
        scope: &scope,
        chapter_id: &chapter_id,
        rebound: Mutex::default(),
    };

    complete_agent_run(&store, &FakeDestination, &observer, &RuntimeClock, &claim)
        .await
        .unwrap();

    assert_eq!(
        successor_state(&admin, &run_id).await,
        (
            "paused".to_owned(),
            Some(AUTHORITY_PAUSE.to_owned()),
            Some("false".to_owned()),
            0,
        )
    );
}

/// Makes Project assistance unavailable while the successor Create is prepared.
struct DisableAtSuccessorPreparation<'a> {
    admin: &'a Client,
    scope: &'a ProjectScope,
}

impl ModelProviderAdapter for DisableAtSuccessorPreparation<'_> {
    const ADAPTERS: &'static [storyos_core::ModelAdapter] = FakeDestination::ADAPTERS;
    type Prepared = <FakeDestination as ModelProviderAdapter>::Prepared;

    async fn prepare(
        &self,
        request: &DestinationRequest,
    ) -> Result<PreparedRequest<Self::Prepared>, PreDispatchRefusal> {
        if let DestinationRequest::Create(create) = request
            && create.successor_of.is_some()
        {
            self.admin
                .execute(
                    "INSERT INTO storyos.project_policy_revisions
                       (owner_user_id, project_id, policy_revision, availability, receipt_id,
                        external_compatibility_decision)
                     SELECT owner_user_id, project_id, policy_revision + 1, 'unavailable',
                            receipt_id, external_compatibility_decision
                       FROM storyos.project_policy_revisions
                      WHERE project_id = $1::text::uuid
                      ORDER BY policy_revision DESC
                      LIMIT 1",
                    &[&self.scope.project_id.as_ref()],
                )
                .await
                .unwrap();
        }
        FakeDestination.prepare(request).await
    }

    async fn exchange(
        &self,
        prepared: Self::Prepared,
        sink: &mut impl ModelStreamSink,
    ) -> Observation {
        FakeDestination.exchange(prepared, sink).await
    }
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn disabled_assistance_during_successor_preparation_pauses_it_with_its_spent_allowance() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapter_id, _) =
        queued_run(&store, "f5a", DeploymentDestination::HostFakeToolLoop).await;
    let run_id = Admission {
        message: "SCRIPT:successor-once",
        ..Default::default()
    }
    .admit(&store, &scope, &chapter_id, "f5b")
    .await;
    let claim = claim_run(&admin, scope.clone(), run_id.clone()).await;
    let adapter = DisableAtSuccessorPreparation {
        admin: &admin,
        scope: &scope,
    };

    complete_agent_run(&store, &adapter, &NoContractFaults, &RuntimeClock, &claim)
        .await
        .unwrap();

    assert_eq!(
        successor_state(&admin, &run_id).await,
        (
            "paused".to_owned(),
            Some(AUTHORITY_PAUSE.to_owned()),
            Some("true".to_owned()),
            0,
        )
    );
}
