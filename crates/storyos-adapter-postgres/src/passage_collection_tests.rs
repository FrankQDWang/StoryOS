//! A Run whose message names paragraphs by number, while the author changes the named Chapters.
//! Real PostgreSQL, and the fake model of the tool loop profile.

use serde_json::{Value, json};
use storyos_application::ConversationSelection;
use storyos_core::AuthorEditPrimitive;

use crate::shared_tests::agent_run_finish_rule::complete;
use crate::shared_tests::agent_run_read_chapter::read_head;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::chapter_list_context::admitted;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::open_blocks::Fixture;

/// The status of the Run, and the passage targets and the working texts of its second RunStep.
async fn second_step(admin: &crate::statement_cache::Client, run_id: &str) -> Value {
    json_of(
        admin,
        "SELECT jsonb_build_array(run.status,
                  (SELECT manifest.payload #> '{operation_requirement,passage_targets}'
                     FROM storyos.context_assembly_manifests AS manifest
                    WHERE manifest.run_id = run.run_id AND manifest.decision_position = 1),
                  (SELECT jsonb_agg(item -> 'content')
                     FROM storyos.context_assembly_manifests AS manifest,
                          jsonb_array_elements(manifest.payload -> 'selected') AS item
                    WHERE manifest.run_id = run.run_id AND manifest.decision_position = 1
                      AND item ->> 'source_class' = 'working_target'))::text
           FROM storyos.agent_runs AS run WHERE run.run_id = $1::text::uuid",
        &[&run_id],
    )
    .await
}

fn target(chapter_id: &str, head: &str, blocks: &[String]) -> Value {
    json!({
        "chapter_id": chapter_id,
        "base_authoritative_revision_id": head,
        "manuscript_block_ids": blocks,
    })
}

/// The next RunStep has the Chapter Head of each named paragraph, as for a Selection Reference. A
/// deleted paragraph goes out, and when none stays, the open Chapter is the Working text.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_named_paragraphs_follow_the_chapter_head_at_each_step() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let before = |block: &str| AuthorEditPrimitive::ReplaceBlockSelection {
        manuscript_block_id: block.to_owned(),
        from: 0,
        to: 0,
        text: "Then ".to_owned(),
    };
    let join = |left: &str, right: &str| AuthorEditPrimitive::JoinBlocks {
        left_manuscript_block_id: left.to_owned(),
        right_manuscript_block_id: right.to_owned(),
    };
    let mut observed = Vec::new();
    let mut expected = Vec::new();
    // The author edits Chapter A during the first request, and Fog does not change. For a Run on Fog,
    // the author opens Chapter A after the message.
    for (row, lead, suffix, prefix, named) in [
        (
            "the open Chapter",
            "854",
            0x8550,
            "856",
            r#"本章第1段和"Fog"第2段"#,
        ),
        (
            "another Chapter",
            "8d2",
            0x8d30,
            "8d4",
            r#"本章第1段和"Chapter A"第2-3段"#,
        ),
        (
            "no paragraph stays",
            "9c2",
            0x9c30,
            "9c4",
            r#""Chapter A"第2段"#,
        ),
    ] {
        let sentences = ["One.", "Two.", "Three.", "Four."];
        let fixture = Fixture::with(&store, &admin, lead, suffix, &sentences).await;
        let (chapter_a, fog) = (&fixture.chapter_a, &fixture.fog);
        let a = fixture.blocks(&admin, chapter_a).await;
        let fog_blocks = fixture.blocks(&admin, fog).await;
        let fog_head = read_head(&admin, fog).await.revision_id;
        let on_fog = row != "the open Chapter";
        // The Host refuses a call of the first response, so the Run has a second RunStep.
        let message = format!("修改{named}\nSCRIPT:refuse look_up_notes {{}}");
        if on_fog {
            (fixture.open(&store, &admin, suffix + 6, (chapter_a, fog))).await;
        }
        let open = if on_fog { fog } else { chapter_a };
        let new = ConversationSelection::New;
        let run_id = admitted(&store, &fixture.scope, open, prefix, &message, new).await;
        if on_fog {
            (fixture.open(&store, &admin, suffix + 7, (fog, chapter_a))).await;
        }
        let primitives = match row {
            "the open Chapter" => vec![before(&a[0])],
            "another Chapter" => vec![before(&a[2]), join(&a[0], &a[1])],
            _ => vec![before(&a[0]), join(&a[0], &a[1])],
        };
        let edit = (fixture.edit(&store, &admin, (3, suffix + 8), chapter_a, primitives)).await;
        (fixture.complete_during(&store, &admin, &run_id, 1, edit)).await;
        observed.push((row, second_step(&admin, &run_id).await));

        let head = read_head(&admin, chapter_a).await.revision_id;
        let open_fog = target(fog, &fog_head, &fog_blocks);
        let fog_text = "Fog came.\nFog left.";
        let (targets, texts) = match row {
            "the open Chapter" => (
                json!([
                    target(chapter_a, &head, &a),
                    target(fog, &fog_head, &fog_blocks[1..])
                ]),
                // Fog is after the Insertion Point, so only its named paragraph goes out.
                json!(["Then One.\nTwo.\nThree.\nFour.", "Fog left."]),
            ),
            "another Chapter" => (
                json!([open_fog, target(chapter_a, &head, &a[2..3])]),
                json!([fog_text, "One.Two.\nThen Three.\nFour."]),
            ),
            _ => (json!([open_fog]), json!([fog_text])),
        };
        expected.push((row, json!(["completed", targets, texts])));
    }

    assert_eq!(observed, expected);
}

/// With no edit, the second request of a Run whose message names paragraphs has the current input of
/// the first one, so it does not send that input again (ADR 0085).
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_second_request_of_a_message_with_named_paragraphs_does_not_send_the_input_again() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let fixture = Fixture::new(&store, &admin, "619", 0x61a0).await;
    let mut observed = Vec::new();
    for (prefix, named) in [("61b", "本章第1段"), ("61c", r#"本章第1段和"Fog"第2段"#)] {
        // No Chapter has the block, so the Host refuses the call, and no suggestion opens. An identity
        // with a number is one more number of the passage request, so the message would not resolve.
        let message = format!("修改{named}\nSCRIPT:propose_block unknown");
        let run_id = fixture.run(&store, prefix, &message).await;
        complete(&store, &admin, &fixture.scope, &run_id).await;
        let requests = json_of(
            &admin,
            "SELECT jsonb_agg(jsonb_build_array(
                      (SELECT payload #> '{operation_requirement,passage_targets}' IS NOT NULL
                         FROM storyos.operation_requirements AS requirement
                        WHERE requirement.run_id = attempt.run_id
                          AND requirement.decision_position = attempt.decision_position),
                      payload #>> '{wire,current_input_digest}' =
                        (SELECT first.payload #>> '{wire,current_input_digest}'
                           FROM storyos.model_attempts AS first
                          WHERE first.run_id = attempt.run_id AND first.decision_position = 0),
                      (payload #>> '{wire,serialized_payload}')::jsonb ? 'context')
                      ORDER BY decision_position)::text
               FROM storyos.model_attempts AS attempt WHERE run_id = $1::text::uuid",
            &[&run_id],
        )
        .await;
        observed.push((named, requests));
    }

    // Each request: whether it has the named paragraphs, whether it has the digest of the first
    // request, and whether it sent the current input.
    let requests = json!([[true, true, true], [true, true, false]]);
    assert_eq!(
        observed,
        [
            ("本章第1段", requests.clone()),
            (r#"本章第1段和"Fog"第2段"#, requests),
        ]
    );
}
