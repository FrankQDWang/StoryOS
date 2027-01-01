use storyos_application::{
    CreatePurpose, CreateRequest, DeclaredTarget, DestinationRequest, PriorResponseCalls,
    ToolOutput, ToolOutputOrigin,
};
use storyos_core::{AgentRunKind, DeclaredTargetKind, ExposureFacts, StreamItemRole, ToolExposure};

/// The first decision request of a Run of the author with `message`, which continues a prior
/// response of `prior_response` with `tool_outputs`.
fn decision(
    message: &str,
    prior_response: PriorResponseCalls,
    tool_outputs: Vec<ToolOutput>,
) -> CreateRequest {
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
    CreateRequest {
        purpose: CreatePurpose::Decision,
        author_message: message.to_owned(),
        prior_response,
        tool_outputs,
        run_step: AgentRunKind::Author.run_step_place(/*decision_position*/ 0),
        ..create
    }
}

/// The roles of the items of the fake response to `request`, through the same request filter
/// as the fake destination.
fn roles(request: &CreateRequest) -> Vec<StreamItemRole> {
    let run_request = crate::tool_loop_plan::run_request(request);
    crate::tool_loop_plan::plan(&run_request)
        .items
        .iter()
        .map(|item| item.role)
        .collect()
}

/// `SCRIPT:blank_first` gives a response with no text and no call to the first request of its
/// Run, also when that request continues the response with the `finish` call of an earlier Run
/// (ADR 0111). The next request, after the response with no function call, gets the `finish` call.
#[test]
fn blank_first_gives_the_blank_response_to_the_first_request_of_a_continued_run() {
    let finish_output = ToolOutput {
        call_id: "call_finish".to_owned(),
        name: "finish".to_owned(),
        arguments: r#"{"used_memory":[]}"#.to_owned(),
        output: String::new(),
        origin: ToolOutputOrigin::PriorResponse,
    };
    let requests = [
        decision("SCRIPT:blank_first", PriorResponseCalls::Other, Vec::new()),
        decision(
            "SCRIPT:blank_first",
            PriorResponseCalls::EarlierRun,
            vec![finish_output],
        ),
        decision(
            "SCRIPT:blank_first",
            PriorResponseCalls::NoFunctionCall,
            Vec::new(),
        ),
    ];

    assert_eq!(
        requests.each_ref().map(roles),
        [
            vec![StreamItemRole::Assistant],
            vec![StreamItemRole::Assistant],
            vec![StreamItemRole::Assistant, StreamItemRole::Tool],
        ]
    );
}

/// `SCRIPT:text_answer` gives the final answer as a text with no function call, so the Run ends at
/// its first response (ADR 0111).
#[test]
fn text_answer_gives_the_final_answer_as_a_text_with_no_function_call() {
    let request = CreateRequest {
        tool_choice: storyos_core::ToolChoice::Required,
        ..decision("SCRIPT:text_answer", PriorResponseCalls::Other, Vec::new())
    };
    let items = crate::tool_loop_plan::plan(&request).items;
    assert_eq!(
        (items.iter())
            .map(|item| (item.role, item.text.as_deref()))
            .collect::<Vec<_>>(),
        [(StreamItemRole::Assistant, Some(storyos_core::ADVISORY_TEXT))]
    );
}

/// The function names of the fake response to `request`.
fn names(request: &CreateRequest) -> Vec<String> {
    crate::tool_loop_plan::plan(request)
        .items
        .iter()
        .filter_map(|item| item.name.clone())
        .collect()
}

/// `SCRIPT:finish_later` moves the `finish` call of a prose change to the next request, so the
/// Run has a second RunStep (ADR 0111). With no script, the `finish` call is beside the call.
#[test]
fn finish_later_moves_the_finish_call_of_a_prose_change_to_the_next_request() {
    let request = |message: &str, tool_outputs: Vec<ToolOutput>| CreateRequest {
        chapter_id: "c1".to_owned(),
        declared_targets: vec![DeclaredTarget {
            chapter_id: "c1".to_owned(),
            block_id: "b1".to_owned(),
            base_revision_id: "r1".to_owned(),
            collection: false,
            extent: storyos_core::BlockExtent::Whole,
            kind: DeclaredTargetKind::ChapterBlock,
            block_text: "The tide came in.".to_owned(),
        }],
        ..decision(message, PriorResponseCalls::Other, tool_outputs)
    };
    let later = "Revise this passage: keep the voice. SCRIPT:finish_later";
    let proposed = ToolOutput {
        call_id: "call_propose_edit_0_0".to_owned(),
        name: "propose_edit".to_owned(),
        arguments: "{}".to_owned(),
        output: "Opened.".to_owned(),
        origin: ToolOutputOrigin::PriorResponse,
    };

    assert_eq!(
        [
            names(&request("Revise this passage: keep the voice.", Vec::new())),
            names(&request(later, Vec::new())),
            names(&request(later, vec![proposed])),
        ],
        [
            vec!["propose_edit".to_owned(), "finish".to_owned()],
            vec!["propose_edit".to_owned()],
            vec!["finish".to_owned()],
        ]
    );
}
