//! The shared test support from `model_registration_tests.rs`.

use std::future::Future;

use storyos_core::DeploymentDestination;

use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::shared_rows::put_back_after;
use crate::statement_cache::Client;

pub(crate) fn agent_plan() -> DeploymentDestination {
    DeploymentDestination::VolcengineAgentPlan {
        qualification_authorization: None,
    }
}

/// Runs `body` and puts back the Model Registration head of the Agent Plan as it was before,
/// also when `body` fails. A new fixture has no head row, and the first Agent Plan binding adds it.
pub(crate) async fn keeping_agent_plan_head(body: impl Future<Output = ()> + Send + 'static) {
    let (_, admin) = stores().await;
    let head = agent_plan_head(&admin).await;
    put_back_after(body, restore_agent_plan_head(&admin, head)).await;
}

async fn agent_plan_head(admin: &Client) -> Option<String> {
    admin
        .query_opt(
            "SELECT model_registration_revision::text FROM storyos.model_registration_heads
              WHERE model_kind = 'volcengine_agent_plan_responses'",
            &[],
        )
        .await
        .unwrap()
        .map(|row| row.get(0))
}

async fn restore_agent_plan_head(admin: &Client, head: Option<String>) {
    let statement = match head {
        Some(_) => {
            "UPDATE storyos.model_registration_heads SET model_registration_revision = $1::text::uuid
              WHERE model_kind = 'volcengine_agent_plan_responses'"
        }
        None => {
            "DELETE FROM storyos.model_registration_heads
              WHERE model_kind = 'volcengine_agent_plan_responses' AND $1::text IS NULL"
        }
    };
    admin.execute(statement, &[&head]).await.unwrap();
}
