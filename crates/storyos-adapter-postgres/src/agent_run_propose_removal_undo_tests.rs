//! Author Undo of an Acceptance of a Proposal with a removal Operation (ADR 0116), and the
//! Derived Proposal that the Undo places.

use serde_json::{Value, json};
use storyos_application::ProjectScope;
use storyos_core::{
    PROSE_CHANGE_TEXT,
    ProposalOperationKind::{Removal, Replacement},
    SECOND_PROSE_CHANGE_TEXT, TransitionOutcome,
};

use super::removal_tests::{
    REMOVE_LAST, Selection, TOOL_LOOP, accept, acceptance, chapter, chapter_head, proposal_of,
    proposed, read, texts,
};
use crate::shared_tests::agent_run_propose_edit::REVISE;
use crate::shared_tests::agent_run_propose_edit_revise::{CandidateChange, SENTENCES};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_acceptance::advance_chapter_head;
use crate::shared_tests::command_sequence_proposal_undo_chain::undo_call;
use crate::shared_tests::command_sequence_secondary_operation::chapter_blocks;
use crate::shared_tests::command_sequence_support::{run_without_foreign_keys, stores};
use crate::shared_tests::command_sequence_undo::undo;
use crate::statement_cache::Client;

/// Each Proposal of the Project in order: its kind, the closure of its current Revision, and the
/// kind and resolution of each Operation.
async fn proposals(admin: &Client, scope: &ProjectScope) -> Value {
    let row = admin
        .query_one(
            "SELECT COALESCE(jsonb_agg(jsonb_build_array(proposal.kind, revision.closure,
                      (SELECT jsonb_agg(jsonb_build_array(operation.operation_kind,
                                                          operation.resolution)
                                        ORDER BY operation.operation_id)
                         FROM storyos.proposal_operations AS operation
                        WHERE operation.proposal_id = proposal.proposal_id))
                    ORDER BY proposal.proposal_id), '[]')::text
               FROM storyos.proposals AS proposal
               JOIN storyos.proposal_heads AS head USING (owner_user_id, project_id, proposal_id)
               JOIN storyos.proposal_revisions AS revision
                 ON revision.revision_id = head.current_revision_id
              WHERE proposal.project_id = $1::text::uuid",
            &[&scope.project_id.as_ref()],
        )
        .await
        .unwrap();
    serde_json::from_str(row.get(/*idx*/ 0)).unwrap()
}

/// The Author Undo cases of ADR 0116 (decisions 8 and 16 of #2215). Each case gives the
/// outcome of the Undo, the Chapter after it, and each Proposal of the Project.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn author_undo_of_an_acceptance_with_a_removal() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    let mut readers = Vec::new();
    let mut decided = Vec::new();
    let mut reversed = Vec::new();
    // The Chapter has the texts of the first Run, so the second Run removes its Blocks.
    let removes = format!("{REVISE} SCRIPT:remove_locations");
    for (lead, script, case, suffix) in [
        (0x520, REMOVE_LAST, "own", 0x3130),
        (0x528, " SCRIPT:remove_locations", "all", 0x3138),
        (0x530, REMOVE_LAST, "lineage", 0x3140),
        (0x5c8, REMOVE_LAST, "moved", 0x3170),
        (0xaa0, REMOVE_LAST, "earlier", 0x3148),
        (0xb88, REMOVE_LAST, "earlier_moved", 0x3178),
        (
            0xb98,
            " SCRIPT:remove_first_location",
            "placement_gone",
            0x3180,
        ),
        (0xf18, REMOVE_LAST, "derived", 0x3188),
        (0xac8, REMOVE_LAST, "reserved", 0x3190),
        (0xaa8, REMOVE_LAST, "main", 0x3158),
        (
            0x658,
            " SCRIPT:remove_first_location",
            "placement_own",
            0x31d8,
        ),
        (
            0x668,
            " SCRIPT:split_first_remove_last",
            "split_own",
            0x31e0,
        ),
        (
            0xf50,
            " SCRIPT:split_first_remove_last",
            "split_moved",
            0x31e8,
        ),
        (0xf88, REMOVE_LAST, "two_undos", 0x31f0),
        (0x6e8, "", "two_undos_replacements", 0x3168),
        (0xfa8, REMOVE_LAST, "derived_reserved", 0x31f8),
        (0x718, REMOVE_LAST, "member_missing", 0x3108),
        (0x728, REMOVE_LAST, "other_member_missing", 0x3104),
        (0x778, REMOVE_LAST, "members_reordered", 0x310c),
    ] {
        let (mut fixture, run_id, proposal_id) = proposed(&store, &admin, lead, script).await;
        fixture.source_run = run_id;
        let first = match case {
            "earlier" | "earlier_moved" | "derived" | "two_undos" => Selection::Removals,
            "placement_gone" | "placement_own" | "main" | "two_undos_replacements" => {
                Selection::One(0)
            }
            _ => Selection::Each,
        };
        let prior = chapter_head(&admin, &fixture.chapter_id).await;
        assert!(accept(&store, &admin, &fixture, &proposal_id, first, suffix).await);
        let accepted = chapter(&store, &fixture).await;
        if case.starts_with("earlier") || case.starts_with("placement") || case.starts_with("two") {
            let later = Selection::One(1);
            assert!(accept(&store, &admin, &fixture, &proposal_id, later, suffix + 1).await);
        }
        let session = fixture.writer().0;
        let mut head = chapter_head(&admin, &fixture.chapter_id).await;
        fixture.expect_head(head.clone());
        match case {
            "lineage" => {
                fixture.edit_chapter(&store, 2, "Still, ").await;
                let edited = chapter_head(&admin, &fixture.chapter_id).await;
                let call = undo_call(
                    &store,
                    &admin,
                    &fixture.scope,
                    session.as_ref(),
                    &edited,
                    suffix + 3,
                );
                undo(&store, &call.await).await.unwrap();
                head = chapter_head(&admin, &fixture.chapter_id).await;
            }
            "moved" | "earlier_moved" | "placement_gone" => {
                let edited: Vec<_> = (accepted.iter().enumerate())
                    .map(|(index, _)| {
                        (
                            fixture
                                .block(index + usize::from(case == "placement_gone"))
                                .to_owned(),
                            "Later.".to_owned(),
                        )
                    })
                    .collect();
                head = advance_chapter_head(&admin, &head, &edited).await;
            }
            "split_moved" => {
                let blocks = chapter_blocks(&store, &fixture.scope, &fixture.chapter_id).await;
                let edited: Vec<_> = (blocks.into_iter())
                    .map(|(block_id, _)| (block_id, "Later.".to_owned()))
                    .collect();
                head = advance_chapter_head(&admin, &head, &edited).await;
            }
            "two_undos" | "two_undos_replacements" => {
                // The Undo of the second Acceptance opens the Proposal again in a new Revision,
                // so the Undo of the first Acceptance derives a new Proposal.
                let call = undo_call(
                    &store,
                    &admin,
                    &fixture.scope,
                    session.as_ref(),
                    &head,
                    suffix + 3,
                );
                undo(&store, &call.await).await.unwrap();
                head = chapter_head(&admin, &fixture.chapter_id).await;
            }
            "derived" | "derived_reserved" => {
                // As `a_drifted_acceptance_undo_places_a_derived_or_a_reversal_proposal`: a
                // closed lineage of the Proposal derives a new Proposal.
                let closed = format!(
                    "UPDATE storyos.proposal_revisions SET closure = 'withdrawn'
                      WHERE proposal_id = '{proposal_id}'::uuid"
                );
                run_without_foreign_keys(&admin, &closed).await;
                if case == "derived_reserved" {
                    fixture.run(&store, &admin, 2, &removes, Vec::new()).await;
                }
            }
            "reserved" => {
                fixture.run(&store, &admin, 2, &removes, Vec::new()).await;
            }
            "member_missing" | "other_member_missing" | "members_reordered" => {
                // The prior Revision keeps its payload, but its member rows do not agree with it:
                // no row of the removed Block 3 or of the kept Block 1, or Block 1 after Block 3.
                let block = fixture.block(if case == "member_missing" { 3 } else { 1 });
                let change = if case == "members_reordered" {
                    "UPDATE storyos.manuscript_revision_members SET block_order = 1000"
                } else {
                    "DELETE FROM storyos.manuscript_revision_members"
                };
                let changed = format!(
                    "{change} WHERE revision_id = '{prior}'::uuid
                       AND manuscript_block_id = '{block}'::uuid"
                );
                run_without_foreign_keys(&admin, &changed).await;
            }
            _ => {}
        }
        let call = undo_call(
            &store,
            &admin,
            &fixture.scope,
            session.as_ref(),
            &head,
            suffix + 2,
        );
        let outcome = match undo(&store, &call.await).await.unwrap().outcome {
            TransitionOutcome::Applied(_) => "Applied".to_owned(),
            other => format!("{other:?}"),
        };
        observed.push((
            case,
            outcome,
            chapter(&store, &fixture).await,
            proposals(&admin, &fixture.scope).await,
        ));
        if case == "own" {
            // The readers of a reopened removal Operation see it as before the Acceptance.
            fixture.expect_head(chapter_head(&admin, &fixture.chapter_id).await);
            let removal = fixture.candidates(&admin).await[3].clone();
            let prefix = CandidateChange::Prefix("Still, ");
            let edit = (fixture.candidate_edit(&store, &admin, &removal, 3, prefix)).await;
            let effect = store.apply_author_edit(&edit).await.unwrap().effect;
            let again = accept(
                &store,
                &admin,
                &fixture,
                &proposal_id,
                Selection::Each,
                suffix + 4,
            )
            .await;
            readers.push((
                case,
                format!("{effect:?}"),
                again,
                chapter(&store, &fixture).await == accepted,
            ));
        }
        if case == "placement_gone" {
            // The Reversal Proposal is placed on the Block of its own Operation, and its
            // Acceptance gives that Block its prior text.
            let reversal = newest_proposal(&admin, &fixture.scope).await;
            reversed.push(placement(&store, &fixture, &reversal).await);
            let each = Selection::Each;
            let applied = accept(&store, &admin, &fixture, &reversal, each, suffix + 4).await;
            decided.push((case, applied, true, chapter(&store, &fixture).await));
        }
        if case.starts_with("two") {
            // The author decides each Operation: the Derived Proposal, then the rest of the
            // Proposal that opened again. Both Acceptances apply.
            let derived = newest_proposal(&admin, &fixture.scope).await;
            let each = Selection::Each;
            let first = accept(&store, &admin, &fixture, &derived, each, suffix + 4).await;
            let undecided = Selection::Undecided;
            let rest = accept(
                &store,
                &admin,
                &fixture,
                &proposal_id,
                undecided,
                suffix + 5,
            )
            .await;
            decided.push((case, first, rest, chapter(&store, &fixture).await));
        }
        if case == "derived" {
            // The removal of the Derived Proposal is no candidate to edit, and its Acceptance
            // removes the Block again.
            let derived = newest_proposal(&admin, &fixture.scope).await;
            fixture.expect_head(chapter_head(&admin, &fixture.chapter_id).await);
            let removal = (fixture.candidates(&admin).await.into_iter())
                .find(|reference| reference.candidate_target().unwrap().proposal_id == derived)
                .unwrap();
            let prefix = CandidateChange::Prefix("Still, ");
            let edit = (fixture.candidate_edit(&store, &admin, &removal, 3, prefix)).await;
            let effect = store.apply_author_edit(&edit).await.unwrap().effect;
            let again = accept(
                &store,
                &admin,
                &fixture,
                &derived,
                Selection::Each,
                suffix + 4,
            );
            let again = again.await;
            let removed = chapter(&store, &fixture).await.len() == 3;
            readers.push((case, format!("{effect:?}"), again, removed));
        }
    }

    let sentences = |indices: [usize; 3]| texts(&indices.map(|index| (index, SENTENCES[index])));
    let all = texts(&[0, 1, 2, 3].map(|index| (index, SENTENCES[index])));
    let later = |first: usize| texts(&[first, first + 1, first + 2].map(|index| (index, "Later.")));
    let (r, x, p, a) = ("replacement", "removal", "pending", "applied");
    let edit = |closure: &str, operations: Value| json!(["block_edit", closure, operations]);
    let reopened = json!([edit("open", json!([[r, p], [r, p], [r, p], [x, p]]))]);
    let (applied, unavailable) = ("Applied", "Refused(SourceUnavailable)");
    let second_text = SECOND_PROSE_CHANGE_TEXT;
    let expected = [
        ("own", applied, all.clone(), reopened.clone()),
        (
            "all",
            applied,
            all.clone(),
            json!([edit("open", json!([[x, p], [x, p], [x, p], [x, p]]))]),
        ),
        ("lineage", applied, all.clone(), reopened.clone()),
        (
            "moved",
            unavailable,
            later(0),
            json!([edit("open", json!([[r, a], [r, a], [r, a], [x, a]]))]),
        ),
        (
            "earlier",
            applied,
            sentences([0, 1, 2]),
            json!([edit("open", json!([[r, p], [r, p], [r, p], [x, a]]))]),
        ),
        (
            "earlier_moved",
            applied,
            later(0),
            json!([
                edit("open", json!([[r, p], [r, a], [r, p], [x, a]])),
                ["reversal", "open", [[r, p]]]
            ]),
        ),
        (
            "placement_gone",
            applied,
            later(1),
            json!([
                edit("open", json!([[x, a], [r, a], [r, p], [r, p]])),
                ["reversal", "open", [[r, p]]]
            ]),
        ),
        (
            "derived",
            applied,
            all.clone(),
            json!([
                edit("withdrawn", json!([[r, p], [r, p], [r, p], [x, a]])),
                edit("open", json!([[x, p]]))
            ]),
        ),
        (
            "reserved",
            applied,
            all.clone(),
            json!([
                edit("open", json!([[r, a], [r, a], [r, a], [x, a]])),
                edit("open", json!([[x, p], [x, p], [x, p]]))
            ]),
        ),
        ("main", applied, all.clone(), reopened.clone()),
        (
            "placement_own",
            applied,
            sentences([1, 2, 3]),
            json!([edit("open", json!([[x, a], [r, p], [r, p], [r, p]]))]),
        ),
        ("split_own", applied, all.clone(), reopened.clone()),
        (
            "split_moved",
            unavailable,
            [Some(0), None, Some(1), Some(2)]
                .map(|index| (index, "Later.".to_owned()))
                .to_vec(),
            json!([edit("open", json!([[r, a], [r, a], [r, a], [x, a]]))]),
        ),
        (
            "two_undos",
            applied,
            all.clone(),
            json!([
                edit("open", json!([[r, p], [r, p], [r, p], [x, a]])),
                edit("open", json!([[x, p]]))
            ]),
        ),
        (
            "two_undos_replacements",
            applied,
            all.clone(),
            json!([
                edit("open", json!([[r, a], [r, p], [r, p], [r, p]])),
                edit("open", json!([[r, p]]))
            ]),
        ),
        (
            "derived_reserved",
            applied,
            all,
            json!([
                edit("withdrawn", json!([[r, a], [r, a], [r, a], [x, a]])),
                edit("open", json!([[x, p], [x, p], [x, p]]))
            ]),
        ),
        (
            "member_missing",
            unavailable,
            texts(&[(0, PROSE_CHANGE_TEXT), (1, second_text), (2, second_text)]),
            json!([edit("open", json!([[r, a], [r, a], [r, a], [x, a]]))]),
        ),
        (
            "other_member_missing",
            unavailable,
            texts(&[(0, PROSE_CHANGE_TEXT), (1, second_text), (2, second_text)]),
            json!([edit("open", json!([[r, a], [r, a], [r, a], [x, a]]))]),
        ),
        (
            "members_reordered",
            unavailable,
            texts(&[(0, PROSE_CHANGE_TEXT), (1, second_text), (2, second_text)]),
            json!([edit("open", json!([[r, a], [r, a], [r, a], [x, a]]))]),
        ),
    ]
    .map(|(case, outcome, chapter, proposals)| (case, outcome.to_owned(), chapter, proposals));
    assert_eq!(observed, expected);
    // After the Undo, the reopened or derived removal is no candidate to edit, and its Acceptance
    // removes the Block again.
    assert_eq!(
        readers,
        ["own", "derived"].map(|case| (
            case,
            "Refused { reason: TargetMismatch }".to_owned(),
            true,
            true
        ))
    );
    // After the Undo of the removal and of a replacement, the author accepts each Operation
    // again: the Chapter has the accepted text of each Block, and the removed Block is gone.
    let (first, second) = (PROSE_CHANGE_TEXT, SECOND_PROSE_CHANGE_TEXT);
    let replaced = |count: usize| {
        let mut blocks = texts(&[(0, first), (1, second), (2, second), (3, second)]);
        blocks.truncate(count);
        blocks
    };
    assert_eq!(
        decided,
        [
            (
                "placement_gone",
                true,
                true,
                texts(&[(1, SENTENCES[1]), (2, "Later."), (3, "Later.")])
            ),
            ("two_undos", true, true, replaced(3)),
            ("two_undos_replacements", true, true, replaced(4)),
        ]
    );
    // The Reversal Proposal is placed on Block 1 with its text before the Acceptance.
    assert_eq!(
        reversed,
        [(
            Some(1),
            SENTENCES[1].to_owned(),
            Some("valid".to_owned()),
            true
        )]
    );
}

/// Author Undo of the current Acceptance on `head`, and the Chapter Head after it.
async fn undo_on(
    store: &crate::PostgresProjectReader,
    admin: &Client,
    fixture: &crate::shared_tests::agent_run_propose_edit_revise::Fixture,
    head: &str,
    suffix: u16,
) -> String {
    let session = fixture.writer().0;
    let call = undo_call(store, admin, &fixture.scope, session.as_ref(), head, suffix);
    let outcome = undo(store, &call.await).await.unwrap().outcome;
    assert!(
        matches!(outcome, TransitionOutcome::Applied(_)),
        "{outcome:?}"
    );
    chapter_head(admin, &fixture.chapter_id).await
}

/// The newest Proposal of the Project.
pub(super) async fn newest_proposal(admin: &Client, scope: &ProjectScope) -> String {
    admin
        .query_one(
            "SELECT proposal_id::text FROM storyos.proposals
              WHERE project_id = $1::text::uuid ORDER BY proposal_id DESC LIMIT 1",
            &[&scope.project_id.as_ref()],
        )
        .await
        .unwrap()
        .get(/*idx*/ 0)
}

/// The placement of a Proposal as `getProposal` gives it: the index of its Block, its candidate
/// text, the result of its Validation Receipt, and whether the Block, the candidate text, and the
/// comparison are those of its first Operation.
async fn placement(
    store: &crate::PostgresProjectReader,
    fixture: &crate::shared_tests::agent_run_propose_edit_revise::Fixture,
    proposal_id: &str,
) -> (Option<usize>, String, Option<String>, bool) {
    let record = store
        .open_proposal(&fixture.scope, proposal_id)
        .await
        .unwrap()
        .unwrap();
    let first = (record.operations.iter())
        .min_by_key(|operation| operation.operation_id.clone())
        .unwrap();
    let own = first.manuscript_block_id == record.manuscript_block_id
        && first.candidate_text == record.candidate_text
        && (record.revision_comparison.as_ref())
            .is_some_and(|comparison| comparison.operation_id == first.operation_id);
    (
        super::removal_tests::index(fixture, &record.manuscript_block_id),
        record.candidate_text,
        record.validation_receipt_result,
        own,
    )
}

/// A Derived Proposal of an ordered Proposal keeps the order only among its own Operations, so
/// the author can accept it, and an Operation before its predecessor is refused. Its placement is
/// the Block of its first Operation, and its candidate text is the candidate of that Operation.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_derived_proposal_of_an_ordered_proposal_can_be_accepted() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    for (lead, script, case, suffix) in [
        (0xb08, "", "replacement", 0x31a0),
        (0xb28, REMOVE_LAST, "removal", 0x31b0),
        (0x708, REMOVE_LAST, "two_copied", 0x3114),
    ] {
        let script = format!(" Keep them in order.{script}");
        let (mut fixture, run_id, proposal_id) = proposed(&store, &admin, lead, &script).await;
        fixture.source_run = run_id;
        // The first Acceptance applies the Operations before the last one of the Derived
        // Proposal, and a closed lineage of the Proposal derives a new Proposal (as
        // `a_drifted_acceptance_undo_places_a_derived_or_a_reversal_proposal`).
        // Row `two_copied`: the Derived Proposal copies Operations 2 and 3.
        let (before, later) = match case {
            "replacement" => (Selection::Before(1), Selection::One(1)),
            "removal" => (Selection::Before(3), Selection::One(3)),
            _ => (Selection::Before(2), Selection::Undecided),
        };
        assert!(accept(&store, &admin, &fixture, &proposal_id, before, suffix).await);
        assert!(accept(&store, &admin, &fixture, &proposal_id, later, suffix + 1).await);
        let head = chapter_head(&admin, &fixture.chapter_id).await;
        let closed = format!(
            "UPDATE storyos.proposal_revisions SET closure = 'withdrawn'
              WHERE proposal_id = '{proposal_id}'::uuid"
        );
        run_without_foreign_keys(&admin, &closed).await;
        undo_on(&store, &admin, &fixture, &head, suffix + 2).await;
        let derived = newest_proposal(&admin, &fixture.scope).await;
        let operations = read(&store, &fixture, &derived).await.1;
        let placement = placement(&store, &fixture, &derived).await;
        // The second copied Operation needs the first one.
        let out_of_order = if case == "two_copied" {
            let one = Selection::One(1);
            let refused = acceptance(&store, &admin, &fixture, &derived, one, suffix + 3).await;
            Some(format!("{:?}", refused.outcome))
        } else {
            None
        };
        let applied = accept(
            &store,
            &admin,
            &fixture,
            &derived,
            Selection::Each,
            suffix + 10,
        )
        .await;
        observed.push((
            case,
            operations,
            placement,
            out_of_order,
            applied,
            chapter(&store, &fixture).await,
        ));
    }

    let (first, second) = (PROSE_CHANGE_TEXT, SECOND_PROSE_CHANGE_TEXT);
    let pending = "pending".to_owned();
    let passed = Some("valid".to_owned());
    let (one, two, three) = (Some(1), Some(2), Some(3));
    let removal = (Removal, three, String::new(), pending.clone());
    let expected = [
        (
            "replacement",
            vec![(Replacement, one, second.to_owned(), pending.clone())],
            (one, second.to_owned(), passed.clone(), true),
            None,
            true,
            texts(&[
                (0, first),
                (1, second),
                (2, SENTENCES[2]),
                (3, SENTENCES[3]),
            ]),
        ),
        (
            "removal",
            vec![removal.clone()],
            (three, String::new(), passed.clone(), true),
            None,
            true,
            texts(&[(0, first), (1, second), (2, second)]),
        ),
        (
            "two_copied",
            vec![(Replacement, two, second.to_owned(), pending), removal],
            (two, second.to_owned(), passed, true),
            Some("Refused(MissingRequiredDependencies)".to_owned()),
            true,
            texts(&[(0, first), (1, second), (2, second)]),
        ),
    ];
    assert_eq!(observed, expected);
}

/// When the placement Block of a Proposal with replacements only left the prior Revision of the
/// Acceptance or the current Head, Author Undo places the Reversal Proposal on the Block of its
/// own Operation, and its Acceptance gives that Block its prior text. Before #2216 the Undo
/// failed with `BindingConflict`.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_reversal_proposal_is_placed_on_its_own_operation() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    for (lead, case, suffix) in [(0xb38, "head", 0x31c0), (0xb40, "prior", 0x31c8)] {
        let (mut fixture, run_id, proposal_id) = proposed(&store, &admin, lead, "").await;
        fixture.source_run = run_id;
        let without_block_0 = |text: &str| {
            (1..SENTENCES.len())
                .map(|index| (fixture.block(index).to_owned(), text.to_owned()))
                .collect::<Vec<_>>()
        };
        // Operation 0 is on the placement Block 0.
        assert!(
            accept(
                &store,
                &admin,
                &fixture,
                &proposal_id,
                Selection::One(0),
                suffix
            )
            .await
        );
        if case == "prior" {
            // The placement Block leaves before the second Acceptance.
            let head = chapter_head(&admin, &fixture.chapter_id).await;
            advance_chapter_head(&admin, &head, &without_block_0("Earlier.")).await;
        }
        let one = Selection::One(1);
        assert!(accept(&store, &admin, &fixture, &proposal_id, one, suffix + 1).await);
        let head = chapter_head(&admin, &fixture.chapter_id).await;
        let head = advance_chapter_head(&admin, &head, &without_block_0("Later.")).await;
        let session = fixture.writer().0;
        let call = undo_call(
            &store,
            &admin,
            &fixture.scope,
            session.as_ref(),
            &head,
            suffix + 2,
        );
        let outcome = match undo(&store, &call.await).await.unwrap().outcome {
            TransitionOutcome::Applied(_) => "Applied".to_owned(),
            other => format!("{other:?}"),
        };
        let undone = proposals(&admin, &fixture.scope).await;
        let reversal = newest_proposal(&admin, &fixture.scope).await;
        let placed = placement(&store, &fixture, &reversal).await;
        let each = Selection::Each;
        let applied = accept(&store, &admin, &fixture, &reversal, each, suffix + 3).await;
        observed.push((
            case,
            outcome,
            undone,
            placed,
            applied,
            chapter(&store, &fixture).await,
        ));
    }

    // The Reversal is placed on Block 1 with its text before the second Acceptance, and gives
    // Block 1 that text.
    let reversed = |text| texts(&[(1, text), (2, "Later."), (3, "Later.")]);
    let (r, p, a) = ("replacement", "pending", "applied");
    let undone = json!([
        ["block_edit", "open", [[r, a], [r, a], [r, p], [r, p]]],
        ["reversal", "open", [[r, p]]]
    ]);
    let applied = "Applied".to_owned();
    let placed = |text: &str| (Some(1), text.to_owned(), Some("valid".to_owned()), true);
    assert_eq!(
        observed,
        [
            (
                "head",
                applied.clone(),
                undone.clone(),
                placed(SENTENCES[1]),
                true,
                reversed(SENTENCES[1])
            ),
            (
                "prior",
                applied,
                undone,
                placed("Earlier."),
                true,
                reversed("Earlier.")
            ),
        ]
    );
}

/// The explanation of each Operation, in the order of the Operation IDs.
async fn explanations(
    store: &crate::PostgresProjectReader,
    fixture: &crate::shared_tests::agent_run_propose_edit_revise::Fixture,
    proposal_id: &str,
) -> Vec<String> {
    let record = store
        .open_proposal(&fixture.scope, proposal_id)
        .await
        .unwrap()
        .unwrap();
    let mut operations = record.operations;
    operations.sort_by(|left, right| left.operation_id.cmp(&right.operation_id));
    operations
        .into_iter()
        .map(|operation| operation.explanation)
        .collect()
}

/// `getProposal` gives the explanation of the latest settled Decision that records each Operation:
/// the call that opened it, the growth that joined it, or the revision, by the order of the
/// Proposal Revisions and not of the Model Attempt IDs, and in one Revision by the later Decision
/// of its Run. A Derived copy has the explanation of its source Operation, and a Reversal Proposal
/// has none. The earlier stored form
/// `decision.locations` gives its explanation, and a Decision with no locations gives none.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn get_proposal_gives_the_explanation_of_each_operation() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let mut observed = Vec::new();
    // A removal opened by a call.
    let (fixture, call_run, proposal_id) = proposed(&store, &admin, 0x788, REMOVE_LAST).await;
    observed.push(("call", explanations(&store, &fixture, &proposal_id).await));
    // A later Decision of the same Run records the same Revision. Its attempt has the smaller ID.
    let later_decision = format!(
        "INSERT INTO storyos.model_attempts
           SELECT owner_user_id, project_id, run_id, '00000000-0000-7000-8000-0000000000aa',
                  destination_attempt_id, outbound_disclosure_event_id, destination_context_manifest_id,
                  outbound_disclosure_manifest_id, wire_payload_projection_id, model_invocation_id, conversation_id, decision_id,
                  continuation_binding_id, dispatch_state,
                  jsonb_set(payload, '{{proposed_edit,locations}}',
                    (SELECT jsonb_agg(jsonb_set(item, '{{explanation}}', '\"Later decision.\"'))
                       FROM jsonb_array_elements(payload #> '{{proposed_edit,locations}}') AS item)),
                  attempt_role, decision_position + 1000
             FROM storyos.model_attempts
            WHERE run_id = '{call_run}'::uuid AND payload #> '{{proposed_edit,locations}}' IS NOT NULL
            ORDER BY decision_position DESC LIMIT 1"
    );
    run_without_foreign_keys(&admin, &later_decision).await;
    observed.push((
        "later Decision",
        explanations(&store, &fixture, &proposal_id).await,
    ));
    // A removal that a growth joins to a revised candidate.
    let fixture = crate::shared_tests::agent_run_propose_edit_revise::Fixture::new(
        &store, &admin, 0x7a8, TOOL_LOOP,
    )
    .await;
    // Another Project of the same User does not read the first Proposal.
    let elsewhere = store.open_proposal(&fixture.scope, &proposal_id).await;
    assert_eq!(elsewhere.unwrap(), None);
    let mut references = fixture.candidates(&admin).await;
    references.insert(0, fixture.chapter_text(1, 2));
    let message = format!("{REVISE} SCRIPT:grow_mixed");
    let revision_run = fixture.run(&store, &admin, 2, &message, references).await;
    let proposal_id = proposal_of(&admin, &fixture.source_run).await;
    observed.push(("growth", explanations(&store, &fixture, &proposal_id).await));
    // The same, when the attempt of the revision has the smallest ID.
    let smallest = format!(
        "UPDATE storyos.model_attempts SET model_attempt_id = '00000000-0000-7000-8000-000000000001'
          WHERE run_id = '{revision_run}'::uuid AND payload ? 'proposed_edit'"
    );
    run_without_foreign_keys(&admin, &smallest).await;
    observed.push((
        "growth, smallest ID",
        explanations(&store, &fixture, &proposal_id).await,
    ));
    // A Derived copy of the removal.
    let (mut fixture, run_id, proposal_id) = proposed(&store, &admin, 0x7b8, REMOVE_LAST).await;
    fixture.source_run = run_id;
    assert!(
        accept(
            &store,
            &admin,
            &fixture,
            &proposal_id,
            Selection::Removals,
            0x15a0
        )
        .await
    );
    let head = chapter_head(&admin, &fixture.chapter_id).await;
    let closed = format!(
        "UPDATE storyos.proposal_revisions SET closure = 'withdrawn'
          WHERE proposal_id = '{proposal_id}'::uuid"
    );
    run_without_foreign_keys(&admin, &closed).await;
    undo_on(&store, &admin, &fixture, &head, 0x15a1).await;
    let derived = newest_proposal(&admin, &fixture.scope).await;
    observed.push(("derived", explanations(&store, &fixture, &derived).await));
    // A Reversal Proposal of a replacement.
    let (mut fixture, run_id, proposal_id) = proposed(&store, &admin, 0x7c8, "").await;
    fixture.source_run = run_id;
    assert!(
        accept(
            &store,
            &admin,
            &fixture,
            &proposal_id,
            Selection::One(0),
            0x15a2
        )
        .await
    );
    let head = chapter_head(&admin, &fixture.chapter_id).await;
    let later = [(fixture.block(0).to_owned(), "Later.".to_owned())];
    let head = advance_chapter_head(&admin, &head, &later).await;
    undo_on(&store, &admin, &fixture, &head, 0x15a3).await;
    let reversal = newest_proposal(&admin, &fixture.scope).await;
    observed.push(("reversal", explanations(&store, &fixture, &reversal).await));
    // The earlier stored form, and then a Decision with no locations.
    let (fixture, run_id, proposal_id) = proposed(&store, &admin, 0x818, REMOVE_LAST).await;
    let earlier_form = format!(
        "UPDATE storyos.model_attempts
            SET payload = jsonb_set(payload, '{{decision}}', COALESCE(payload -> 'decision', '{{}}')
                  || jsonb_build_object('locations', payload #> '{{proposed_edit,locations}}'))
                  #- '{{proposed_edit,locations}}'
          WHERE run_id = '{run_id}'::uuid AND payload #> '{{proposed_edit,locations}}' IS NOT NULL"
    );
    run_without_foreign_keys(&admin, &earlier_form).await;
    observed.push((
        "earlier form",
        explanations(&store, &fixture, &proposal_id).await,
    ));
    let none = format!(
        "UPDATE storyos.model_attempts SET payload = payload #- '{{decision,locations}}'
          WHERE run_id = '{run_id}'::uuid"
    );
    run_without_foreign_keys(&admin, &none).await;
    observed.push(("older", explanations(&store, &fixture, &proposal_id).await));

    let first = "Preserve the narrator voice in the first passage.".to_owned();
    let second = "Keep the second passage consistent with the narrator voice.".to_owned();
    let call = vec![first, second.clone(), second.clone(), second.clone()];
    // The revised Operation has the explanation of its latest Decision, the revision.
    let revised = "Revise the selected candidate under the new author instruction.";
    let joined = "Join this block to the revised passage.";
    assert_eq!(
        observed,
        [
            ("call", call.clone()),
            ("later Decision", vec!["Later decision.".to_owned(); 4]),
            (
                "growth",
                vec![revised.to_owned(), joined.to_owned(), joined.to_owned()]
            ),
            (
                "growth, smallest ID",
                vec![revised.to_owned(), joined.to_owned(), joined.to_owned()]
            ),
            ("derived", vec![second]),
            ("reversal", vec![String::new()]),
            ("earlier form", call),
            ("older", vec![String::new(); 4]),
        ]
    );
}
