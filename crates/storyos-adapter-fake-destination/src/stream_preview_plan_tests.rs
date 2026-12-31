use storyos_application::{
    CreatePurpose, CreateRequest, DeclaredTarget, DestinationRequest, ModelProviderAdapter,
    ModelStreamSink, ResponseReference, StreamControl,
};
use storyos_core::{
    ADVISORY_TEXT, AgentRunKind, DeclaredTargetKind, ExposureFacts, NativeStreamItem,
    PROSE_CHANGE_TEXT, ProseChangeCandidate, RunPreview, RunStepLimit, StreamItemState,
    ToolExposure, ToolOperation,
};

use crate::FakeDestination;

/// Records each batch of events that the fake appends.
#[derive(Default)]
struct Batches(Vec<Vec<NativeStreamItem>>);

impl ModelStreamSink for Batches {
    async fn append(&mut self, events: &[NativeStreamItem]) -> StreamControl {
        self.0.push(events.to_vec());
        StreamControl::Continue
    }

    async fn retain_reference(&mut self, _reference: &ResponseReference) -> StreamControl {
        StreamControl::Continue
    }
}

/// The first decision request of a Run of the author with one target block and `message`.
fn decision(message: &str) -> DestinationRequest {
    let tool_exposure = ToolExposure::compute(&ExposureFacts {
        bound: &[],
        model_registration_revision: storyos_core::HOST_FAKE_TOOL_LOOP_REGISTRATION.revision,
        skill_catalog: false,
        memory_use: false,
        hybrid_search: false,
        run_kind: AgentRunKind::Author,
    });
    let DestinationRequest::Create(create) =
        crate::capture_refusal_tests::capture(Vec::new(), tool_exposure)
    else {
        unreachable!("the helper makes a create request")
    };
    DestinationRequest::Create(CreateRequest {
        purpose: CreatePurpose::Decision,
        author_message: message.to_owned(),
        chapter_id: "c1".to_owned(),
        declared_targets: vec![DeclaredTarget {
            chapter_id: "c1".to_owned(),
            block_id: "b1".to_owned(),
            base_revision_id: "r1".to_owned(),
            collection: false,
            kind: DeclaredTargetKind::ChapterBlock,
            block_text: "The tide came in.".to_owned(),
        }],
        run_step: AgentRunKind::Author.run_step_place(/*decision_position*/ 0),
        ..create
    })
}

fn preview_of(items: &[NativeStreamItem]) -> Option<RunPreview> {
    RunPreview::of_attempt(
        items,
        RunStepLimit::Open,
        &[],
        &[],
        storyos_core::AttemptDecision::Absent,
    )
}

/// The Run Preview of each batch that the fake appends for `request`.
async fn batch_previews(request: DestinationRequest) -> Vec<Option<RunPreview>> {
    let prepared = FakeDestination.prepare(&request).await.ok().unwrap();
    let mut batches = Batches::default();
    FakeDestination
        .exchange(prepared.prepared, &mut batches)
        .await;
    (batches.0.iter()).map(|batch| preview_of(batch)).collect()
}

fn preview(note: Option<&str>, answer_text: &str, change_text: &str) -> Option<RunPreview> {
    Some(RunPreview {
        answer_text: Some(answer_text.to_owned()),
        change_texts: Some(vec![change_text.to_owned()]),
        work_notes: note.map(|note| vec![note.to_owned()]),
    })
}

/// The script commits the partial message, the partial change, and the partial `answer` of the
/// `finish` call first, then the complete items. With no script, the fake commits its complete
/// items once. The preview shows the answer of `finish` as text (ADR 0111), and the message beside
/// the calls as the Work Note (ADR 0172).
#[tokio::test]
async fn the_script_commits_a_partial_answer_and_a_partial_change_before_the_complete_items() {
    let half: String = (ADVISORY_TEXT.chars())
        .take(ADVISORY_TEXT.chars().count() / 2)
        .collect();
    let previews = [
        batch_previews(decision(
            "Revise this passage: keep the voice. SCRIPT:stream_preview",
        ))
        .await,
        batch_previews(decision("Revise this passage: keep the voice.")).await,
    ];

    assert_eq!(
        previews,
        [
            vec![
                preview(
                    Some("I revise the passage and"),
                    &half,
                    "Guard the narrator v"
                ),
                preview(
                    Some(super::STREAM_PREVIEW_NOTE),
                    ADVISORY_TEXT,
                    PROSE_CHANGE_TEXT
                ),
            ],
            vec![preview(None, ADVISORY_TEXT, PROSE_CHANGE_TEXT)],
        ]
    );
}

/// The partial call takes the first half of the decoded characters of the last candidate text,
/// also when the text holds an escaped quote.
#[test]
fn the_partial_call_stops_in_the_first_half_of_the_decoded_candidate_text() {
    let change = |candidate_text: &str| ProseChangeCandidate {
        chapter_id: String::new(),
        manuscript_block_id: "b1".to_owned(),
        base_authoritative_revision_id: String::new(),
        candidate_text: candidate_text.to_owned(),
        explanation: "Keep the voice.".to_owned(),
    };
    let arguments = crate::propose_edit_plan::arguments(
        &[change("First text."), change("\"Run,\" she said.")],
        "Kept the voice.",
    );
    let call = crate::research_plan::function_call(ToolOperation::ProposeEdit, "", &arguments);

    let partial = super::partial_call(&call).unwrap();

    assert_eq!(
        (partial.state, preview_of(&[partial])),
        (
            StreamItemState::Provisional,
            Some(RunPreview {
                answer_text: None,
                change_texts: Some(vec!["First text.".to_owned(), "\"Run,\" s".to_owned()]),
                work_notes: None,
            })
        )
    );
}
