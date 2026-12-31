//! The replacement of each match in the manuscript, and its Author Undo: the text of each Chapter,
//! the records of each changed one, the open suggestions, and the Editor Session.
//! `command_sequence_tests/` owns replay, rollback, and evidence.

use storyos_application::{
    ChapterId, EditorSessionId, NothingReplaced, OpenChapter, ProjectScope,
    ReplaceAllMatchesSettlement, UndoEditor, UndoLatestAuthorActionInput,
    UndoLatestAuthorActionSettlement, UndoRecords,
};
use storyos_core::{ManuscriptBlockKind, TransitionOutcome};

use crate::PostgresProjectReader;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_acceptance::advance_chapter_head_with;
use crate::shared_tests::command_sequence_replace::{
    NEW_NAME, OLD_NAME, named_manuscript, replace_all_matches, replace_all_matches_call,
    replacement, write_first_block,
};
use crate::shared_tests::command_sequence_secondary_operation::{
    chapter_blocks, edit_block, one_operation_proposal,
};
use crate::shared_tests::command_sequence_support::{
    CommandCall, applied, stores, with_new_request_ids,
};
use crate::shared_tests::command_sequence_undo::{
    edit_in_chapter_of, issued_undo, latest_forward, session_chapter_head, stored_undo, undo,
};
use crate::shared_tests::create_volume_authority::{NamedEdit, apply_named_edit};
use crate::shared_tests::delete_structure::settle_delete_chapter;
use crate::shared_tests::update_structure::tree;
use crate::statement_cache::Client;
use crate::statement_cache::waits::counted_groups;

/// The text of each Block of the Chapters, in their order.
async fn texts(
    store: &PostgresProjectReader,
    scope: &ProjectScope,
    chapters: &[String],
) -> Vec<Vec<String>> {
    let mut texts = Vec::new();
    for chapter_id in chapters {
        let blocks = chapter_blocks(store, scope, chapter_id).await;
        texts.push(blocks.into_iter().map(|(_, text)| text).collect());
    }
    texts
}

fn one_block_each(texts: &[&str]) -> Vec<Vec<String>> {
    (texts.iter())
        .map(|text| vec![(*text).to_owned()])
        .collect()
}

/// The count of the matches, the Blocks that stayed, and the changed Chapters.
fn replaced(settled: &ReplaceAllMatchesSettlement) -> (u64, Vec<String>, Vec<String>) {
    let TransitionOutcome::Applied(applied) = &settled.outcome else {
        panic!("the replacement did not apply: {:?}", settled.outcome);
    };
    let effect = &applied.effect;
    let chapters = applied
        .commits
        .iter()
        .map(|commit| commit.chapter_id.clone());
    (
        effect.replaced_count,
        effect.kept_block_ids.clone(),
        chapters.collect(),
    )
}

fn nothing(kept_block_ids: Vec<String>) -> Option<NothingReplaced> {
    Some(NothingReplaced {
        kept_block_ids,
        too_large_chapter_id: None,
    })
}

/// The Undo of the latest action of the Project from the Editor Session.
async fn undo_of_latest(
    store: &PostgresProjectReader,
    admin: &Client,
    scope: &ProjectScope,
    session: &str,
    suffix: u16,
) -> CommandCall<UndoLatestAuthorActionInput> {
    let input = UndoLatestAuthorActionInput {
        editor: Some(UndoEditor {
            editor_session_id: EditorSessionId::new(session),
            expected_authoritative_revision_id: session_chapter_head(admin, session).await,
        }),
        expected_author_undo_frontier_sequence: latest_forward(admin, scope).await,
    };
    issued_undo(store, scope, suffix, input).await
}

fn restored_chapters(settled: &UndoLatestAuthorActionSettlement) -> usize {
    match &settled.outcome {
        TransitionOutcome::Applied(applied) => match &applied.records {
            UndoRecords::Revisions { commits, .. } => commits.len(),
            records => panic!("the Undo did not take a replacement back: {records:?}"),
        },
        outcome => panic!("the Undo did not apply: {outcome:?}"),
    }
}

/// The Author Actions, the commits, and the due captures of the Project.
async fn records(admin: &Client, scope: &ProjectScope) -> [i64; 3] {
    let row = admin
        .query_one(
            "SELECT (SELECT count(*) FROM storyos.author_action_entries
                      WHERE project_id = $1::text::uuid),
                    (SELECT count(*) FROM storyos.authoritative_commits
                      WHERE project_id = $1::text::uuid),
                    (SELECT count(*) FROM storyos.memory_work_schedules
                      WHERE project_id = $1::text::uuid AND work_kind = 'chapter_capture'
                        AND due_at > clock_timestamp())",
            &[&scope.project_id.as_ref()],
        )
        .await
        .unwrap();
    [0, 1, 2].map(|index| row.get(index))
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn one_action_replaces_in_each_chapter_and_one_undo_gives_each_text_back() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapters, session) = named_manuscript(&store, &admin, 0x2c50).await;
    let before = one_block_each(&["林舟看林舟", "林舟"]);
    let after = one_block_each(&["林舟远看林舟远", "林舟远"]);
    let [actions, commits, _] = records(&admin, &scope).await;

    let names = (OLD_NAME, NEW_NAME);
    let call = replacement(&store, &scope, &session, 0x2c59, names).await;
    let settled = replace_all_matches(&store, &call).await.unwrap();
    assert_eq!(replaced(&settled), (3, Vec::new(), chapters.to_vec()));
    assert_eq!(texts(&store, &scope, &chapters).await, after);
    assert_eq!(records(&admin, &scope).await, [actions + 1, commits + 2, 2]);
    let open = |settled: Option<&storyos_application::EditorSession>| {
        let session = settled.expect("the answer has the Editor Session");
        (
            session.base_snapshot.body.clone(),
            session
                .author_undo_frontier
                .as_ref()
                .map(|place| place.sequence),
        )
    };
    assert_eq!(
        open(settled.editor_session.as_deref()),
        (
            NEW_NAME.to_owned() + "看" + NEW_NAME,
            Some(1 + actions as u64)
        )
    );

    let call = undo_of_latest(&store, &admin, &scope, &session, 0x2c5a).await;
    let undone = undo(&store, &call).await.unwrap();
    assert_eq!(restored_chapters(&undone), 2);
    assert_eq!(texts(&store, &scope, &chapters).await, before);
    assert_eq!(open(undone.editor_session.as_deref()).0, "林舟看林舟");
    let retry = with_new_request_ids(&call);
    assert_eq!(undo(&store, &retry).await.unwrap(), stored_undo(&undone));

    // Redo in the page is the same command with a new key.
    let again = replacement(&store, &scope, &session, 0x2c5b, names).await;
    replace_all_matches(&store, &again).await.unwrap();
    assert_eq!(texts(&store, &scope, &chapters).await, after);
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_undo_goes_through_an_edit_before_and_after_a_replacement() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapters, session) = named_manuscript(&store, &admin, 0x2c80).await;
    let mut observed = vec![texts(&store, &scope, &chapters).await];
    for (suffix, intent) in [("2c85", 1), ("2c87", 2)] {
        let head = session_chapter_head(&admin, &session).await;
        let edit = NamedEdit {
            editor_session_id: &session,
            chapter_id: &chapters[0],
            expected_revision_id: &head,
            suffix,
            local_intent_sequence: intent,
            text: "雨。",
            proposal_target: None,
        };
        apply_named_edit(&store, &scope, edit).await;
        observed.push(texts(&store, &scope, &chapters).await);
        if intent == 1 {
            let call = replacement(&store, &scope, &session, 0x2c86, (OLD_NAME, "江远")).await;
            replace_all_matches(&store, &call).await.unwrap();
            observed.push(texts(&store, &scope, &chapters).await);
        }
    }
    let expected = [
        ["林舟看林舟", "林舟"],
        ["雨。林舟看林舟", "林舟"],
        ["雨。江远看江远", "江远"],
        ["雨。雨。江远看江远", "江远"],
    ]
    .map(|texts| one_block_each(&texts));
    assert_eq!(observed, expected);
    for (suffix, before) in [
        (0x2c89, &expected[2]),
        (0x2c8a, &expected[1]),
        (0x2c8b, &expected[0]),
    ] {
        let call = undo_of_latest(&store, &admin, &scope, &session, suffix).await;
        let undone = undo(&store, &call).await.unwrap();
        assert!(matches!(undone.outcome, TransitionOutcome::Applied(_)));
        assert_eq!(&texts(&store, &scope, &chapters).await, before);
    }
}

/// The Block with the open suggestion keeps its text and its suggestion. The other Block of its Chapter
/// changes, and a replacement that changes no Block has no Author Action.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_replacement_keeps_each_block_with_an_open_suggestion() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let proposal = one_operation_proposal(&store, &admin, 0x2ca0).await;
    let (scope, session) = (&proposal.scope, &proposal.editor_session_id);
    let chapter = std::slice::from_ref(&proposal.chapter_id);
    let suggested = proposal.operations[0].1.clone();
    let call = replacement(&store, scope, session, 0x2ca9, ("o", "0")).await;
    let settled = replace_all_matches(&store, &call).await.unwrap();
    assert_eq!(
        replaced(&settled),
        (1, vec![suggested.clone()], chapter.to_vec())
    );
    let expected = [vec!["Hello ".to_owned(), "W0rld".to_owned()]];
    assert_eq!(texts(&store, scope, chapter).await, expected);

    let rows = records(&admin, scope).await;
    let call = replacement(&store, scope, session, 0x2caa, ("Hello", "Hi")).await;
    let settled = replace_all_matches(&store, &call).await.unwrap();
    assert!(matches!(settled.outcome, TransitionOutcome::NoEffect(_)));
    assert_eq!(settled.zero_authority_effect, nothing(vec![suggested]));
    // The text of a suggestion is not a match.
    let call = replacement(&store, scope, session, 0x2cab, ("Primary", "First")).await;
    let settled = replace_all_matches(&store, &call).await.unwrap();
    assert!(matches!(settled.outcome, TransitionOutcome::NoEffect(_)));
    assert_eq!(settled.zero_authority_effect, nothing(Vec::new()));
    assert_eq!(records(&admin, scope).await, rows);

    let open = crate::open_candidates::suggested_blocks(&admin, scope).await;
    assert_eq!(open.unwrap().len(), 1);
}

/// The assistant opened a suggestion in the changed Block after the act. The Undo gives the text back and
/// keeps the suggestion, as the Undo of an Author Edit does.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_undo_keeps_a_suggestion_that_opened_in_a_changed_block_after_the_act() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    for (base, replaces) in [(0x30d0, true), (0x30e0, false)] {
        let proposal = one_operation_proposal(&store, &admin, base).await;
        let (scope, session) = (&proposal.scope, &proposal.editor_session_id);
        let chapter = std::slice::from_ref(&proposal.chapter_id);
        let (operation, changed) = (&proposal.operations[0].0, &proposal.operations[1].1);
        if replaces {
            let call = replacement(&store, scope, session, base + 9, ("World", "Earth")).await;
            replace_all_matches(&store, &call).await.unwrap();
        } else {
            edit_block(&store, &proposal, 1, base + 9, 2, Vec::new()).await;
        }
        let after = texts(&store, scope, chapter).await;
        admin
            .execute(
                "UPDATE storyos.proposal_operations
                    SET manuscript_block_id = $2::text::uuid
                  WHERE operation_id = $1::text::uuid",
                &[operation, changed],
            )
            .await
            .unwrap();
        let call = undo_of_latest(&store, &admin, scope, session, base + 10).await;
        let undone = undo(&store, &call).await.unwrap();
        assert!(matches!(undone.outcome, TransitionOutcome::Applied(_)));
        let open = crate::open_candidates::suggested_blocks(&admin, scope).await;
        assert_eq!(open.unwrap(), [changed.clone()].into());
        observed.push((after, texts(&store, scope, chapter).await));
    }
    let both = |second: &str| vec![vec!["Hello ".to_owned(), second.to_owned()]];
    assert_eq!(
        observed,
        [
            (both("Earth"), both("World")),
            (both("Again World"), both("World")),
        ]
    );
}

/// A deleted Chapter is not in the manuscript. An emptied Block stays with its kind.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_replacement_does_not_change_a_deleted_chapter_and_keeps_an_emptied_block() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, [open, deleted], session) = named_manuscript(&store, &admin, 0x2cf0).await;
    let find = async |chapter: &str| {
        let chapter = ChapterId::new(chapter.to_owned());
        match store.open_chapter(&scope, &chapter).await.unwrap() {
            OpenChapter::Found(opened) => opened,
            _ => panic!("the Chapter must open"),
        }
    };
    let opened = find(&open).await;
    let mut blocks = opened.blocks.clone();
    blocks[0].block_kind = ManuscriptBlockKind::Heading;
    blocks[0].text = OLD_NAME.to_owned();
    let head = advance_chapter_head_with(&admin, opened.revision_id.as_ref(), &blocks).await;
    edit_in_chapter_of(&admin, &session, &head).await;
    let deleted_head = find(&deleted).await.revision_id;
    let tree = tree(&store, &scope).await.tree_revision;
    applied(&settle_delete_chapter(&store, &scope, "2cf8", &deleted, tree).await);

    let call = replacement(&store, &scope, &session, 0x2cf9, (OLD_NAME, "")).await;
    let settled = replace_all_matches(&store, &call).await.unwrap();
    assert_eq!(replaced(&settled), (1, Vec::new(), vec![open.clone()]));
    blocks[0].text = String::new();
    assert_eq!(find(&open).await.blocks, blocks);
    let stored: String = admin
        .query_one(
            "SELECT current_revision_id::text FROM storyos.authoritative_heads
              WHERE manuscript_object_id = $1::text::uuid",
            &[&deleted],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    assert_eq!(stored, deleted_head.as_ref());
}

/// The number of waits of a replacement and of its Undo does not grow with the count of the matches or
/// of the changed Chapters.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_replacement_and_its_undo_have_a_fixed_number_of_waits() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    // The first run prepares each statement on the connection.
    for (base, matches) in [(0x2d00, 1), (0x2ec0, 1), (0x2ed0, 600)] {
        let (scope, chapters, session) = named_manuscript(&store, &admin, base).await;
        let text = OLD_NAME.repeat(matches);
        write_first_block(&store, &admin, &scope, &chapters[1], &text).await;
        let call = replacement(&store, &scope, &session, base + 9, (OLD_NAME, "江远")).await;
        let (settled, waits) = counted_groups(replace_all_matches(&store, &call)).await;
        let count = replaced(&settled.unwrap()).0;
        let call = undo_of_latest(&store, &admin, &scope, &session, base + 10).await;
        let (undone, undo_waits) = counted_groups(undo(&store, &call)).await;
        assert_eq!(restored_chapters(&undone.unwrap()), 2);
        observed.push((count, waits, undo_waits));
    }
    assert_eq!(observed[1..], [(3, 3, 4), (602, 3, 4)]);
}

/// Runs a statement in a transaction that rolls back, and gives the name of the refusal.
async fn refusal_of(admin: &Client, statement: &str) -> String {
    let changed = admin
        .batch_execute(&format!(
            "BEGIN; {statement}; SET CONSTRAINTS ALL IMMEDIATE;"
        ))
        .await;
    admin.batch_execute("ROLLBACK").await.unwrap();
    let Err(error) = changed else {
        return "ok".to_owned();
    };
    let error = error.as_db_error().unwrap();
    (error.constraint().unwrap_or_else(|| error.message())).to_owned()
}

/// Migration 0028: a Receipt has one Commit for each changed Chapter, and its Activity names them.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_store_refuses_a_replacement_whose_records_do_not_agree() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let call = replace_all_matches_call(&store, &admin, 0x2ee0).await;
    replace_all_matches(&store, &call).await.unwrap();
    let receipt = format!("receipt_id = '{}'::uuid", call.envelope.ids.receipt_id);
    let of_receipt =
        |change: &str| format!("UPDATE storyos.domain_receipts SET {change} WHERE {receipt}");
    let same = "result_payload = result_payload";
    let one_commit_less = format!(
        "DELETE FROM storyos.authoritative_commits
          WHERE {receipt} AND authoritative_commit_sequence = (
            SELECT max(authoritative_commit_sequence) FROM storyos.authoritative_commits
             WHERE {receipt}); {}",
        of_receipt(same)
    );
    let two_for_one_chapter = format!(
        "UPDATE storyos.authoritative_commits SET manuscript_object_id = (
            SELECT manuscript_object_id FROM storyos.authoritative_commits
             WHERE {receipt} LIMIT 1) WHERE {receipt}"
    );
    let mut observed = Vec::new();
    for statement in [
        of_receipt(same),
        of_receipt("result_payload = result_payload - 'kept_block_ids'"),
        of_receipt("authoritative_commit_ids = authoritative_commit_ids[1:1]"),
        format!(
            "UPDATE storyos.project_activity_event_payloads
                SET payload = payload || '{{\"chapter_ids\": []}}' WHERE {receipt}"
        ),
        one_commit_less,
        two_for_one_chapter,
    ] {
        observed.push(refusal_of(&admin, &statement).await);
    }
    assert_eq!(
        observed,
        [
            "ok",
            "domain_receipts_result_shape",
            "domain_receipts_common_shape",
            "project_activity_event_payloads_shape",
            "replaceAllMatches applied requires one replacement Activity and one Commit for each new Revision",
            "authoritative_commits_one_for_each_object_of_a_receipt",
        ],
    );
}

/// Migration 0028: only a replacement and its Undo have more than one Commit. The Receipt of an Author Edit
/// refuses a second one with it and after it.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_store_refuses_a_second_commit_of_an_author_edit() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, chapters, session) = named_manuscript(&store, &admin, 0x30f0).await;
    let call = replacement(&store, &scope, &session, 0x30f9, (OLD_NAME, NEW_NAME)).await;
    let settled = replace_all_matches(&store, &call).await.unwrap();
    let TransitionOutcome::Applied(applied) = settled.outcome else {
        panic!("the replacement did not apply");
    };
    let head = session_chapter_head(&admin, &session).await;
    let edit = NamedEdit {
        editor_session_id: &session,
        chapter_id: &chapters[0],
        expected_revision_id: &head,
        suffix: "30fa",
        local_intent_sequence: 1,
        text: "雨。",
        proposal_target: None,
    };
    let edited = apply_named_edit(&store, &scope, edit).await;
    let receipt = &edited.ids.receipt_id;
    let admission = &edited.ids.author_command_admission_id;
    let second = &applied.commits[1];
    let (commit, revision) = (&second.authoritative_commit_id, &second.revision_id);
    // The Commit of the other Chapter goes to the Receipt of the Author Edit.
    let moved = format!(
        "UPDATE storyos.authoritative_revision_envelopes
            SET receipt_id = '{receipt}', creator_ref = '{admission}'
          WHERE revision_id = '{revision}';
         UPDATE storyos.authoritative_commits
            SET receipt_id = '{receipt}', author_command_admission_id = '{admission}'
          WHERE authoritative_commit_id = '{commit}'"
    );
    let named = format!(
        "{moved};
         UPDATE storyos.domain_receipts
            SET authoritative_commit_ids = authoritative_commit_ids || '{commit}'::uuid,
                authoritative_revision_ids = authoritative_revision_ids || '{revision}'::uuid
          WHERE receipt_id = '{receipt}'"
    );
    let observed = [
        refusal_of(&admin, &moved).await,
        refusal_of(&admin, &named).await,
    ];
    assert_eq!(
        observed,
        [
            "The Receipt of an Authoritative Commit must name it",
            "domain_receipts_result_shape",
        ]
    );
}
