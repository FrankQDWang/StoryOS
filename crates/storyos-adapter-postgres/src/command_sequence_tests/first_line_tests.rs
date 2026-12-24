//! The first line of a paragraph through the store: the edit, the open candidate, the read, Author
//! Undo, and Accept (ADR 0126).

use storyos_application::{
    AuthorEditSettlementEffect, ChapterId, EditorSessionId, ExportHumanReadableManuscriptInput,
    IssueProjectCommandChallenge, OpenChapter, ProjectScope, ReadableExportExtent, UndoEditor,
    UndoLatestAuthorActionInput, UpdateProjectInput, VerifiedExportArchive,
    claim_next_archive_export, complete_archive_export, get_verified_export_archive,
    issue_project_command_challenge, open_chapter, open_project,
};
use storyos_core::{
    AuthorEditConflict, AuthorEditPrimitive, AuthorEditUnit, FirstLine, ManuscriptBlock,
    ManuscriptBlockKind, SelectionSnapshot, TransitionOutcome, project_export_table_path,
};

use crate::PostgresProjectReader;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_acceptance::{
    ACCEPT_PROPOSAL, accept_proposal, acceptable_proposal_with, advance_chapter_head_with,
};
use crate::shared_tests::command_sequence_project_session::UPDATE_PROJECT;
use crate::shared_tests::command_sequence_replay::move_to_earlier_base;
use crate::shared_tests::command_sequence_secondary_operation::{
    TwoOperationProposal, one_operation_proposal,
};
use crate::shared_tests::command_sequence_support::{Route, issued, stores};
use crate::shared_tests::command_sequence_undo::{
    edit_in_chapter_of, issued_undo, latest_forward, resulting_revision, session_chapter_head, undo,
};
use crate::shared_tests::create_volume_authority::{NamedEdit, adjusted_edit_command};
use crate::shared_tests::project_archive_build::{export_command, zip_store_files};
use crate::statement_cache::Client;

const READABLE_EXPORT: Route = Route {
    kind: storyos_contracts::CommandKind::ExportHumanReadableManuscript,
    method: storyos_contracts::EXPORT_HUMAN_READABLE_MANUSCRIPT_METHOD,
    path: storyos_contracts::EXPORT_HUMAN_READABLE_MANUSCRIPT_PATH,
    schema: storyos_contracts::EXPORT_HUMAN_READABLE_MANUSCRIPT_REQUEST_SCHEMA_ID,
};

/// The Blocks of a new read of one Chapter.
pub(super) async fn read_blocks(
    store: &PostgresProjectReader,
    scope: &ProjectScope,
    chapter_id: &str,
) -> Vec<ManuscriptBlock> {
    let OpenChapter::Found(opened) =
        open_chapter(store, scope, &ChapterId::new(chapter_id.to_owned()))
            .await
            .unwrap()
    else {
        panic!("the Chapter must open");
    };
    opened.chapter.blocks
}

fn first_lines(blocks: &[ManuscriptBlock]) -> Vec<(String, Option<FirstLine>)> {
    blocks
        .iter()
        .map(|block| (block.manuscript_block_id.clone(), block.first_line))
        .collect()
}

/// The first-line edit of Block `block` of the fixture to `first_line`.
async fn set_first_line(
    store: &PostgresProjectReader,
    proposal: &TwoOperationProposal,
    (block, first_line): (usize, FirstLine),
    suffix: u16,
    local_intent_sequence: u64,
) -> AuthorEditSettlementEffect {
    let block_id = proposal.operations[block].1.clone();
    let command = adjusted_edit_command(
        store,
        &proposal.scope,
        NamedEdit {
            editor_session_id: &proposal.editor_session_id,
            chapter_id: &proposal.chapter_id,
            expected_revision_id: &proposal.chapter_revision_id,
            suffix: &format!("{suffix:04x}"),
            local_intent_sequence,
            text: "",
            proposal_target: None,
        },
        |command| {
            command.observed_ownership_partition = "authoritative".to_owned();
            command.expected_proposal_head_revision_ids = Vec::new();
            command.author_edit_units = vec![AuthorEditUnit {
                normalized_primitives: vec![AuthorEditPrimitive::SetFirstLine {
                    manuscript_block_id: block_id,
                    first_line: Some(first_line),
                }],
                selection_snapshot: SelectionSnapshot {
                    coordinate_profile: storyos_core::UTF16_COORDINATE_PROFILE.to_owned(),
                    from: 0,
                    to: 0,
                },
            }];
        },
    )
    .await;
    store.apply_author_edit(&command).await.unwrap().effect
}

/// Changes the default first line of the Project to `flush`.
async fn set_default_flush(
    store: &PostgresProjectReader,
    admin: &Client,
    scope: &ProjectScope,
    suffix: u16,
) {
    let project = admin
        .query_one(
            "SELECT title, revision::text FROM storyos.projects
              WHERE project_id = $1::text::uuid",
            &[&scope.project_id.as_ref()],
        )
        .await
        .unwrap();
    let change = issued(
        store,
        scope,
        suffix,
        &UPDATE_PROJECT,
        UpdateProjectInput {
            title: project.get(/*idx*/ 0),
            expected_revision: project.get::<_, String>(/*idx*/ 1).parse().unwrap(),
            listing: None,
            paragraph_first_line: Some(FirstLine::Flush),
        },
    )
    .await;
    assert!(matches!(
        store
            .update_project(&change.envelope, &change.input)
            .await
            .unwrap()
            .outcome,
        TransitionOutcome::Applied(_)
    ));
}

/// The stored payload and the digest of its envelope for one Chapter Revision.
async fn stored_payload(admin: &Client, revision_id: &str) -> (String, String) {
    let row = admin
        .query_one(
            "SELECT convert_from(payload.canonical_bytes, 'UTF8'), envelope.payload_digest
               FROM storyos.authoritative_revisions AS revision
               JOIN storyos.authoritative_payloads AS payload
                 ON payload.payload_id = revision.payload_id
               JOIN storyos.authoritative_revision_envelopes AS envelope
                 ON envelope.revision_id = revision.revision_id
              WHERE revision.revision_id = $1::text::uuid",
            &[&revision_id],
        )
        .await
        .unwrap();
    (row.get(/*idx*/ 0), row.get(/*idx*/ 1))
}

/// The first-line edit of a Block that an open candidate reserves conflicts and changes nothing.
/// The edit of another Block applies: the read gives the value, the stored payload has it, and one
/// Author Undo gives the earlier Revision back with no value.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_first_line_edit_conflicts_on_a_reserved_block_and_one_undo_takes_it_back() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let proposal = one_operation_proposal(&store, &admin, /*base*/ 0x1e80).await;
    let before = read_blocks(&store, &proposal.scope, &proposal.chapter_id).await;

    let reserved = set_first_line(&store, &proposal, (0, FirstLine::Flush), 0x1e89, 3).await;
    let after_conflict = read_blocks(&store, &proposal.scope, &proposal.chapter_id).await;
    let applied = set_first_line(&store, &proposal, (1, FirstLine::Flush), 0x1e8a, 4).await;
    let AuthorEditSettlementEffect::AuthoritativeApplied { blocks, .. } = applied else {
        panic!("the edit of the unreserved Block must apply, got {applied:?}");
    };
    let read = read_blocks(&store, &proposal.scope, &proposal.chapter_id).await;
    let edited_head = session_chapter_head(&admin, &proposal.editor_session_id).await;
    let (stored, digest) = stored_payload(&admin, &edited_head).await;

    let call = issued_undo(
        &store,
        &proposal.scope,
        /*suffix*/ 0x1e8b,
        UndoLatestAuthorActionInput {
            editor: Some(UndoEditor {
                editor_session_id: EditorSessionId::new(proposal.editor_session_id.clone()),
                expected_authoritative_revision_id: edited_head.clone(),
            }),
            expected_author_undo_frontier_sequence: latest_forward(&admin, &proposal.scope).await,
        },
    )
    .await;
    let undone = undo(&store, &call).await.unwrap().outcome;
    let after_undo = read_blocks(&store, &proposal.scope, &proposal.chapter_id).await;

    let mut wanted = first_lines(&before);
    wanted[1].1 = Some(FirstLine::Flush);
    assert_eq!(
        (
            reserved,
            first_lines(&after_conflict),
            first_lines(&blocks),
            first_lines(&read),
            stored.contains(r#""first_line":"flush""#),
            digest == crate::author_edit::sha256_hex(stored.as_bytes()),
            matches!(undone, TransitionOutcome::Applied(_)),
            after_undo,
        ),
        (
            AuthorEditSettlementEffect::Conflicted {
                reason: AuthorEditConflict::ProposalHeadPresent,
                current_authoritative_revision_id: proposal.chapter_revision_id.clone(),
            },
            first_lines(&before),
            wanted.clone(),
            wanted,
            true,
            true,
            true,
            before,
        )
    );
}

/// A Revision with no first line that the store writes now has the bytes and the digest of the
/// rule before ADR 0126: its Blocks write back to the same bytes, and the envelope digest is the
/// digest of those bytes.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_written_revision_with_no_first_line_keeps_the_bytes_and_the_digest_of_before() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let proposal = one_operation_proposal(&store, &admin, /*base*/ 0x2380).await;
    let edited = crate::shared_tests::command_sequence_secondary_operation::edit_block(
        &store,
        &proposal,
        /*block*/ 1,
        /*suffix*/ 0x2389,
        /*local_intent_sequence*/ 3,
        Vec::new(),
    )
    .await;
    assert!(matches!(
        edited.effect,
        AuthorEditSettlementEffect::AuthoritativeApplied { .. }
    ));
    let head = session_chapter_head(&admin, &proposal.editor_session_id).await;
    let (stored, digest) = stored_payload(&admin, &head).await;
    let blocks = read_blocks(&store, &proposal.scope, &proposal.chapter_id).await;
    assert!(blocks.iter().all(|block| block.first_line.is_none()));
    assert!(!stored.contains("first_line"));
    assert_eq!(
        crate::manuscript_block::persist_canonical_bytes(&blocks),
        stored
    );
    assert_eq!(digest, crate::author_edit::sha256_hex(stored.as_bytes()));
}

/// An Acceptance keeps the first line of the Block that it changes, and each new Block of the
/// candidate has none. Author Undo of the Acceptance gives the value of the earlier Revision back.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_acceptance_keeps_the_first_line_of_its_target_and_a_new_block_has_none() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let (scope, mut input, _chapter_a_head) =
        acceptable_proposal_with(&store, &admin, /*base*/ 0x2680, "One.\nTwo.").await;
    let row = admin
        .query_one(
            "SELECT manuscript_block_id::text, chapter_id::text FROM storyos.proposals
              WHERE proposal_id = $1::text::uuid",
            &[&input.proposal_id],
        )
        .await
        .unwrap();
    let (target, chapter_id): (String, String) = (row.get(/*idx*/ 0), row.get(/*idx*/ 1));
    move_to_earlier_base(&admin, &input).await;
    input.expected_authoritative_revision_id = advance_chapter_head_with(
        &admin,
        &input.expected_authoritative_revision_id,
        &[ManuscriptBlock {
            manuscript_block_id: target.clone(),
            block_kind: ManuscriptBlockKind::Paragraph,
            text: "Author text".to_owned(),
            first_line: Some(FirstLine::Flush),
        }],
    )
    .await;
    let prior = read_blocks(&store, &scope, &chapter_id).await;
    let call = issued(&store, &scope, 0x2689, &ACCEPT_PROPOSAL, input).await;
    let TransitionOutcome::Applied(_) = accept_proposal(&store, &call).await.unwrap().outcome
    else {
        panic!("the Acceptance must apply");
    };
    let accepted = read_blocks(&store, &scope, &chapter_id).await;
    let resulting = resulting_revision(&admin, &call.envelope.ids.receipt_id).await;
    // The writer Editor Session edits the accepted Chapter, as an author who accepts in the
    // Chapter does.
    edit_in_chapter_of(&admin, call.input.editor_session_id.as_ref(), &resulting).await;
    let undo_call = issued_undo(
        &store,
        &scope,
        /*suffix*/ 0x268a,
        UndoLatestAuthorActionInput {
            editor: Some(UndoEditor {
                editor_session_id: call.input.editor_session_id.clone(),
                expected_authoritative_revision_id: resulting.clone(),
            }),
            expected_author_undo_frontier_sequence: latest_forward(&admin, &scope).await,
        },
    )
    .await;
    let undone = undo(&store, &undo_call).await.unwrap().outcome;

    assert_eq!(accepted.len(), 2);
    assert_eq!(
        (
            first_lines(&accepted),
            matches!(undone, TransitionOutcome::Applied(_)),
            first_lines(&read_blocks(&store, &scope, &chapter_id).await),
        ),
        (
            vec![
                (target.clone(), Some(FirstLine::Flush)),
                (accepted[1].manuscript_block_id.clone(), None),
            ],
            true,
            first_lines(&prior),
        )
    );
}

/// The Project Export Archive keeps the default of the Project and the first line of a paragraph:
/// the rows of the archive give both back to the store.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_export_archive_keeps_the_default_and_the_first_line_in_a_round_trip() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let proposal = one_operation_proposal(&store, &admin, /*base*/ 0x2a80).await;
    let applied = set_first_line(&store, &proposal, (1, FirstLine::Flush), 0x2a89, 3).await;
    assert!(matches!(
        applied,
        AuthorEditSettlementEffect::AuthoritativeApplied { .. }
    ));
    let scope = proposal.scope.clone();
    set_default_flush(&store, &admin, &scope, 0x2a8a).await;
    let written = read_blocks(&store, &scope, &proposal.chapter_id).await;

    let (export, input) = export_command(&scope, "f7");
    issue_project_command_challenge(
        &store,
        &IssueProjectCommandChallenge {
            binding: export.challenge_binding.clone(),
            nonce: "nonce-export-first-line".to_owned(),
            nonce_digest: export.nonce_digest.clone(),
            earlier_revision_nonces: Vec::new(),
        },
    )
    .await
    .unwrap();
    store.export_project_archive(&export, &input).await.unwrap();
    let claimed = claim_next_archive_export(&store)
        .await
        .unwrap()
        .expect("the admitted archive must be claimable");
    complete_archive_export(&store, &claimed).await.unwrap();
    let VerifiedExportArchive::Ready(zip_bytes) =
        get_verified_export_archive(&store, &scope, &input.export_id)
            .await
            .unwrap()
    else {
        panic!("Project Export must return verified ZIP bytes");
    };
    let files = zip_store_files(&zip_bytes);
    let rows = |table: &str| -> String {
        let path = project_export_table_path(table);
        let (_, bytes) = files
            .iter()
            .find(|(file, _)| file == &path)
            .unwrap_or_else(|| panic!("the archive must hold {path}"));
        String::from_utf8(bytes.clone()).unwrap()
    };

    // The round trip: the store forgets both values, and the rows of the archive give them back.
    let head = session_chapter_head(&admin, &proposal.editor_session_id).await;
    admin
        .batch_execute(&format!(
            "UPDATE storyos.projects SET paragraph_first_line = 'indented'
              WHERE project_id = '{project}'::uuid;
             UPDATE storyos.projects AS project
                SET paragraph_first_line = archived.paragraph_first_line
               FROM jsonb_populate_recordset(NULL::storyos.projects, $archived${projects}$archived$)
                    AS archived
              WHERE project.project_id = archived.project_id;
             UPDATE storyos.authoritative_payloads SET canonical_bytes = convert_to('', 'UTF8')
              WHERE payload_id = (SELECT payload_id FROM storyos.authoritative_revisions
                                   WHERE revision_id = '{head}'::uuid);
             UPDATE storyos.authoritative_payloads AS payload
                SET canonical_bytes = archived.canonical_bytes
               FROM jsonb_populate_recordset(NULL::storyos.authoritative_payloads,
                                             $archived${payloads}$archived$) AS archived
              WHERE payload.payload_id = archived.payload_id;",
            project = scope.project_id.as_ref(),
            projects = rows("projects"),
            payloads = rows("authoritative_payloads"),
        ))
        .await
        .unwrap();
    let opened = open_project(&store, &scope)
        .await
        .unwrap()
        .expect("the Project must open");
    assert_eq!(
        (
            opened.paragraph_first_line,
            first_lines(&read_blocks(&store, &scope, &proposal.chapter_id).await),
        ),
        (FirstLine::Flush, first_lines(&written))
    );
    assert_eq!(written[1].first_line, Some(FirstLine::Flush));
}

/// The readable export pins the body of a Chapter with the stored first lines and the stored
/// default (ADR 0127): with the default `flush`, a paragraph with its own `indented` starts with
/// two U+3000 characters, and a paragraph with no value starts with none.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_readable_export_pins_the_stored_first_lines_and_the_stored_default() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let proposal = one_operation_proposal(&store, &admin, /*base*/ 0x2b80).await;
    let applied = set_first_line(&store, &proposal, (1, FirstLine::Indented), 0x2b89, 3).await;
    assert!(matches!(
        applied,
        AuthorEditSettlementEffect::AuthoritativeApplied { .. }
    ));
    let scope = proposal.scope.clone();
    set_default_flush(&store, &admin, &scope, 0x2b8a).await;
    let blocks = read_blocks(&store, &scope, &proposal.chapter_id).await;
    let export = issued(
        &store,
        &scope,
        /*suffix*/ 0x2b8b,
        &READABLE_EXPORT,
        ExportHumanReadableManuscriptInput {
            export_id: uuid::Uuid::now_v7().to_string(),
            extent: ReadableExportExtent::EachChapter,
        },
    )
    .await;
    store
        .export_human_readable_manuscript(&export.envelope, &export.input)
        .await
        .unwrap();
    let facts: String = admin
        .query_one(
            "SELECT facts::text FROM storyos.pinned_export_sources WHERE export_id = $1::text::uuid",
            &[&export.input.export_id],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0);
    let facts: serde_json::Value = serde_json::from_str(&facts).unwrap();
    let bodies = facts["volumes"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|volume| volume["chapters"].as_array().unwrap().iter())
        .map(|chapter| chapter["body"].as_str().unwrap().to_owned())
        .collect::<Vec<_>>();

    assert_eq!(
        (
            first_lines(&blocks)
                .into_iter()
                .map(|(_, value)| value)
                .collect::<Vec<_>>(),
            bodies.contains(&format!(
                "{}\n\u{3000}\u{3000}{}",
                blocks[0].text, blocks[1].text
            ))
        ),
        (vec![None, Some(FirstLine::Indented)], true),
        "{bodies:?}"
    );
}
