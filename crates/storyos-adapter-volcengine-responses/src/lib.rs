//! The Model Provider Adapter of the Volcengine Agent Plan Responses route (ADR 0033, ADR 0039).

mod capture_wire;
mod embedding;
mod intent_wire;
mod pass_wire;
mod probe;
mod response;
mod step_limit_wire;
mod stream;
mod subrun_wire;
mod wire;

use std::time::Duration;

pub use embedding::{AgentPlanEmbeddingExchange, AgentPlanEmbeddings};

use storyos_application::{
    CacheSetting, CreatePurpose, CredentialResolver, DestinationRequest, ModelProviderAdapter,
    ModelStreamSink, Observation, PreDispatchRefusal, PreparedRequest, RejectionCondition,
    RequestAttempt, RequestRoute, ResolvedCredential, RetrieveRequest, WirePayloadProjection,
};
use storyos_core::{ModelAdapter, ToolExposure};

const EXECUTION_PROFILE: &str = "storyos.volcengine-agent-plan.execution.v1";

/// The native code of an HTTP 400 rejection of a prior response reference that the destination
/// does not have (live observation, 2026-10-12). It does not tell an expired reference from
/// another one.
const PREVIOUS_RESPONSE_NOT_FOUND: &str = "InvalidParameter.PreviousResponseNotFound";

/// The start of the native message of an input above the model window (live observation,
/// 2026-10-14). Its code `InvalidParameter` is the same as for other parameter errors.
const INPUT_TOO_LONG_MESSAGE: &str = "Total tokens of image and text exceed max message tokens";

/// Sends each admitted Create or Retrieve request once, with no retry, redirect, or fallback. It
/// asks for no explicit cache. The streaming mapping reads typed server-sent events. The route
/// has no abort operation, so it refuses each Abort before the dispatch claim.
/// It resolves the Credential Reference of each request through `resolver` before the dispatch
/// claim.
pub struct AgentPlanResponses<R> {
    pub resolver: R,
}

/// The single-use prepared exchange of one Agent Plan request.
pub struct AgentPlanExchange(Exchange);

enum Exchange {
    Send {
        url: String,
        body: String,
        credential: ResolvedCredential,
        timeout: Duration,
        continues: bool,
        /// The mapping revision of a streamed request, `None` for a request that is not streamed.
        stream: Option<String>,
    },
    /// One read of a stored response. It never sends the original request again.
    Retrieve {
        url: String,
        credential: ResolvedCredential,
        timeout: Duration,
    },
    /// A lost claim committed this Attempt. The request is not sent again.
    Reobserve,
}

impl<R: CredentialResolver> ModelProviderAdapter for AgentPlanResponses<R> {
    const ADAPTERS: &'static [ModelAdapter] = &[ModelAdapter::VolcengineAgentPlanResponses];
    type Prepared = AgentPlanExchange;

    #[tracing::instrument(skip_all, level = "debug")]
    async fn prepare(
        &self,
        request: &DestinationRequest,
    ) -> Result<PreparedRequest<AgentPlanExchange>, PreDispatchRefusal> {
        let create = match request {
            DestinationRequest::Create(create) => create,
            DestinationRequest::Retrieve(retrieve) => return self.prepare_retrieve(retrieve).await,
            // The Responses API of the route has no cancel or abort operation (ADR 0057).
            DestinationRequest::Abort(_) => return Err(PreDispatchRefusal::UnsupportedRequest),
        };
        let route = &create.route;
        let (Some(endpoint), Some(bounds)) = (&route.endpoint, route.bounds) else {
            return Err(PreDispatchRefusal::UnsupportedRequest);
        };
        current_mapping(route)?;
        // A qualification probe holds no reply form, so it does not stream (ADR 0049).
        let probe = matches!(create.purpose, CreatePurpose::ToolQualification(_));
        let body = match (&create.purpose, &create.previous_response_reference) {
            (CreatePurpose::Decision, _) => {
                wire::create_body(create, &route.provider_model_id, bounds)
            }
            (CreatePurpose::ToolQualification(probe), _) => {
                probe::probe_body(probe, create, &route.provider_model_id, bounds)
                    .ok_or(PreDispatchRefusal::UnsupportedRequest)?
            }
            (CreatePurpose::CompactionSummary, Some(reference)) => wire::summary_body(
                reference,
                &create.tool_outputs,
                &create.unexecuted_call_ids,
                &create.run_step.unexecuted_call_output(),
                &route.provider_model_id,
                bounds,
            ),
            // A summary needs the continuation chain of the Conversation.
            (CreatePurpose::CompactionSummary, _) => {
                return Err(PreDispatchRefusal::UnsupportedRequest);
            }
            // The capture form (ADR 0094).
            (CreatePurpose::MemoryCapture(kind), _) if create.capture_complete() => {
                capture_wire::capture_body(create, *kind, &route.provider_model_id, bounds)
            }
            // The pass form (ADR 0094).
            (CreatePurpose::MemoryConsolidation, _) if create.pass_complete() => {
                pass_wire::pass_body(create, &route.provider_model_id, bounds)
            }
            // The intent pass form (ADR 0101).
            (CreatePurpose::IntentPass, _) if create.intent_pass_complete() => {
                intent_wire::intent_pass_body(create, &route.provider_model_id, bounds)
            }
            // The Subrun form (ADR 0103).
            (CreatePurpose::Subrun, _) if create.subrun_complete() => {
                subrun_wire::subrun_body(create, &route.provider_model_id, bounds)
            }
            (
                CreatePurpose::MemoryCapture(_)
                | CreatePurpose::MemoryConsolidation
                | CreatePurpose::IntentPass
                | CreatePurpose::Subrun,
                _,
            ) => {
                return Err(PreDispatchRefusal::UnsupportedRequest);
            }
        };
        let body = match (route.reasoning_effort, probe) {
            (Some(effort), false) => with_reasoning_effort(&body, effort.as_str()),
            // The probe body does not change (ADR 0110).
            (_, true) | (None, false) => body,
        };
        let projection = WirePayloadProjection {
            execution_profile: EXECUTION_PROFILE.to_owned(),
            mapping_revision: route.mapping_revision.clone(),
            digest: format!("sha256:{}", storyos_core::hex_sha256(body.as_bytes())),
            serialized_payload: Some(body.clone()),
            cache_setting: Some(CacheSetting::DestinationDefault),
        };
        if let RequestAttempt::Claimed(_) = create.attempt {
            return Ok(PreparedRequest {
                projection,
                prepared: AgentPlanExchange(Exchange::Reobserve),
            });
        }
        let credential = self.credential(route).await?;
        Ok(PreparedRequest {
            projection,
            prepared: AgentPlanExchange(Exchange::Send {
                url: format!("{}/responses", endpoint.trim_end_matches('/')),
                body,
                credential,
                timeout: bounds.timeout,
                continues: create.previous_response_reference.is_some(),
                stream: (!probe).then(|| route.mapping_revision.clone()),
            }),
        })
    }

    #[tracing::instrument(skip_all, level = "debug")]
    async fn exchange(
        &self,
        prepared: AgentPlanExchange,
        sink: &mut impl ModelStreamSink,
    ) -> Observation {
        let (url, body, credential, timeout, continues, stream) = match prepared.0 {
            Exchange::Send {
                url,
                body,
                credential,
                timeout,
                continues,
                stream,
            } => (url, body, credential, timeout, continues, stream),
            Exchange::Retrieve {
                url,
                credential,
                timeout,
            } => return retrieve(&url, &credential, timeout).await,
            Exchange::Reobserve => {
                return Observation::OutcomeUnknown {
                    response_reference: None,
                };
            }
        };
        let post = Method::Post { body, continues };
        let observation = match send(post, &url, &credential, timeout).await {
            Sent::Settled(observation) => observation,
            Sent::Accepted(response) => match stream {
                Some(mapping_revision) => {
                    return stream::observe(
                        response,
                        &mapping_revision,
                        stream::CommitPolicy {
                            bound: storyos_application::PROVISIONAL_STREAM_EVENT_BOUND,
                            interval: storyos_application::PROVISIONAL_STREAM_COMMIT_INTERVAL,
                        },
                        sink,
                    )
                    .await;
                }
                None => match response.bytes().await {
                    Ok(bytes) => response::observe(&bytes),
                    Err(_) => Observation::OutcomeUnknown {
                        response_reference: None,
                    },
                },
            },
        };
        if let Observation::Terminal(response) = &observation
            && !response.items.is_empty()
        {
            // The response is already complete, so a stop changes nothing that it reports.
            sink.append(&response.items).await;
        }
        observation
    }
}

/// Refuses each request on a mapping that is not the current one: a decision, a summary, a
/// capture, a pass, a qualification probe, and a Retrieve (ADR 0097).
fn current_mapping(route: &RequestRoute) -> Result<(), PreDispatchRefusal> {
    match route.mapping_revision == storyos_core::AGENT_PLAN_MAPPING_REVISION {
        true => Ok(()),
        false => Err(PreDispatchRefusal::UnsupportedRequest),
    }
}

impl<R: CredentialResolver> AgentPlanResponses<R> {
    /// A GET of the stored response. The Host admits it only for a retained reference.
    async fn prepare_retrieve(
        &self,
        retrieve: &RetrieveRequest,
    ) -> Result<PreparedRequest<AgentPlanExchange>, PreDispatchRefusal> {
        let route = &retrieve.route;
        let (Some(endpoint), Some(bounds)) = (&route.endpoint, route.bounds) else {
            return Err(PreDispatchRefusal::UnsupportedRequest);
        };
        current_mapping(route)?;
        let path = format!("/responses/{}", retrieve.response_reference);
        let wire = storyos_core::canonical_json(&serde_json::json!({
            "method": "GET",
            "path": path,
        }));
        let projection = WirePayloadProjection {
            execution_profile: EXECUTION_PROFILE.to_owned(),
            mapping_revision: route.mapping_revision.clone(),
            digest: format!("sha256:{}", storyos_core::hex_sha256(wire.as_bytes())),
            serialized_payload: Some(wire),
            cache_setting: None,
        };
        if let RequestAttempt::Claimed(_) = retrieve.attempt {
            return Ok(PreparedRequest {
                projection,
                prepared: AgentPlanExchange(Exchange::Reobserve),
            });
        }
        let credential = self.credential(route).await?;
        Ok(PreparedRequest {
            projection,
            prepared: AgentPlanExchange(Exchange::Retrieve {
                url: format!("{}{path}", endpoint.trim_end_matches('/')),
                credential,
                timeout: bounds.timeout,
            }),
        })
    }

    async fn credential(
        &self,
        route: &RequestRoute,
    ) -> Result<ResolvedCredential, PreDispatchRefusal> {
        let Some(reference) = &route.credential_reference else {
            return Err(PreDispatchRefusal::CredentialUnavailable);
        };
        self.resolver
            .resolve(reference)
            .await
            .ok_or(PreDispatchRefusal::CredentialUnavailable)
    }
}

/// A function declaration keeps execution in the Host. A hosted type would let the Provider run the Tool (ADR 0084).
fn strict_tools(exposure: &ToolExposure) -> serde_json::Value {
    exposure
        .declarations()
        .into_iter()
        .map(|declaration| {
            serde_json::json!({
                "type": "function",
                "name": declaration.name,
                "description": declaration.description,
                "parameters": declaration.parameters,
                "strict": true,
            })
        })
        .collect()
}

/// Adds the Reasoning Effort of the Run to one request body: `"reasoning": {"effort": <value>}`
/// (ADR 0110). Each body form of a Run gets it from this one place.
fn with_reasoning_effort(body: &str, effort: &str) -> String {
    let mut value: serde_json::Value =
        serde_json::from_str(body).expect("a body form is canonical JSON");
    value
        .as_object_mut()
        .expect("a body form is a JSON object")
        .insert(
            "reasoning".to_owned(),
            serde_json::json!({ "effort": effort }),
        );
    body_text(&value)
}

/// The text of a request body: the canonical JSON form, except that the Work Note `note` is the
/// first member of each `properties` object, so that the model writes the Work Note before the
/// other arguments (ADR 0144). The digest and the stored body are this text.
fn body_text(value: &serde_json::Value) -> String {
    let mut text = String::new();
    append_body_text(&mut text, value, false);
    text
}

fn append_body_text(text: &mut String, value: &serde_json::Value, properties: bool) {
    match value {
        serde_json::Value::Object(fields) => {
            // The keys of a `serde_json::Map` are in the order of the canonical form.
            let mut keys: Vec<&String> = fields.keys().collect();
            if properties {
                keys.sort_by_key(|key| key.as_str() != storyos_core::WORK_NOTE);
            }
            text.push('{');
            for (index, key) in keys.into_iter().enumerate() {
                if index > 0 {
                    text.push(',');
                }
                text.push_str(&storyos_core::canonical_json(&serde_json::Value::from(
                    key.as_str(),
                )));
                text.push(':');
                append_body_text(text, &fields[key], key == "properties");
            }
            text.push('}');
        }
        serde_json::Value::Array(values) => {
            text.push('[');
            for (index, child) in values.iter().enumerate() {
                if index > 0 {
                    text.push(',');
                }
                append_body_text(text, child, false);
            }
            text.push(']');
        }
        other => text.push_str(&storyos_core::canonical_json(other)),
    }
}

/// One GET of a stored response. A response that is not terminal yet is OutcomeUnknown. A
/// rejection keeps its native code, for example for a reference that the destination does not have.
async fn retrieve(url: &str, credential: &ResolvedCredential, timeout: Duration) -> Observation {
    match send(Method::Get, url, credential, timeout).await {
        Sent::Settled(observation) => observation,
        Sent::Accepted(response) => match response.bytes().await {
            Ok(bytes) => response::observe(&bytes),
            Err(_) => Observation::OutcomeUnknown {
                response_reference: None,
            },
        },
    }
}

enum Method {
    /// `continues` is true when the request names a prior response.
    Post {
        body: String,
        continues: bool,
    },
    Get,
}

/// The result of one request: a successful status with its unread body, or a settled observation.
enum Sent {
    Accepted(reqwest::Response),
    Settled(Observation),
}

/// One request with no retry. A failure before the request leaves this process is NotSubmitted.
async fn send(
    method: Method,
    url: &str,
    credential: &ResolvedCredential,
    timeout: Duration,
) -> Sent {
    let unknown = Observation::OutcomeUnknown {
        response_reference: None,
    };
    let Some(client) = single_request_client(timeout) else {
        return Sent::Settled(Observation::NotSubmitted);
    };
    // A failed read is OutcomeUnknown, also a timeout before the connection. It proves nothing.
    let read = matches!(method, Method::Get);
    let continues = matches!(
        method,
        Method::Post {
            continues: true,
            ..
        }
    );
    let request = match method {
        Method::Post { body, .. } => client
            .post(url)
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(body),
        Method::Get => client.get(url),
    };
    let sent = request.bearer_auth(credential.expose()).send().await;
    let response = match sent {
        Ok(response) => response,
        Err(error) if error.is_builder() || (error.is_connect() && !read) => {
            return Sent::Settled(Observation::NotSubmitted);
        }
        Err(_) => return Sent::Settled(unknown),
    };
    let status = response.status();
    if status.is_server_error() {
        return Sent::Settled(unknown);
    }
    if !status.is_success() {
        let bytes = response.bytes().await;
        let body = bytes.as_deref().unwrap_or_default();
        let (condition, detail) = rejection(status.as_u16(), body, continues);
        return Sent::Settled(Observation::Rejected { condition, detail });
    }
    Sent::Accepted(response)
}

/// A client for one request: HTTP/1.1, no pooled connection, no retry, no redirect, and no proxy.
fn single_request_client(timeout: Duration) -> Option<reqwest::Client> {
    reqwest::Client::builder()
        .http1_only()
        .pool_max_idle_per_host(/*max*/ 0)
        .retry(reqwest::retry::never())
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .timeout(timeout)
        .build()
        .ok()
}

/// The condition, and the HTTP status and the native error code as the detail. The Provider
/// message text is not kept. An input above the model window gets the `InputTooLong` condition,
/// and a continuation whose prior response the destination does not have gets
/// `ContinuationUnusable`.
fn rejection(status: u16, body: &[u8], continues: bool) -> (RejectionCondition, String) {
    let error = serde_json::from_slice::<serde_json::Value>(body)
        .ok()
        .and_then(|body| body.get("error").cloned());
    let too_long = error
        .as_ref()
        .and_then(|error| error.get("message")?.as_str())
        .is_some_and(|message| message.starts_with(INPUT_TOO_LONG_MESSAGE));
    let code = error
        .as_ref()
        .and_then(|error| error.get("code")?.as_str().map(str::to_owned))
        .filter(|code| {
            (1..=64).contains(&code.len())
                && code
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'))
        });
    let condition = if too_long {
        RejectionCondition::InputTooLong
    } else if continues && status == 400 && code.as_deref() == Some(PREVIOUS_RESPONSE_NOT_FOUND) {
        RejectionCondition::ContinuationUnusable
    } else {
        RejectionCondition::NoCondition
    };
    let detail = match code {
        Some(code) => format!("http_{status}:{code}"),
        None => format!("http_{status}"),
    };
    (condition, detail)
}

#[cfg(test)]
#[path = "exchange_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "tool_loop_wire_tests.rs"]
mod tool_loop_wire_tests;

#[cfg(test)]
#[path = "skill_wire_tests.rs"]
mod skill_wire_tests;

#[cfg(test)]
#[path = "earlier_turns_wire_tests.rs"]
mod earlier_turns_wire_tests;

#[cfg(test)]
#[path = "chapter_list_wire_tests.rs"]
mod chapter_list_wire_tests;

#[cfg(test)]
#[path = "memory_index_wire_tests.rs"]
mod memory_index_wire_tests;

#[cfg(test)]
#[path = "plan_wire_tests.rs"]
mod plan_wire_tests;

#[cfg(test)]
#[path = "reasoning_effort_wire_tests.rs"]
mod reasoning_effort_wire_tests;

#[cfg(test)]
#[path = "work_note_wire_tests.rs"]
mod work_note_wire_tests;
