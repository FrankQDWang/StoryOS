//! The Writing Scope of a Subrun and the way of its answer into the parent Run. Test prefix leads
//! `1f7`, `1f8`, `339`, `36d`, `36e`, `36f`.

use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::model_gateway::{RuntimeClock, claim_run};
use crate::statement_cache::Client;
use serde_json::{Value, json};
use storyos_adapter_fake_destination::FakeDestination;
use storyos_application::{ContractFaultObserver, ContractFaultPoint, complete_agent_run};

use super::tests::{final_answer, scripted, subrun_calls, subruns};

const WITHHELD: &str = "The Subrun has an answer, but it can tell text after the place where the \
author works, so it is not here. The author can read it in the subtask.";

/// Gives each Subrun of the parent Run the stored Writing Scope `scope` before its requests leave.
struct SubrunScope<'a> {
    admin: &'a Client,
    parent: &'a str,
    scope: Option<Value>,
}

impl ContractFaultObserver for SubrunScope<'_> {
    async fn reached(&self, point: ContractFaultPoint) {
        if point != ContractFaultPoint::DispatchClaimed {
            return;
        }
        let scope = self.scope.as_ref().map(Value::to_string);
        self.admin
            .execute(
                "UPDATE storyos.operation_requirements AS requirement
                    SET payload = CASE WHEN $2::text IS NULL
                          THEN payload #- '{operation_requirement,writing_scope}'
                          ELSE jsonb_set(payload, '{operation_requirement,writing_scope}',
                                         $2::text::jsonb) END
                   FROM storyos.subrun_requests AS request
                  WHERE request.parent_run_id = $1::text::uuid
                    AND requirement.run_id = request.subrun_run_id",
                &[&self.parent, &scope],
            )
            .await
            .unwrap();
    }
}

async fn scopes(admin: &Client, run_id: &str) -> Value {
    json_of(
        admin,
        "SELECT jsonb_agg(DISTINCT payload #> '{operation_requirement,writing_scope}')::text
           FROM storyos.operation_requirements WHERE run_id = $1::text::uuid",
        &[&run_id],
    )
    .await
}

/// The count of the requests of the Run that have `text`.
async fn requests_with(admin: &Client, run_id: &str, text: &str) -> i64 {
    admin
        .query_one(
            "SELECT count(*) FROM storyos.model_attempts
              WHERE run_id = $1::text::uuid
                AND strpos(payload #>> '{wire,serialized_payload}', $2) > 0",
            &[&run_id, &text],
        )
        .await
        .unwrap()
        .get(0)
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_subrun_has_the_scope_of_its_parent_and_a_wider_answer_stays_out_of_the_parent() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let script = storyos_adapter_fake_destination::START_SUBRUN_SCRIPT;
    let answer = storyos_core::ADVISORY_TEXT;
    let review = Some(json!({ "kind": "whole_book_review" }));
    for (prefix, next, scope) in [("1f7", "1f8", review), ("339", "36d", None)] {
        let (project, run_id) = scripted(&store, &admin, prefix, next, script).await;
        let observer = SubrunScope {
            admin: &admin,
            parent: &run_id,
            scope,
        };
        let claim = claim_run(&admin, project, run_id.clone()).await;
        complete_agent_run(&store, &FakeDestination, &observer, &RuntimeClock, &claim)
            .await
            .unwrap();
        let subrun = subruns(&admin, &run_id).await;

        assert_eq!(
            (
                subrun_calls(&admin, &run_id).await,
                final_answer(&admin, &subrun[0]).await.as_deref(),
                requests_with(&admin, &run_id, answer).await,
            ),
            (json!([["settled", null, WITHHELD]]), Some(answer), 0)
        );
    }

    let (project, run_id) = scripted(&store, &admin, "36e", "36f", script).await;
    crate::shared_tests::agent_run_finish_rule::complete(&store, &admin, &project, &run_id).await;
    let subrun = subruns(&admin, &run_id).await;
    let own = scopes(&admin, &subrun[0]).await;
    assert_eq!(own, scopes(&admin, &run_id).await);
    assert_eq!(own[0]["kind"], "no_later_text");
    assert_eq!(
        subrun_calls(&admin, &run_id).await,
        json!([["settled", null, answer]])
    );
}
