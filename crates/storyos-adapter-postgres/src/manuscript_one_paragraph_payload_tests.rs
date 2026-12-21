//! A Chapter with one paragraph whose text is a versioned manuscript payload reads back as that
//! text with its Block ID, after each command that writes the stored text of the Chapter.

use storyos_application::ApplyAuthorEditCommand;
use storyos_core::{AuthorEditPrimitive, AuthorEditUnit, SelectionSnapshot};

use super::removal_tests::{REMOVE_LAST, Selection, accept, chapter_head, proposal_of};
use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_propose_edit::REVISE;
use crate::shared_tests::agent_run_propose_edit_revise::{CandidateChange, Fixture, SENTENCES};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_secondary_operation::chapter_blocks;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::create_volume_authority::{NamedEdit, adjusted_edit_command};
use crate::shared_tests::test_leads::lead_prefix;
use crate::statement_cache::Client;

/// A Block ID that is not in the Chapter.
const OTHER_BLOCK: &str = "018f0000-0000-7001-8000-0000000000aa";

/// The text of a valid versioned manuscript payload with one paragraph of `block_id`.
fn payload_text(block_id: &str) -> String {
    serde_json::json!({
        "format": "storyos.manuscript-payload.v1",
        "schema_version": 1,
        "coordinate_version": 1,
        "blocks": [{
            "manuscript_block_id": block_id,
            "block_kind": "paragraph",
            "text": "Inner text.",
        }],
    })
    .to_string()
}

fn utf16_len(text: &str) -> u32 {
    text.encode_utf16().count() as u32
}

/// The joins that make the four Blocks of the fixture into the first Block.
fn join_all(fixture: &Fixture) -> Vec<AuthorEditPrimitive> {
    (1..SENTENCES.len())
        .rev()
        .map(|right| AuthorEditPrimitive::JoinBlocks {
            left_manuscript_block_id: fixture.block(right - 1).to_owned(),
            right_manuscript_block_id: fixture.block(right).to_owned(),
        })
        .collect()
}

fn replace(fixture: &Fixture, block: usize, to: u32, text: &str) -> AuthorEditPrimitive {
    AuthorEditPrimitive::ReplaceBlockSelection {
        manuscript_block_id: fixture.block(block).to_owned(),
        from: 0,
        to,
        text: text.to_owned(),
    }
}

/// The Author Edit with one unit of `primitives` and the selection `from..to` on the Chapter head
/// of `fixture`. The Editor Session of `lead + 7` sends it with the local intent sequence
/// `sequence`.
async fn edit_command(
    store: &PostgresProjectReader,
    (fixture, lead): (&Fixture, u16),
    sequence: u64,
    primitives: Vec<AuthorEditPrimitive>,
    (from, to): (u32, u32),
) -> ApplyAuthorEditCommand {
    let (editor_session_id, head) = fixture.writer();
    let edit = NamedEdit {
        editor_session_id: editor_session_id.as_ref(),
        chapter_id: &fixture.chapter_id,
        expected_revision_id: head,
        suffix: &format!("{}{sequence}", lead_prefix(lead, 7)),
        local_intent_sequence: sequence,
        text: "",
        proposal_target: None,
    };
    adjusted_edit_command(store, &fixture.scope, edit, |command| {
        command.challenge_binding.challenge_rate_policy_revision =
            storyos_application::ChallengeRateClass::AuthorEdit
                .policy_revision()
                .to_owned();
        command.author_edit_units = vec![AuthorEditUnit {
            normalized_primitives: primitives,
            selection_snapshot: SelectionSnapshot {
                coordinate_profile: storyos_core::UTF16_COORDINATE_PROFILE.to_owned(),
                from,
                to,
            },
        }];
    })
    .await
}

/// Applies the Author Edit of `edit_command`, and makes the new head the head that the fixture
/// expects.
async fn edit(
    store: &PostgresProjectReader,
    admin: &Client,
    (fixture, lead): (&mut Fixture, u16),
    sequence: u64,
    primitives: Vec<AuthorEditPrimitive>,
    selection: (u32, u32),
) {
    let command = edit_command(store, (fixture, lead), sequence, primitives, selection).await;
    let before = chapter_head(admin, &fixture.chapter_id).await;
    store.apply_author_edit(&command).await.unwrap();
    let after = chapter_head(admin, &fixture.chapter_id).await;
    assert_ne!(after, before, "the Author Edit {sequence} applies");
    fixture.expect_head(after);
}

/// The first Block of a new fixture Chapter with the text `x`, and no other Block.
async fn one_paragraph(store: &PostgresProjectReader, admin: &Client, lead: u16) -> Fixture {
    let mut fixture = Fixture::chapter(store, admin, lead, TOOL_LOOP).await;
    let mut primitives = join_all(&fixture);
    primitives.push(replace(&fixture, 0, utf16_len(&SENTENCES.concat()), "x"));
    edit(store, admin, (&mut fixture, lead), 2, primitives, (0, 0)).await;
    fixture
}

const TOOL_LOOP: storyos_core::DeploymentDestination =
    storyos_core::DeploymentDestination::HostFakeToolLoop;

#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn one_paragraph_whose_text_is_a_manuscript_payload_reads_back_as_that_text() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    let mut wanted = Vec::new();

    // The author writes the text into the one paragraph, with another Block ID and with the
    // Block ID of that paragraph.
    for (case, lead) in [("edit, other ID", 0x828), ("edit, same ID", 0x888)] {
        let mut fixture = one_paragraph(&store, &admin, lead).await;
        let block = fixture.block(0).to_owned();
        let text = payload_text(if case == "edit, other ID" {
            OTHER_BLOCK
        } else {
            &block
        });
        let primitives = vec![replace(&fixture, 0, 1, &text)];
        edit(&store, &admin, (&mut fixture, lead), 3, primitives, (0, 1)).await;
        observed.push((
            case,
            chapter_blocks(&store, &fixture.scope, &fixture.chapter_id).await,
        ));
        wanted.push((case, vec![(block, text)]));
    }

    // A Block Join leaves one paragraph whose text is the text.
    let lead = 0x988;
    let mut fixture = Fixture::chapter(&store, &admin, lead, TOOL_LOOP).await;
    let text = payload_text(OTHER_BLOCK);
    let (left, right) = text.split_at(text.len() / 2);
    let mut primitives = join_all(&fixture);
    primitives.truncate(2);
    primitives.push(replace(&fixture, 0, utf16_len(SENTENCES[0]), left));
    let rest = utf16_len(&SENTENCES[1..].concat());
    primitives.push(replace(&fixture, 1, rest, right));
    edit(&store, &admin, (&mut fixture, lead), 2, primitives, (0, 0)).await;
    let join = vec![AuthorEditPrimitive::JoinBlocks {
        left_manuscript_block_id: fixture.block(0).to_owned(),
        right_manuscript_block_id: fixture.block(1).to_owned(),
    }];
    let end = utf16_len(left);
    edit(&store, &admin, (&mut fixture, lead), 3, join, (end, end)).await;
    observed.push((
        "join",
        chapter_blocks(&store, &fixture.scope, &fixture.chapter_id).await,
    ));
    wanted.push(("join", vec![(fixture.block(0).to_owned(), text)]));

    // The Acceptance of a replacement of the one paragraph whose candidate is the text.
    let lead = 0x8b8;
    let mut fixture = one_paragraph(&store, &admin, lead).await;
    let block = fixture.block(0).to_owned();
    let run_id = fixture.run(&store, &admin, 1, REVISE, Vec::new()).await;
    let proposal_id = proposal_of(&admin, &run_id).await;
    fixture.source_run = run_id;
    let reference = fixture.candidates(&admin).await.remove(0);
    let text = payload_text(&block);
    let change = CandidateChange::ReplaceAll(&text);
    let candidate = (fixture.candidate_edit(&store, &admin, &reference, 3, change)).await;
    store.apply_author_edit(&candidate).await.unwrap();
    let each = Selection::Each;
    assert!(accept(&store, &admin, &fixture, &proposal_id, each, 0x3124).await);
    observed.push((
        "replacement",
        chapter_blocks(&store, &fixture.scope, &fixture.chapter_id).await,
    ));
    wanted.push(("replacement", vec![(block, text)]));

    // The Acceptance of the removal of the last Block leaves one paragraph whose text is the
    // text.
    let lead = 0x9c8;
    let mut fixture = Fixture::chapter(&store, &admin, lead, TOOL_LOOP).await;
    let text = payload_text(OTHER_BLOCK);
    let mut primitives = join_all(&fixture);
    primitives.remove(0);
    let joined = utf16_len(&SENTENCES[..3].concat());
    primitives.push(replace(&fixture, 0, joined, &text));
    edit(&store, &admin, (&mut fixture, lead), 2, primitives, (0, 0)).await;
    let message = format!("{REVISE}{REMOVE_LAST}");
    let run_id = fixture.run(&store, &admin, 1, &message, Vec::new()).await;
    let proposal_id = proposal_of(&admin, &run_id).await;
    let removals = Selection::Removals;
    assert!(accept(&store, &admin, &fixture, &proposal_id, removals, 0x3126).await);
    observed.push((
        "removal",
        chapter_blocks(&store, &fixture.scope, &fixture.chapter_id).await,
    ));
    wanted.push(("removal", vec![(fixture.block(0).to_owned(), text)]));

    assert_eq!(observed, wanted);
}

/// An authoritative `replace_selection` has no Block identity. The Author Edit is refused, and the
/// Chapter keeps its text: with four Blocks and with one paragraph.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_authoritative_replace_selection_is_refused_and_keeps_the_chapter() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    let mut wanted = Vec::new();
    for (case, lead) in [("four Blocks", 0x8c8), ("one paragraph", 0x8d8)] {
        let fixture = if case == "four Blocks" {
            Fixture::chapter(&store, &admin, lead, TOOL_LOOP).await
        } else {
            one_paragraph(&store, &admin, lead).await
        };
        let sequence = if case == "four Blocks" { 2 } else { 3 };
        let before = chapter_blocks(&store, &fixture.scope, &fixture.chapter_id).await;
        let primitives = vec![AuthorEditPrimitive::ReplaceSelection {
            from: 0,
            to: 0,
            text: "X".to_owned(),
        }];
        let command = edit_command(&store, (&fixture, lead), sequence, primitives, (0, 0)).await;
        let effect = match store.apply_author_edit(&command).await {
            Ok(settled) => format!("{:?}", settled.effect),
            Err(error) => format!("error: {error:?}"),
        };
        let after = chapter_blocks(&store, &fixture.scope, &fixture.chapter_id).await;
        observed.push((case, effect, after));
        let refused = "Refused { reason: UnsupportedIntentShape }".to_owned();
        wanted.push((case, refused, before));
    }

    assert_eq!(observed, wanted);
}
