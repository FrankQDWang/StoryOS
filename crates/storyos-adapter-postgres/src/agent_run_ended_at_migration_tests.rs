//! Migration 0018 on a database with a Run that settled before it: the Run read gives the Run
//! Timeline of the Run from its stored rows, also the step of a change (issue 2547), its start time, and no end time. Test prefix leads
//! `1ac` and `1ad`.

use storyos_application::{
    AgentRunReadSelection, AgentRunReadStore, ConversationSelection, RunTimelineItem,
};
use storyos_core::{AgentRunStatus, ToolUse, ToolUseState};

use crate::recovery_visibility_proof_tests::open_isolated_proof;
use crate::shared_tests::agent_run_finish_rule::complete;
use crate::shared_tests::agent_run_steering::queued;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::chapter_list_context::{admitted, head};
use crate::shared_tests::run_timeline_items::tool_uses;

const MIGRATION: &str = "0018_agent_run_ended_at.sql";

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn migration_0018_keeps_the_timeline_of_a_settled_run_and_gives_it_no_end_time() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (_isolated, store, admin) =
        open_isolated_proof("storyos_agent_run_ended_at", Some(MIGRATION)).await;
    let mut sources = crate::storage_activation::EMBEDDED_SOURCES
        .iter()
        .skip_while(|source| !source.path.ends_with(MIGRATION));
    let migration = sources.next().unwrap();
    // The present store writes the columns of each later migration, so they come before the Runs.
    for source in sources {
        admin
            .batch_execute(&format!("BEGIN;\n{}\nCOMMIT;", source.sql))
            .await
            .unwrap();
    }
    let (scope, chapter_a, first) = queued(&store, "1ac").await;
    complete(&store, &admin, &scope, &first).await;
    // RunStep 0 reads Chapter 1, RunStep 1 reads it again, and RunStep 2 makes a Proposal.
    let (_, block) = head(&admin, &chapter_a).await;
    let message = format!("SCRIPT:read_chapter 1;1\nSCRIPT:propose_block {block}");
    let run_id = admitted(
        &store,
        &scope,
        &chapter_a,
        "1ad",
        &message,
        ConversationSelection::New,
    )
    .await;
    complete(&store, &admin, &scope, &run_id).await;
    admin
        .batch_execute(&format!("BEGIN;\n{}\nCOMMIT;", migration.sql))
        .await
        .unwrap();
    let rows = admin
        .query(
            "SELECT call.tool_call_id::text,
                    to_char(receipt.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')
               FROM storyos.tool_calls AS call
               JOIN storyos.agent_runs AS run USING (owner_user_id, project_id, run_id)
               JOIN storyos.domain_receipts AS receipt USING (owner_user_id, project_id, receipt_id)
              WHERE call.run_id = $1::text::uuid AND call.function_name <> 'finish'
              ORDER BY call.decision_position, call.call_position",
            &[&run_id],
        )
        .await
        .unwrap();
    let run = store
        .read_agent_run(&scope, &run_id, &AgentRunReadSelection::Current)
        .await
        .unwrap()
        .unwrap();

    // The Run Timeline has one Tool Use for each stored call but `finish`, in the order of the calls.
    let timeline = run.timeline.unwrap_or_default();
    let calls: Vec<String> = (timeline.iter())
        .filter_map(|item| match item {
            RunTimelineItem::ToolUse { tool_call_id, .. } => Some(tool_call_id.clone()),
            _ => None,
        })
        .collect();
    assert_eq!(
        (run.status, timeline.len(), calls),
        (
            AgentRunStatus::Completed,
            3,
            rows.iter().map(|row| row.get(/*idx*/ 0)).collect()
        )
    );
    assert_eq!(
        tool_uses(&timeline).last(),
        Some(&ToolUse::ChangeProposal {
            state: ToolUseState::Done
        })
    );
    assert_eq!(
        (run.started_at, run.ended_at),
        (rows[0].get(/*idx*/ 1), None)
    );
}
