//! The typed read of the stored record of a Model Attempt.

use serde_json::Value;
use storyos_core::AttemptRecordFacts;

/// The stored record of the decision Model Attempt of the active RunStep, decoded one time.
pub(crate) struct ModelAttemptRecord {
    /// The record. With no Attempt, it is JSON `null`.
    pub payload: Value,
    /// The facts of the record that select the work phase.
    pub facts: AttemptRecordFacts,
}

impl ModelAttemptRecord {
    /// Decodes `stored`, the text of the record, or `None` when the RunStep has no Attempt.
    pub(crate) fn decode(stored: Option<&str>) -> Result<Self, serde_json::Error> {
        let payload: Value = serde_json::from_str(stored.unwrap_or("null"))?;
        let facts = AttemptRecordFacts {
            retrieval_subject: payload.get("original_result_retrieval").is_some(),
            successor_subject: payload.get("unknown_create_successor").is_some(),
            tool_request: payload.pointer("/decision/kind").and_then(Value::as_str)
                == Some("tool_request"),
            advances_continuation: payload
                .get("decision")
                .and_then(|decision| decision.get("advances_continuation"))
                .and_then(Value::as_bool)
                == Some(true),
            cancellation_duties_refused: payload.get("cancellation_duties_refused").is_some(),
            observed_after_cancellation: payload.get("observed_after_cancellation").is_some(),
        };
        Ok(Self { payload, facts })
    }

    /// The facts of `decoded`. A record that does not decode gives each fact as absent. Each
    /// phase that reads the record returns the decode error before its work.
    pub(crate) fn facts_of(decoded: &Result<Self, serde_json::Error>) -> AttemptRecordFacts {
        decoded
            .as_ref()
            .map_or_else(|_| AttemptRecordFacts::default(), |record| record.facts)
    }
}

#[cfg(test)]
#[path = "model_attempt_record_tests.rs"]
mod tests;
