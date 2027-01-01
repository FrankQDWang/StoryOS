//! The Writing Scope of a Subrun and the way of its answer into the parent Run. Test prefix leads
//! `1f7`, `1f8`, `339`, `36d`, `36e`, `36f`.

use crate::shared_tests::agent_run_finish_rule::complete;
use crate::shared_tests::agent_run_load_skill::calls;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::model_gateway::{RuntimeClock, claim_run};
use crate::shared_tests::writing_boundary::{WITHHELD, subruns};
use crate::statement_cache::Client;
use serde_json::{Value, json};
use storyos_adapter_fake_destination::{FakeDestination, START_SUBRUN_SCRIPT};
use storyos_application::{ContractFaultObserver, ContractFaultPoint, complete_agent_run};
use storyos_core::ADVISORY_TEXT;

use super::tests::{final_answer, scripted, subrun_calls};

/// Takes the stored Writing Scope from each Subrun of the parent Run before its requests leave.
struct NoScope<'a> {
    admin: &'a Client,
    parent: &'a str,
}

impl ContractFaultObserver for NoScope<'_> {
    async fn reached(&self, point: ContractFaultPoint) {
        if point != ContractFaultPoint::DispatchClaimed {
            return;
        }
        self.admin
            .execute(
                "UPDATE storyos.operation_requirements AS requirement
                    SET payload = payload #- '{operation_requirement,writing_scope}'
                   FROM storyos.subrun_requests AS request
                  WHERE request.parent_run_id = $1::text::uuid
                    AND requirement.run_id = request.subrun_run_id",
                &[&self.parent],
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

/// A Subrun with no stored scope reads no manuscript text, and its answer stays out of the parent.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_subrun_with_no_stored_scope_reads_nothing() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let script = format!(
        "{START_SUBRUN_SCRIPT} task\nSCRIPT:search_manuscript Chapter\nSCRIPT:read_chapter 1"
    );
    let (project, run_id) = scripted(&store, &admin, "339", "36d", &script).await;
    let observer = NoScope {
        admin: &admin,
        parent: &run_id,
    };
    let claim = claim_run(&admin, project, run_id.clone()).await;
    complete_agent_run(&store, &FakeDestination, &observer, &RuntimeClock, &claim)
        .await
        .unwrap();
    let subrun = subruns(&admin, &run_id).await;
    let calls = calls(&admin, &subrun[0]).await;

    let refusals = [0, 1].map(|call| calls[1][call][2].clone());
    assert_eq!(refusals, [storyos_core::NO_WRITING_PLACE; 2]);
    assert_eq!(
        (
            subrun_calls(&admin, &run_id).await,
            final_answer(&admin, &subrun[0]).await.as_deref(),
            requests_with(&admin, &run_id, ADVISORY_TEXT).await,
        ),
        (json!([["settled", null, WITHHELD]]), Some(ADVISORY_TEXT), 0)
    );
}

/// With no text after the place of the author, a review of the whole book has the scope of its parent, so its
/// answer comes back.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_subrun_has_the_scope_of_a_parent_with_no_later_text() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let review = format!("{START_SUBRUN_SCRIPT} whole_book\nFind each place.");
    for (prefix, next, script) in [
        ("36e", "36f", START_SUBRUN_SCRIPT),
        ("1f7", "1f8", review.as_str()),
    ] {
        let (project, run_id) = scripted(&store, &admin, prefix, next, script).await;
        complete(&store, &admin, &project, &run_id).await;
        let subrun = subruns(&admin, &run_id).await;
        let own = scopes(&admin, &subrun[0]).await;
        assert_eq!(own, scopes(&admin, &run_id).await);
        assert_eq!(own[0]["kind"], "no_later_text");
        assert_eq!(
            subrun_calls(&admin, &run_id).await,
            json!([["settled", null, ADVISORY_TEXT]])
        );
    }
}
