//! The decisions of the author about one replacement suggestion, from its Domain Receipts, and the
//! section of the next request that gives them to the model (ADR 0170).

use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::assemble_context::{
    CONTEXT_ITEM_TOKEN_LIMIT, ConsideredSource, ProjectionMode, SelectedProjection,
    count_context_item_tokens,
};
use crate::{
    ContextSourceClass, CurrentPassageAssemblyRecord, PlaceChoice, PlaceSide, ReplacementPair,
    SuggestedPair, canonical_json,
};

/// One Author Action about the suggestion that no Author Undo took back.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ReplacementDecision {
    /// The press changed `counts` places of each pair. The paragraphs `kept_block_ids` have a place
    /// to change and an open suggestion, so they stayed.
    Replaced {
        counts: Vec<u64>,
        kept_block_ids: Vec<String>,
    },
    Refused,
}

/// What the author decided about the suggestion.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ReplacementCardState {
    Waiting,
    Refused,
    /// `counts` has the places of each pair that all presses changed. `kept_block_ids` are the
    /// paragraphs that the last press left: only they can change with the next press.
    Replaced {
        counts: Vec<u64>,
        kept_block_ids: Vec<String>,
    },
}

impl ReplacementCardState {
    /// The places of the Block can change: after a press, only those of the Blocks that it left.
    pub fn is_open(&self, block_id: &str) -> bool {
        match self {
            Self::Waiting => true,
            Self::Refused => false,
            Self::Replaced { kept_block_ids, .. } => kept_block_ids.iter().any(|id| id == block_id),
        }
    }
}

/// The state of the suggestion with `decisions`, from the oldest.
pub fn replacement_card_state(decisions: &[ReplacementDecision]) -> ReplacementCardState {
    let mut state = ReplacementCardState::Waiting;
    for decision in decisions {
        state = match (state, decision) {
            (_, ReplacementDecision::Refused) => ReplacementCardState::Refused,
            (
                ReplacementCardState::Replaced { counts: before, .. },
                ReplacementDecision::Replaced {
                    counts,
                    kept_block_ids,
                },
            ) => ReplacementCardState::Replaced {
                counts: before.iter().zip(counts).map(|(a, b)| a + b).collect(),
                kept_block_ids: kept_block_ids.clone(),
            },
            (
                ReplacementCardState::Waiting | ReplacementCardState::Refused,
                ReplacementDecision::Replaced {
                    counts,
                    kept_block_ids,
                },
            ) => ReplacementCardState::Replaced {
                counts: counts.clone(),
                kept_block_ids: kept_block_ids.clone(),
            },
        };
    }
    state
}

/// The stored record of one choice of the author for one place, with the facts that the next request
/// gives the model.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct RecordedChoice {
    #[serde(flatten)]
    pub choice: PlaceChoice,
    /// The number of the match in its Block, as the model names a place.
    pub number: u32,
    /// The side of the place before each choice of the author.
    pub suggested: PlaceSide,
}

/// The last choice for each place of `choices`. They come and go from the oldest. A choice for the same
/// place in another text of the Block is another choice.
pub fn last_choices(choices: Vec<RecordedChoice>) -> Vec<RecordedChoice> {
    let mut last: Vec<RecordedChoice> = Vec::with_capacity(choices.len());
    for recorded in choices {
        let same = |other: &RecordedChoice| {
            let (a, b) = (&other.choice, &recorded.choice);
            (&a.block_id, &a.text_digest, a.place) == (&b.block_id, &b.text_digest, b.place)
        };
        last.retain(|other| !same(other));
        last.push(recorded);
    }
    last
}

/// The choices are for the same place, also in two texts of its Block.
fn is_same_place(a: &RecordedChoice, b: &RecordedChoice) -> bool {
    (&a.choice.block_id, a.choice.place.pair, a.number)
        == (&b.choice.block_id, b.choice.place.pair, b.number)
}

/// The places to change of each pair: the ones at the time of the call with the last choice of the
/// author for each place.
pub fn counts_with_choices(pairs: &[SuggestedPair], choices: &[RecordedChoice]) -> Vec<u64> {
    let mut counts: Vec<u64> = pairs.iter().map(|pair| pair.count).collect();
    for (index, first) in choices.iter().enumerate() {
        if choices[..index].iter().any(|one| is_same_place(one, first)) {
            continue;
        }
        let last = (choices.iter().rev())
            .find(|one| is_same_place(one, first))
            .unwrap_or(first);
        let Some(count) = counts.get_mut(first.choice.place.pair) else {
            continue;
        };
        match (first.suggested == PlaceSide::Change, last.choice.change) {
            (true, false) => *count = count.saturating_sub(1),
            (false, true) => *count += 1,
            _ => {}
        }
    }
    counts
}

/// The last replacement suggestion on the path of a request, with the decisions of the author.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EarlierReplacement {
    pub tool_call_id: String,
    pub pairs: Vec<ReplacementPair>,
    pub state: ReplacementCardState,
    pub choices: Vec<RecordedChoice>,
}

impl EarlierReplacement {
    /// One line with the pairs and the decision, and one line for each place that the author moved to
    /// the other side. Of the choices for one place in two texts of its Block, the last one counts.
    fn text(&self) -> String {
        let pairs: Vec<_> = (self.pairs.iter())
            .map(|pair| [&pair.text, &pair.replacement])
            .collect();
        let decision = match &self.state {
            ReplacementCardState::Waiting => json!("not_decided"),
            ReplacementCardState::Refused => json!("refused"),
            ReplacementCardState::Replaced { .. } => json!("replaced"),
        };
        let mut line = json!({ "pairs": pairs, "decision": decision });
        if let ReplacementCardState::Replaced { counts, .. } = &self.state {
            line["replaced_matches"] = json!(counts.iter().sum::<u64>());
        }
        let mut text = canonical_json(&line);
        for (index, moved) in self.choices.iter().enumerate() {
            let choice = &moved.choice;
            let mut later = self.choices[index + 1..].iter();
            if later.any(|later| is_same_place(later, moved)) {
                continue;
            }
            let suggested_change = moved.suggested == PlaceSide::Change;
            let undecided = moved.suggested == PlaceSide::Unsure;
            if choice.change == suggested_change && !undecided {
                continue;
            }
            let line = canonical_json(&json!({
                "text": self.pairs[choice.place.pair].text,
                "block_id": choice.block_id,
                "match": moved.number,
                "author": if choice.change { "change" } else { "keep" },
            }));
            text = format!("{text}\n{line}");
        }
        text
    }
}

/// Adds the item of the last replacement suggestion of the Conversation to `record`, after the items of
/// before. A list above the item limit keeps its first complete lines.
pub fn assemble_earlier_replacement(
    record: &mut CurrentPassageAssemblyRecord,
    earlier: Option<&EarlierReplacement>,
) {
    let Some(earlier) = earlier else {
        return;
    };
    let mut content = earlier.text();
    let mut projection_mode = ProjectionMode::ExactRequired;
    while count_context_item_tokens(&content) > CONTEXT_ITEM_TOKEN_LIMIT {
        projection_mode = ProjectionMode::DeterministicExcerpt;
        // The first line has at most a few pairs, so a cut always leaves it.
        let Some((kept, _)) = content.rsplit_once('\n') else {
            break;
        };
        content = kept.to_owned();
    }
    let token_count = count_context_item_tokens(&content);
    record.considered.push(ConsideredSource {
        source_class: ContextSourceClass::ReplacementSuggestion,
        source_version: earlier.tool_call_id.clone(),
        token_count,
        eligible: true,
    });
    record.selected.push(SelectedProjection {
        source_class: ContextSourceClass::ReplacementSuggestion,
        source_version: earlier.tool_call_id.clone(),
        projection_mode,
        token_count,
        content,
    });
}

#[cfg(test)]
#[path = "replacement_card_tests.rs"]
mod tests;
