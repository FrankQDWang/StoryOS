//! Migration 0017 on a database with Proposal Revisions of the form of before ADR 0139: an open
//! and a withdrawn Revision that the code of before it wrote.

use crate::recovery_visibility_proof_tests::open_isolated_proof;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::run_without_foreign_keys;

const MIGRATION: &str = "0017_proposal_superseding_run.sql";
const OWNER: &str = "018f0000-0000-7001-8000-000000000001";
const PROJECT: &str = "018f0000-0000-7001-8000-000000000002";

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn migration_0017_keeps_each_revision_of_today_and_its_closure() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (_isolated, _store, admin) =
        open_isolated_proof("storyos_proposal_superseding_run", Some(MIGRATION)).await;
    let mut statements = String::new();
    for closure in ["open", "withdrawn"] {
        let [proposal, revision, block, run, decision, base] =
            [(); 6].map(|()| uuid::Uuid::now_v7().to_string());
        statements.push_str(&format!(
            "INSERT INTO storyos.proposals
               (owner_user_id, project_id, proposal_id, kind, chapter_id, manuscript_block_id,
                source_run_id, source_decision_id)
             VALUES ('{OWNER}', '{PROJECT}', '{proposal}', 'block_edit', '{block}', '{block}',
                     '{run}', '{decision}');
             INSERT INTO storyos.proposal_revisions
               (owner_user_id, project_id, proposal_id, revision_id, generation, validation,
                closure, candidate_text, base_authoritative_revision_id)
             VALUES ('{OWNER}', '{PROJECT}', '{proposal}', '{revision}', 'ready', 'valid',
                     '{closure}', 'Candidate', '{base}');"
        ));
    }
    run_without_foreign_keys(&admin, &statements).await;
    for source in crate::storage_activation::EMBEDDED_SOURCES
        .iter()
        .skip_while(|source| !source.path.ends_with(MIGRATION))
    {
        admin
            .batch_execute(&format!("BEGIN;\n{}\nCOMMIT;", source.sql))
            .await
            .unwrap();
    }
    let rows: Vec<(String, Option<String>)> = admin
        .query(
            "SELECT closure, superseding_run_id::text FROM storyos.proposal_revisions
              ORDER BY closure",
            &[],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| (row.get(/*idx*/ 0), row.get(/*idx*/ 1)))
        .collect();
    let forced: Vec<bool> = admin
        .query(
            "SELECT relforcerowsecurity FROM pg_class
              WHERE relnamespace = 'storyos'::regnamespace
                AND relname IN ('proposal_revisions', 'agent_runs')",
            &[],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| row.get(/*idx*/ 0))
        .collect();
    // A superseded Revision without the admitted version breaks the CHECK of the migration.
    let unnamed = admin
        .execute(
            "UPDATE storyos.proposal_revisions SET closure = 'superseded'
              WHERE closure = 'open'",
            &[],
        )
        .await
        .unwrap_err();

    assert_eq!(
        rows,
        [("open".to_owned(), None), ("withdrawn".to_owned(), None)]
    );
    assert_eq!(forced, [true, true]);
    assert_eq!(
        unnamed.as_db_error().map(|error| error.constraint()),
        Some(Some("proposal_revisions_superseding_run_check"))
    );
}
