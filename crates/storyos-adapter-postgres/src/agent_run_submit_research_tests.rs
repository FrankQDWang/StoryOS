use serde_json::{Value, json};
use storyos_adapter_fake_destination::FakeDestination;
use storyos_application::{
    AgentRunDecisionInspect, ConversationSelection, NoContractFaults, complete_agent_run,
};
use storyos_core::{
    AUTHOR_FINISH_DOES_NOT_COUNT_RESULT, Citation, RESEARCH_RECORDED_RESULT, ResearchClaim,
    ResearchSynthesis, SubmitResearchRefusal, SynthesisRefusal, ToolUse, ToolUseState,
};

use crate::shared_tests::agent_run_submit_research::research_project;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::model_gateway::{Admission, RuntimeClock, claim_run};
use crate::shared_tests::research_source::SEARCH_TEXT;

const FAILED_PAGE: &str = "Error fetching https://example.org/c: CRAWL_NOT_FOUND";

fn script(variant: &str, first_tool: &str, arguments: Value) -> String {
    format!("SCRIPT:submit_research {variant} {first_tool} {arguments}")
}

/// The arguments of a synthesis with one claim that cites `citations`.
fn synthesis(summary: &str, citations: Value) -> Value {
    json!({"summary": summary, "claims": [{"text": "High water came at 10.42.", "citations": citations}]})
}

/// The facts of a completed Run whose first RunStep made the `research` call and whose next
/// `required` RunSteps made the Host `calls`. The Run ends at the RunStep with the counted `finish`
/// call (ADR 0111).
fn completed(research: &str, required: usize, calls: Value, artifacts: Value) -> Value {
    let steps = vec![json!(["tool_request", "required"]); required + 1];
    let mut all = vec![json!([research, "settled", null, null])];
    all.extend(calls.as_array().unwrap().iter().cloned());
    json!({"status": "completed", "steps": steps, "calls": all, "artifacts": artifacts})
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_valid_call_records_one_artifact_with_the_lineage_of_its_agent_decision() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let project = research_project("870").await;
    let arguments = synthesis("The tides of 1890.", json!(["$SOURCE"]));
    let run_id = project
        .settle("871", &script("once", "web_search", arguments), SEARCH_TEXT)
        .await;

    // The lineage names the RunStep, the Model Attempt, and the Agent Decision that hold the
    // call, and the research ToolCall whose result that RunStep read. The claim cites the
    // identity that the model read in the `tool_sources` tag of that result.
    let lineage = project
        .admin
        .query_one(
            "SELECT requirement.operation_requirement_id::text, attempt.model_attempt_id::text,
                    attempt.decision_id::text, search.tool_call_id::text,
                    snapshot.source_snapshot_id::text, attempt.continuation_binding_id::text
               FROM storyos.model_attempts AS attempt
               JOIN storyos.operation_requirements AS requirement
                 ON (requirement.run_id, requirement.decision_position,
                     requirement.requirement_role) =
                    (attempt.run_id, attempt.decision_position, 'primary')
               JOIN storyos.tool_calls AS search
                 ON search.run_id = attempt.run_id AND search.function_name = 'web_search'
               JOIN storyos.source_snapshots AS snapshot
                 ON snapshot.tool_call_id = search.tool_call_id AND snapshot.entry_position = 0
              WHERE attempt.run_id = $1::text::uuid AND attempt.decision_position = 1",
            &[&run_id],
        )
        .await
        .unwrap();
    let text = |index| lineage.get::<_, String>(index);
    let expected = ResearchSynthesis {
        summary: "The tides of 1890.".to_owned(),
        claims: vec![ResearchClaim {
            text: "High water came at 10.42.".to_owned(),
            citations: vec![Citation::Snapshot {
                source_snapshot_id: text(4),
            }],
        }],
    };
    let artifact: Value = json_of(
        &project.admin,
        "SELECT (to_jsonb(artifact) - 'owner_user_id' - 'project_id'
                          - 'research_artifact_id' - 'created_at')::text
                   FROM storyos.research_artifacts AS artifact WHERE run_id = $1::text::uuid",
        &[&run_id],
    )
    .await;
    let AgentRunDecisionInspect::ResearchSynthesis {
        research_artifact_id,
        ..
    } = project.decision(&run_id).await
    else {
        panic!("the Run that recorded an Artifact shows a research synthesis");
    };
    let read = project
        .store
        .get_research_artifact(&project.scope, &research_artifact_id)
        .await
        .unwrap()
        .is_some();
    // A `finish` call with an empty answer gives no final answer, and the Artifact stays the
    // result.
    let quiet = project
        .settle(
            "872",
            &script(
                "quiet",
                "web_search",
                synthesis("The tides.", json!(["$SOURCE"])),
            ),
            SEARCH_TEXT,
        )
        .await;
    let quiet_binding: Option<String> = project
        .admin
        .query_one(
            "SELECT continuation_binding_id::text FROM storyos.model_attempts
              WHERE run_id = $1::text::uuid AND decision_position = 1",
            &[&quiet],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    let quiet_shown = matches!(
        project.decision(&quiet).await,
        AgentRunDecisionInspect::ResearchSynthesis { continuation_binding_id, .. }
            if continuation_binding_id.is_some() && continuation_binding_id == quiet_binding
    );
    // "Use this in the story": the next Run of the Conversation continues the response with the
    // `finish` call, and its Proposal names the Artifact (ADR 0087). After a Run with no
    // Artifact, the Proposal names no Artifact. Each Proposal needs free blocks, so that Run has
    // its own Project.
    let fresh = research_project("87c").await;
    let mut story_lineages = Vec::new();
    for (project, prefix, earlier) in [(&project, "873", &run_id), (&fresh, "87d", &fresh.first)] {
        let conversation_id: String = project
            .admin
            .query_one(
                "SELECT conversation_id::text FROM storyos.agent_runs
                  WHERE run_id = $1::text::uuid",
                &[earlier],
            )
            .await
            .unwrap()
            .get(/*idx*/ 0);
        let story = Admission {
            message: "Revise these passages with the research.",
            conversation: ConversationSelection::Existing { conversation_id },
            ..Default::default()
        }
        .admit(&project.store, &project.scope, &project.chapter_id, prefix)
        .await;
        let claim = claim_run(&project.admin, project.scope.clone(), story.clone()).await;
        complete_agent_run(
            &project.store,
            &FakeDestination,
            &NoContractFaults,
            &RuntimeClock,
            &claim,
        )
        .await
        .unwrap();
        let lineage = project
            .admin
            .query_one(
                "SELECT source_lineage ->> 'kind', source_lineage ->> 'research_artifact_id'
                   FROM storyos.proposals WHERE source_run_id = $1::text::uuid",
                &[&story],
            )
            .await
            .unwrap();
        story_lineages.push((
            lineage.get::<_, Option<String>>(/*idx*/ 0),
            lineage.get::<_, Option<String>>(/*idx*/ 1),
        ));
    }
    let story_artifact = Some(research_artifact_id.clone());

    assert_eq!(
        (
            project.facts(&run_id).await,
            artifact,
            project.decision(&run_id).await,
            read,
            quiet_shown,
            story_lineages,
        ),
        (
            completed(
                "web_search",
                1,
                json!([
                    ["submit_research", "settled", null, RESEARCH_RECORDED_RESULT],
                    ["finish", "settled", null, ""]
                ]),
                json!([["snapshot"]]),
            ),
            json!({
                "run_id": run_id, "decision_position": 1,
                "operation_requirement_id": text(0), "model_attempt_id": text(1),
                "decision_id": text(2), "tool_call_ids": [text(3)],
                "content": expected.content(), "content_digest": expected.content_digest(),
            }),
            AgentRunDecisionInspect::ResearchSynthesis {
                decision_id: text(2),
                selected: true,
                research_artifact_id,
                continuation_binding_id: Some(text(5)),
            },
            true,
            true,
            vec![
                (Some("research_artifact".to_owned()), story_artifact),
                (None, None)
            ],
        )
    );
}

/// The Run Timeline has the step of a research result only for a call that recorded an Artifact,
/// after the step of the web call before it (issue 2547).
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_refused_call_gives_its_reason_and_one_run_records_one_artifact() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let project = research_project("874").await;
    let refused = |refusal: SubmitResearchRefusal| {
        json!([
            "submit_research",
            "refused",
            refusal.label(),
            refusal.result().text
        ])
    };
    let invalid = |refusal| refused(SubmitResearchRefusal::Synthesis(refusal));
    let recorded = json!(["submit_research", "settled", null, RESEARCH_RECORDED_RESULT]);
    let not_counted = json!([
        "finish",
        "settled",
        null,
        AUTHOR_FINISH_DOES_NOT_COUNT_RESULT
    ]);
    let finish = json!(["finish", "settled", null, ""]);
    let cited = synthesis("The tides of 1890.", json!(["$SOURCE"]));
    let uncaptured = synthesis(
        "The tides.",
        json!(["018f0000-0000-7001-8000-0000000875ff"]),
    );
    // Core proves each rule of the validation and of the typed intake. The model reads the
    // reason of a refused call, and its next `finish` call counts.
    let cases = [
        (
            "875",
            script("once", "web_search", uncaptured),
            SEARCH_TEXT,
            completed(
                "web_search",
                2,
                json!([
                    [
                        "submit_research",
                        "refused",
                        "uncaptured_citation",
                        "The Host refused this call because a citation is not the id of a source or a \
                         gap in a tool_sources tag of this Run, so StoryOS recorded no research \
                         result. Citations in no tag: \"018f0000-0000-7001-8000-0000000875ff\"."
                    ],
                    not_counted,
                    finish
                ]),
                Value::Null,
            ),
        ),
        // The Host executes `finish` after the other Host Tool calls of its response.
        (
            "876",
            script(
                "finish_first",
                "web_search",
                synthesis("The tides.", json!([])),
            ),
            SEARCH_TEXT,
            completed(
                "web_search",
                2,
                json!([not_counted, invalid(SynthesisRefusal::UncitedClaim), finish]),
                Value::Null,
            ),
        ),
        (
            "877",
            script("twice", "web_search", cited.clone()),
            SEARCH_TEXT,
            completed(
                "web_search",
                2,
                json!([
                    recorded,
                    refused(SubmitResearchRefusal::SecondInResponse),
                    not_counted,
                    finish
                ]),
                json!([["snapshot"]]),
            ),
        ),
        (
            "878",
            script("again", "web_search", cited),
            SEARCH_TEXT,
            completed(
                "web_search",
                3,
                json!([
                    recorded,
                    refused(SubmitResearchRefusal::ArtifactRecorded),
                    not_counted,
                    finish
                ]),
                json!([["snapshot"]]),
            ),
        ),
        (
            "879",
            script("once", "web_fetch", synthesis("No page.", json!(["$GAP"]))),
            FAILED_PAGE,
            completed("web_fetch", 1, json!([recorded, finish]), json!([["gap"]])),
        ),
    ];
    let mut observed = Vec::new();
    let mut want = Vec::new();
    for (prefix, message, text, facts) in cases {
        let run_id = project.settle(prefix, &message, text).await;
        let recorded = facts["artifacts"].as_array().map_or(0, Vec::len);
        observed.push((
            project.facts(&run_id).await,
            project.steps_after_the_web_call(&run_id).await,
        ));
        want.push((
            facts,
            vec![
                ToolUse::ResearchResult {
                    state: ToolUseState::Done
                };
                recorded
            ],
        ));
    }

    assert_eq!(observed, want);
}

/// ADR 0111 and ADR 0088: when the successor Attempt holds the `finish` call with an
/// empty answer, the research synthesis of the Run keeps the binding of that successor. The test
/// gives the Attempt of the `finish` call the successor role, as a successor that settled the
/// lost request.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_quiet_successor_keeps_its_binding_in_the_research_synthesis() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let project = research_project("8e5").await;
    let arguments = synthesis("The tides.", json!(["$SOURCE"]));
    let quiet = project
        .settle(
            "8e6",
            &script("quiet", "web_search", arguments),
            SEARCH_TEXT,
        )
        .await;
    let binding: Option<String> = project
        .admin
        .query_one(
            "UPDATE storyos.model_attempts SET attempt_role = 'successor'
              WHERE run_id = $1::text::uuid AND decision_position = 1
              RETURNING continuation_binding_id::text",
            &[&quiet],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);

    let shown = match project.decision(&quiet).await {
        AgentRunDecisionInspect::ResearchSynthesis {
            continuation_binding_id,
            ..
        } => continuation_binding_id,
        other => panic!("expected a research synthesis: {other:?}"),
    };
    assert_eq!((shown.is_some(), shown), (true, binding));
}
