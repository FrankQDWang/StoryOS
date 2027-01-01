//! The requests of a Run at a Writing Boundary, in the body that the real route builds. Test prefix leads
//! `600`, `605`, `606`, `607`, `61d`, `61e`, `61f`, `ccc`, `ccd`, `cce`, `ccf`, `657`, `666`,
//! `667`, `67a`, `67b`, `67c`, `67d`, `690`, `694`, `695`, `696`, `697`, `6a7`, `6aa`, `6ad`,
//! `6b0`, `6b1`, `cf4`, `cf5`, `cf6`, `cf7`, `d55`, `d56`, `6df`, `6e0`, `701`, `702`, `703`, `704`, `713`, `714`,
//! `715`, `716`, `717`, `726`, `727`, `737`, `738`, `739`, `773`, `ffb`, `ffa`, `ff7`, `ff6`, `cbb`, `740`,
//! `741`, `742`, `743`, `746`, `74e`, `74f`, `755`, `75e`, `76e`, `772`.

use std::sync::Mutex;

use serde_json::{Value, json};
use storyos_adapter_fake_destination::FakeDestination;
use storyos_application::{
    CreateRequest, DestinationRequest, DispatchClaim, EditorSessionId, ModelProviderAdapter,
    ModelStreamSink, Observation, PreDispatchRefusal, PreparedRequest, ProjectScope,
    RequestAttempt, RequestRoute,
};
use storyos_core::{InsertionPlace, InsertionPoint, RequestBounds, SelectionReference, TextPoint};

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_steering::{AuthorAction, AuthorAt, Moment, settle, steering};
use crate::shared_tests::author_edit::AUTHOR_EDIT_TEST_LOCK;
use crate::shared_tests::chapter_list_context::{replace_text, select};
use crate::shared_tests::command_sequence_structure::titled_chapter;
use crate::shared_tests::command_sequence_support::stores;
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::memory_entries::write_versions;
use crate::shared_tests::model_gateway::Admission;
use crate::shared_tests::passage_vectors::{Chapter, block_ids, chapter, head, prepend};
use crate::shared_tests::project_instruction;
use crate::shared_tests::update_structure::tree;
use crate::statement_cache::Client;

/// The Host refuses the first call, so the Run has two requests.
const TWO_STEPS: &str = "SCRIPT:refuse look_up_notes {}";

/// The fake destination, which also keeps each Create request: as the adapter gets it, and as the body of
/// the Agent Plan route.
#[derive(Default)]
struct Sent(Mutex<Vec<(String, Value)>>);

impl Sent {
    /// Whether one of the requests has `text`: in the value that the adapter gets, or in the body.
    fn have(&self, text: &str) -> bool {
        let requests = self.0.lock().unwrap();
        (requests.iter())
            .any(|(request, body)| request.contains(text) || body.to_string().contains(text))
    }

    /// Whether the request `index` has `text` in the value that the adapter gets and in the body.
    fn has(&self, index: usize, text: &str) -> bool {
        let (request, body) = &self.0.lock().unwrap()[index];
        request.contains(text) && body.to_string().contains(text)
    }

    /// The opening request of the Subrun of a Run. A later request also has the result of its read, which the
    /// scope of a read limits (#2780). Only the parent can start a Subrun.
    fn of_subrun(self) -> Self {
        let mut requests = self.0.into_inner().unwrap();
        requests.retain(|(_, body)| !body["tools"].to_string().contains("start_subrun"));
        requests.truncate(1);
        assert_ne!(requests, vec![]);
        Self(Mutex::new(requests))
    }

    /// The Tools of the first request that read the Memory.
    fn memory_reads(&self) -> Vec<String> {
        let requests = self.0.lock().unwrap();
        (requests[0].1["tools"].as_array().unwrap().iter())
            .filter_map(|tool| tool["name"].as_str())
            .filter(|name| ["read_memory_entry", "search_memory"].contains(name))
            .map(str::to_owned)
            .collect()
    }
}

impl ModelProviderAdapter for &Sent {
    const ADAPTERS: &'static [storyos_core::ModelAdapter] = FakeDestination::ADAPTERS;
    type Prepared = <FakeDestination as ModelProviderAdapter>::Prepared;

    async fn prepare(
        &self,
        request: &DestinationRequest,
    ) -> Result<PreparedRequest<Self::Prepared>, PreDispatchRefusal> {
        if let DestinationRequest::Create(create) = request {
            let wire = CreateRequest {
                attempt: RequestAttempt::Claimed(DispatchClaim {
                    model_attempt_id: uuid::Uuid::now_v7().to_string(),
                }),
                route: RequestRoute {
                    mapping_revision: storyos_core::AGENT_PLAN_MAPPING_REVISION.to_owned(),
                    endpoint: Some("http://127.0.0.1:9".to_owned()),
                    bounds: Some(RequestBounds {
                        max_output_tokens: 1024,
                        timeout: std::time::Duration::from_secs(/*secs*/ 60),
                    }),
                    ..create.route.clone()
                },
                ..create.clone()
            };
            let prepared = crate::shared_tests::agent_run_retrieval::adapter()
                .prepare(&DestinationRequest::Create(wire))
                .await
                .ok()
                .unwrap();
            let body = prepared.projection.serialized_payload.unwrap();
            let sent = (format!("{create:?}"), serde_json::from_str(&body).unwrap());
            self.0.lock().unwrap().push(sent);
        }
        FakeDestination.prepare(request).await
    }

    async fn exchange(
        &self,
        prepared: Self::Prepared,
        sink: &mut impl ModelStreamSink,
    ) -> Observation {
        FakeDestination.exchange(prepared, sink).await
    }
}

fn place(chapter: &Chapter, block: usize, before: &str) -> TextPoint {
    TextPoint {
        manuscript_block_id: chapter.blocks[block].clone(),
        offset: u32::try_from(before.encode_utf16().count()).unwrap(),
    }
}

fn caret(chapter: &Chapter, block: usize, before: &str) -> Option<InsertionPoint> {
    Some(InsertionPoint {
        chapter_id: chapter.chapter_id.clone(),
        base_authoritative_revision_id: chapter.head.clone(),
        place: InsertionPlace::Caret {
            point: place(chapter, block, before),
        },
    })
}

/// The selection from the end of `start.1` to the end of `end.1`, each the first text of its Block.
fn selection(chapter: &Chapter, start: (usize, &str), end: (usize, &str)) -> SelectionReference {
    SelectionReference::ChapterText {
        chapter_id: chapter.chapter_id.clone(),
        base_authoritative_revision_id: chapter.head.clone(),
        start: place(chapter, start.0, start.1),
        end: place(chapter, end.0, end.1),
    }
}

/// Gives the Run `message` with the caret and the references, and returns its requests and its identity.
async fn run(
    (store, admin): (&PostgresProjectReader, &Client),
    chapter: &Chapter,
    prefix: &str,
    message: &str,
    insertion_point: Option<InsertionPoint>,
    references: Option<Vec<SelectionReference>>,
) -> (Sent, String) {
    let run_id = Admission {
        message,
        insertion_point,
        references,
        ..Default::default()
    }
    .admit(store, &chapter.scope, &chapter.chapter_id, prefix)
    .await;
    let sent = Sent::default();
    (settle(store, admin, &chapter.scope, &run_id, &&sent).await).unwrap();
    (sent, run_id)
}

async fn later_chapter(
    store: &PostgresProjectReader,
    scope: &ProjectScope,
    suffix: &str,
    title: &str,
) -> String {
    let tree = tree(store, scope).await;
    let volume = tree.volumes[0].volume_id.as_ref();
    titled_chapter(store, scope, suffix, volume, title, tree.tree_revision).await
}

/// The candidate text of each Operation of the Proposals that the Run opened, and the refusal of its calls.
async fn proposed(admin: &Client, run_id: &str) -> Value {
    json_of(
        admin,
        "SELECT jsonb_build_array(
                  (SELECT COALESCE(jsonb_agg(location ->> 'candidate_text'), '[]')
                     FROM storyos.model_attempts,
                          jsonb_array_elements(payload #> '{proposed_edit,locations}') AS location
                    WHERE run_id = $1::text::uuid),
                  (SELECT COALESCE(jsonb_agg(DISTINCT refusal), '[]') FROM storyos.tool_calls
                    WHERE run_id = $1::text::uuid AND refusal IS NOT NULL))::text",
        &[&run_id],
    )
    .await
}

/// One marker in each input channel. At a Writing Boundary no marker of later text is in a request. In the
/// other scopes each one is in a request, so a filter of too much text fails too.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn each_input_channel_gives_only_the_text_of_the_writing_scope() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let texts = [
        "KEEP-BEFORE",
        "KEEP-PREFIX，HIDE-CUT",
        "HIDE-LEFT，KEEP-PICK，HIDE-RIGHT",
        "HIDE-BLOCK",
        "旧文",
    ]
    .map(str::to_owned);
    let chapter = chapter(&store, &admin, ["600", "605"], "606", &texts).await;
    let both = (&store, &admin);
    let suggest = format!("SCRIPT:propose_text {} HIDE-SUGGESTION", chapter.blocks[4]);
    run(both, &chapter, "607", &suggest, None, None).await;
    later_chapter(&store, &chapter.scope, "6060", "HIDE-TITLE").await;
    project_instruction::applied(
        &project_instruction::save(&store, &chapter.scope, 0x606f, "KEEP-RULE", 0).await,
    );
    let versions = [
        (1, 1, 1, "current", "character", "林舟", "HIDE-MEMORY"),
        (2, 1, 2, "current", "character", "阿青", "船夫的妹妹。"),
        (
            3,
            1,
            3,
            "current",
            "writing_preference",
            "文风",
            "KEEP-PREFERENCE",
        ),
        (
            4,
            1,
            4,
            "current",
            "writing_preference",
            "猜测",
            "HIDE-GUESS",
        ),
    ];
    write_versions(&admin, &chapter.scope, &versions).await;
    let project = chapter.scope.project_id.as_ref();
    for (number, columns) in [
        (1, "text = 'HIDE-FULL'"),
        (
            2,
            "origin = 'conversation', cause = '{\"kind\": \"intent_pass\"}', intent = 'HIDE-INTENT',
             intent_questions = '[]'",
        ),
        (3, "text = 'KEEP-FULL'"),
        (4, "origin = 'conversation'"),
    ] {
        let update = format!(
            "UPDATE storyos.memory_entry_versions SET {columns}
              WHERE project_id = '{project}' AND entry_number = {number}"
        );
        admin.batch_execute(&update).await.unwrap();
    }

    let halfway = caret(&chapter, 1, "KEEP-PREFIX，");
    let end = caret(&chapter, 4, "旧文");
    let pick = || {
        Some(vec![selection(
            &chapter,
            (2, "HIDE-LEFT，"),
            (2, "HIDE-LEFT，KEEP-PICK"),
        )])
    };
    let (boundary, boundary_run) =
        run(both, &chapter, "61d", TWO_STEPS, halfway.clone(), pick()).await;
    let (no_later_text, _) = run(both, &chapter, "61e", TWO_STEPS, end.clone(), pick()).await;
    let script = storyos_adapter_fake_destination::START_SUBRUN_SCRIPT;
    let delegate = async |prefix: &str, place| {
        let (sent, _) = run(both, &chapter, prefix, script, place, pick()).await;
        sent.of_subrun()
    };
    let delegated = delegate("701", halfway.clone()).await;
    let delegated_later = delegate("702", end.clone()).await;
    // A Whole-Book Review has no start path yet, so the test changes the stored scope of the first RunStep. Its
    // request is ready at that time, so the request after it is the one that the test reads.
    let review_run = Admission {
        message: TWO_STEPS,
        insertion_point: halfway.clone(),
        references: pick(),
        ..Default::default()
    }
    .admit(&store, &chapter.scope, &chapter.chapter_id, "61f")
    .await;
    for table in ["operation_requirements", "context_assembly_manifests"] {
        let scope = format!(
            "UPDATE storyos.{table}
                SET payload = jsonb_set(payload, '{{operation_requirement,writing_scope}}',
                                        '{{\"kind\": \"whole_book_review\"}}')
              WHERE run_id = $1::text::uuid"
        );
        admin.execute(&scope, &[&review_run]).await.unwrap();
    }
    let review = Sent::default();
    (settle(&store, &admin, &chapter.scope, &review_run, &&review).await).unwrap();

    for hidden in [
        "HIDE-CUT",
        "HIDE-LEFT",
        "HIDE-RIGHT",
        "HIDE-BLOCK",
        "HIDE-SUGGESTION",
        "HIDE-TITLE",
        "HIDE-MEMORY",
        "HIDE-INTENT",
        "HIDE-GUESS",
    ] {
        let found = [
            boundary.have(hidden),
            no_later_text.has(0, hidden),
            review.has(1, hidden),
        ];
        assert_eq!(found, [false, true, true], "{hidden}");
    }
    // A search result names an entry by its number, and it has no text of the entry.
    for (prefixes, call, [hidden, kept]) in [
        (
            ["703", "704"],
            "SCRIPT:read_memory_entry 1,3",
            ["HIDE-FULL", "KEEP-FULL"],
        ),
        (
            ["713", "714"],
            "SCRIPT:search_memory FULL",
            ["id&quot;:1,&quot;matched", "id&quot;:3,&quot;matched"],
        ),
    ] {
        let (limited, _) = run(both, &chapter, prefixes[0], call, halfway.clone(), None).await;
        let (all, _) = run(both, &chapter, prefixes[1], call, end.clone(), None).await;
        // The first request has the call, and the next one has its result.
        assert!(!limited.have(hidden), "{call}");
        let found = [limited.has(1, kept), all.has(1, hidden), all.has(1, kept)];
        assert_eq!(found, [true; 3], "{call}");
    }
    // Each RunStep assembles its context again, and the rule of the author stays in force.
    let rules = json_of(
        &admin,
        "SELECT jsonb_agg(jsonb_path_query_array(payload,
                  '$.selected[*] ? (@.source_class == \"instruction_binding\").content')
                  ORDER BY decision_position)::text
           FROM storyos.context_assembly_manifests
          WHERE run_id = $1::text::uuid AND manifest_role = 'decision'",
        &[&boundary_run],
    )
    .await;
    assert_eq!(rules, json!([["KEEP-RULE"], ["KEEP-RULE"]]));
    // A Subrun gets the brief, the Chapter list, the Memory, and the Project Instruction.
    for (text, expected) in [
        ("HIDE-TITLE", [false, true]),
        ("HIDE-MEMORY", [false, true]),
        ("HIDE-GUESS", [false, true]),
        ("KEEP-RULE", [true; 2]),
        ("KEEP-PREFERENCE", [true; 2]),
    ] {
        let found = [&delegated, &delegated_later].map(|sent| sent.has(0, text));
        assert_eq!(found, expected, "a Subrun: {text}");
    }
    for hidden in [
        "HIDE-CUT",
        "HIDE-LEFT",
        "HIDE-RIGHT",
        "HIDE-BLOCK",
        "HIDE-SUGGESTION",
        "HIDE-TITLE",
        "HIDE-MEMORY",
        "HIDE-GUESS",
    ] {
        assert!(!delegated.have(hidden), "a Subrun: {hidden}");
    }
    assert_eq!(boundary.memory_reads(), no_later_text.memory_reads());
    assert_eq!(boundary.memory_reads().len(), 2);
    for kept in [
        "KEEP-BEFORE",
        "KEEP-PREFIX",
        "KEEP-PICK",
        "KEEP-RULE",
        "KEEP-PREFERENCE",
    ] {
        let found = [
            boundary.has(0, kept),
            no_later_text.has(0, kept),
            review.has(1, kept),
        ];
        assert_eq!(found, [true; 3], "{kept}");
    }
}

/// A message that names a paragraph of a later Chapter by number gets that paragraph, and no other text or
/// title of the Chapter. With no usable entry, the request has no Memory Tool.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_paragraph_that_the_message_names_goes_out_with_no_text_around_it() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let texts = ["KEEP-BEFORE", "HIDE-MIDDLE", "KEEP-NAMED", "HIDE-LAST"].map(str::to_owned);
    let chapter = chapter(&store, &admin, ["ccc", "ccd"], "cce", &texts).await;
    let next = later_chapter(&store, &chapter.scope, "cce5", "HIDE-TITLE").await;
    let session = EditorSessionId::new(chapter.editor_session_id.clone());
    for (suffix, to, from) in [
        (0xcce6, next.as_str(), chapter.chapter_id.as_str()),
        (0xcce8, chapter.chapter_id.as_str(), next.as_str()),
    ] {
        let call = select(&store, &admin, &chapter.scope, (&session, suffix), to, from).await;
        (store.set_current_chapter(&call.envelope, &call.input).await).unwrap();
        if to == next {
            let named = (session.as_ref(), 2, "cce7");
            let text = (0, "KEEP-LATER");
            let edit = replace_text(&store, &admin, &chapter.scope, named, &next, text).await;
            store.apply_author_edit(&edit).await.unwrap();
        }
    }
    write_versions(
        &admin,
        &chapter.scope,
        &[(1, 1, 1, "current", "character", "林舟", "HIDE-MEMORY")],
    )
    .await;
    let both = (&store, &admin);
    let message =
        format!("Revise paragraph 3 of this chapter and paragraph 1 of chapter 2\n{TWO_STEPS}");
    let halfway = caret(&chapter, 0, "KEEP-BEFORE");
    let (sent, named) = run(both, &chapter, "ccf", &message, halfway.clone(), None).await;
    let (_, plain) = run(both, &chapter, "cf7", TWO_STEPS, halfway, None).await;

    for hidden in ["HIDE-MIDDLE", "HIDE-LAST", "HIDE-TITLE", "HIDE-MEMORY"] {
        assert!(!sent.have(hidden), "{hidden}");
    }
    for kept in ["KEEP-BEFORE", "KEEP-NAMED", "KEEP-LATER"] {
        assert!(sent.has(0, kept), "{kept}");
    }
    assert_eq!(sent.memory_reads(), Vec::<String>::new());

    // A later Run compares the text of the recorded Blocks only (ADR 0173).
    let recorded = json_of(
        &admin,
        "SELECT jsonb_agg(
                  (SELECT jsonb_agg(jsonb_build_array(shown -> 'chapter_id', shown -> 'read_blocks'))
                     FROM jsonb_array_elements(payload #> '{operation_requirement,shown_chapters}') AS shown)
                  ORDER BY run_id)::text
           FROM storyos.operation_requirements
          WHERE run_id = ANY($1::text[]::uuid[]) AND decision_position = 0",
        &[&&[&named, &plain][..]],
    )
    .await;
    let blocks = &chapter.blocks;
    let later = block_ids(&admin, &head(&admin, &next).await).await;
    assert_eq!(
        recorded,
        json!([
            [[chapter.chapter_id, [blocks[0], blocks[2]]], [next, later]],
            [[chapter.chapter_id, [blocks[0]]]],
        ])
    );
}

/// One part of a Block that the request shows: its name, its Block, the selection of the author, and the stored
/// text of the candidate `NEW`.
type PartRow = (
    &'static str,
    usize,
    Option<((usize, &'static str), (usize, &'static str))>,
    &'static str,
);

/// The point is after the first letter of the first Block.
const PART_TEXTS: [&str; 3] = ["前后，选中，尾", "一二三", "四五六"];

const PART_ROWS: [PartRow; 4] = [
    ("the Cut Block", 0, None, "NEW后，选中，尾"),
    (
        "a selection in one Block",
        1,
        Some(((1, "一"), (1, "一二"))),
        "一NEW三",
    ),
    (
        "a selection across Blocks",
        2,
        Some(((1, "一"), (2, "四"))),
        "NEW五六",
    ),
    (
        "a selection in the Cut Block after the point",
        0,
        Some(((0, "前后，"), (0, "前后，选中"))),
        "前后，NEW，尾",
    ),
];

/// The result of `script` and then a candidate `NEW` for the Block of `row`. Its leads are for a new Project.
async fn propose_new(
    (store, admin): (&PostgresProjectReader, &Client),
    [first, second, session, prefix]: [&str; 4],
    script: &str,
    (_, block, selected, _): PartRow,
) -> Value {
    let texts = PART_TEXTS.map(str::to_owned);
    let chapter = chapter(store, admin, [first, second], session, &texts).await;
    let message = format!("{script}SCRIPT:propose_text {} NEW", chapter.blocks[block]);
    let references = selected.map(|(start, end)| vec![selection(&chapter, start, end)]);
    let halfway = caret(&chapter, 0, "前");
    let both = (store, admin);
    let (_, run_id) = run(both, &chapter, prefix, &message, halfway, references).await;
    proposed(admin, &run_id).await
}

/// The stored text is the hidden text before the range, the candidate, and the hidden text after it. A Block
/// that the request does not show is no target.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_host_puts_the_hidden_text_back_around_a_candidate() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let both = (&store, &admin);
    let leads = [
        ["657", "666", "667", "67a"],
        ["67b", "67c", "67d", "690"],
        ["694", "695", "696", "697"],
        ["6a7", "6aa", "6ad", "6b0"],
    ];
    for (row, leads) in PART_ROWS.into_iter().zip(leads) {
        let found = propose_new(both, leads, "", row).await;
        assert_eq!(found, json!([[row.3], []]), "{}", row.0);
    }
    let hidden = ("a Block that the request does not show", 1, None, "");
    let found = propose_new(both, ["6b1", "cf4", "cf5", "cf6"], "", hidden).await;
    assert_eq!(found, json!([[], ["unread_block"]]));
}

/// The result of the read has the whole text of the Chapter (#2780). The request after it shows the part again,
/// so the candidate is for the part.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_candidate_after_a_read_of_the_chapter_is_still_for_the_part() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let leads = [
        ["715", "716", "717", "726"],
        ["727", "737", "738", "739"],
        ["773", "ffb", "ffa", "ff7"],
        ["ff6", "cbb", "740", "741"],
    ];
    for (row, leads) in PART_ROWS.into_iter().zip(leads) {
        let script = "SCRIPT:read_chapter 1\n";
        let found = propose_new((&store, &admin), leads, script, row).await;
        assert_eq!(found, json!([[row.3], []]), "{}", row.0);
    }
}

/// The model deletes the selected part of a suggestion. The suggestion keeps its hidden text, and the Run goes
/// on with no reference.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_run_goes_on_after_the_model_deletes_the_part_of_a_suggestion() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let texts = ["前，后", "旧文"].map(str::to_owned);
    let chapter = chapter(&store, &admin, ["742", "743"], "746", &texts).await;
    let both = (&store, &admin);
    let suggest = format!("SCRIPT:propose_text {} 一二三", chapter.blocks[1]);
    let (_, suggesting) = run(both, &chapter, "74e", &suggest, None, None).await;
    let suggestion = json_of(
        &admin,
        "SELECT (payload #> '{proposed_edit,locations,0,outcome}')::text
           FROM storyos.model_attempts
          WHERE run_id = $1::text::uuid AND payload #> '{proposed_edit,locations,0}' IS NOT NULL",
        &[&suggesting],
    )
    .await;
    let of = |field: &str| suggestion[field].as_str().unwrap().to_owned();
    let part = SelectionReference::ProposalCandidateText {
        chapter_id: chapter.chapter_id.clone(),
        proposal_id: of("proposal_id"),
        operation_id: of("operation_id"),
        revision_id: of("revision_id"),
        start_offset: 1,
        end_offset: 2,
    };
    let run_id = Admission {
        message: &format!("SCRIPT:remove_block {}", chapter.blocks[1]),
        insertion_point: caret(&chapter, 0, "前"),
        references: Some(vec![part]),
        ..Default::default()
    }
    .admit(&store, &chapter.scope, &chapter.chapter_id, "74f")
    .await;
    // The steering input gives the Run a RunStep after the change.
    let input = steering(&store, &chapter.scope, 0x74f9, &run_id, "Go on.", None).await;
    let sent = Sent::default();
    let steer = AuthorAction::Steer(vec![input]);
    let author = AuthorAt::with_model(&sent, &store, Moment::DuringRequest(1), steer);
    (settle(&store, &admin, &chapter.scope, &run_id, &author).await).unwrap();
    let status: String = admin
        .query_one(
            "SELECT status FROM storyos.agent_runs WHERE run_id = $1::text::uuid",
            &[&run_id],
        )
        .await
        .unwrap()
        .get(0);

    assert_eq!(proposed(&admin, &run_id).await, json!([["一三"], []]));
    assert_eq!(status, "completed");
    assert_eq!(sent.0.lock().unwrap().len(), 2);
    for hidden in ["，后", "一三"] {
        assert!(!sent.have(hidden), "{hidden}");
    }
}

/// The text after the point is above the limit of one context item, and the shown part is not. The paid summary
/// goes into the later request.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn a_long_hidden_text_does_not_refuse_the_summary_of_a_compaction() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let long = " word".repeat(storyos_core::CONTEXT_ITEM_TOKEN_LIMIT as usize + 1);
    let texts = ["KEEP-BEFORE".to_owned(), long];
    let chapter = chapter(&store, &admin, ["755", "75e"], "76e", &texts).await;
    let message = format!(
        "{} {TWO_STEPS}",
        storyos_core::ACTIVE_COMPACTION_REQUEST_PREFIX
    );
    let halfway = caret(&chapter, 0, "KEEP-BEFORE");
    let (_, run_id) = run((&store, &admin), &chapter, "772", &message, halfway, None).await;
    let states = json_of(
        &admin,
        "SELECT jsonb_agg(jsonb_build_array(install_state, refusal_reason))::text
           FROM storyos.active_context_compactions WHERE run_id = $1::text::uuid",
        &[&run_id],
    )
    .await;
    assert_eq!(states, json!([["installed", null]]));
}

/// The author adds text at the start of the selected range while the Run works. The next request has the
/// range and not the added text.
#[tokio::test]
#[ignore = "run through scripts/verify-project-scope.sh"]
async fn the_next_request_does_not_get_text_that_the_author_adds_around_the_range() {
    let _test_guard = AUTHOR_EDIT_TEST_LOCK.lock().await;
    let (store, admin) = stores().await;
    let texts = ["KEEP-BEFORE", "KEEP-PICK，HIDE-RIGHT"].map(str::to_owned);
    let chapter = chapter(&store, &admin, ["d55", "d56"], "6df", &texts).await;
    let picked = selection(&chapter, (1, ""), (1, "KEEP-PICK"));
    let run_id = Admission {
        message: TWO_STEPS,
        insertion_point: caret(&chapter, 0, "KEEP-BEFORE"),
        references: Some(vec![picked]),
        ..Default::default()
    }
    .admit(&store, &chapter.scope, &chapter.chapter_id, "6e0")
    .await;
    let edit = prepend(&store, &chapter, ("6df2", 2), 1, "HIDE-ADDED").await;
    let sent = Sent::default();
    let author = AuthorAt::with_model(
        &sent,
        &store,
        Moment::DuringRequest(1),
        AuthorAction::Edit(Box::new(edit)),
    );
    (settle(&store, &admin, &chapter.scope, &run_id, &author).await).unwrap();

    let selected = json_of(
        &admin,
        "SELECT jsonb_agg(jsonb_path_query_array(payload,
                  '$.operation_requirement.selection_references[*].selected_text')
                  ORDER BY decision_position)::text
           FROM storyos.operation_requirements
          WHERE run_id = $1::text::uuid AND requirement_role = 'primary'",
        &[&run_id],
    )
    .await;
    assert_eq!(selected, json!([["KEEP-PICK"], ["KEEP-PICK"]]));
    for hidden in ["HIDE-RIGHT", "HIDE-ADDED"] {
        assert!(!sent.have(hidden), "{hidden}");
    }
}
