//! A `propose_edit` call that the author edits a Chapter under (ADR 0173): a change opens when its
//! Block has the text that the model read. Real PostgreSQL, and the fake model of the tool loop profile.

use serde_json::{Value, json};
use storyos_application::{AcceptProposalInput, ChapterId, DeleteChapterInput, EditorSessionId};
use storyos_core::{AuthorEditPrimitive, FirstLine, ManuscriptBlockKind};

use crate::shared_tests::agent_run_propose_edit::{opened, propose_edit_calls};
use crate::shared_tests::agent_run_read_chapter::read_head;
use crate::shared_tests::agent_run_steering::AuthorAction;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_acceptance::ACCEPT_PROPOSAL;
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

/// The Acceptance of the one suggestion of the Run `run_id` at the head of Chapter A.
async fn acceptance(
    store: &crate::PostgresProjectReader,
    admin: &crate::statement_cache::Client,
    fixture: &Fixture,
    run_id: &str,
    suffix: u16,
) -> AuthorAction {
    let row = admin
        .query_one(
            "SELECT proposal.proposal_id::text, head.current_revision_id::text,
                    receipt.validation_receipt_id::text, operation.operation_id::text
               FROM storyos.proposals AS proposal
               JOIN storyos.proposal_heads AS head USING (owner_user_id, project_id, proposal_id)
               JOIN storyos.validation_receipts AS receipt
                 ON receipt.proposal_revision_id = head.current_revision_id
               JOIN storyos.proposal_operations AS operation
                 ON operation.proposal_id = proposal.proposal_id
              WHERE proposal.source_run_id = $1::text::uuid",
            &[&run_id],
        )
        .await
        .unwrap();
    let input = AcceptProposalInput {
        editor_session_id: EditorSessionId::new(fixture.session.as_str()),
        proposal_id: row.get(/*idx*/ 0),
        proposal_revision_id: row.get(/*idx*/ 1),
        validation_receipt_id: row.get(/*idx*/ 2),
        selected_operation_ids: vec![row.get(/*idx*/ 3)],
        expected_authoritative_revision_id: read_head(admin, &fixture.chapter_a).await.revision_id,
    };
    AuthorAction::Accept(Box::new(
        issued(store, &fixture.scope, suffix, &ACCEPT_PROPOSAL, input).await,
    ))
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
                acceptance(&store, &admin, &fixture, &first_run, suffix + 7).await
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
    let fixture = Fixture::with(&store, &admin, "74a", 0x74b0, &sentences).await;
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
    let message = format!("SCRIPT:read_chapter 2\nSCRIPT:propose_block {}", fog[0]);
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
