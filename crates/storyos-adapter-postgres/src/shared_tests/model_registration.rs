//! The shared test support from `model_registration_tests.rs`.

use storyos_core::DeploymentDestination;

use crate::statement_cache::Client;

pub(crate) fn agent_plan() -> DeploymentDestination {
    DeploymentDestination::VolcengineAgentPlan {
        qualification_authorization: None,
    }
}

/// The Model Registration head of the Agent Plan. The head has no Project scope, so a test that
/// changes it reads it first and puts it back with `restore_agent_plan_head` before it ends.
pub(crate) async fn agent_plan_head(admin: &Client) -> String {
    admin
        .query_one(
            "SELECT model_registration_revision::text FROM storyos.model_registration_heads
              WHERE model_kind = 'volcengine_agent_plan_responses'",
            &[],
        )
        .await
        .unwrap()
        .get(0)
}

/// Puts back the Model Registration head of the Agent Plan that `agent_plan_head` gave.
pub(crate) async fn restore_agent_plan_head(admin: &Client, head: &str) {
    admin
        .execute(
            "UPDATE storyos.model_registration_heads
                SET model_registration_revision = $1::text::uuid
              WHERE model_kind = 'volcengine_agent_plan_responses'",
            &[&head],
        )
        .await
        .unwrap();
}
