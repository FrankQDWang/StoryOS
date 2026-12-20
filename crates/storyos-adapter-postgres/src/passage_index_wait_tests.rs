use super::*;

pub(super) async fn mark_edit(admin: &Client, scope: &ProjectScope, chapter_id: &str) {
    admin.batch_execute("BEGIN").await.unwrap();
    deploy(admin).await;
    mark_passage_index_work(admin, scope, MarkedChapters::Changed(&[chapter_id]))
        .await
        .unwrap();
    admin.batch_execute("COMMIT").await.unwrap();
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_later_edit_keeps_its_quiet_time_after_a_deferred_index_claim_expires() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = configured().await;
    let chapter = chapter(&store, &admin, ["a9b", "a9c"], "a9d", &texts()).await;
    let scope = &chapter.scope;
    park_other_work(&admin, scope).await;
    wake(&admin, scope).await;
    let first = claim(&store, FAKE_ONLY).await.unwrap();
    assert_eq!(step(&store, &first).await, PassageIndexStep::Written);
    mark_edit(&admin, scope, &chapter.chapter_id).await;
    expire(&admin, scope).await;
    assert_eq!(claim(&store, FAKE_ONLY).await, None);
    wake(&admin, scope).await;
    let next = claim(&store, FAKE_ONLY).await.unwrap();
    assert_eq!(next.mark_generation, first.mark_generation + 1);
    assert!(
        !store
            .complete_passage_index_work(&first, PASSAGE_CUT_REVISION)
            .await
            .unwrap()
    );
    assert_eq!(
        steps(&store, &next).await,
        ["written", "written", "completed"]
    );
    assert_eq!(settlements(&admin, scope).await.len(), 3);
}
