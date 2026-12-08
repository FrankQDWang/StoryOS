//! The input items of a Create request, from `storyos_core::request_input`.

use storyos_core::{RequestInput, RequestInputFacts, request_input};

use crate::{CreatePurpose, CreateRequest};

impl CreateRequest {
    /// The input items that this request sends, in order, and the parts that its current input
    /// holds.
    pub fn input(&self) -> RequestInput {
        request_input(&RequestInputFacts {
            names_prior_response: self.previous_response_reference.is_some(),
            prior_input: self.prior_input,
            prior_response: self.prior_response,
            output_origins: (self.tool_outputs.iter())
                .map(|output| output.origin)
                .collect(),
            unexecuted_calls: self.unexecuted_call_ids.len(),
            probe: matches!(self.purpose, CreatePurpose::ToolQualification(_)),
        })
    }

    /// This request with only the Context items and the earlier turns that its current input
    /// holds: a prior response holds each `full_input_only` item and the earlier turns, and a probe
    /// sends no earlier turns (ADR 0089, ADR 0102).
    pub fn with_sent_input(mut self) -> Self {
        let input = self.input();
        if !input.full_input_only_items {
            self.context.retain(|item| !item.full_input_only);
        }
        if !input.earlier_turns {
            self.earlier_turns = None;
        }
        self
    }
}
