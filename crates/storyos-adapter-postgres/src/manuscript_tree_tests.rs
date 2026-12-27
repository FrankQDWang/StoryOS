use super::*;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::{create_project_command, create_project_issue};
use storyos_application::{GetManuscriptTree, ProjectId, ProjectScope, UserId};

const USER_A: &str = "018f0000-0000-7001-8000-000000000001";
const USER_B: &str = "018f0000-0000-7001-8000-000000000101";
const PROJECT_B: &str = "018f0000-0000-7001-8000-000000000102";

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn empty_canonical_tree_is_scope_safe_and_snapshot_bound() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let runtime_url = std::env::var("STORYOS_TEST_DATABASE_URL")
        .expect("run through scripts/verify-project-scope.sh");
    let store = PostgresProjectReader::new(runtime_url);
    let binding = create_project_issue(USER_A, "018f0000-0000-7001-8000-000000000610", "0610");
    store
        .create_project(&create_project_command(binding.clone(), "0611"))
        .await
        .unwrap();
    let scope = ProjectScope::new(
        binding.owner_user_id.clone(),
        binding.prospective_project_id.clone(),
    );

    let GetManuscriptTree::Found(first) = store.get_manuscript_tree(&scope).await.unwrap() else {
        panic!("empty active Project must return a Canonical Query");
    };
    assert_eq!(first.project_scope, scope);
    assert_eq!(first.volumes, Vec::new());

    let GetManuscriptTree::Found(second) = store.get_manuscript_tree(&scope).await.unwrap() else {
        panic!("the Create Project Snapshot remains bound");
    };
    assert_eq!(second, first);

    assert_eq!(
        store
            .get_manuscript_tree(&ProjectScope::new(
                UserId::new(USER_B),
                scope.project_id.clone()
            ))
            .await
            .unwrap(),
        GetManuscriptTree::Missing
    );
    assert_eq!(
        store
            .get_manuscript_tree(&ProjectScope::new(
                UserId::new(USER_A),
                ProjectId::new(PROJECT_B)
            ))
            .await
            .unwrap(),
        GetManuscriptTree::Missing
    );
}
