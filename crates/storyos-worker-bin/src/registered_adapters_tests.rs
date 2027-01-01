use std::sync::Mutex;

use storyos_adapter_fake_destination::FakeDestination;
use storyos_adapter_volcengine_responses::AgentPlanResponses;
use storyos_application::{
    CreateRequest, CredentialReference, CredentialResolver, DestinationRequest,
    ModelProviderAdapter, PreDispatchRefusal, RequestAttempt, RequestBounds, RequestRoute,
    ResolvedCredential,
};
use storyos_core::ModelAdapter;

use super::RegisteredAdapters;
use crate::credential::SettingsCredentials;

const REFERENCE: &str = storyos_core::AGENT_PLAN_CREDENTIAL_REFERENCE;
const CREDENTIAL_CANARY: &str = "storyos-credential-canary-7f3c";

/// Keeps the tests that reach the `prepare` span apart. While the process has one subscriber,
/// `tracing` decides the interest of a callsite from the thread that reaches it first, and it
/// keeps that decision. A thread with no subscriber must not be first while the Diagnostic
/// Projection test has its subscriber, or that test gets no `prepare` span.
static PREPARE_SPAN_TEST_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Records each resolved reference and returns a test value that is not a real credential.
struct RecordingResolver {
    available: bool,
    seen: Mutex<Vec<CredentialReference>>,
}

impl CredentialResolver for RecordingResolver {
    async fn resolve(&self, reference: &CredentialReference) -> Option<ResolvedCredential> {
        self.seen.lock().unwrap().push(reference.clone());
        self.available
            .then(|| ResolvedCredential::new(CREDENTIAL_CANARY.to_owned()))
    }
}

fn create(adapter: ModelAdapter, reference: Option<&str>) -> DestinationRequest {
    DestinationRequest::Create(CreateRequest {
        attempt: RequestAttempt::New,
        purpose: storyos_application::CreatePurpose::Decision,
        route: RequestRoute {
            adapter,
            provider_model_id: "doubao-seed-2.1-pro".to_owned(),
            // Each adapter accepts only its tool loop mapping (ADR 0091).
            mapping_revision: match adapter {
                ModelAdapter::HostFake => storyos_core::HOST_FAKE_TOOL_LOOP_MAPPING_REVISION,
                ModelAdapter::VolcengineAgentPlanResponses => {
                    storyos_core::AGENT_PLAN_REGISTRATION.mapping_revision
                }
            }
            .to_owned(),
            endpoint: Some(storyos_core::AGENT_PLAN_ENDPOINT.to_owned()),
            credential_reference: reference.map(|value| CredentialReference(value.to_owned())),
            bounds: Some(RequestBounds {
                max_output_tokens: 8192,
                timeout: std::time::Duration::from_secs(/*secs*/ 180),
            }),
            reasoning_effort: None,
        },
        author_message: "Tighten this paragraph.".to_owned(),
        chapter_id: "018f0000-0000-7001-8000-0000000000c1".to_owned(),
        passage_resolution: None,
        passage_input: None,
        context: Vec::new(),
        earlier_author_messages: Vec::new(),
        earlier_turns: None,
        declared_targets: Vec::new(),
        selection_references: Vec::new(),
        previous_response_reference: None,
        prior_input: storyos_application::PriorInput::Current,
        prior_response: storyos_application::PriorResponseCalls::Other,
        tool_exposure: storyos_core::ToolExposure::empty(),
        tool_choice: storyos_core::ToolChoice::Required,
        successor_of: None,
        tool_outputs: Vec::new(),
        run_step: storyos_core::AgentRunKind::Author.run_step_place(/*decision_position*/ 0),
        unexecuted_call_ids: Vec::new(),
        changed_chapters: Vec::new(),
        later_text: false,
    })
}

async fn prepare(
    available: bool,
    request: DestinationRequest,
) -> (Result<(), PreDispatchRefusal>, Vec<CredentialReference>) {
    let adapters = RegisteredAdapters {
        fake: FakeDestination,
        agent_plan: AgentPlanResponses {
            resolver: RecordingResolver {
                available,
                seen: Mutex::default(),
            },
        },
    };
    let prepared = adapters.prepare(&request).await.map(|_| ());
    (
        prepared,
        adapters.agent_plan.resolver.seen.into_inner().unwrap(),
    )
}

#[tokio::test]
async fn each_request_uses_the_adapter_of_its_registration_and_its_credential_reference() {
    let _test_guard = PREPARE_SPAN_TEST_LOCK.lock().await;
    let reference = CredentialReference(REFERENCE.to_owned());

    assert_eq!(
        [
            prepare(
                /*available*/ true,
                create(ModelAdapter::HostFake, None)
            )
            .await,
            prepare(
                /*available*/ false,
                create(ModelAdapter::VolcengineAgentPlanResponses, Some(REFERENCE))
            )
            .await,
            prepare(
                /*available*/ true,
                create(ModelAdapter::VolcengineAgentPlanResponses, None)
            )
            .await,
            prepare(
                /*available*/ true,
                create(ModelAdapter::VolcengineAgentPlanResponses, Some(REFERENCE))
            )
            .await,
        ],
        [
            (Ok(()), vec![]),
            (
                Err(PreDispatchRefusal::CredentialUnavailable),
                vec![reference.clone()]
            ),
            (Err(PreDispatchRefusal::CredentialUnavailable), vec![]),
            (Ok(()), vec![reference]),
        ]
    );
}

/// Collects the JSON lines of the Diagnostic Projection in memory.
#[derive(Clone, Default)]
struct Projection(std::sync::Arc<Mutex<Vec<u8>>>);

impl std::io::Write for Projection {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

#[tokio::test]
async fn a_resolved_credential_never_reaches_the_diagnostic_projection() {
    let _test_guard = PREPARE_SPAN_TEST_LOCK.lock().await;
    let projection = Projection::default();
    let writer = projection.clone();
    let subscriber = tracing_subscriber::fmt()
        .json()
        .with_max_level(tracing::Level::DEBUG)
        .with_span_events(tracing_subscriber::fmt::format::FmtSpan::CLOSE)
        .with_writer(move || writer.clone())
        .finish();
    let _default = tracing::subscriber::set_default(subscriber);

    let adapters = RegisteredAdapters {
        fake: FakeDestination,
        agent_plan: AgentPlanResponses {
            resolver: SettingsCredentials {
                agent_plan_api_key: Some(CREDENTIAL_CANARY.into()),
                exa_api_key: None,
            },
        },
    };
    let prepared = adapters
        .prepare(&create(
            ModelAdapter::VolcengineAgentPlanResponses,
            Some(REFERENCE),
        ))
        .await
        .map(|prepared| prepared.projection);

    let lines = String::from_utf8(projection.0.lock().unwrap().clone()).unwrap();
    assert_eq!(
        (
            prepared.map(|projection| format!("{projection:?}").contains(CREDENTIAL_CANARY)),
            lines.contains(r#""name":"prepare""#),
            lines.contains(CREDENTIAL_CANARY),
        ),
        (Ok(false), true, false)
    );
}
