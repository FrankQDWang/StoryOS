//! The delete decision of a Project (ADR 0120).

use super::{DeleteProjectInput, DeleteProjectOutcome, delete_project};

#[test]
fn only_the_revision_that_the_author_saw_deletes_the_project() {
    let input = DeleteProjectInput {
        expected_revision: 3,
    };
    assert_eq!(
        [2, 3, 4].map(|stored| delete_project(&input, stored)),
        [
            DeleteProjectOutcome::StaleProjectRevision,
            DeleteProjectOutcome::Deleted,
            DeleteProjectOutcome::StaleProjectRevision,
        ]
    );
}
