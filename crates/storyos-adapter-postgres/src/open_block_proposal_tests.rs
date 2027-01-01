//! A `propose_edit` call that the author edits a Chapter under (ADR 0173): a change opens when its
//! Block has the text that the model read. Real PostgreSQL, and the fake model of the tool loop profile.

use serde_json::{Value, json};
use storyos_application::{ChapterId, DeleteChapterInput, PauseAgentRunInput};
use storyos_core::{AuthorEditPrimitive, FirstLine, ManuscriptBlockKind, ProposalSelectionIntent};

use crate::shared_tests::agent_run_finish_rule::complete;
use crate::shared_tests::agent_run_propose_edit::{REVISE, opened, propose_edit_calls};
use crate::shared_tests::agent_run_read_chapter::read_head;
use crate::shared_tests::agent_run_steering::{AuthorAction, AuthorAt, Moment, settle, steering};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_agent_run::PAUSE_AGENT_RUN;
use crate::shared_tests::command_sequence_structure::{DELETE_CHAPTER, named_call};
use crate::shared_tests::command_sequence_support::{issued, stores};
use crate::shared_tests::open_blocks::{Fixture, opened_operations, refused};
use crate::shared_tests::update_structure::tree;

/// `text` before the text of the Block `block`.
fn before(block: &str, text: &str) -> AuthorEditPrimitive {
    AuthorEditPrimitive::ReplaceBlockSelection {
        manuscript_block_id: block.to_owned(),
        from: 0,
        to: 0,
        text: text.to_owned(),
    }
}

fn split(block: &str, offset: u32) -> AuthorEditPrimitive {
    AuthorEditPrimitive::SplitBlock {
        manuscript_block_id: block.to_owned(),
        offset,
        new_manuscript_block_id: uuid::Uuid::now_v7().to_string(),
    }
}

fn join(left: &str, right: &str) -> AuthorEditPrimitive {
    AuthorEditPrimitive::JoinBlocks {
        left_manuscript_block_id: left.to_owned(),
        right_manuscript_block_id: right.to_owned(),
    }
}

/// The author changes the Chapter during the request, and each named Block has the text that the
/// model read. Each change opens on the Chapter Head: a replacement and a removal alike.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_change_opens_on_the_chapter_head_when_its_block_has_the_text_that_the_model_read() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let sentences = ["One.", "Two.", "Three.", "Four.", "Five.", "Six.", "Seven."];
    let fixture = Fixture::with(&store, &admin, "6d8", 0x6d90, &sentences).await;
    let a = fixture.blocks(&admin, &fixture.chapter_a).await;
    let suffix = 0x6d90;
    let mut observed = Vec::new();
    let mut expected = Vec::new();
    let mut first_run = String::new();
    for (row, prefix, script, blocks) in [
        ("another paragraph", "6da", "propose_block", &a[..1]),
        ("another suggestion", "6db", "remove_block", &a[3..4]),
        ("the place and the form", "6dc", "propose_block", &a[4..6]),
        ("an edit that goes back", "6dd", "propose_block", &a[6..]),
    ] {
        let message = format!("SCRIPT:{script} {}", blocks.join(" "));
        let run_id = fixture.run(&store, prefix, &message).await;
        let edit = async |sequence, suffix, primitives| {
            (fixture.edit(
                &store,
                &admin,
                (sequence, suffix),
                &fixture.chapter_a,
                primitives,
            ))
            .await
        };
        let action = match row {
            // The author edits a paragraph, adds one, and removes one.
            "another paragraph" => {
                let primitives = vec![before(&a[1], "Then "), split(&a[2], 2), join(&a[1], &a[2])];
                edit(3, suffix + 6, primitives).await
            }
            "another suggestion" => {
                (fixture.decision(
                    &store,
                    &admin,
                    &first_run,
                    ProposalSelectionIntent::Accept,
                    suffix + 7,
                ))
                .await
            }
            "the place and the form" => {
                let primitives = vec![
                    AuthorEditPrimitive::MoveBlock {
                        manuscript_block_id: a[4].clone(),
                        to_index: 0,
                    },
                    AuthorEditPrimitive::SetFirstLine {
                        manuscript_block_id: a[4].clone(),
                        first_line: Some(FirstLine::Flush),
                    },
                    AuthorEditPrimitive::RetypeBlock {
                        manuscript_block_id: a[5].clone(),
                        block_kind: ManuscriptBlockKind::Heading,
                    },
                ];
                edit(4, suffix + 8, primitives).await
            }
            _ => AuthorAction::Sequence(vec![
                edit(5, suffix + 9, vec![before(&a[6], "Then ")]).await,
                AuthorAction::Undo {
                    scope: fixture.scope.clone(),
                    editor_session_id: fixture.session.clone(),
                    suffix: suffix + 10,
                },
            ]),
        };
        let read = read_head(&admin, &fixture.chapter_a).await.revision_id;
        (fixture.complete_during(&store, &admin, &run_id, 1, action)).await;
        let head = read_head(&admin, &fixture.chapter_a).await.revision_id;
        assert_ne!(read, head, "{row}");
        observed.push((
            row,
            propose_edit_calls(&admin, &run_id).await,
            opened_operations(&admin, &run_id).await,
        ));
        let operations: Vec<Value> = (blocks.iter())
            .map(|block| json!([fixture.chapter_a, head, block]))
            .collect();
        expected.push((row, vec![opened(0)], operations));
        if row == "another paragraph" {
            first_run = run_id;
        }
    }

    assert_eq!(observed, expected);
}

/// The author replaces a word of a paragraph, splits one, and joins two during the request. The
/// changes of these paragraphs do not open, and the result says why. The other change opens.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_change_of_a_changed_or_removed_block_does_not_open() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let sentences = ["One fell.", "Two.", "Three.", "Four.", "Five."];
    let fixture = Fixture::with(&store, &admin, "74a", 0x74b0, &sentences)
        .await
        .fog_first(&store, 0x74bf)
        .await;
    let a = fixture.blocks(&admin, &fixture.chapter_a).await;
    let message = format!("SCRIPT:propose_block {}", a.join(" "));
    let run_id = fixture.run(&store, "74c", &message).await;
    let word = AuthorEditPrimitive::ReplaceBlockSelection {
        manuscript_block_id: a[0].clone(),
        from: 4,
        to: 8,
        text: "rose".to_owned(),
    };
    let primitives = vec![word, split(&a[1], 2), join(&a[2], &a[3])];
    let edit = (fixture.edit(&store, &admin, (3, 0x74b6), &fixture.chapter_a, primitives)).await;
    (fixture.complete_during(&store, &admin, &run_id, 1, edit)).await;
    let head = read_head(&admin, &fixture.chapter_a).await.revision_id;

    // The author deletes the Chapter that the Run read.
    let fog = fixture.blocks(&admin, &fixture.fog).await;
    let message = format!("SCRIPT:read_chapter 1\nSCRIPT:propose_block {}", fog[0]);
    let deleted = fixture.run(&store, "74d", &message).await;
    let input = DeleteChapterInput {
        chapter_id: ChapterId::new(fixture.fog.as_str()),
        expected_tree_revision: tree(&store, &fixture.scope).await.tree_revision,
    };
    let deletion = named_call(&store, &fixture.scope, "74b7", &DELETE_CHAPTER, input).await;
    let deletion = AuthorAction::DeleteChapter(Box::new(deletion));
    (fixture.complete_during(&store, &admin, &deleted, 2, deletion)).await;

    let not_opened = "a block changed or another Proposal holds it";
    assert_eq!(
        (
            propose_edit_calls(&admin, &run_id).await,
            opened_operations(&admin, &run_id).await,
            propose_edit_calls(&admin, &deleted).await,
            opened_operations(&admin, &deleted).await,
        ),
        (
            vec![json!([
                0,
                "settled",
                null,
                "StoryOS opened the Proposal of change 5 of this call, and it waits for the decision of the author. \
                 StoryOS did not open the other changes, and the author has no suggestion for them: changes 1, 2, and \
                 3 because the paragraph changed; change 4 because the paragraph is not in its Chapter."
            ])],
            vec![json!([fixture.chapter_a, head, a[4]])],
            vec![refused(1, "not_opened", not_opened)],
            vec![],
        )
    );
}

/// The author pauses a Run while its request is out, changes a paragraph, and starts the Run again with
/// a message. The late response of that request opens only the paragraph that did not change. The next
/// request reads the new text, and its change opens on the Chapter Head.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_run_checks_a_paragraph_that_the_author_changed_during_its_pause() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let suffix = 0xa160;
    let fixture = Fixture::with(&store, &admin, "a15", suffix, &["One.", "Two."]).await;
    let a = fixture.blocks(&admin, &fixture.chapter_a).await;
    let run_id = fixture.run(&store, "a17", REVISE).await;
    let input = PauseAgentRunInput {
        run_id: run_id.clone(),
    };
    let pause = issued(&store, &fixture.scope, suffix + 6, &PAUSE_AGENT_RUN, input).await;
    let pause = AuthorAction::Pause(Box::new(pause));
    let author = AuthorAt::new(&store, Moment::DuringRequest(1), pause);
    let fenced = settle(&store, &admin, &fixture.scope, &run_id, &author).await;
    let paused = (fenced.is_err(), propose_edit_calls(&admin, &run_id).await);

    let edit = vec![before(&a[0], "Then ")];
    let edit = (fixture.edit(&store, &admin, (3, suffix + 7), &fixture.chapter_a, edit)).await;
    fixture.act(&store, edit).await;
    let again = "Revise it again. SCRIPT:propose_again";
    let input = steering(&store, &fixture.scope, suffix + 8, &run_id, again, None).await;
    fixture.act(&store, AuthorAction::Steer(vec![input])).await;
    complete(&store, &admin, &fixture.scope, &run_id).await;

    let head = read_head(&admin, &fixture.chapter_a).await.revision_id;
    let late = json!([
        0,
        "settled",
        null,
        "StoryOS opened the Proposal of change 2 of this call, and it waits for the decision of the author. \
         StoryOS did not open the other changes, and the author has no suggestion for them: change 1 because \
         the paragraph changed."
    ]);
    assert_eq!(
        (
            paused,
            propose_edit_calls(&admin, &run_id).await,
            opened_operations(&admin, &run_id).await,
        ),
        (
            (true, vec![]),
            vec![late, opened(1)],
            vec![
                json!([fixture.chapter_a, head, a[1]]),
                json!([fixture.chapter_a, head, a[0]]),
            ],
        )
    );
}
