//! The open set of `propose_edit` (ADR 0117) with real PostgreSQL and the fake model of the tool
//! loop profile. The Run works on Chapter A; Fog is the second Chapter. Test prefix leads `d7` and `d8`.

use serde_json::{Value, json};
use storyos_application::{ConversationSelection, EditorSessionId, ProjectScope};

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_finish_rule::complete;
use crate::shared_tests::agent_run_propose_edit::{opened, propose_edit_calls};
use crate::shared_tests::agent_run_read_chapter::{project, read_head, write_blocks};
use crate::shared_tests::agent_run_steering::{AuthorAction, AuthorAt, Moment, settle};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::chapter_list_context::{admitted, replace_text, select};
use crate::shared_tests::command_sequence_support::stores;
use crate::statement_cache::Client;

/// The Project of `lead`: Chapter A with two Blocks and Fog with two Blocks. The Editor Session
/// selects Chapter A again after it wrote Fog.
struct Fixture {
    scope: ProjectScope,
    chapter_a: String,
    fog: String,
    session: String,
}

impl Fixture {
    async fn new(store: &PostgresProjectReader, admin: &Client, lead: &str, suffix: u16) -> Self {
        Self::with(store, admin, lead, suffix, &["Rain.", "Wind."]).await
    }

    /// The Project with the Blocks `sentences` in Chapter A.
    async fn with(
        store: &PostgresProjectReader,
        admin: &Client,
        lead: &str,
        suffix: u16,
        sentences: &[&str],
    ) -> Self {
        let (scope, chapter_a, fog, session) = project(store, admin, lead, suffix, sentences).await;
        let writer = EditorSessionId::new(session.as_str());
        let call = select(
            store,
            admin,
            &scope,
            (&writer, suffix + 3),
            &fog,
            &chapter_a,
        )
        .await;
        store
            .set_current_chapter(&call.envelope, &call.input)
            .await
            .unwrap();
        let edit = (session.as_str(), 2, format!("{:04x}", suffix + 4));
        let edit = (edit.0, edit.1, edit.2.as_str());
        let write = write_blocks(
            store,
            admin,
            &scope,
            edit,
            &fog,
            &["Fog came.", "Fog left."],
        )
        .await;
        store.apply_author_edit(&write).await.unwrap();
        let call = select(
            store,
            admin,
            &scope,
            (&writer, suffix + 5),
            &chapter_a,
            &fog,
        )
        .await;
        store
            .set_current_chapter(&call.envelope, &call.input)
            .await
            .unwrap();
        Self {
            scope,
            chapter_a,
            fog,
            session,
        }
    }

    /// The Block IDs of the head of `chapter_id`.
    async fn blocks(&self, admin: &Client, chapter_id: &str) -> Vec<String> {
        read_head(admin, chapter_id).await.block_ids
    }

    async fn run(&self, store: &PostgresProjectReader, prefix: &str, message: &str) -> String {
        let new = ConversationSelection::New;
        admitted(store, &self.scope, &self.chapter_a, prefix, message, new).await
    }

    /// Completes the Run `run_id`. During its request `request`, the Run `other` of another
    /// Conversation completes and opens its suggestions.
    async fn complete_with(
        &self,
        store: &PostgresProjectReader,
        admin: &Client,
        run_id: &str,
        request: usize,
        other: &str,
    ) {
        let action = AuthorAction::CompleteRun {
            scope: self.scope.clone(),
            run_id: other.to_owned(),
        };
        let author = AuthorAt::new(store, Moment::DuringRequest(request), action);
        settle(store, admin, &self.scope, run_id, &author)
            .await
            .unwrap();
    }
}

/// The Chapter, the base revision, and the Block of each Operation of each Proposal of the Run,
/// in Chapter order and then Block order.
async fn opened_operations(admin: &Client, run_id: &str) -> Vec<Value> {
    admin
        .query(
            "SELECT jsonb_build_array(proposal.chapter_id, revision.base_authoritative_revision_id,
                                      operation.manuscript_block_id)::text
               FROM storyos.proposals AS proposal
               JOIN storyos.proposal_revisions AS revision USING (owner_user_id, project_id, proposal_id)
               JOIN storyos.proposal_operations AS operation USING (owner_user_id, project_id, proposal_id)
              WHERE proposal.source_run_id = $1::text::uuid
              ORDER BY proposal.chapter_id, operation.operation_id",
            &[&run_id],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| serde_json::from_str(row.get(/*idx*/ 0)).unwrap())
        .collect()
}

fn refused(position: u64, label: &str, reason: &str) -> Value {
    let text = match label {
        "unread_block" => format!(
            "The Host refused this call because {reason}, so no Proposal opened. Read that \
             Chapter with read_chapter first, and then name its blocks."
        ),
        _ => format!("The Host refused this call because {reason}, so no Proposal opened."),
    };
    json!([position, "refused", label, text])
}

const HELD: &str = "a block changed or another Proposal holds it";

const UNREAD: &str =
    "it names a block that is not in the last text of its Chapter that this Run got";

/// Criteria 1 and 5: after a read of Fog, one call changes a Block of Fog, which the request did
/// not reference, and a Block of Chapter A. It opens one Proposal for each Chapter, and the base
/// of each is the revision that the Run got of it.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_call_after_a_read_changes_a_block_of_the_read_chapter_and_of_the_current_chapter() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let fixture = Fixture::new(&store, &admin, "d71", 0xd720).await;
    let (a, fog) = (
        fixture.blocks(&admin, &fixture.chapter_a).await,
        fixture.blocks(&admin, &fixture.fog).await,
    );
    let message = format!(
        "SCRIPT:read_chapter 2\nSCRIPT:propose_block {} {}",
        fog[1], a[0]
    );
    let run_id = fixture.run(&store, "d73", &message).await;
    complete(&store, &admin, &fixture.scope, &run_id).await;

    let a_head = read_head(&admin, &fixture.chapter_a).await.revision_id;
    let fog_head = read_head(&admin, &fixture.fog).await.revision_id;
    let mut want = vec![
        json!([fixture.chapter_a, a_head, a[0]]),
        json!([fixture.fog, fog_head, fog[1]]),
    ];
    want.sort_by_key(|row| row[0].as_str().unwrap().to_owned());
    assert_eq!(
        (
            propose_edit_calls(&admin, &run_id).await,
            opened_operations(&admin, &run_id).await
        ),
        (vec![opened(1)], want)
    );
}

/// Criterion 3: a Block of a Chapter that the Run did not get gives `unread_block`, whose
/// reason tells the model to read the Chapter first. A Block of the Current Chapter of the
/// request opens.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_block_of_a_chapter_that_the_run_did_not_get_is_refused_with_unread_block() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let fixture = Fixture::new(&store, &admin, "d74", 0xd750).await;
    let fog = fixture.blocks(&admin, &fixture.fog).await;
    let a = fixture.blocks(&admin, &fixture.chapter_a).await;
    let unread = fixture
        .run(&store, "d76", &format!("SCRIPT:propose_block {}", fog[0]))
        .await;
    complete(&store, &admin, &fixture.scope, &unread).await;
    let current = fixture
        .run(&store, "d77", &format!("SCRIPT:propose_block {}", a[1]))
        .await;
    complete(&store, &admin, &fixture.scope, &current).await;

    assert_eq!(
        (
            propose_edit_calls(&admin, &unread).await,
            opened_operations(&admin, &unread).await,
            propose_edit_calls(&admin, &current).await,
        ),
        (
            vec![refused(0, "unread_block", UNREAD)],
            vec![],
            vec![opened(0)]
        )
    );
}

/// Criterion 2: the base of Fog is the revision that the Run last got of it. When the Fog head
/// moves after the read, the call gives `changed_head`. When the Run reads Fog again after the
/// move, the call opens with the new revision as its base.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_base_is_the_last_revision_that_the_run_got_and_a_moved_head_gives_changed_head() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut results = Vec::new();
    for (lead, suffix, prefix, reads) in
        [("d78", 0xd790, "d7b", "2"), ("d7c", 0xd7d0, "d7e", "2;2")]
    {
        let fixture = Fixture::new(&store, &admin, lead, suffix).await;
        let fog = fixture.blocks(&admin, &fixture.fog).await;
        let message = format!(
            "SCRIPT:read_chapter {reads}\nSCRIPT:propose_block {}",
            fog[0]
        );
        let run_id = fixture.run(&store, prefix, &message).await;
        // The author selects Fog. While the second request is out, the author changes the first
        // Block of Fog, and its Block ID stays.
        let writer = EditorSessionId::new(fixture.session.as_str());
        let (a, fog_id) = (&fixture.chapter_a, &fixture.fog);
        let call = select(
            &store,
            &admin,
            &fixture.scope,
            (&writer, suffix + 6),
            fog_id,
            a,
        )
        .await;
        store
            .set_current_chapter(&call.envelope, &call.input)
            .await
            .unwrap();
        let edit = (fixture.session.as_str(), 3, &*format!("{:04x}", suffix + 7));
        let edit = replace_text(
            &store,
            &admin,
            &fixture.scope,
            edit,
            &fixture.fog,
            (3, "Mist"),
        )
        .await;
        let author = AuthorAt::new(
            &store,
            Moment::DuringRequest(2),
            AuthorAction::Edit(Box::new(edit)),
        );
        settle(&store, &admin, &fixture.scope, &run_id, &author)
            .await
            .unwrap();
        let fog_head = read_head(&admin, &fixture.fog).await.revision_id;
        results.push((
            propose_edit_calls(&admin, &run_id).await,
            opened_operations(&admin, &run_id).await,
            json!([fixture.fog, fog_head, fog[0]]),
        ));
    }

    let changed = "the Chapter changed after this request read it";
    assert_eq!(
        (
            results[0].0.clone(),
            results[0].1.clone(),
            results[1].0.clone(),
            results[1].1.clone()
        ),
        (
            vec![refused(1, "changed_head", changed)],
            vec![],
            vec![opened(2)],
            vec![results[1].2.clone()]
        )
    );
}

/// Criterion 4: a Block that a suggestion of another Run took after the request read it gives
/// `not_opened`, also when the Run read its Chapter.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_held_block_of_a_read_chapter_gives_not_opened() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let fixture = Fixture::new(&store, &admin, "d88", 0xd890).await;
    let fog = fixture.blocks(&admin, &fixture.fog).await;
    let message = format!("SCRIPT:read_chapter 2\nSCRIPT:propose_block {}", fog[0]);
    let first = fixture.run(&store, "d8a", &message).await;
    let second = fixture.run(&store, "d8b", &message).await;
    (fixture.complete_with(&store, &admin, &second, 2, &first)).await;

    assert_eq!(
        (
            propose_edit_calls(&admin, &first).await,
            propose_edit_calls(&admin, &second).await,
            opened_operations(&admin, &second).await,
        ),
        (
            vec![opened(1)],
            vec![refused(1, "not_opened", HELD)],
            vec![]
        )
    );
}

/// A read of a range tells only the suggestions of its Blocks. A suggestion that no read showed is a
/// held Block, and a read of another range does not make an earlier read of a suggestion new.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_read_of_a_range_does_not_tell_the_suggestion_of_another_block() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let fixture = Fixture::new(&store, &admin, "399", 0x39f0).await;
    let fog = fixture.blocks(&admin, &fixture.fog).await;
    let message = |reads: &str, script: &str| {
        format!("SCRIPT:read_chapter {reads}\nSCRIPT:{script} {}", fog[1])
    };
    let first = (fixture.run(&store, "39b", &message("2", "propose_block"))).await;
    complete(&store, &admin, &fixture.scope, &first).await;
    let unseen = (fixture.run(&store, "39c", &message("2:1-1", "propose_block"))).await;
    complete(&store, &admin, &fixture.scope, &unseen).await;
    let other = (fixture.run(&store, "39d", &message("2:2-2", "remove_block"))).await;
    let stale = (fixture.run(&store, "39e", &message("2:2-2;2:1-1", "propose_block"))).await;
    (fixture.complete_with(&store, &admin, &stale, 2, &other)).await;

    assert_eq!(
        (
            propose_edit_calls(&admin, &unseen).await,
            propose_edit_calls(&admin, &other).await,
            propose_edit_calls(&admin, &stale).await,
        ),
        (
            vec![refused(1, "not_opened", HELD)],
            vec![opened(1)],
            vec![refused(
                2,
                "stale_candidate",
                "the open suggestion changed after this request read it"
            )],
        )
    );
}

/// A message refers to a suggestion of Fog, and the Run also reads Fog. The suggestion changes
/// during the second request. The change of the next response is a new version of the text that the
/// Run got last, from the request after an earlier read, or from the read after an earlier request.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_newest_of_a_request_and_a_read_gives_the_text_of_a_referenced_suggestion() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let fixture = Fixture::new(&store, &admin, "cd9", 0x5610).await;
    let fog = fixture.blocks(&admin, &fixture.fog).await;
    let message = |reads: &str| {
        format!(
            "SCRIPT:read_chapter {reads}\nSCRIPT:propose_block {}",
            fog[0]
        )
    };
    let first = fixture.run(&store, "cdb", &message("2")).await;
    complete(&store, &admin, &fixture.scope, &first).await;
    let suggestion = async || -> (String, storyos_core::SelectionReference) {
        let row = admin
            .query_one(
                "SELECT operation.candidate_text, jsonb_build_object(
                          'kind', 'proposal_candidate_text', 'chapter_id', proposal.chapter_id,
                          'proposal_id', proposal.proposal_id, 'operation_id', operation.operation_id,
                          'revision_id', head.current_revision_id, 'start_offset', 0,
                          'end_offset', length(operation.candidate_text))::text
                   FROM storyos.proposals AS proposal
                   JOIN storyos.proposal_heads AS head USING (owner_user_id, project_id, proposal_id)
                   JOIN storyos.proposal_operations AS operation
                     USING (owner_user_id, project_id, proposal_id)
                  WHERE proposal.source_run_id = $1::text::uuid",
                &[&first],
            )
            .await
            .unwrap();
        (row.get(0), serde_json::from_str(row.get(1)).unwrap())
    };
    let mut observed = Vec::new();
    // The fake adds a sentence to a suggestion that its request gives. A Run with no reference puts
    // back the first text, so each change of a row changes the suggestion.
    for (reads, other, run) in [
        ("2", None, "562"),
        ("2;1", Some("cdc"), "cdd"),
        ("1;2", Some("cde"), "cdf"),
    ] {
        let other = match other {
            Some(prefix) => Some(fixture.run(&store, prefix, &message("2")).await),
            None => None,
        };
        let run_id = crate::shared_tests::model_gateway::Admission {
            message: &message(reads),
            references: Some(vec![suggestion().await.1]),
            ..Default::default()
        }
        .admit(&store, &fixture.scope, &fixture.chapter_a, run)
        .await;
        match other {
            Some(other) => (fixture.complete_with(&store, &admin, &run_id, 2, &other)).await,
            None => complete(&store, &admin, &fixture.scope, &run_id).await,
        }
        observed.push((
            propose_edit_calls(&admin, &run_id).await,
            suggestion().await.0,
        ));
    }

    let version = format!(
        "{} Keep the voice consistent.",
        storyos_core::PROSE_CHANGE_TEXT
    );
    assert_eq!(
        observed,
        [
            (vec![opened(1)], version.clone()),
            (vec![opened(2)], version.clone()),
            (vec![opened(2)], version),
        ]
    );
}

/// Issue 2641: a read of a Chapter gives its open suggestions with their present text, and a later
/// call gives a new version of one of them in its place.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_read_chapter_gives_its_open_suggestions_and_a_call_gives_a_new_version_of_one() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let fixture = Fixture::new(&store, &admin, "c04", 0x2b90).await;
    let fog = fixture.blocks(&admin, &fixture.fog).await;
    let message = |script: &str| format!("SCRIPT:read_chapter 2\nSCRIPT:{script} {}", fog[0]);
    let first = fixture.run(&store, "c06", &message("propose_block")).await;
    complete(&store, &admin, &fixture.scope, &first).await;
    let second = fixture.run(&store, "c07", &message("remove_block")).await;
    complete(&store, &admin, &fixture.scope, &second).await;

    let given: String = admin
        .query_one(
            "SELECT result_text FROM storyos.tool_calls
              WHERE run_id = $1::text::uuid AND function_name = 'read_chapter'",
            &[&second],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    let kept: Vec<(String, String, String)> = admin
        .query(
            "SELECT proposal.source_run_id::text, operation.operation_kind, operation.candidate_text
               FROM storyos.proposals AS proposal
               JOIN storyos.proposal_operations AS operation
                 USING (owner_user_id, project_id, proposal_id)
              WHERE proposal.project_id = $1::text::uuid",
            &[&fixture.scope.project_id.as_ref()],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| (row.get(0), row.get(1), row.get(2)))
        .collect();
    let mark = format!(
        "\nFog came.\n(open suggestion)\n{}\n",
        storyos_core::PROSE_CHANGE_TEXT
    );
    assert!(given.contains(&mark), "{given}");
    assert_eq!(
        (propose_edit_calls(&admin, &second).await, kept),
        (
            vec![opened(1)],
            vec![(first, "removal".to_owned(), String::new())]
        )
    );
}

/// Criterion 4 in the Current Chapter: a suggestion of another Run takes the Block after the
/// request read it, and the opening refuses the call.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_held_block_of_the_current_chapter_gives_not_opened() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let fixture = Fixture::new(&store, &admin, "d8d", 0xd8e0).await;
    let a = fixture.blocks(&admin, &fixture.chapter_a).await;
    let message = format!("SCRIPT:propose_block {}", a[0]);
    let first = fixture.run(&store, "d8f", &message).await;
    let second = fixture.run(&store, "d80", &message).await;
    (fixture.complete_with(&store, &admin, &second, 1, &first)).await;

    assert_eq!(
        (
            propose_edit_calls(&admin, &first).await,
            propose_edit_calls(&admin, &second).await,
            opened_operations(&admin, &second).await,
        ),
        (
            vec![opened(0)],
            vec![refused(0, "not_opened", HELD)],
            vec![]
        )
    );
}

/// The result of the `propose_edit` call of `run_id`, and the reasons of the refused locations of
/// its opening.
async fn result_and_reasons(admin: &Client, run_id: &str) -> (Vec<Value>, Vec<Value>) {
    let reasons = (admin.query(
        "SELECT jsonb_path_query_array(payload, '$.proposed_edit.locations[*].outcome.reason')::text
           FROM storyos.model_attempts WHERE run_id = $1::text::uuid AND payload ? 'proposed_edit'",
        &[&run_id],
    ))
    .await
    .unwrap()
    .iter()
    .map(|row| serde_json::from_str(row.get(/*idx*/ 0)).unwrap())
    .collect();
    (propose_edit_calls(admin, run_id).await, reasons)
}

/// Issue 2527: a call changes a free Block, then a Block that a suggestion of another Run took
/// after the request read it. The Proposal opens for the free Block, and the result of the call tells the model which
/// change did not open and why, by its place in `changes` and with no block id.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_result_of_a_proposal_names_the_change_that_a_held_block_refused() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let fixture = Fixture::new(&store, &admin, "d60", 0xd610).await;
    let a = fixture.blocks(&admin, &fixture.chapter_a).await;
    let first = (fixture.run(&store, "d62", &format!("SCRIPT:propose_block {}", a[0]))).await;
    let message = format!("SCRIPT:propose_block {} {}", a[1], a[0]);
    let second = fixture.run(&store, "d63", &message).await;
    (fixture.complete_with(&store, &admin, &second, 1, &first)).await;

    assert_eq!(
        result_and_reasons(&admin, &second).await,
        (
            vec![json!([
                0,
                "settled",
                null,
                "StoryOS opened the Proposal of change 1 of this call, and it waits for the decision \
                 of the author. StoryOS did not open the other changes, and the author has no \
                 suggestion for them: change 2 because the paragraph has an open change."
            ])],
            vec![json!(["conflicting_reservation"])]
        )
    );
}

/// Issue 2527, the group case: the author asks for a bundle, and the call changes a held Block
/// and a free Block of Chapter A, and a Block of Fog. The group of Chapter A does not open, and the
/// Proposal opens for Fog.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_bundle_of_one_chapter_does_not_open_when_one_of_its_changes_is_refused() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let fixture = Fixture::new(&store, &admin, "d64", 0xd650).await;
    let a = fixture.blocks(&admin, &fixture.chapter_a).await;
    let fog = fixture.blocks(&admin, &fixture.fog).await;
    let first = (fixture.run(&store, "d66", &format!("SCRIPT:propose_block {}", a[0]))).await;
    let message = format!(
        "SCRIPT:read_chapter 2\nChange them as a bundle.\nSCRIPT:propose_block {} {} {}:{}",
        a[0], a[1], fixture.fog, fog[0]
    );
    let second = fixture.run(&store, "d67", &message).await;
    (fixture.complete_with(&store, &admin, &second, 2, &first)).await;

    assert_eq!(
        result_and_reasons(&admin, &second).await,
        (
            vec![json!([
                1,
                "settled",
                null,
                "StoryOS opened the Proposal of change 3 of this call, and it waits for the decision \
                 of the author. StoryOS did not open the other changes, and the author has no \
                 suggestion for them: change 1 because the paragraph has an open change; change 2 \
                 because a paragraph of its group did not open."
            ])],
            vec![json!([
                "conflicting_reservation",
                "group_precondition_failed"
            ])]
        )
    );
}

/// Criterion 7: a settled read with no record of its shown Chapters, as a read of before ADR 0117
/// stored it, gives no Chapter to the open set, and the Chapters of the Working text of each
/// request stay open as before. With the record, each Block of the read Chapter is open with the
/// revision that the read gave as its base.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_read_with_no_shown_record_leaves_only_the_chapters_of_the_requests_open() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let fixture = Fixture::new(&store, &admin, "d85", 0xd860).await;
    let a = fixture.blocks(&admin, &fixture.chapter_a).await;
    let fog = fixture.blocks(&admin, &fixture.fog).await;
    let message = format!("SCRIPT:read_chapter 2\nSCRIPT:propose_block {}", a[0]);
    let run_id = fixture.run(&store, "d87", &message).await;
    complete(&store, &admin, &fixture.scope, &run_id).await;
    let claim = storyos_application::ClaimedAgentRun {
        project_scope: fixture.scope.clone(),
        run_id: run_id.clone(),
        fence_token: 0,
    };
    let open = || async {
        let mut open: Vec<(String, String, String)> = (super::open_set(&admin, &claim, Vec::new())
            .await
            .unwrap()
            .locations
            .into_iter())
        .map(|target| (target.chapter_id, target.block_id, target.base_revision_id))
        .collect();
        open.sort();
        open
    };
    let with_record = open().await;
    admin
        .execute(
            "UPDATE storyos.model_attempts SET payload = payload - 'shown_chapters'
              WHERE run_id = $1::text::uuid",
            &[&run_id],
        )
        .await
        .unwrap();
    let without_record = open().await;

    let a_head = read_head(&admin, &fixture.chapter_a).await.revision_id;
    let fog_head = read_head(&admin, &fixture.fog).await.revision_id;
    let rows = |chapter: &str, blocks: &[String], revision: &str| {
        (blocks.iter())
            .map(|block| (chapter.to_owned(), block.clone(), revision.to_owned()))
            .collect::<Vec<_>>()
    };
    let mut both = rows(&fixture.chapter_a, &a, &a_head);
    both.extend(rows(&fixture.fog, &fog, &fog_head));
    both.sort();
    assert_eq!(
        (
            propose_edit_calls(&admin, &run_id).await,
            with_record,
            without_record
        ),
        (vec![opened(1)], both, rows(&fixture.chapter_a, &a, &a_head))
    );
}

/// The passage targets of the request record of the first RunStep of the Run.
async fn first_passage_targets(admin: &Client, run_id: &str) -> Value {
    crate::shared_tests::json_row::json_of(
        admin,
        "SELECT COALESCE(payload -> 'operation_requirement' -> 'passage_targets', 'null')::text
           FROM storyos.operation_requirements
          WHERE run_id = $1::text::uuid AND decision_position = 0
            AND requirement_role = 'primary'",
        &[&run_id],
    )
    .await
}

/// A message that names paragraphs adds them to the context and does not narrow the targets
/// (#2242): the request keeps each open Block of the Current Chapter first, and a named paragraph
/// of another Chapter adds that Chapter to the Working text.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_message_that_names_paragraphs_keeps_each_block_of_the_current_chapter() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let fixture = Fixture::new(&store, &admin, "db2", 0xdb30).await;
    let a = fixture.blocks(&admin, &fixture.chapter_a).await;
    let fog = fixture.blocks(&admin, &fixture.fog).await;
    let other = fixture
        .run(&store, "db5", "Rewrite the first paragraph of chapter 2")
        .await;
    complete(&store, &admin, &fixture.scope, &other).await;
    let current = fixture
        .run(&store, "db6", "Rewrite paragraph 2 of this chapter")
        .await;
    let a_head = read_head(&admin, &fixture.chapter_a).await.revision_id;
    let fog_head = read_head(&admin, &fixture.fog).await.revision_id;
    let target = |chapter_id: &str, revision_id: &str, blocks: &[String]| {
        json!({"chapter_id": chapter_id, "base_authoritative_revision_id": revision_id,
               "manuscript_block_ids": blocks})
    };

    // The first Run opens Proposals on each Block of Chapter A. The second Run can change their
    // suggestions, so the Current Chapter keeps each Block.
    assert_eq!(
        (
            first_passage_targets(&admin, &other).await,
            first_passage_targets(&admin, &current).await,
        ),
        (
            json!([
                target(&fixture.chapter_a, &a_head, &a),
                target(&fixture.fog, &fog_head, &fog[..1])
            ]),
            json!([target(&fixture.chapter_a, &a_head, &a)]),
        )
    );
}

/// Issue 2651: a change that gives a Block the text that it has opens no suggestion. The result names it, and a call with
/// no other change gets the refusal of a call with no change.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_change_with_the_text_of_its_block_opens_no_suggestion() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let sentences = [storyos_core::PROSE_CHANGE_TEXT, "Wind."];
    let fixture = Fixture::with(&store, &admin, "db7", 0xdb80, &sentences).await;
    let a = fixture.blocks(&admin, &fixture.chapter_a).await;
    let mut calls = Vec::new();
    for (prefix, blocks) in [("c05", a[0].clone()), ("c14", format!("{} {}", a[0], a[1]))] {
        let message = format!("SCRIPT:propose_block {blocks}");
        let run_id = fixture.run(&store, prefix, &message).await;
        complete(&store, &admin, &fixture.scope, &run_id).await;
        let opened: Vec<Value> = (opened_operations(&admin, &run_id).await.iter())
            .map(|operation| operation[2].clone())
            .collect();
        calls.push((propose_edit_calls(&admin, &run_id).await, opened));
    }

    assert_eq!(
        calls,
        [
            (
                vec![refused(
                    0,
                    "same_text",
                    "each change gives its block the text that the block has now"
                )],
                vec![]
            ),
            (
                vec![json!([
                    0,
                    "settled",
                    null,
                    "StoryOS opened the Proposal of change 2 of this call, and it waits for the decision of the author. \
                     StoryOS did not open the other changes, and the author has no suggestion for them: change 1 because \
                     it is the same text."
                ])],
                vec![json!(a[1])]
            ),
        ]
    );
}
