//! The function calls of the prior response that a request names. The request gives exactly one
//! output for each of them, because each native function call needs its output (ADR 0085).
//! The response comes from the prior binding of the request, not from a RunStep
//! position: a RunStep that read a steering input before its request has no Model Attempt.

use storyos_application::{
    ClaimedAgentRun, CompleteAgentRunError, PriorResponseCalls, ToolOutput, ToolOutputOrigin,
};

use crate::agent_run_tool_authority::damaged;
use crate::agent_run_work::complete_unavailable;
use crate::model_attempt_items::ItemText;

/// The record that names the prior response of a request.
#[derive(Clone, Copy)]
pub(crate) enum PriorKey<'a> {
    /// The prior Model Continuation Binding of an ordinary request.
    Binding(&'a str),
    /// The prior Model Attempt of the chain of a summary request.
    Attempt(&'a str),
}

/// One function call item of the prior response.
struct PriorCall {
    call_id: String,
    name: String,
    arguments: String,
}

impl PriorCall {
    /// The call of the stored item `item`, or `None` for an item with no call identifier.
    /// Each text is the text of the model.
    fn of(item: &serde_json::Value) -> Option<Self> {
        let item = crate::model_attempt_items::stored_item(item);
        let text = |field: Option<ItemText>| field.map(|text| text.original().into_owned());
        Some(Self {
            call_id: text(item.call_id)?,
            name: text(item.name).unwrap_or_default(),
            arguments: text(item.arguments).unwrap_or_default(),
        })
    }
}

/// The bound response that a request continues.
pub(crate) struct PriorResponse {
    decision_id: Option<String>,
    /// Each call of a function request Decision is a ToolCall of the Run.
    function_request: bool,
    /// The response settled an advisory Decision: the final answer of its Run (ADR 0111).
    final_answer: bool,
    /// The function call items of the response, in item order.
    calls: Vec<PriorCall>,
    /// The Run of the Model Attempt of the response.
    run_id: String,
}

impl PriorResponse {
    /// The bound response that `key` names. A reference does not name one response: a test
    /// adapter can report the reference of an earlier response again.
    pub(crate) async fn load(
        client: &crate::statement_cache::Client,
        claim: &ClaimedAgentRun,
        key: PriorKey<'_>,
    ) -> Result<Self, CompleteAgentRunError> {
        let (binding, attempt) = match key {
            PriorKey::Binding(binding) => (Some(binding), None),
            PriorKey::Attempt(attempt) => (None, Some(attempt)),
        };
        let row = client
            .query_opt(
                "SELECT decision_id::text, payload #>> '{decision,kind}',
                        jsonb_path_query_array(payload, '$.items[*] ? (@.role == \"tool\")')::text,
                        run_id::text
                   FROM storyos.model_attempts
                  WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                    AND continuation_binding_id IS NOT NULL
                    AND (continuation_binding_id = $3::text::uuid
                         OR model_attempt_id = $4::text::uuid)",
                &[
                    &claim.project_scope.owner_user_id.as_ref(),
                    &claim.project_scope.project_id.as_ref(),
                    &binding,
                    &attempt,
                ],
            )
            .await
            .map_err(complete_unavailable)?
            .ok_or_else(|| damaged("The prior response of the request is missing"))?;
        let items: Vec<serde_json::Value> = serde_json::from_str(row.get(/*idx*/ 2))
            .map_err(|error| CompleteAgentRunError::Unavailable(Box::new(error)))?;
        let kind = row.get::<_, Option<&str>>(/*idx*/ 1);
        Ok(Self {
            decision_id: row.get(/*idx*/ 0),
            function_request: kind == Some("tool_request"),
            final_answer: kind == Some("advisory"),
            calls: items.iter().filter_map(PriorCall::of).collect(),
            run_id: row.get(/*idx*/ 3),
        })
    }

    /// The earlier turns that the response has for a request of the claimed Run.
    pub(crate) fn held_turns(&self, claim: &ClaimedAgentRun) -> storyos_core::HeldTurns<'_> {
        storyos_core::HeldTurns::of_response(&self.run_id, &claim.run_id)
    }

    /// The Decision whose ToolCalls answer the calls of the response.
    pub(crate) fn decision_id(&self) -> Option<&str> {
        self.decision_id.as_deref()
    }

    /// The stored facts of the response for a request of the claimed Run at `place`. Core decides
    /// (ADR 0111).
    pub(crate) fn calls(
        &self,
        claim: &ClaimedAgentRun,
        place: storyos_core::RunStepPlace,
    ) -> PriorResponseCalls {
        PriorResponseCalls::of(
            self.run_id == claim.run_id,
            self.earlier_or_own_calls(claim),
            self.final_answer,
            place,
        )
    }

    /// The count of the calls of the response, or 0 for the response of the last RunStep of an
    /// earlier Run. That response is not a function request, and the Host executed none of its
    /// calls, so the request answers them as unexecuted calls.
    fn earlier_or_own_calls(&self, claim: &ClaimedAgentRun) -> usize {
        match self.run_id == claim.run_id || self.function_request {
            true => self.calls.len(),
            false => 0,
        }
    }

    /// The output of each call of the response when it is the response with the `finish` call that
    /// ended an earlier Run of the Conversation. The Run of a request has no ToolCall for those
    /// calls, so the request gives each of them its output here (ADR 0111). The call sends no
    /// result again: a result is Context, and the Context Assembly of this Run did not select it.
    /// The response of the last RunStep of an earlier Run gets no output here: its calls are
    /// unexecuted calls.
    pub(crate) fn earlier_run_outputs(&self, claim: &ClaimedAgentRun) -> Vec<ToolOutput> {
        if self.run_id == claim.run_id || !self.function_request {
            return Vec::new();
        }
        self.calls
            .iter()
            .map(|call| ToolOutput {
                call_id: call.call_id.clone(),
                name: call.name.clone(),
                arguments: call.arguments.clone(),
                output: storyos_core::earlier_run_call_output(&call.name).to_owned(),
                origin: ToolOutputOrigin::PriorResponse,
            })
            .collect()
    }

    /// The output text that a request at `place` gives each call of the response when the response
    /// is not a function request: the sentence of an unexecuted call. The Host executed
    /// no call of such a response. The compaction estimate counts these texts, as the request
    /// sends them.
    pub(crate) fn unexecuted_call_outputs(&self, place: storyos_core::RunStepPlace) -> Vec<String> {
        match self.function_request {
            true => Vec::new(),
            false => vec![place.unexecuted_call_output(); self.calls.len()],
        }
    }

    /// The calls of the response that no output of `outputs` with the origin `PriorResponse`
    /// answers. The Host executed none of them: they are the calls of the last RunStep of the
    /// limit (ADR 0111). A function request has a ToolCall for each call, so each of
    /// its calls must have its output.
    pub(crate) fn unexecuted_calls(
        &self,
        outputs: &[ToolOutput],
    ) -> Result<Vec<String>, CompleteAgentRunError> {
        let unexecuted: Vec<String> = self
            .calls
            .iter()
            .map(|call| call.call_id.clone())
            .filter(|call_id| {
                !outputs.iter().any(|output| {
                    output.origin == ToolOutputOrigin::PriorResponse && &output.call_id == call_id
                })
            })
            .collect();
        if self.function_request && !unexecuted.is_empty() {
            return Err(damaged("A ToolCall of the prior response has no output"));
        }
        Ok(unexecuted)
    }
}

#[cfg(test)]
#[path = "agent_run_prior_response_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "agent_run_prior_response_recovery_tests.rs"]
mod recovery_tests;
#[cfg(test)]
pub(crate) use tests::prior_call;
