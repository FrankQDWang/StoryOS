//! The text that the Host compares a change with is the last one that the model read, also in an earlier Run
//! whose response the Run continues (ADR 0173). Real PostgreSQL, and the fake model of the tool loop profile.

use serde_json::{Value, json};
use storyos_application::ConversationSelection;
use storyos_core::{
    AuthorEditPrimitive, InsertionPlace, InsertionPoint, ProposalSelectionIntent, TextPoint,
    block_text_digest,
};

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_finish_rule::{complete, conversation_of};
use crate::shared_tests::agent_run_propose_edit::{opened, propose_edit_calls};
use crate::shared_tests::agent_run_propose_replacement::{doubt, script};
use crate::shared_tests::agent_run_read_chapter::read_head;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::model_gateway::Admission;
use crate::shared_tests::open_blocks::{Fixture, opened_operations, refused};
use crate::statement_cache::Client;

fn replace(block: &str, (from, to): (u32, u32), text: &str) -> AuthorEditPrimitive {
    AuthorEditPrimitive::ReplaceBlockSelection {
        manuscript_block_id: block.to_owned(),
        from,
        to,
        text: text.to_owned(),
    }
}

/// The text of each Block of the Chapter Revision `revision_id`.
async fn texts(admin: &Client, revision_id: &str) -> Value {
    json_of(
        admin,
        "SELECT jsonb_path_query_array(convert_from(payload.canonical_bytes, 'UTF8')::jsonb,
                                       '$.blocks[*].text')::text
           FROM storyos.authoritative_revisions AS revision
           JOIN storyos.authoritative_payloads AS payload
             USING (owner_user_id, project_id, payload_id)
          WHERE revision.revision_id = $1::text::uuid",
        &[&revision_id],
    )
    .await
}

/// The Runs of one Conversation with the one Project. Each Run continues the response of the Run before it.
struct Talk<'a> {
    store: &'a PostgresProjectReader,
    admin: &'a Client,
    fixture: &'a Fixture,
    conversation: &'a str,
}

impl Talk<'_> {
    /// Completes a Run on the open Chapter `chapter_id`.
    async fn run(&self, prefix: &str, chapter_id: &str, message: &str) -> String {
        self.run_at(prefix, chapter_id, message, None).await
    }

    async fn run_at(
        &self,
        prefix: &str,
        chapter_id: &str,
        message: &str,
        insertion_point: Option<InsertionPoint>,
    ) -> String {
        let conversation = match prefix == self.conversation {
            true => ConversationSelection::New,
            false => conversation_of(self.conversation),
        };
        let admission = Admission {
            message,
            conversation,
            insertion_point,
            ..Default::default()
        };
        let scope = &self.fixture.scope;
        let run_id = (admission.admit(self.store, scope, chapter_id, prefix)).await;
        complete(self.store, self.admin, scope, &run_id).await;
        run_id
    }

    /// The calls of `propose_edit` of the Run, and the Blocks whose change opened.
    async fn outcome(&self, run_id: &str) -> (Vec<Value>, Vec<Value>) {
        (
            propose_edit_calls(self.admin, run_id).await,
            opened_operations(self.admin, run_id).await,
        )
    }
}

const CHANGED: &str = "it names a paragraph whose text changed after this Run read it";
const UNREAD: &str =
    "it names a block that is not in the last text of its Chapter that this Run got";

/// The first Run reads Chapter A, and then the author changes it. A later Run of the Conversation reads only
/// the third Block of it and changes another one. The Host compares that Block with the text that the
/// model read last, in each Run whose response the Run continues.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_change_is_compared_with_the_text_that_the_model_read_in_an_earlier_run() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let sentences = ["One.", "Two.", "Three.", "Four.", "Five.", "Six.", "Seven."];
    let fixture = Fixture::with(&store, &admin, "c15", 0xc160, &sentences).await;
    let (chapter_a, fog) = (&fixture.chapter_a, &fixture.fog);
    let a = fixture.blocks(&admin, chapter_a).await;
    let talk = Talk {
        store: &store,
        admin: &admin,
        fixture: &fixture,
        conversation: "c67",
    };
    fixture.open(&store, &admin, 0xc166, (chapter_a, fog)).await;
    talk.run("c67", fog, "SCRIPT:read_chapter 1").await;
    fixture.open(&store, &admin, 0xc167, (fog, chapter_a)).await;
    let join = AuthorEditPrimitive::JoinBlocks {
        left_manuscript_block_id: a[5].clone(),
        right_manuscript_block_id: a[6].clone(),
    };
    for (sequence, suffix, primitives) in [
        (3, 0xc168, vec![replace(&a[3], (0, 0), "Then ")]),
        (4, 0xc169, vec![replace(&a[3], (0, 5), "")]),
        (5, 0xc16a, vec![replace(&a[0], (0, 0), "Now ")]),
        (6, 0xc16b, vec![replace(&a[4], (0, 0), "Now ")]),
        (7, 0xc16d, vec![replace(&a[5], (0, 0), "Now "), join]),
    ] {
        let edit = (fixture.edit(&store, &admin, (sequence, suffix), chapter_a, primitives)).await;
        fixture.act(&store, edit).await;
    }
    fixture.open(&store, &admin, 0xc16c, (chapter_a, fog)).await;
    let head = read_head(&admin, chapter_a).await.revision_id;
    assert_eq!(
        texts(&admin, &head).await,
        json!([
            "Now One.",
            "Two.",
            "Three.",
            "Four.",
            "Now Five.",
            "Now Six.Seven."
        ])
    );

    let third = "SCRIPT:read_chapter 1:3-3";
    let mut observed = Vec::new();
    for (row, prefix, reads, blocks) in [
        ("the author changed it", "c68", third, &a[..1]),
        ("no read of the Chapter in this Run", "c69", "", &a[..1]),
        ("the author removed it", "c6a", third, &a[6..]),
        (
            "no change, and a change that went back",
            "c6b",
            third,
            &a[1..4],
        ),
        (
            "this Run read the new text",
            "c6d",
            "SCRIPT:read_chapter 1:1-1;1:5-5",
            &a[4..5],
        ),
        ("the Run before read the new text", "c6e", third, &a[..1]),
    ] {
        let message = format!("{reads}\nSCRIPT:propose_block {}", blocks.join(" "));
        let run_id = talk.run(prefix, fog, &message).await;
        observed.push((row, talk.outcome(&run_id).await));
    }
    // The destination lost the responses, so the next Run sends its full input. The model has no text of the
    // earlier Runs, and the Host compares with the Revision that the Run read.
    admin
        .execute(
            "UPDATE storyos.model_attempts
                SET payload = jsonb_set(payload, '{produced_binding,reference_condition}',
                                        '\"confirmed_expired\"')
              WHERE project_id = $1::text::uuid AND payload ? 'produced_binding'",
            &[&fixture.scope.project_id.as_ref()],
        )
        .await
        .unwrap();
    let message = format!("{third}\nSCRIPT:propose_block {}", a[5]);
    let run_id = talk.run("c6f", fog, &message).await;
    observed.push(("the Run started again", talk.outcome(&run_id).await));

    let open = |position: u64, blocks: &[String]| {
        let operations = (blocks.iter())
            .map(|block| json!([chapter_a, head, block]))
            .collect();
        (vec![opened(position)], operations)
    };
    let none = |position, label, reason| (vec![refused(position, label, reason)], vec![]);
    assert_eq!(
        observed,
        vec![
            ("the author changed it", none(1, "changed_head", CHANGED)),
            (
                "no read of the Chapter in this Run",
                none(0, "unread_block", UNREAD)
            ),
            ("the author removed it", none(1, "unread_block", UNREAD)),
            ("no change, and a change that went back", open(1, &a[1..4])),
            ("this Run read the new text", open(2, &a[4..5])),
            ("the Run before read the new text", open(1, &a[..1])),
            ("the Run started again", open(1, &a[5..6])),
        ]
    );
}

/// The author accepts a suggestion and asks for one more change of the paragraph. The open Chapter is in the
/// request, so the change needs no other read. Then the caret is before the second Block. An earlier
/// Run read that Block, and this Run does not show it, so it is no target.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_read_of_an_earlier_run_makes_no_block_a_target() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let fixture = Fixture::with(&store, &admin, "d0b", 0xd0c0, &["One.", "Two."]).await;
    let chapter_a = &fixture.chapter_a;
    let a = fixture.blocks(&admin, chapter_a).await;
    let talk = Talk {
        store: &store,
        admin: &admin,
        fixture: &fixture,
        conversation: "d0d",
    };
    let change = |block: &str| format!("SCRIPT:propose_block {block}");
    let message = format!("SCRIPT:propose_text {} The bell rang.", a[0]);
    let first = talk.run("d0d", chapter_a, &message).await;
    let accept = ProposalSelectionIntent::Accept;
    let accept = (fixture.decision(&store, &admin, &first, accept, 0xd0c6)).await;
    fixture.act(&store, accept).await;
    let head = read_head(&admin, chapter_a).await.revision_id;
    assert_eq!(
        texts(&admin, &head).await,
        json!(["The bell rang.", "Two."])
    );
    let again = talk.run("d0e", chapter_a, &change(&a[0])).await;
    let point = TextPoint {
        manuscript_block_id: a[0].clone(),
        offset: 1,
    };
    let caret = InsertionPoint {
        chapter_id: chapter_a.clone(),
        base_authoritative_revision_id: head.clone(),
        place: InsertionPlace::Caret { point },
    };
    let hidden = (talk.run_at("d0f", chapter_a, &change(&a[1]), Some(caret))).await;
    assert_eq!(
        (talk.outcome(&again).await, talk.outcome(&hidden).await),
        (
            (vec![opened(0)], vec![json!([chapter_a, head, a[0]])]),
            (vec![refused(0, "unread_block", UNREAD)], vec![]),
        )
    );
}

/// A result for a place with doubt is for the text that the model read last. It is the same rule when that
/// read was in this Run and when it was in an earlier one.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_replacement_result_is_for_the_text_that_the_model_read_last() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let sentences = ["小舟来了。", "天黑了。"];
    let fixture = Fixture::with(&store, &admin, "d1b", 0xd1c0, &sentences).await;
    let (chapter_a, fog) = (&fixture.chapter_a, &fixture.fog);
    let a = fixture.blocks(&admin, chapter_a).await;
    let call = script(&json!([doubt(&[(&a[0], 1)], &[], &[])]));
    let judged = async |run_id: &str| {
        json_of(
            &admin,
            "SELECT (payload #> '{proposed_replacement,judged,0,text_digest}')::text
               FROM storyos.model_attempts
              WHERE run_id = $1::text::uuid AND payload ? 'proposed_replacement'",
            &[&run_id],
        )
        .await
    };
    let edit = async |sequence, suffix, text| {
        let edit = vec![replace(&a[0], (0, 0), text)];
        (fixture.edit(&store, &admin, (sequence, suffix), chapter_a, edit)).await
    };

    // The author changes the paragraph during the second request of the Run.
    fixture.open(&store, &admin, 0xd1c6, (chapter_a, fog)).await;
    let message = format!("SCRIPT:read_chapter 1;1:2-2\n{call}");
    let admission = Admission {
        message: &message,
        ..Default::default()
    };
    let one_run = (admission.admit(&store, &fixture.scope, fog, "d1d")).await;
    fixture.open(&store, &admin, 0xd1c7, (fog, chapter_a)).await;
    let change = edit(3, 0xd1c8, "后来").await;
    (fixture.complete_during(&store, &admin, &one_run, 2, change)).await;

    // The author changes the paragraph between two Runs.
    let talk = Talk {
        store: &store,
        admin: &admin,
        fixture: &fixture,
        conversation: "d1e",
    };
    fixture.open(&store, &admin, 0xd1c9, (chapter_a, fog)).await;
    talk.run("d1e", fog, "SCRIPT:read_chapter 1").await;
    fixture.open(&store, &admin, 0xd1ca, (fog, chapter_a)).await;
    fixture.act(&store, edit(4, 0xd1cb, "再").await).await;
    fixture.open(&store, &admin, 0xd1cc, (chapter_a, fog)).await;
    let message = format!("SCRIPT:read_chapter 1:2-2\n{call}");
    let two_runs = talk.run("d1f", fog, &message).await;

    let head = read_head(&admin, chapter_a).await.revision_id;
    assert_eq!(
        (
            texts(&admin, &head).await,
            judged(&one_run).await,
            judged(&two_runs).await,
        ),
        (
            json!(["再后来小舟来了。", "天黑了。"]),
            json!(block_text_digest("小舟来了。")),
            json!(block_text_digest("后来小舟来了。")),
        )
    );
}
