use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;

/// ADR 0111 section 3: the SQL readers and the last RunStep use one blank rule. PostgreSQL finds
/// the SQL pattern true for exactly the characters for which `storyos_core::is_blank_answer` is
/// true.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_sql_blank_pattern_holds_the_characters_of_the_core_rule() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (_, admin) = stores().await;
    let row = admin
        .query_one(
            concat!(
                "SELECT coalesce(array_agg(code ORDER BY code), '{}')
                   FROM generate_series(1, 1114111) AS code
                  WHERE code NOT BETWEEN 55296 AND 57343 AND chr(code) ~ ",
                blank_answer_pattern!()
            ),
            &[],
        )
        .await
        .unwrap();
    let core: Vec<i32> = (1..=u32::from(char::MAX))
        .filter_map(char::from_u32)
        .filter(|character| storyos_core::is_blank_answer(&character.to_string()))
        .map(|character| i32::try_from(u32::from(character)).unwrap())
        .collect();

    assert_eq!(row.get::<_, Vec<i32>>(/*idx*/ 0), core);
}
