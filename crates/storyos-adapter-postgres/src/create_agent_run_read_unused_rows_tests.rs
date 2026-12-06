//! The rows of the three reads that the first group of a Run read sends for each current read:
//! the counted `finish` call, `proposed_edit`, and the Research Artifacts (#2117). A decision that
//! does not use a read keeps its value for each content of the rows, and the read decodes or
//! counts no row of it.

use storyos_application::{
    AgentRunDecisionInspect, AgentRunReadSelection, AgentRunReadStore, CreateAgentRunError,
    ProjectId, ProjectScope, UserId,
};

use crate::shared_tests::agent_run_submit_research::research_project;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::research_source::SEARCH_TEXT;
use crate::statement_cache::Client;

/// The rows that the statement `text` gives.
async fn rows(admin: &Client, text: &str) -> Vec<tokio_postgres::Row> {
    admin.query(text, &[]).await.unwrap()
}

fn prose_change() -> AgentRunDecisionInspect {
    AgentRunDecisionInspect::ProseChange {
        decision_id: "decision".to_owned(),
        selected: true,
        text: "A change.".to_owned(),
        producer_input: "{}".to_owned(),
        locations: None,
        continuation_binding_id: None,
        opened_proposal_id: None,
    }
}

fn tool_request() -> AgentRunDecisionInspect {
    AgentRunDecisionInspect::ToolRequest {
        decision_id: "decision".to_owned(),
        calls: Vec::new(),
    }
}

fn research_synthesis() -> AgentRunDecisionInspect {
    AgentRunDecisionInspect::ResearchSynthesis {
        decision_id: "decision".to_owned(),
        selected: true,
        research_artifact_id: "artifact".to_owned(),
        continuation_binding_id: None,
    }
}

fn execution_refused() -> AgentRunDecisionInspect {
    AgentRunDecisionInspect::ExecutionRefused {
        capability: "capability".to_owned(),
    }
}

fn advisory() -> AgentRunDecisionInspect {
    AgentRunDecisionInspect::Advisory {
        decision_id: "decision".to_owned(),
        selected: true,
        text: "An answer.".to_owned(),
        continuation_binding_id: None,
    }
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_decision_that_does_not_use_a_read_keeps_its_value_for_each_content_of_the_rows() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (_store, admin) = stores().await;
    // The decisions of this test do not use the Research Artifact rows, so `derive` sends no
    // statement for this scope.
    let scope = ProjectScope::new(
        UserId::new(uuid::Uuid::now_v7().to_string()),
        ProjectId::new(uuid::Uuid::now_v7().to_string()),
    );
    // The columns `(decision_id, answer, blank)`. The read has `LIMIT 1`, so it gives no second
    // row. A damaged `arguments` value gives a NULL answer, as a missing answer does.
    let finish = [
        ("no row", Vec::new()),
        (
            "one row",
            rows(&admin, "SELECT 'decision', 'An answer.', false").await,
        ),
        (
            "null field",
            rows(&admin, "SELECT NULL::text, NULL::text, NULL::bool").await,
        ),
        (
            "damaged payload",
            rows(&admin, "SELECT 'decision', NULL::text, NULL::bool").await,
        ),
    ];
    // The column `(payload -> 'proposed_edit')::text`. The read has `LIMIT 1`.
    let proposed_edit = [
        ("no row", Vec::new()),
        (
            "one row",
            rows(&admin, r#"SELECT '{"proposal_id": "p", "locations": []}'"#).await,
        ),
        ("null field", rows(&admin, "SELECT NULL::text").await),
        ("damaged payload", rows(&admin, "SELECT 'not JSON'").await),
    ];
    // The columns `(research_artifact_id, decision_id, continuation_binding_id)`. The read takes
    // no content of the Artifact.
    let research = [
        ("no row", Vec::new()),
        ("one row", rows(&admin, "SELECT 'a', 'd', 'b'").await),
        (
            "more than one row",
            rows(
                &admin,
                "SELECT 'a', 'd', 'b' UNION ALL SELECT 'e', 'f', 'g'",
            )
            .await,
        ),
        (
            "null field",
            rows(&admin, "SELECT 'a', 'd', NULL::text").await,
        ),
    ];

    let mut changed = Vec::new();
    for (content, rows) in &finish {
        let unused = [
            AgentRunDecisionInspect::Absent,
            execution_refused(),
            advisory(),
            prose_change(),
            research_synthesis(),
        ];
        for before in unused {
            let mut after = before.clone();
            crate::agent_run_final_answer::public_decision(rows.first(), None, &mut after);
            if after != before {
                changed.push(("finish", *content, before));
            }
        }
    }
    for (content, rows) in &proposed_edit {
        for before in [prose_change(), tool_request(), research_synthesis()] {
            let mut after = before.clone();
            let result = crate::agent_run_propose_edit::public_decision(rows.first(), &mut after);
            if result.is_err() || after != before {
                changed.push(("proposed_edit", *content, before));
            }
        }
    }
    for (content, rows) in &research {
        let unused = [
            prose_change(),
            tool_request(),
            research_synthesis(),
            execution_refused(),
        ];
        for before in unused {
            let mut after = before.clone();
            let result =
                crate::research_artifact_decision::derive(&admin, &scope, "run", rows, &mut after)
                    .await;
            if result.is_err() || after != before {
                changed.push(("research_artifact", *content, before));
            }
        }
    }
    // A decision that uses the read refuses the damaged row, as the read did before (#2117).
    let mut used = advisory();
    let damaged_edit =
        crate::agent_run_propose_edit::public_decision(proposed_edit[3].1.first(), &mut used);

    assert_eq!((changed, damaged_edit.is_err()), (Vec::new(), true));
}

/// Adds a second Research Artifact to the Run `run_id`, on an Attempt with no `submit_research`
/// call, so that no call result takes it. The key of the table is the Decision, not the Run
/// (`research_artifacts_decision_key`). Gives the count of the added rows.
async fn second_artifact(admin: &Client, run_id: &str) -> u64 {
    admin
        .execute(
            "INSERT INTO storyos.research_artifacts
             SELECT (jsonb_populate_record(NULL::storyos.research_artifacts,
                       to_jsonb(artifact) || jsonb_build_object(
                         'research_artifact_id', gen_random_uuid(),
                         'decision_id', gen_random_uuid(),
                         'model_attempt_id', other.model_attempt_id))).*
               FROM storyos.research_artifacts AS artifact
               CROSS JOIN LATERAL (
                 SELECT attempt.model_attempt_id FROM storyos.model_attempts AS attempt
                  WHERE attempt.run_id = artifact.run_id
                    AND NOT EXISTS (
                      SELECT 1 FROM storyos.tool_calls AS call
                       WHERE call.model_attempt_id = attempt.model_attempt_id
                         AND call.function_name = 'submit_research')
                  LIMIT 1) AS other
              WHERE artifact.run_id = $1::text::uuid",
            &[&run_id],
        )
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_second_research_artifact_of_a_run_whose_decision_does_not_use_it_keeps_the_record() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let project = research_project("a1e").await;
    let synthesis = serde_json::json!({"summary": "The tides of 1890.",
        "claims": [{"text": "High water came at 10.42.", "citations": ["$SOURCE"]}]});
    let script = format!("SCRIPT:submit_research propose web_search {synthesis}");
    let run_id = project.settle("a0d", &script, SEARCH_TEXT).await;
    let current = AgentRunReadSelection::Current;
    let read = || {
        project
            .store
            .read_agent_run(&project.scope, &run_id, &current)
    };
    let first = read().await.unwrap().unwrap();
    let inserted = second_artifact(&project.admin, &run_id).await;
    let second = read().await.unwrap().unwrap();

    // The prose change of the `propose_edit` call comes before the research synthesis.
    assert!(matches!(
        first.decision,
        AgentRunDecisionInspect::ProseChange { .. }
    ));
    assert_eq!((inserted, second), (1, first));
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn two_research_artifacts_of_a_run_whose_decision_uses_them_give_the_error_of_the_driver() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let project = research_project("a1c").await;
    let synthesis = serde_json::json!({"summary": "The tides of 1890.",
        "claims": [{"text": "High water came at 10.42.", "citations": ["$SOURCE"]}]});
    let script = format!("SCRIPT:submit_research once web_search {synthesis}");
    let run_id = project.settle("a1d", &script, SEARCH_TEXT).await;
    let current = AgentRunReadSelection::Current;
    let read = || {
        project
            .store
            .read_agent_run(&project.scope, &run_id, &current)
    };
    let first = read().await.unwrap().unwrap();
    let inserted = second_artifact(&project.admin, &run_id).await;
    let second = read().await;

    // The one-row read of the driver refuses the second row, as each Run read did before the
    // reads went together (#2117).
    let refusal = match second {
        Err(CreateAgentRunError::Unavailable(source)) => source
            .downcast_ref::<tokio_postgres::Error>()
            .map(|error| (error.code().cloned(), error.to_string())),
        other => panic!("the read must fail, got {other:?}"),
    };
    assert!(matches!(
        first.decision,
        AgentRunDecisionInspect::ResearchSynthesis { .. }
    ));
    assert_eq!(
        (inserted, refusal),
        (
            1,
            Some((
                None,
                "query returned an unexpected number of rows".to_owned()
            ))
        )
    );
}
