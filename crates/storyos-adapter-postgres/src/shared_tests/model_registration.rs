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

/// [`keeping_registration_head`] of the Agent Plan.
pub(crate) async fn keeping_agent_plan_head(body: impl Future<Output = ()> + Send + 'static) {
    keeping_registration_head("volcengine_agent_plan_responses", body).await;
}

/// Runs `body` and puts back the Model Registration head of `kind` as it was before, also when `body`
/// fails. A new fixture has no head row, and the first binding of the kind adds it.
pub(crate) async fn keeping_registration_head(
    kind: &'static str,
    body: impl Future<Output = ()> + Send + 'static,
) {
    let (_, admin) = stores().await;
    let head = registration_head(&admin, kind).await;
    put_back_after(body, restore_registration_head(&admin, kind, head)).await;
}

async fn registration_head(admin: &Client, kind: &str) -> Option<String> {
    admin
        .query_opt(
            "SELECT model_registration_revision::text FROM storyos.model_registration_heads
              WHERE model_kind = $1",
            &[&kind],
        )
        .await
        .unwrap()
        .map(|row| row.get(0))
}

async fn restore_registration_head(admin: &Client, kind: &str, head: Option<String>) {
    let statement = match head {
        Some(_) => {
            "UPDATE storyos.model_registration_heads SET model_registration_revision = $1::text::uuid
              WHERE model_kind = $2"
        }
        None => {
            "DELETE FROM storyos.model_registration_heads
              WHERE model_kind = $2 AND $1::text IS NULL"
        }
    };
    admin.execute(statement, &[&head, &kind]).await.unwrap();
}
