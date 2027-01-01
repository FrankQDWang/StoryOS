//! Migration 0016 on a database with Runs of the form of before ADR 0137: rows that the code of
//! before it wrote, with no Run before a Run. After the migration and the later files, each path
//! reader gives the line of today: the Runs of the Conversation in the order of admission.

use storyos_application::{ProjectConversationReader, ProjectId, ProjectScope, UserId};
use storyos_core::{
    CurrentPassageAssembly, InstructionBindingInput, assemble_current_passage_context,
};

use crate::create_agent_run::context::insert_assembly;
use crate::create_agent_run::earlier_turns::{self, TurnsBefore};
use crate::recovery_visibility_proof_tests::open_isolated_proof;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::run_without_foreign_keys;
use crate::statement_cache::Client;

const MIGRATION: &str = "0016_agent_run_version_of.sql";
const OWNER: &str = "018f0000-0000-7001-8000-000000000001";
const PROJECT: &str = "018f0000-0000-7001-8000-000000000002";
const CHAPTER: &str = "018f0000-0000-7001-8000-000000000003";

/// Writes two Conversations of the form of before `0016`: `first` with three completed Runs, and
/// `other` with one Run that has a place in the order between them. Gives the two Conversations
/// and the Runs of each, the oldest first.
async fn write_rows_of_today(admin: &Client) -> ([String; 2], [Vec<String>; 2]) {
    let [
        receipt,
        admission,
        command,
        key,
        agent,
        conversation,
        other,
        registration,
    ] = [(); 8].map(|()| uuid::Uuid::now_v7().to_string());
    let runs: Vec<(String, &str, &str)> = [
        (&conversation, "First turn."),
        (&other, "Other turn."),
        (&conversation, "Second turn."),
        (&conversation, "Third turn."),
    ]
    .into_iter()
    .map(|(conversation, message)| {
        (
            uuid::Uuid::now_v7().to_string(),
            conversation.as_str(),
            message,
        )
    })
    .collect();
    let mut statements = format!(
        "INSERT INTO storyos.domain_receipts
           (owner_user_id, project_id, receipt_id, author_command_admission_id, command_id,
            command_kind, command_digest, idempotency_key, producer_cause, expected_heads,
            prior_heads, resulting_heads, authoritative_revision_ids, proposal_revision_ids,
            authoritative_commit_ids, draft_artifact_refs, artifact_lifecycle_event_refs,
            condition_refs, result_kind, result_payload)
         VALUES ('{OWNER}', '{PROJECT}', '{receipt}', '{admission}', '{command}', 'createAgentRun',
                 'sha256:{digest}', '{key}', 'author_command_admission', '{{}}', '{{}}', '{{}}',
                 '{{}}', '{{}}', '{{}}', '{{}}', '{{}}', '{{}}', 'authoritative_applied', '{{}}');
         INSERT INTO storyos.project_conversations
           (owner_user_id, project_id, conversation_id, project_agent_id, created_receipt_id)
         VALUES ('{OWNER}', '{PROJECT}', '{conversation}', '{agent}', '{receipt}'),
                ('{OWNER}', '{PROJECT}', '{other}', '{agent}', '{receipt}');
         INSERT INTO storyos.model_registration_revisions
           (model_registration_revision, model_kind, api_surface, provider_model_id,
            capability_profile_revision)
         VALUES ('{registration}', 'host_fake', 'fake', 'fake', 'fake');",
        digest = "0".repeat(64)
    );
    for (run_id, conversation_id, message) in &runs {
        let [memory, grant, binding] = [(); 3].map(|()| uuid::Uuid::now_v7().to_string());
        statements.push_str(&format!(
            "INSERT INTO storyos.agent_runs
               (owner_user_id, project_id, run_id, project_agent_id, conversation_id,
                memory_settings_revision, grant_id, project_model_use_binding_revision, chapter_id,
                author_message, status, receipt_id, wakeup_pending, model_registration_revision,
                run_kind)
             VALUES ('{OWNER}', '{PROJECT}', '{run_id}', '{agent}', '{conversation_id}', '{memory}',
                     '{grant}', '{binding}', '{CHAPTER}', '{message}', 'completed', '{receipt}',
                     false, '{registration}', 'author');"
        ));
    }
    run_without_foreign_keys(admin, &statements).await;
    // The Run read of the newest Run, which the Conversation read gives, needs its assembly.
    let newest = &runs[3].0;
    let assembly = CurrentPassageAssembly {
        operation_requirement_id: uuid::Uuid::now_v7().to_string(),
        input_snapshot_id: uuid::Uuid::now_v7().to_string(),
        run_id: newest.clone(),
        owner_user_id: OWNER.to_owned(),
        project_id: PROJECT.to_owned(),
        author_message: runs[3].2.to_owned(),
        chapter_id: CHAPTER.to_owned(),
        chapter_revision_id: None,
        proposal_target_block_ids: None,
        chapter_body: String::new(),
        instruction: InstructionBindingInput::Absent,
        destination_identity: "fake".to_owned(),
    };
    let record = assemble_current_passage_context(&assembly);
    let scope = ProjectScope::new(UserId::new(OWNER), ProjectId::new(PROJECT));
    insert_assembly(admin, &scope, newest, Some(&receipt), "0", &record)
        .await
        .unwrap();
    let of = |conversation: &str| -> Vec<String> {
        runs.iter()
            .filter(|run| run.1 == conversation)
            .map(|run| run.0.clone())
            .collect()
    };
    let first_runs = of(&conversation);
    let other_runs = of(&other);
    ([conversation, other], [first_runs, other_runs])
}

/// The Runs of the path that ends at `run_id`, the Run itself first.
async fn path(admin: &Client, run_id: &str) -> Vec<String> {
    admin
        .query(
            concat!(
                "SELECT path.run_id::text FROM ",
                crate::agent_run_path::run_path_rows!(
                    "$1::text::uuid",
                    "$2::text::uuid",
                    "$3::text::uuid"
                ),
                " AS path ORDER BY path.depth"
            ),
            &[&OWNER, &PROJECT, &run_id],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| row.get(/*idx*/ 0))
        .collect()
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn migration_0016_keeps_the_line_of_today_for_each_path_reader() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (_isolated, store, admin) =
        open_isolated_proof("storyos_agent_run_version_of", Some(MIGRATION)).await;
    let ([conversation, other], [first, other_runs]) = write_rows_of_today(&admin).await;
    for source in crate::storage_activation::EMBEDDED_SOURCES
        .iter()
        .skip_while(|source| !source.path.ends_with(MIGRATION))
    {
        admin
            .batch_execute(&format!("BEGIN;\n{}\nCOMMIT;", source.sql))
            .await
            .unwrap();
    }
    let scope = ProjectScope::new(UserId::new(OWNER), ProjectId::new(PROJECT));

    // The migration writes no value: each row of today has the two columns null.
    let filled: i64 = admin
        .query_one(
            "SELECT count(*) FROM storyos.agent_runs
              WHERE predecessor_run_id IS NOT NULL OR version_of_run_id IS NOT NULL",
            &[],
        )
        .await
        .unwrap()
        .get(0);
    assert_eq!(filled, 0);

    // The path of a Run of today is the Runs of its Conversation admitted before it.
    let newest_first = |runs: &[String]| runs.iter().rev().cloned().collect::<Vec<_>>();
    assert_eq!(path(&admin, &first[2]).await, newest_first(&first));
    assert_eq!(path(&admin, &first[1]).await, newest_first(&first[..2]));
    assert_eq!(path(&admin, &first[0]).await, [first[0].clone()]);
    assert_eq!(path(&admin, &other_runs[0]).await, other_runs);

    // The earlier turns of the newest Run are the two Runs before it, the oldest first.
    let turns = earlier_turns::read(&admin, &scope, TurnsBefore::Run(&first[2]))
        .await
        .unwrap();
    let turns: Vec<(&str, &str)> = turns
        .iter()
        .map(|turn| {
            (
                turn.messages[0].source.run_id.as_str(),
                turn.messages[0].text.as_str(),
            )
        })
        .collect();
    assert_eq!(
        turns,
        [
            (first[0].as_str(), "First turn."),
            (first[1].as_str(), "Second turn.")
        ]
    );

    // The Conversation read gives the whole line of today, also through a named Run before its
    // end, with no version list and no branch point.
    for through in [None, Some(first[1].as_str())] {
        let read = store
            .read_project_conversation(&scope, &conversation, through, 64)
            .await
            .unwrap()
            .unwrap();
        let rows: Vec<(&str, &str, usize)> = read
            .newest_first
            .iter()
            .map(|run| {
                (
                    run.run_id.as_str(),
                    run.conversation_id.as_str(),
                    run.versions.len(),
                )
            })
            .collect();
        let expected: Vec<(&str, &str, usize)> = first
            .iter()
            .rev()
            .map(|run| (run.as_str(), conversation.as_str(), 1))
            .collect();
        assert_eq!(rows, expected, "{through:?}");
        assert_eq!(read.newest_run.run_id, first[2]);
        assert_eq!((read.older, read.branched_from), (false, None));
    }

    // The history list gives each Conversation with its first author message and no branch point.
    let mut list: Vec<(String, String, bool)> = store
        .read_project_conversations(&scope, 64)
        .await
        .unwrap()
        .unwrap()
        .into_iter()
        .map(|item| {
            (
                item.conversation_id,
                item.label,
                item.branched_from.is_some(),
            )
        })
        .collect();
    list.sort();
    let mut expected = vec![
        (conversation, "First turn.".to_owned(), false),
        (other, "Other turn.".to_owned(), false),
    ];
    expected.sort();
    assert_eq!(list, expected);
}
