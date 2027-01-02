//! The text that the Host compares a change with is the last one that the model read, also in an earlier Run
//! whose response the Run continues (ADR 0173). Real PostgreSQL, and the fake model of the tool loop profile.

use serde_json::{Value, json};
use storyos_application::ConversationSelection;
use storyos_core::{
    AuthorEditPrimitive, InsertionPlace, InsertionPoint, ProposalSelectionIntent,
    SelectionReference, TextPoint, block_text_digest,
};

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_finish_rule::{complete, conversation_of};
use crate::shared_tests::agent_run_propose_edit::{opened, propose_edit_calls};
use crate::shared_tests::agent_run_propose_replacement::{doubt, script};
use crate::shared_tests::agent_run_read_chapter::{read_head, write_blocks};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_structure::titled_chapter;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::model_gateway::Admission;
use crate::shared_tests::open_blocks::{Fixture, opened_operations, refused};
use crate::shared_tests::update_structure::tree;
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
        self.run_at(prefix, chapter_id, message, (None, None)).await
    }

    async fn run_at(
        &self,
        prefix: &str,
        chapter_id: &str,
        message: &str,
        (insertion_point, references): (Option<InsertionPoint>, Option<Vec<SelectionReference>>),
    ) -> String {
        let conversation = match prefix == self.conversation {
            true => ConversationSelection::New,
            false => conversation_of(self.conversation),
        };
        let admission = Admission {
            message,
            conversation,
            insertion_point,
            references,
            ..Default::default()
        };
        let scope = &self.fixture.scope;
        let run_id = (admission.admit(self.store, scope, chapter_id, prefix)).await;
        complete(self.store, self.admin, scope, &run_id).await;
        run_id
    }

    /// The destination loses each response of the Project, so the next Run starts again.
    async fn lose_responses(&self) {
        let project_id = self.fixture.scope.project_id.as_ref();
        (self.admin)
            .execute(
                "UPDATE storyos.model_attempts
                    SET payload = jsonb_set(payload, '{produced_binding,reference_condition}',
                                            '\"confirmed_expired\"')
                  WHERE project_id = $1::text::uuid AND payload ? 'produced_binding'",
                &[&project_id],
            )
            .await
            .unwrap();
    }

    /// The calls of `propose_edit` of the Run, and the Blocks whose change opened.
    async fn outcome(&self, run_id: &str) -> (Vec<Value>, Vec<Value>) {
        (
            propose_edit_calls(self.admin, run_id).await,
            opened_operations(self.admin, run_id).await,
        )
    }
}

const CHANGED: &str =
    "it names a paragraph whose text changed after you read it in this conversation";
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
    // The next Run sends its full input. The model has no text of the earlier Runs, and the Host compares with
    // the Revision that the Run read.
    talk.lose_responses().await;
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
    let hidden = (talk.run_at("d0f", chapter_a, &change(&a[1]), (Some(caret), None))).await;
    assert_eq!(
        (talk.outcome(&again).await, talk.outcome(&hidden).await),
        (
            (vec![opened(0)], vec![json!([chapter_a, head, a[0]])]),
            (vec![refused(0, "unread_block", UNREAD)], vec![]),
        )
    );
}

/// A Run with the caret in a Block gets a part of the Block, and that is no read of it. The caret is in the
/// first Block, and the author selects the second one, which goes out whole. The author changed the two
/// before it. Then the caret is in the third Block, which has no change and has a whole read only from the
/// first Run. In the Run itself, a part is the base of a change of the shown text. A Conversation that got only
/// a part of a Block compares with the Head, as after a Tool result with a part.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_part_of_a_block_in_an_earlier_run_is_no_read_of_it() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let sentences = ["One, two.", "Three.", "Four, five.", "Six, seven."];
    let fixture = Fixture::with(&store, &admin, "d9b", 0xd9c0, &sentences).await;
    let (scope, chapter_a, fog) = (&fixture.scope, &fixture.chapter_a, &fixture.fog);
    let a = fixture.blocks(&admin, chapter_a).await;
    // Text follows each open Chapter, so each request has the same Tools and continues the response.
    let now = tree(&store, scope).await;
    let volume = now.volumes[0].volume_id.as_ref();
    let end = titled_chapter(&store, scope, "d9c6", volume, "End", now.tree_revision).await;
    fixture
        .open(&store, &admin, 0xd9c7, (chapter_a, &end))
        .await;
    let place = (fixture.session.as_str(), 3, "d9c8");
    let write = write_blocks(&store, &admin, scope, place, &end, &["Dawn came."]).await;
    store.apply_author_edit(&write).await.unwrap();
    let talk = Talk {
        store: &store,
        admin: &admin,
        fixture: &fixture,
        conversation: "d9d",
    };
    fixture.open(&store, &admin, 0xd9c9, (&end, fog)).await;
    talk.run("d9d", fog, "SCRIPT:read_chapter 1").await;
    fixture.open(&store, &admin, 0xd9ca, (fog, chapter_a)).await;
    for (sequence, suffix, edit) in [
        (4, 0xd9cb, replace(&a[0], (8, 8), " and a half")),
        (5, 0xd9cc, replace(&a[1], (5, 5), " now")),
    ] {
        let edit = (fixture.edit(&store, &admin, (sequence, suffix), chapter_a, vec![edit])).await;
        fixture.act(&store, edit).await;
    }
    let head = read_head(&admin, chapter_a).await.revision_id;
    assert_eq!(
        texts(&admin, &head).await,
        json!([
            "One, two and a half.",
            "Three now.",
            "Four, five.",
            "Six, seven."
        ])
    );
    let caret = |head: &str, block: &str| {
        let point = TextPoint {
            manuscript_block_id: block.to_owned(),
            offset: 4,
        };
        Some(InsertionPoint {
            chapter_id: chapter_a.clone(),
            base_authoritative_revision_id: head.to_owned(),
            place: InsertionPlace::Caret { point },
        })
    };
    let change = |read: &str, block: &str| {
        format!("SCRIPT:read_chapter 1:{read}\nSCRIPT:propose_block {block}")
    };
    let question = "Is the rain heavy?";
    let second = |offset| TextPoint {
        manuscript_block_id: a[1].clone(),
        offset,
    };
    let second = SelectionReference::ChapterText {
        chapter_id: chapter_a.clone(),
        base_authoritative_revision_id: head.clone(),
        start: second(0),
        end: second(10),
    };
    let named = (caret(&head, &a[0]), Some(vec![second]));
    talk.run_at("d9e", chapter_a, question, named).await;
    fixture.open(&store, &admin, 0xd9cd, (chapter_a, fog)).await;
    let part = talk.run("d9f", fog, &change("4-4", &a[0])).await;
    let named = talk.run("da0", fog, &change("4-4", &a[1])).await;
    fixture.open(&store, &admin, 0xd9ce, (fog, chapter_a)).await;
    talk.run_at("db4", chapter_a, question, (caret(&head, &a[2]), None))
        .await;
    fixture.open(&store, &admin, 0xd9cf, (chapter_a, fog)).await;
    let same = talk.run("dc0", fog, &change("2-2", &a[2])).await;

    let edit = async |sequence, suffix, block: &str| {
        let edit = vec![replace(block, (0, 0), "Now ")];
        let edit = (fixture.edit(&store, &admin, (sequence, suffix), chapter_a, edit)).await;
        fixture.act(&store, edit).await;
        read_head(&admin, chapter_a).await.revision_id
    };
    fixture.open(&store, &admin, 0xdd90, (fog, chapter_a)).await;
    let second_head = edit(6, 0xdd91, &a[0]).await;
    let message = format!("SCRIPT:propose_block {}", a[0]);
    let own = (caret(&second_head, &a[0]), None);
    let own = talk.run_at("dca", chapter_a, &message, own).await;
    let other = Talk {
        conversation: "dd2",
        ..talk
    };
    let last = (caret(&second_head, &a[3]), None);
    other.run_at("dd2", chapter_a, question, last).await;
    let third_head = edit(7, 0xdd92, &a[3]).await;
    fixture.open(&store, &admin, 0xdd93, (chapter_a, fog)).await;
    let only_part = other.run("dd3", fog, &change("2-2", &a[3])).await;

    // The Chapters that the first request of each Run names, because the model has an old text of them.
    let told = json_of(
        &admin,
        "SELECT jsonb_agg(payload #> '{operation_requirement,continued_changed_chapters}'
                          ORDER BY run_id)::text
           FROM storyos.operation_requirements
          WHERE run_id = ANY($1::text[]::uuid[]) AND decision_position = 0
            AND requirement_role = 'primary'",
        &[&&[&part, &named, &same, &only_part][..]],
    )
    .await;
    assert_eq!(told, json!([[1], [1], null, null]));
    let opens =
        |call, head: &str, block: &str| (vec![opened(call)], vec![json!([chapter_a, head, block])]);
    assert_eq!(
        [
            talk.outcome(&part).await,
            talk.outcome(&named).await,
            talk.outcome(&same).await,
            talk.outcome(&own).await,
            talk.outcome(&only_part).await,
        ],
        [
            (vec![refused(1, "changed_head", CHANGED)], vec![]),
            opens(1, &head, &a[1]),
            opens(1, &head, &a[2]),
            opens(0, &second_head, &a[0]),
            opens(1, &third_head, &a[3]),
        ]
    );
}

/// A result for a place with doubt is for the text that the model read last. This Run did not read the Chapter,
/// so that text is the one that an earlier Run read. One earlier Run read the whole paragraph, and one found
/// only the other paragraph of its Chapter.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_replacement_result_is_for_the_text_that_an_earlier_run_read() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let sentences = ["小舟来了。", "天黑了。"];
    let fixture = Fixture::with(&store, &admin, "d1b", 0xd1c0, &sentences).await;
    let (chapter_a, fog) = (&fixture.chapter_a, &fixture.fog);
    let a = fixture.blocks(&admin, chapter_a).await;
    let [read, searched] = ["d1d", "d1e"].map(|conversation| Talk {
        store: &store,
        admin: &admin,
        fixture: &fixture,
        conversation,
    });
    fixture.open(&store, &admin, 0xd1c6, (chapter_a, fog)).await;
    read.run("d1d", fog, "SCRIPT:read_chapter 1").await;
    (searched.run("d1e", fog, "SCRIPT:search_manuscript 天黑")).await;
    fixture.open(&store, &admin, 0xd1c7, (fog, chapter_a)).await;
    let edit = vec![replace(&a[0], (0, 0), "后来")];
    let edit = (fixture.edit(&store, &admin, (3, 0xd1c8), chapter_a, edit)).await;
    fixture.act(&store, edit).await;
    fixture.open(&store, &admin, 0xd1c9, (chapter_a, fog)).await;

    let call = script(&json!([doubt(&[(&a[0], 1)], &[], &[])]));
    let after_read = read.run("d1f", fog, &call).await;
    let after_search = searched.run("d28", fog, &call).await;
    read.lose_responses().await;
    let again = read.run("d29", fog, &call).await;

    let digests = json_of(
        &admin,
        "SELECT jsonb_object_agg(run_id, payload #> '{proposed_replacement,judged,0,text_digest}')::text
           FROM storyos.model_attempts
          WHERE project_id = $1::text::uuid AND payload ? 'proposed_replacement'",
        &[&fixture.scope.project_id.as_ref()],
    )
    .await;
    let (old, now) = (
        block_text_digest("小舟来了。"),
        block_text_digest("后来小舟来了。"),
    );
    assert_eq!(
        digests,
        json!({after_read: old, after_search: old, again: now})
    );
}
