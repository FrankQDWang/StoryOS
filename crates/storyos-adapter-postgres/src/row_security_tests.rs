//! The row security of each table of the activated database.

use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;

/// Each table keeps the rows of one Project apart: it has a `project_id`, forced row security, and
/// policies whose expressions each name the setting of the Project and that of its owner. The other
/// tables are in this list, with whether forced row security and a policy guard them.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_table_outside_the_list_keeps_the_rows_of_a_project_apart() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (_, admin) = stores().await;
    let tables = "WITH policy AS (
           SELECT tablename,
                  COALESCE(qual LIKE ALL (scope), true) AND COALESCE(with_check LIKE ALL (scope), true)
                    AS names_scope
             FROM pg_policies,
                  (VALUES (ARRAY['%storyos.project_id%', '%storyos.owner_user_id%'])) AS setting (scope)
            WHERE schemaname = 'storyos')
         SELECT relation.relname::text,
                relation.relrowsecurity AND relation.relforcerowsecurity
                  AND count(policy.tablename) > 0
           FROM pg_class AS relation
           LEFT JOIN policy ON policy.tablename = relation.relname
          WHERE relation.relnamespace = 'storyos'::regnamespace AND relation.relkind IN ('r', 'p')
          GROUP BY relation.oid
         HAVING NOT (relation.relrowsecurity AND relation.relforcerowsecurity
                AND EXISTS (SELECT 1 FROM pg_attribute AS scope
                             WHERE scope.attrelid = relation.oid AND scope.attname = 'project_id'
                               AND NOT scope.attisdropped)
                AND COALESCE(bool_and(policy.names_scope), false))
          ORDER BY relation.relname::text COLLATE \"C\"";
    let rows = admin.query(tables, &[]).await.unwrap();
    let others: Vec<(&str, bool)> = rows.iter().map(|row| (row.get(0), row.get(1))).collect();
    assert_eq!(
        others,
        [
            ("backup_wal_evidence", false),
            ("create_project_idempotency", true),
            ("migration_phase_checksums", false),
            ("migration_phases", false),
            ("model_capability_profiles", false),
            ("model_registration_heads", false),
            ("model_registration_revisions", false),
            ("recovery_copies", false),
            ("recovery_visibility_proofs", false),
            ("restore_proofs", false),
            ("schema_migrations", false),
            ("storage_activation_proofs", false),
            ("tool_registration_revisions", true),
            ("users", true),
        ]
    );
}
