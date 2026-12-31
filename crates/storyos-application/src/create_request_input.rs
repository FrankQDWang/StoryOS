//! The input items of a Create request, from `storyos_core::request_input`.

use storyos_core::{RequestInput, RequestInputFacts, request_input};

use crate::{CreatePurpose, CreateRequest};

impl CreateRequest {
    /// The input items that a request with the decision input rules sends, in order, and the parts
    /// that its current input holds. A function output probe sends its own item.
    pub fn input(&self) -> RequestInput {
        request_input(&RequestInputFacts {
            names_prior_response: self.previous_response_reference.is_some(),
            prior_input: self.prior_input,
            prior_response: self.prior_response,
            output_origins: (self.tool_outputs.iter())
                .map(|output| output.origin)
                .collect(),
            unexecuted_calls: self.unexecuted_call_ids.len(),
            context_full_input_only: (self.context.iter())
                .map(|item| item.full_input_only)
                .collect(),
            earlier_turns: self.earlier_turns.is_some(),
            changed_chapters: !self.changed_chapters.is_empty(),
            probe: matches!(self.purpose, CreatePurpose::ToolQualification(_)),
        })
    }

    /// This request with only the Context items and the earlier turns that its current input
    /// holds (ADR 0089, ADR 0102).
    pub fn with_sent_input(mut self) -> Self {
        let input = self.input();
        self.context = (std::mem::take(&mut self.context).into_iter().enumerate())
            .filter(|(index, _)| input.context_items.contains(index))
            .map(|(_, item)| item)
            .collect();
        if !input.earlier_turns {
            self.earlier_turns = None;
        }
        self
    }
}
