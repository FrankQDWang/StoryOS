//! Classify one conversation continuation input mapping without I/O.

const FULL_CONTINUATION_INPUT_PREFIX: &str = "Submit the complete current request.";

/// Whether the prior response of an incremental continuation read the current input of the
/// request: the selected Context text, the declared targets, the selection references, and the
/// passage input (ADR 0085).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PriorInput {
    /// The prior response read the current input, or the request sends no prior response.
    Current,
    /// The current input changed after the prior response read it. The incremental request sends
    /// the current input again before the Tool outputs, and the input says that it replaces the
    /// earlier input.
    Replaced,
}

/// What the prior response of a request called, and so the Host sentence of the request (ADR
/// 0110).
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum PriorResponseCalls {
    /// The request names no prior response, the prior response has a function call of this Run,
    /// or it is a response of an earlier Run with no function call.
    #[default]
    Other,
    /// The response with the `finish` call that ended an earlier Run. The request sends the
    /// current input and then the output of each call of that response (ADR 0111).
    EarlierRun,
    /// A response of an earlier RunStep of this Run of the author or Subrun with no function call
    /// and no final answer, and the request is of a RunStep before the last. The request sends
    /// `NO_FUNCTION_CALL_INPUT` in place of an empty input or of the full author request.
    NoFunctionCall,
    /// The same response, and the request is of the last RunStep. The request sends
    /// `NO_FUNCTION_CALL_FACTS`.
    NoFunctionCallInLastStep,
    /// A response of an earlier RunStep of this background Run with no function call, and the
    /// request is of a RunStep before the last. The request sends
    /// `BACKGROUND_NO_FUNCTION_CALL_INPUT`.
    BackgroundNoFunctionCall,
    /// The same response, and the request is of the last RunStep. The request sends
    /// `BACKGROUND_NO_FUNCTION_CALL_FACTS`.
    BackgroundNoFunctionCallInLastStep,
}

impl PriorResponseCalls {
    /// The value for a stored prior response: whether it is a response of the claimed Run, and the
    /// count of its function calls, for a request at `place`. Only an earlier RunStep with
    /// `tool_choice: "required"` gives such a response that a request names: another response with
    /// no function call ends its Run. A Run with an output Tool for its last RunStep is a
    /// background Run.
    pub fn of(of_claimed_run: bool, function_calls: usize, place: crate::RunStepPlace) -> Self {
        match (of_claimed_run, function_calls > 0) {
            (false, true) => return Self::EarlierRun,
            (false, false) | (true, true) => return Self::Other,
            (true, false) => {}
        }
        let limit = crate::RunStepLimit::within(place.max_run_steps, place.decision_position);
        match (limit, place.last_step_operation.is_some()) {
            (crate::RunStepLimit::Open, false) => Self::NoFunctionCall,
            (crate::RunStepLimit::Last, false) => Self::NoFunctionCallInLastStep,
            (crate::RunStepLimit::Open, true) => Self::BackgroundNoFunctionCall,
            (crate::RunStepLimit::Last, true) => Self::BackgroundNoFunctionCallInLastStep,
        }
    }

    /// The Host sentence of the request, or `None`.
    pub fn host_sentence(self) -> Option<&'static str> {
        match self {
            Self::Other | Self::EarlierRun => None,
            Self::NoFunctionCall => Some(crate::NO_FUNCTION_CALL_INPUT),
            Self::NoFunctionCallInLastStep => Some(crate::NO_FUNCTION_CALL_FACTS),
            Self::BackgroundNoFunctionCall => Some(crate::BACKGROUND_NO_FUNCTION_CALL_INPUT),
            Self::BackgroundNoFunctionCallInLastStep => {
                Some(crate::BACKGROUND_NO_FUNCTION_CALL_FACTS)
            }
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ContinuationInputMapping {
    None,
    Incremental,
    Full,
    NewTransport,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ContinuationIdentity {
    pub owner_user_id: String,
    pub project_id: String,
    pub conversation_id: String,
    pub destination_identity: String,
    pub evidence_revision: String,
    pub registration: String,
    pub adapter_mapping: String,
    pub use_binding: String,
    pub compatibility: String,
    pub covered_copy_restricted: bool,
    /// The digest of the Tool Exposure of the Attempt. A changed Exposure starts a new
    /// transport continuation with the full input (ADR 0033). It is not part of the processing
    /// boundary of `continuation_boundary_matches`.
    pub tool_exposure_digest: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ContinuationMappingInput {
    pub current: ContinuationIdentity,
    pub prior: Option<ContinuationIdentity>,
    pub mapping_can_represent: bool,
    /// The destination confirmed that the prior reference expired or is unusable.
    pub prior_reference_unusable: bool,
}

/// Ordinary author text can use a delta plus an eligible prior reference.
pub fn continuation_mapping_can_represent(author_message: &str) -> bool {
    !author_message.starts_with(FULL_CONTINUATION_INPUT_PREFIX)
}

/// Classify incremental, full, or new-transport input for one current admission.
pub fn map_continuation_input(input: &ContinuationMappingInput) -> ContinuationInputMapping {
    let Some(prior) = input.prior.as_ref() else {
        return ContinuationInputMapping::None;
    };
    // A changed Tool Exposure keeps the processing boundary and changes only the transport: the
    // request sends the full input with no prior reference (ADR 0033, ADR 0084).
    if prior.covered_copy_restricted
        || !continuation_boundary_matches(&input.current, prior)
        || input.current.tool_exposure_digest != prior.tool_exposure_digest
    {
        return ContinuationInputMapping::NewTransport;
    }
    // An incremental request sends only the new items, so it needs a usable prior reference.
    // Otherwise the request sends the full input (ADR 0033). A changed current input is a new
    // item of an incremental request (ADR 0085).
    if input.mapping_can_represent && !input.prior_reference_unusable {
        ContinuationInputMapping::Incremental
    } else {
        ContinuationInputMapping::Full
    }
}

/// Same Scope, conversation, destination, registration, mapping, and use boundary: the
/// processing boundary. The Tool Exposure is not part of it, so a changed Exposure permits the
/// full input under the current admission.
pub fn continuation_boundary_matches(
    current: &ContinuationIdentity,
    prior: &ContinuationIdentity,
) -> bool {
    current.owner_user_id == prior.owner_user_id
        && current.project_id == prior.project_id
        && current.conversation_id == prior.conversation_id
        && current.destination_identity == prior.destination_identity
        && current.evidence_revision == prior.evidence_revision
        && current.registration == prior.registration
        && current.adapter_mapping == prior.adapter_mapping
        && current.use_binding == prior.use_binding
        && current.compatibility == prior.compatibility
}

/// The role of a Model Attempt that can hold the response of a RunStep.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ResponseAttemptRole {
    Decision,
    /// The one successor of an unknown decision Attempt (ADR 0088).
    Successor,
}

/// The stored facts of one decision or successor Model Attempt of the Conversation.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ResponseAttemptFacts {
    pub role: ResponseAttemptRole,
    /// The Attempt has a Model Continuation Binding: it settled a complete response.
    pub bound: bool,
    /// The Attempt is of the Run of the request.
    pub own_run: bool,
    pub run_completed: bool,
    pub last_run_step: bool,
    /// The Attempt settled a model response that the Host received: no rejection and no
    /// request that was not sent.
    pub responded: bool,
}

/// Whether the Attempt holds the response of its RunStep (ADR 0088). A decision Attempt holds its
/// response. A successor that responded holds the response in place of its predecessor in its own
/// Run, and in a later Run only when it settled the last response of a completed Run.
fn holds_step_response(attempt: &ResponseAttemptFacts) -> bool {
    match attempt.role {
        ResponseAttemptRole::Decision => true,
        ResponseAttemptRole::Successor => {
            attempt.responded
                && (attempt.own_run || (attempt.run_completed && attempt.last_run_step))
        }
    }
}

/// The first of `attempts`, newest first, that holds the response of its RunStep: the latest
/// Attempt of the Conversation for the check before the dispatch.
pub fn latest_response_attempt(attempts: &[ResponseAttemptFacts]) -> Option<usize> {
    attempts.iter().position(holds_step_response)
}

/// The Attempt whose response a request continues from, of `attempts` newest first. In its own
/// Run a request continues from the latest bound response. Across Runs it continues only from the
/// last response of the latest completed Run, so when that response has no binding the request has
/// no prior response and sends the earlier turns (ADR 0102).
pub fn prior_response_attempt(attempts: &[ResponseAttemptFacts]) -> Option<usize> {
    let index = attempts.iter().position(|attempt| match attempt.own_run {
        true => attempt.bound,
        false => attempt.run_completed && attempt.last_run_step && holds_step_response(attempt),
    })?;
    attempts[index].bound.then_some(index)
}

#[cfg(test)]
#[path = "continuation_input_tests.rs"]
mod tests;
