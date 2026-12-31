//! The decisions of the author about a replacement suggestion (ADR 0170): the refusal and its Undo, the
//! choice of one place, a new version of the turn, and the section of the next request.

use serde_json::{Value, json};
use storyos_application::{
    AgentRunReadSelection, EditorSessionId, ReplaceAllMatchesInput, ReplacementSource, RunPlace,
    UndoEditor, UndoLatestAuthorActionInput,
};
use storyos_contracts::AgentRunResultInspect;
use storyos_core::{
    AuthorEditPrimitive, AuthorEditUnit, ChooseReplacementPlaceConflict,
    ChooseReplacementPlaceNoEffect, ReplacementDecisionRefusal, ReplacementPair, SelectionSnapshot,
    TransitionOutcome, UTF16_COORDINATE_PROFILE,
};

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_finish_rule::complete;
use crate::shared_tests::agent_run_propose_replacement::{
    BOAT, CHOOSE_REPLACEMENT_PLACE, NEXT_COMMAND, REFUSE_REPLACEMENT, Suggested, suggestion,
};
use crate::shared_tests::agent_run_read_chapter::read_head;
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::command_sequence_replace::{REPLACE_ALL_MATCHES, replace_all_matches};
use crate::shared_tests::command_sequence_secondary_operation::chapter_blocks;
use crate::shared_tests::command_sequence_support::{issued, run_without_foreign_keys, stores};
use crate::shared_tests::command_sequence_undo::{issued_undo, latest_forward};
use crate::shared_tests::create_volume_authority::{NamedEdit, adjusted_edit_command};
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::model_gateway::Admission;
use crate::shared_tests::test_leads::block_suffix;
use crate::statement_cache::Client;

/// The suggestion, and the number of the last command on its Project.
struct Card {
    store: PostgresProjectReader,
    admin: Client,
    suggested: Suggested,
    base: u16,
    /// One item for each command that `next_suffix` gave.
    issued: Vec<()>,
}

impl std::ops::Deref for Card {
    type Target = Suggested;

    fn deref(&self) -> &Suggested {
        &self.suggested
    }
}

impl Card {
    async fn new(leads: [&str; 2], base: u16) -> Self {
        let (store, admin) = stores().await;
        let suggested = suggestion(&store, &admin, leads, base).await;
        Self {
            store,
            admin,
            suggested,
            base,
            issued: Vec::new(),
        }
    }

    fn next_suffix(&mut self) -> u16 {
        let index = u16::try_from(self.issued.len()).unwrap();
        self.issued.push(());
        block_suffix(self.base, NEXT_COMMAND + index)
    }

    async fn refuse(&mut self) -> Option<ReplacementDecisionRefusal> {
        let input = self.refusal();
        let suffix = self.next_suffix();
        let call = issued(&self.store, &self.scope, suffix, &REFUSE_REPLACEMENT, input).await;
        let settle = || self.store.refuse_replacement(&call.envelope, &call.input);
        let first = settle().await.unwrap().outcome;
        assert_eq!(settle().await.unwrap().outcome, first, "an exact retry");
        match first {
            TransitionOutcome::Applied(_) => None,
            TransitionOutcome::Refused(reason) => Some(reason),
            TransitionOutcome::NoEffect(reason) | TransitionOutcome::Conflicted(reason) => {
                match reason {}
            }
        }
    }

    /// The label of the outcome of the choice of the place `place` of the paragraph with `text`.
    async fn choose(&mut self, text: &str, place: usize, change: bool) -> &'static str {
        let input = self.choice(text, place, change);
        let suffix = self.next_suffix();
        let route = &CHOOSE_REPLACEMENT_PLACE;
        let call = issued(&self.store, &self.scope, suffix, route, input).await;
        let settle = || (self.store).choose_replacement_place(&call.envelope, &call.input);
        let first = settle().await.unwrap().outcome;
        assert_eq!(settle().await.unwrap().outcome, first, "an exact retry");
        match first {
            TransitionOutcome::Applied(_) => "applied",
            TransitionOutcome::NoEffect(ChooseReplacementPlaceNoEffect::SideUnchanged) => "same",
            TransitionOutcome::Conflicted(ChooseReplacementPlaceConflict::TextChanged) => "text",
            TransitionOutcome::Refused(ReplacementDecisionRefusal::SuggestionClosed) => "closed",
        }
    }

    /// The press 全部替换 of the card: its count and the Blocks that stay, or the label of its outcome.
    async fn press(&mut self) -> Value {
        let input = ReplaceAllMatchesInput {
            editor_session_id: EditorSessionId::new(self.session.clone()),
            source: self.source(),
        };
        let suffix = self.next_suffix();
        let call = issued(
            &self.store,
            &self.scope,
            suffix,
            &REPLACE_ALL_MATCHES,
            input,
        )
        .await;
        let settle = || replace_all_matches(&self.store, &call);
        let first = settle().await.unwrap();
        let again = settle().await.unwrap();
        assert_eq!(again.zero_authority_effect, first.zero_authority_effect);
        assert_eq!(again.outcome, first.outcome, "an exact retry");
        match first.outcome {
            TransitionOutcome::Applied(applied) => {
                json!([applied.effect.replaced_count, applied.effect.kept_block_ids])
            }
            TransitionOutcome::NoEffect(_) => {
                json!([
                    "nothing",
                    first.zero_authority_effect.unwrap().kept_block_ids
                ])
            }
            TransitionOutcome::Refused(reason) => json!(format!("{reason:?}")),
            TransitionOutcome::Conflicted(reason) => match reason {},
        }
    }

    /// Puts an open suggestion on the first paragraph of the Chapter, or ends it.
    async fn hold(&self, holds: bool) {
        let head = read_head(&self.admin, &self.chapter).await;
        let scope = format!(
            "'{}'::uuid, '{}'::uuid",
            self.scope.owner_user_id.as_ref(),
            self.scope.project_id.as_ref()
        );
        let id = &self.tool_call_id;
        let (block, revision) = (&head.block_ids[0], &head.revision_id);
        let rows = if holds {
            format!(
                "INSERT INTO storyos.proposals (owner_user_id, project_id, proposal_id, kind,
                     chapter_id, manuscript_block_id, source_run_id, source_decision_id)
                   VALUES ({scope}, '{id}', 'block_edit', '{}', '{block}', '{id}', '{id}');
                 INSERT INTO storyos.proposal_revisions (owner_user_id, project_id, proposal_id,
                     revision_id, generation, validation, closure, candidate_text,
                     base_authoritative_revision_id)
                   VALUES ({scope}, '{id}', '{id}', 'ready', 'valid', 'open', '雨', '{revision}');
                 INSERT INTO storyos.proposal_heads (owner_user_id, project_id, proposal_id,
                     current_revision_id) VALUES ({scope}, '{id}', '{id}');
                 INSERT INTO storyos.proposal_operations (owner_user_id, project_id, proposal_id,
                     operation_id, manuscript_block_id, resolution, reservation_state,
                     candidate_text)
                   VALUES ({scope}, '{id}', '{id}', '{block}', 'pending', 'unresolved', '雨')",
                self.chapter
            )
        } else {
            format!("DELETE FROM storyos.proposal_operations WHERE operation_id = '{id}'")
        };
        run_without_foreign_keys(&self.admin, &rows).await;
    }

    /// ⌘Z of the latest act. The answer says whether it took the act back.
    async fn undo(&mut self) -> bool {
        let input = UndoLatestAuthorActionInput {
            editor: Some(UndoEditor {
                editor_session_id: EditorSessionId::new(self.session.clone()),
                expected_authoritative_revision_id: (read_head(&self.admin, &self.chapter).await)
                    .revision_id,
            }),
            expected_author_undo_frontier_sequence: latest_forward(&self.admin, &self.scope).await,
        };
        let suffix = self.next_suffix();
        let call = issued_undo(&self.store, &self.scope, suffix, input).await;
        let settle = || (self.store).undo_latest_author_action(&call.envelope, &call.input);
        let first = settle().await.unwrap().outcome;
        assert_eq!(settle().await.unwrap().outcome, first, "an exact retry");
        matches!(first, TransitionOutcome::Applied(_))
    }

    /// The second edit of the author: `inserted` goes into the paragraph at `at`, and the new last
    /// paragraph has `added`.
    async fn edit(&mut self, at: u32, inserted: &str, added: &str) {
        let suffix = format!("{:04x}", self.next_suffix());
        let end = u32::try_from(format!("{BOAT}{inserted}").encode_utf16().count()).unwrap();
        let new_block = uuid::Uuid::now_v7().to_string();
        let write = |block: &str, at: u32, text: &str| AuthorEditPrimitive::ReplaceBlockSelection {
            manuscript_block_id: block.to_owned(),
            from: at,
            to: at,
            text: text.to_owned(),
        };
        let primitives = vec![
            write(&self.block, at, inserted),
            AuthorEditPrimitive::SplitBlock {
                manuscript_block_id: self.block.clone(),
                offset: end,
                new_manuscript_block_id: new_block.clone(),
            },
            write(&new_block, 0, added),
        ];
        let edit = NamedEdit {
            editor_session_id: &self.session,
            chapter_id: &self.chapter,
            expected_revision_id: &read_head(&self.admin, &self.chapter).await.revision_id,
            suffix: &suffix,
            local_intent_sequence: 2,
            text: "",
            proposal_target: None,
        };
        let command = adjusted_edit_command(&self.store, &self.scope, edit, |command| {
            command.author_edit_units = vec![AuthorEditUnit {
                normalized_primitives: primitives,
                selection_snapshot: SelectionSnapshot {
                    coordinate_profile: UTF16_COORDINATE_PROFILE.to_owned(),
                    from: 0,
                    to: 0,
                },
            }];
        });
        (self.store.apply_author_edit(&command.await).await).unwrap();
    }

    /// The state of the card in the read of its Run, with its counts.
    async fn result(&self) -> Value {
        let current = AgentRunReadSelection::Current;
        let run = (self.store).read_agent_run(&self.scope, &self.run_id, &current);
        let results = run.await.unwrap().unwrap().results.unwrap_or_default();
        let [AgentRunResultInspect::Replacement { counts, state, .. }] = results.as_slice() else {
            panic!("{results:?}");
        };
        json!([state, counts])
    }

    /// Each place of the read: the Block text, the side, the reason, and whether the author chose it.
    async fn places(&self, source: &ReplacementSource) -> Value {
        let page = (self.store).read_replacement_places(&self.scope, source);
        let page = page.await.unwrap().unwrap();
        let blocks = page.chapters.into_iter().flat_map(|chapter| chapter.blocks);
        let rows = blocks.flat_map(|block| {
            let text = block.text;
            (block.places.into_iter())
                .map(move |place| {
                    json!([
                        text,
                        place.side,
                        format!("{:?}", place.reason),
                        place.chosen
                    ])
                })
                .collect::<Vec<_>>()
        });
        rows.collect()
    }

    fn source(&self) -> ReplacementSource {
        ReplacementSource::Suggestion {
            tool_call_id: self.tool_call_id.clone(),
        }
    }

    /// A Run with `message` at `place`, and the text of its section `Replacement suggestion`.
    async fn section_of_next(&self, prefix: &str, message: &str, place: RunPlace) -> Value {
        let admission = Admission {
            message,
            conversation: self.conversation.clone(),
            place,
            ..Default::default()
        };
        let (store, scope) = (&self.store, &self.scope);
        let run_id = (admission.admit(store, scope, &self.chapter, prefix)).await;
        let section = json_of(
            &self.admin,
            "SELECT COALESCE(jsonb_agg(item ->> 'content'), '[]'::jsonb)::text
               FROM storyos.operation_requirements AS requirement
              CROSS JOIN LATERAL jsonb_array_elements(requirement.payload -> 'selected') AS item
              WHERE requirement.run_id = $1::text::uuid
                AND requirement.decision_position = 0
                AND item ->> 'source_class' = 'replacement_suggestion'",
            &[&run_id],
        )
        .await;
        complete(store, &self.admin, scope, &run_id).await;
        section
    }
}

/// Cases 12, 15, and 24: 不换 is one act, and ⌘Z opens the card again with each choice of the author.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_refusal_and_its_undo_keep_the_choices() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let mut card = Card::new(["5aa", "5ab"], 0x5ac0).await;
    let waits = json!(["waiting", ["1", "1"]]);
    // The author put one more place of the second name on 换.
    let refused = json!(["refused", ["1", "2"]]);
    assert_eq!(card.result().await, waits);
    assert_eq!(
        [
            card.choose(BOAT, 1, true).await,
            card.choose(BOAT, 1, true).await
        ],
        ["applied", "same"]
    );
    let chosen = json!([
        ["林舟来了。", "change", "None", false],
        [BOAT, "change", "None", false],
        [BOAT, "change", "Some(Assistant(\"说的是船\"))", true],
    ]);
    assert_eq!(card.places(&card.source()).await, chosen);

    // The Project Export Archive has the suggestion and the decision.
    let exported =
        crate::project_archive_build::collect_exportable_families(&card.admin, &card.scope)
            .await
            .unwrap();
    for (table, member) in [
        ("model_attempts", "proposed_replacement"),
        ("domain_receipts", "\"suggested\":"),
    ] {
        let family = exported
            .iter()
            .find(|family| family.table == table)
            .unwrap();
        assert!(family.rows_json.contains(member), "{table}");
    }

    assert_eq!(card.refuse().await, None);
    assert_eq!(card.result().await, refused);
    assert_eq!(card.places(&card.source()).await, json!([]));
    let closed = Some(ReplacementDecisionRefusal::SuggestionClosed);
    assert_eq!(card.refuse().await, closed);
    assert_eq!(card.choose(BOAT, 0, false).await, "closed");

    assert!(card.undo().await);
    assert_eq!(card.result().await, waits);
    assert_eq!(card.places(&card.source()).await, chosen);
    // The choice is no act, so the next ⌘Z takes the text of the Chapter back.
    assert!(card.undo().await);
    assert_eq!(card.places(&card.source()).await, json!([]));

    // Case 15: a new version of the turn has the state before it, and it closes this card.
    let version = RunPlace::VersionOf {
        run_id: card.run_id.clone(),
    };
    let first = card.section_of_next("5c0", "换个名字。", version).await;
    assert_eq!(first, json!([]));
    assert_eq!(card.refuse().await, closed);
    assert_eq!(card.choose(BOAT, 0, true).await, "closed");
}

/// Cases 2, 11, and 12: a press changes the places that change and leaves a paragraph with an open
/// suggestion. The card then has only that paragraph, and the next press ends it. Each ⌘Z takes one
/// press back.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_press_in_two_parts_and_the_undo_of_each_part() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let mut card = Card::new(["648", "649"], 0x64c0).await;
    let before = card.places(&card.source()).await;
    let first = json!(["林舟来了。", "change", "None", false]);
    let held = read_head(&card.admin, &card.chapter).await.block_ids[0].clone();
    card.hold(true).await;
    assert_eq!(card.press().await, json!([1, [held]]));
    let partly = json!(["partly_replaced", ["0", "1"]]);
    assert_eq!(card.result().await, partly);
    assert_eq!(card.places(&card.source()).await, json!([first]));
    assert_eq!(card.press().await, json!(["nothing", [held]]));
    assert_eq!(
        card.refuse().await,
        Some(ReplacementDecisionRefusal::SuggestionClosed)
    );
    assert_eq!(card.choose("小晚说，小舟靠岸了。", 0, true).await, "closed");

    card.hold(false).await;
    assert_eq!(card.press().await, json!([1, []]));
    assert_eq!(card.result().await, json!(["replaced", ["1", "1"]]));
    assert_eq!(card.places(&card.source()).await, json!([]));
    assert_eq!(card.press().await, json!("SuggestionClosed"));
    let blocks = chapter_blocks(&card.store, &card.scope, &card.chapter).await;
    let texts: Vec<_> = blocks.iter().map(|(_, text)| text.as_str()).collect();
    assert_eq!(texts, ["林晚来了。", "小晚说，小舟靠岸了。"]);

    assert!(card.undo().await);
    assert_eq!(card.result().await, partly);
    assert_eq!(card.places(&card.source()).await, json!([first]));
    assert!(card.undo().await);
    assert_eq!(card.result().await, json!(["waiting", ["1", "1"]]));
    assert_eq!(card.places(&card.source()).await, before);
}

/// Case 8: a result and a choice are for the exact text of the paragraph. A later text makes its places
/// undecided, and the earlier text gives the results back.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn an_edit_of_the_paragraph_ends_its_results_until_the_text_comes_back() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let mut card = Card::new(["5ad", "5ae"], 0x5af0).await;
    assert_eq!(card.choose(BOAT, 0, false).await, "applied");
    let later = "小舟说，那条小舟靠岸了。";
    card.edit(4, "那条", "小舟新来。").await;
    let changed = "Some(ParagraphChanged)";
    assert_eq!(
        card.places(&card.source()).await,
        json!([
            ["林舟来了。", "change", "None", false],
            [later, "unsure", changed, false],
            [later, "unsure", changed, false],
            ["小舟新来。", "unsure", "Some(ParagraphNew)", false],
        ])
    );
    // The page still shows the earlier text.
    assert_eq!(card.choose(BOAT, 0, true).await, "text");
    assert_eq!(card.choose(later, 1, true).await, "applied");
    assert!(card.undo().await);
    assert_eq!(
        card.places(&card.source()).await,
        json!([
            ["林舟来了。", "change", "None", false],
            [BOAT, "keep", "None", true],
            [BOAT, "keep", "Some(Assistant(\"说的是船\"))", false],
        ])
    );
    // The search of the author has the same read, and each match changes.
    let search = |kept: &[&str]| ReplacementSource::Search {
        pair: ReplacementPair {
            text: "舟".to_owned(),
            replacement: "船".to_owned(),
        },
        choices: (kept.iter())
            .map(|text| storyos_core::SearchChoice {
                block_id: card.block.clone(),
                text_digest: storyos_core::block_text_digest(text),
                place: 1,
                change: false,
            })
            .collect(),
    };
    let rows = card.places(&search(&[])).await;
    assert_eq!(
        (rows.as_array().unwrap().len(), &rows[2]),
        (3, &json!([BOAT, "change", "None", false]))
    );
    // The author keeps one place. After an edit of its paragraph, each place of it stays.
    let rows = card.places(&search(&[BOAT])).await;
    assert_eq!(
        [&rows[1], &rows[2]],
        [
            &json!([BOAT, "change", "None", false]),
            &json!([BOAT, "keep", "None", true])
        ]
    );
    let rows = card.places(&search(&[later])).await;
    assert_eq!(rows[2], json!([BOAT, "unsure", changed, false]));
}

/// R7: the next request has the decision and each moved place.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_next_request_has_the_decision_and_each_moved_place() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let mut card = Card::new(["5c3", "5c4"], 0x5c50).await;
    assert_eq!(card.choose(BOAT, 0, false).await, "applied");
    let pairs = r#""pairs":[["林舟","林晚"],["小舟","小晚"]]"#;
    let moved = format!(
        r#"{{"author":"keep","block_id":"{}","match":1,"text":"小舟"}}"#,
        card.block
    );
    let section =
        |decision: &str| json!([format!("{{\"decision\":\"{decision}\",{pairs}}}\n{moved}")]);
    let after = || RunPlace::AfterNewest;
    let next = card.section_of_next("5c6", "为什么?", after()).await;
    assert_eq!(next, section("not_decided"));
    assert_eq!(card.refuse().await, None);
    let next = card.section_of_next("5c7", "好的。", after()).await;
    assert_eq!(next, section("refused"));
}

/// The read of a card finds its Receipts with the index of the decisions, also for the application role,
/// whose row policy each read has. A Project with many saves has many Receipts of other commands.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_read_of_a_card_uses_the_index_of_the_decisions() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let mut card = Card::new(["34e", "34f"], 0x3590).await;
    assert_eq!(card.choose(BOAT, 0, false).await, "applied");
    let (scope, tool_call_id) = (card.scope.clone(), card.tool_call_id.clone());
    let transaction = card.admin.transaction().await.unwrap();
    transaction
        .batch_execute(&format!(
            "SET LOCAL session_replication_role = replica;
             INSERT INTO storyos.domain_receipts
             SELECT (jsonb_populate_record(NULL::storyos.domain_receipts, to_jsonb(receipt)
                       || jsonb_build_object('receipt_id', gen_random_uuid(),
                                             'author_command_admission_id', gen_random_uuid(),
                                             'command_id', gen_random_uuid(),
                                             'idempotency_key', gen_random_uuid()))).*
               FROM (SELECT * FROM storyos.domain_receipts
                      WHERE project_id = '{}' AND NOT result_payload ? 'tool_call_id'
                      LIMIT 1) AS receipt, generate_series(1, 5000);
             ANALYZE storyos.domain_receipts;
             SET LOCAL ROLE storyos_runtime",
            scope.project_id.as_ref()
        ))
        .await
        .unwrap();
    crate::set_scope(&transaction, &scope).await.unwrap();
    let rows = transaction
        .query(
            &format!(
                "EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF) {}",
                super::READ_SUGGESTION_SQL
            ),
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &tool_call_id,
            ],
        )
        .await
        .unwrap();
    let plan: Vec<String> = rows.iter().map(|row| row.get(/*idx*/ 0)).collect();
    let scans: Vec<_> = (plan.iter())
        .filter(|line| line.contains(" on domain_receipts "))
        .map(|line| line.contains("domain_receipts_replacement_idx"))
        .collect();
    assert_eq!(scans, [true], "{}", plan.join("\n"));
    transaction.rollback().await.unwrap();
}

/// Only the three commands of a card give a decision.
#[test]
fn a_receipt_of_another_command_is_no_decision() {
    let decided = |kind: &str| {
        let result = json!({"pair_counts": [1], "kept_block_ids": []});
        super::decode_decisions(&json!([[kind, result]]).to_string())
            .map(|decisions| format!("{:?}", decisions.state))
            .map_err(|error| error.to_string())
    };
    assert_eq!(
        [
            decided("replaceAllMatches"),
            decided("refuseReplacement"),
            decided("createVolume"),
            decided("replaceEachMatch"),
        ],
        [
            Ok("Replaced { counts: [1], kept_block_ids: [] }".to_owned()),
            Ok("Refused".to_owned()),
            Err("no decision about a suggestion: createVolume".to_owned()),
            Err("no decision about a suggestion: replaceEachMatch".to_owned()),
        ]
    );
}
