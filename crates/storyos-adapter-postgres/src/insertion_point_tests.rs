use serde_json::{Value, json};
use storyos_application::{
    ChapterId, EditorSessionId, ProjectScope, RefusableCommandError, UpdateChapterInput,
};
use storyos_core::{
    ChapterListEntry, CreateAgentRunRefusal, InsertionPlace, InsertionPoint, SelectionReference,
    TextPoint, WritingScope, permitted_text,
};

use crate::listed_chapters::read_listed_chapters;
use crate::shared_tests::agent_run_steering::{
    AuthorAction, AuthorAt, Moment, SteeringAnswer, settle, steering, step_references,
};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::chapter_list_context::{replace_text, select};
use crate::shared_tests::command_sequence_structure::{UPDATE_CHAPTER, named_call, titled_chapter};
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::model_gateway::Admission;
use crate::shared_tests::passage_vectors::{Chapter, chapter, head, prepend};
use crate::shared_tests::update_structure::tree;
use crate::statement_cache::Client;

/// The Host refuses the first call of RunStep 0, so its `finish` call does not count, and the Run
/// has a next RunStep (ADR 0111).
const TWO_STEPS: &str = "SCRIPT:refuse look_up_notes {}";
const TEXTS: [&str; 3] = ["雨停了。", "他把钥匙放进内袋。", "门开了。"];

fn texts() -> Vec<String> {
    TEXTS.map(str::to_owned).to_vec()
}

fn text_point(chapter: &Chapter, block: usize, offset: u32) -> TextPoint {
    TextPoint {
        manuscript_block_id: chapter.blocks[block].clone(),
        offset,
    }
}

fn point_at(chapter: &Chapter, revision: &str, place: InsertionPlace) -> InsertionPoint {
    InsertionPoint {
        chapter_id: chapter.chapter_id.clone(),
        base_authoritative_revision_id: revision.to_owned(),
        place,
    }
}

fn caret(chapter: &Chapter, block: usize, offset: u32) -> InsertionPoint {
    let point = text_point(chapter, block, offset);
    point_at(chapter, &chapter.head, InsertionPlace::Caret { point })
}

fn selection(
    chapter: &Chapter,
    (start_block, start): (usize, u32),
    (end_block, end): (usize, u32),
) -> SelectionReference {
    SelectionReference::ChapterText {
        chapter_id: chapter.chapter_id.clone(),
        base_authoritative_revision_id: chapter.head.clone(),
        start: text_point(chapter, start_block, start),
        end: text_point(chapter, end_block, end),
    }
}

/// The Writing Scope of the Operation Requirement of each RunStep of the Run.
async fn scopes(admin: &Client, run_id: &str) -> Vec<WritingScope> {
    let rows = admin
        .query(
            "SELECT (payload #> '{operation_requirement,writing_scope}')::text
               FROM storyos.operation_requirements
              WHERE run_id = $1::text::uuid AND requirement_role = 'primary'
              ORDER BY decision_position",
            &[&run_id],
        )
        .await
        .unwrap();
    rows.iter()
        .map(|row| serde_json::from_str(row.get(/*idx*/ 0)).unwrap())
        .collect()
}

/// The selected text of each Selection Reference of the first RunStep of the Run.
async fn selected(admin: &Client, run_id: &str) -> Value {
    let row = admin
        .query_one(
            "SELECT jsonb_path_query_array(payload,
                      '$.operation_requirement.selection_references[*].selected_text')::text
               FROM storyos.operation_requirements
              WHERE run_id = $1::text::uuid AND requirement_role = 'primary'
                AND decision_position = 0",
            &[&run_id],
        )
        .await
        .unwrap();
    serde_json::from_str(row.get(/*idx*/ 0)).unwrap()
}

/// The text of the Chapter `chapter_id` that `writing_scope` permits, with one item for each Block.
async fn permitted(
    admin: &Client,
    project: &ProjectScope,
    writing_scope: &WritingScope,
    chapter_id: &str,
) -> Vec<String> {
    let chapters = (read_listed_chapters(admin, project, Some(&[chapter_id])).await).unwrap();
    let (order, texts): (Vec<ChapterListEntry>, Vec<_>) = (chapters.into_iter())
        .map(|chapter| (chapter.entry, chapter.blocks))
        .unzip();
    let blocks = texts.concat();
    permitted_text(writing_scope.chapter_prefix(&order, chapter_id), &blocks)
        .into_iter()
        .map(|(_, text)| text)
        .collect()
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_request_keeps_its_edit_target_and_its_boundary_apart() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let chapter = chapter(&store, &admin, ["be9", "bea"], "beb", &texts()).await;
    let scope = &chapter.scope;
    // A selection of two Blocks, and one after the caret.
    let references = vec![
        selection(&chapter, (0, 2), (1, 4)),
        selection(&chapter, (2, 0), (2, 1)),
    ];
    let halfway = caret(&chapter, 1, 4);
    let bounded = |insertion_point| WritingScope::PermittedPrefix { insertion_point };
    let end = WritingScope::NoLaterText {
        insertion_point: point_at(&chapter, &chapter.head, InsertionPlace::ChapterEnd),
    };
    let draft = "把后面的内容续写下去。";
    let cases = [
        // (prefix, message, references, caret, scope, permitted text)
        (
            "bec",
            draft,
            Some(references.clone()),
            Some(halfway.clone()),
            bounded(halfway.clone()),
            vec!["雨停了。", "他把钥匙"],
        ),
        (
            "bed",
            draft,
            Some(references.clone()),
            Some(caret(&chapter, 0, 0)),
            bounded(caret(&chapter, 0, 0)),
            vec![""],
        ),
        (
            "bee",
            "他为什么把钥匙放进内袋?",
            None,
            Some(halfway.clone()),
            bounded(halfway),
            vec!["雨停了。", "他把钥匙"],
        ),
        ("bef", draft, None, None, end, TEXTS.to_vec()),
    ];
    for (prefix, message, request_references, insertion_point, expected, text) in cases {
        let target = match &request_references {
            Some(_) => json!(["了。\n他把钥匙", "门"]),
            None => json!([]),
        };
        let run_id = Admission {
            message,
            references: request_references,
            insertion_point,
            ..Default::default()
        }
        .admit(&store, scope, &chapter.chapter_id, prefix)
        .await;
        let [stored] = &scopes(&admin, &run_id).await[..] else {
            panic!("{prefix}: the Run has one RunStep");
        };
        assert_eq!(*stored, expected, "{prefix}");
        assert_eq!(
            permitted(&admin, scope, stored, &chapter.chapter_id).await,
            text,
            "{prefix}"
        );
        assert_eq!(selected(&admin, &run_id).await, target, "{prefix}");
    }
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_point_that_the_current_chapter_does_not_have_is_refused() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let other = chapter(&store, &admin, ["cea", "ceb"], "cec", &texts()).await;
    let chapter = chapter(&store, &admin, ["ced", "cee"], "cef", &texts()).await;
    let revision_of_the_other = InsertionPoint {
        base_authoritative_revision_id: other.head.clone(),
        ..caret(&chapter, 0, 1)
    };
    let of_the_other = InsertionPoint {
        chapter_id: chapter.chapter_id.clone(),
        ..caret(&other, 0, 1)
    };
    let block_of_the_other = InsertionPoint {
        base_authoritative_revision_id: chapter.head.clone(),
        ..of_the_other.clone()
    };
    for point in [
        revision_of_the_other,
        of_the_other,
        block_of_the_other,
        caret(&chapter, 2, 5),
    ] {
        let admission = Admission {
            insertion_point: Some(point.clone()),
            ..Default::default()
        };
        let call = (admission.issued(&store, &chapter.scope, &chapter.chapter_id, "cef")).await;
        let refusal = store.create_agent_run(&call.envelope, &call.input).await;
        assert!(
            matches!(
                refusal,
                Err(RefusableCommandError::RefusedBeforeAdmission(
                    CreateAgentRunRefusal::InvalidChapterJoin
                ))
            ),
            "{point:?}: {refusal:?}"
        );
    }
}

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_run_step_resolves_the_point_of_the_run_again() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let chapter = chapter(&store, &admin, ["e19", "e1a"], "e1b", &texts()).await;
    let (scope, chapter_id) = (&chapter.scope, &chapter.chapter_id);
    let manuscript = tree(&store, scope).await;
    let (volume, revision) = (
        manuscript.volumes[0].volume_id.as_ref(),
        manuscript.tree_revision,
    );
    let next = titled_chapter(&store, scope, "e1c0", volume, "第二章", revision).await;
    let session = EditorSessionId::new(chapter.editor_session_id.clone());
    for (suffix, to, from) in [
        (0xe1c1, next.as_str(), chapter_id.as_str()),
        (0xe1c3, chapter_id.as_str(), next.as_str()),
    ] {
        let call = select(&store, &admin, scope, (&session, suffix), to, from).await;
        (store.set_current_chapter(&call.envelope, &call.input).await).unwrap();
        if to == next {
            let named = (session.as_ref(), 2, "e1c2");
            let edit = replace_text(&store, &admin, scope, named, &next, (0, "天亮了。")).await;
            store.apply_author_edit(&edit).await.unwrap();
        }
    }
    let admitted = async |prefix: &str, insertion_point| {
        Admission {
            message: TWO_STEPS,
            insertion_point: Some(insertion_point),
            ..Default::default()
        }
        .admit(&store, scope, chapter_id, prefix)
        .await
    };

    // The author adds an edit target to the Run, and types before the point. The Run keeps its point.
    let run_id = admitted("e1d", caret(&chapter, 1, 4)).await;
    let target = selection(&chapter, (2, 0), (2, 4));
    let references = Some(vec![target]);
    let input = steering(&store, scope, 0xe1d0, &run_id, "也改这里。", references).await;
    let edit = prepend(&store, &chapter, ("e1d1", 3), 1, "这时").await;
    let actions = vec![
        AuthorAction::Steer(vec![input]),
        AuthorAction::Edit(Box::new(edit)),
    ];
    let author = AuthorAt::new(
        &store,
        Moment::DuringRequest(1),
        AuthorAction::Sequence(actions),
    );
    (settle(&store, &admin, scope, &run_id, &author).await).unwrap();
    assert_eq!(
        author.answers.into_inner().unwrap(),
        [SteeringAnswer::Retained]
    );
    let edited = head(&admin, chapter_id).await;
    let moved = InsertionPoint {
        base_authoritative_revision_id: edited.clone(),
        ..caret(&chapter, 1, 6)
    };
    let bounded = |insertion_point| WritingScope::PermittedPrefix { insertion_point };
    assert_eq!(
        scopes(&admin, &run_id).await,
        [bounded(caret(&chapter, 1, 4)), bounded(moved)]
    );
    let steps = step_references(&admin, &run_id).await;
    let counts: Vec<usize> = (steps.as_array().unwrap().iter())
        .map(|step| step[1].as_array().unwrap().len())
        .collect();
    assert_eq!(counts, [0, 1]);

    // The next Chapter moves before the Chapter of the point, so no text follows the point.
    let chapter_order = async || {
        let chapters = tree(&store, scope).await.volumes.remove(0).chapters;
        let ids = chapters.into_iter().map(|chapter| chapter.chapter_id);
        ids.collect::<Vec<_>>()
    };
    let order = chapter_order().await;
    let last = InsertionPoint {
        base_authoritative_revision_id: chapter.head.clone(),
        ..caret(&chapter, 2, 4)
    };
    let run_id = admitted("e1e", last).await;
    let input = UpdateChapterInput {
        volume_id: None,
        chapter_id: ChapterId::new(&next),
        title: "第二章".to_owned(),
        order: 1,
        expected_tree_revision: revision + 1,
    };
    let reorder = named_call(&store, scope, "e1e1", &UPDATE_CHAPTER, input).await;
    let author = AuthorAt::new(
        &store,
        Moment::DuringRequest(1),
        AuthorAction::UpdateChapter(Box::new(reorder)),
    );
    (settle(&store, &admin, scope, &run_id, &author).await).unwrap();
    let insertion_point = InsertionPoint {
        base_authoritative_revision_id: edited,
        ..caret(&chapter, 2, 4)
    };
    assert_ne!(chapter_order().await, order);
    assert_eq!(
        scopes(&admin, &run_id).await,
        [
            bounded(insertion_point.clone()),
            WritingScope::NoLaterText { insertion_point }
        ]
    );
}
