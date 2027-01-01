//! The shared test support of the requests and the Tool results of a Run at a Writing Boundary.

use std::sync::Mutex;

use serde_json::Value;
use storyos_adapter_fake_destination::{FakeDestination, FakeEmbeddings};
use storyos_application::{
    CreateRequest, DestinationRequest, DispatchClaim, EditorSessionId, ModelProviderAdapter,
    ModelStreamSink, NoContractFaults, NoToolDestination, Observation, PreDispatchRefusal,
    PreparedRequest, ProjectScope, RequestAttempt, RequestRoute,
    complete_agent_run_with_destinations,
};
use storyos_core::{InsertionPlace, InsertionPoint, RequestBounds, SelectionReference, TextPoint};

use crate::PostgresProjectReader;
use crate::shared_tests::agent_run_load_skill::calls;
use crate::shared_tests::agent_run_read_chapter::write_blocks;
use crate::shared_tests::chapter_list_context::select;
use crate::shared_tests::command_sequence_structure::titled_chapter;
use crate::shared_tests::json_row::json_of;
use crate::shared_tests::model_gateway::{Admission, RuntimeClock, claim_run};
use crate::shared_tests::passage_vectors::{Chapter, block_ids, head};
use crate::shared_tests::update_structure::tree;
use crate::statement_cache::Client;

/// The result of a `start_subrun` call whose answer stays out of the parent Run.
pub(crate) const WITHHELD: &str = "The Subrun has an answer, but it can tell text after the place where the \
author works, so it is not here. The author can read it in the subtask. Tell the \
author that the answer is in the subtask, and do not start the same task again.";

/// The fake destination, which also keeps each Create request: as the adapter gets it, and as the body of
/// the Agent Plan route.
#[derive(Default)]
pub(crate) struct Sent(pub(crate) Mutex<Vec<(String, Value)>>);

impl Sent {
    /// Whether one of the requests has `text`: in the value that the adapter gets, or in the body.
    pub(crate) fn have(&self, text: &str) -> bool {
        let requests = self.0.lock().unwrap();
        (requests.iter())
            .any(|(request, body)| request.contains(text) || body.to_string().contains(text))
    }

    /// Whether the request `index` has `text` in the value that the adapter gets and in the body.
    pub(crate) fn has(&self, index: usize, text: &str) -> bool {
        let (request, body) = &self.0.lock().unwrap()[index];
        request.contains(text) && body.to_string().contains(text)
    }

    /// The requests of a Run, and the ones of its Subrun. Only the parent can start a Subrun.
    pub(crate) fn of_parent_and_subrun(self) -> (Self, Self) {
        let (parent, subrun) = (self.0.into_inner().unwrap().into_iter())
            .partition::<Vec<_>, _>(|(_, body)| body["tools"].to_string().contains("start_subrun"));
        assert!(!parent.is_empty() && !subrun.is_empty());
        (Self(Mutex::new(parent)), Self(Mutex::new(subrun)))
    }

    /// The Tools of the first request that read the Memory.
    pub(crate) fn memory_reads(&self) -> Vec<String> {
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

pub(crate) fn place(chapter: &Chapter, block: usize, before: &str) -> TextPoint {
    TextPoint {
        manuscript_block_id: chapter.blocks[block].clone(),
        offset: u32::try_from(before.encode_utf16().count()).unwrap(),
    }
}

pub(crate) fn caret(chapter: &Chapter, block: usize, before: &str) -> Option<InsertionPoint> {
    Some(InsertionPoint {
        chapter_id: chapter.chapter_id.clone(),
        base_authoritative_revision_id: chapter.head.clone(),
        place: InsertionPlace::Caret {
            point: place(chapter, block, before),
        },
    })
}

/// The selection from the end of `start.1` to the end of `end.1`, each the first text of its Block.
pub(crate) fn selection(
    chapter: &Chapter,
    start: (usize, &str),
    end: (usize, &str),
) -> SelectionReference {
    SelectionReference::ChapterText {
        chapter_id: chapter.chapter_id.clone(),
        base_authoritative_revision_id: chapter.head.clone(),
        start: place(chapter, start.0, start.1),
        end: place(chapter, end.0, end.1),
    }
}

/// Gives the Run `message` with the caret and the references, and returns its requests and its identity.
pub(crate) async fn run(
    both: (&PostgresProjectReader, &Client),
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
    .admit(both.0, &chapter.scope, &chapter.chapter_id, prefix)
    .await;
    let sent = Sent::default();
    complete_with(both, &chapter.scope, &run_id, &&sent).await;
    (sent, run_id)
}

/// Claims and completes the Run with `model` and the fake embedding destination.
pub(crate) async fn complete_with(
    (store, admin): (&PostgresProjectReader, &Client),
    scope: &ProjectScope,
    run_id: &str,
    model: &impl ModelProviderAdapter,
) {
    let claim = claim_run(admin, scope.clone(), run_id.to_owned()).await;
    let (faults, clock) = (&NoContractFaults, &RuntimeClock);
    let embeddings = &FakeEmbeddings;
    let work = complete_agent_run_with_destinations(
        store,
        model,
        &NoToolDestination,
        embeddings,
        faults,
        clock,
        &claim,
    );
    Box::pin(work).await.unwrap();
}

pub(crate) async fn later_chapter(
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
pub(crate) async fn proposed(admin: &Client, run_id: &str) -> Value {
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

/// The new last Chapter of the Volume with the Blocks `texts`. The author writes it and then opens `chapter`
/// again. The commands use the suffixes `base` to `base + 3`, and `sequence` is the place of the edit in the
/// Editor Session.
pub(crate) async fn written_chapter(
    (store, admin): (&PostgresProjectReader, &Client),
    chapter: &Chapter,
    base: u16,
    sequence: u64,
    (title, texts): (&str, &[&str]),
) -> Chapter {
    let scope = &chapter.scope;
    let id = later_chapter(store, scope, &format!("{base:04x}"), title).await;
    let session = EditorSessionId::new(chapter.editor_session_id.clone());
    let open = select(
        store,
        admin,
        scope,
        (&session, base + 1),
        &id,
        &chapter.chapter_id,
    )
    .await;
    (store.set_current_chapter(&open.envelope, &open.input).await).unwrap();
    let suffix = format!("{:04x}", base + 2);
    let place = (session.as_ref(), sequence, suffix.as_str());
    let edit = write_blocks(store, admin, scope, place, &id, texts).await;
    store.apply_author_edit(&edit).await.unwrap();
    let back = select(
        store,
        admin,
        scope,
        (&session, base + 3),
        &chapter.chapter_id,
        &id,
    )
    .await;
    (store.set_current_chapter(&back.envelope, &back.input).await).unwrap();
    let head = head(admin, &id).await;
    Chapter {
        scope: scope.clone(),
        chapter_id: id,
        editor_session_id: chapter.editor_session_id.clone(),
        blocks: block_ids(admin, &head).await,
        head,
    }
}

/// The Subruns of the Run `parent_run_id`, in the order of their Subrun Requests.
pub(crate) async fn subruns(admin: &Client, parent_run_id: &str) -> Vec<String> {
    (admin.query(
        "SELECT subrun_run_id::text FROM storyos.subrun_requests
          WHERE parent_run_id = $1::text::uuid ORDER BY subrun_run_id",
        &[&parent_run_id],
    ))
    .await
    .unwrap()
    .iter()
    .map(|row| row.get(0))
    .collect()
}

/// The note of the Block of the caret.
pub(crate) const PART: &str = "only the text before the place of the author";

/// The refusal and the result text of each call of the Run, without the `finish` call. In the text, each
/// identity of `names` is its name.
pub(crate) async fn results(
    admin: &Client,
    run_id: &str,
    names: &[(&str, &str)],
) -> Vec<(Value, String)> {
    let calls = calls(admin, run_id).await;
    (calls[1].as_array().unwrap().iter())
        .filter(|call| call[0] != "finish")
        .map(|call| {
            let text = call[3].as_str().unwrap().to_owned();
            let text = (names.iter()).fold(text, |text, (id, name)| text.replace(id, name));
            (call[2].clone(), text)
        })
        .collect()
}
