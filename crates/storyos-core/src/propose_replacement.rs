//! The Host Tool `propose_replacement` (issue 2744): the Agent proposes to replace words in the
//! whole manuscript. The call writes no text. The Host keeps one record of it, and the author
//! decides about the complete replacement.

use std::collections::{BTreeMap, HashMap};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::read_chapter::bounded_result;
use crate::{
    IntakeRefusal, JudgedBlock, PairMatch, PlaceResult, PlaceSide, ReadableBlock, ReadableChapter,
    ReadableManuscript, ReplacementPair, ReplacementSuggestion, SuggestedPair,
    TOOL_RESULT_TEXT_MAX_BYTES, ToolIntake, ToolOperation, ToolResultText, ToolSpec, pair_matches,
};

pub const PROPOSE_REPLACEMENT_TOOL_SPEC: ToolSpec = ToolSpec {
    revision: "storyos.tool.propose-replacement.v1",
    operation: ToolOperation::ProposeReplacement,
    intake_contract: &[],
    envelope: None,
    result_text_max_bytes: TOOL_RESULT_TEXT_MAX_BYTES,
};

/// The result of an accepted call.
pub const REPLACEMENT_WAITS_RESULT: &str = "StoryOS shows your summary and the card to the \
author, and the replacement waits for the decision of the author. The manuscript has no change yet. \
Your summary is the answer: call finish with no text. Write a text beside finish only when the \
author also asked for something else.";

pub(crate) const DESCRIPTION: &str = "Proposes to replace words in the whole manuscript, for \
example a new name of a character. It changes nothing: the author sees one card and decides. Use \
it each time a name, a title, or other words change to new words in more than one paragraph, also \
when some of the places stay. Use propose_edit when the author asks you to write sentences in \
another way.";

/// One match of the old text of a pair, as the model names it: the Block, and the number of the match in
/// the Block. Without a number it is each match in the Block.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct NamedPlace {
    pub block_id: String,
    #[serde(rename = "match")]
    pub number: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

/// The result for each place of a name with doubt.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct NamedPlaces {
    pub change: Vec<NamedPlace>,
    pub keep: Vec<NamedPlace>,
    pub unsure: Vec<NamedPlace>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ProposedPair {
    pub text: String,
    pub replacement: String,
    /// `None`: the words have one meaning, so each match changes.
    pub places: Option<NamedPlaces>,
}

/// The arguments of one call.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ProposedReplacement {
    pub summary: String,
    pub pairs: Vec<ProposedPair>,
}

/// The strict JSON Schema of the arguments.
pub(crate) fn parameters() -> Value {
    let text = |description: &str| json!({ "type": "string", "description": description });
    let places = |description: &str, reason: Option<&str>| {
        let mut properties = json!({
            "block_id": text("The block_id of the Block that has the match."),
            "match": {
                "type": ["integer", "null"],
                "description": "1 is the first match of text in the Block. Null is each match in \
                                the Block."
            },
        });
        let mut required = vec!["block_id", "match"];
        if let Some(reason) = reason {
            properties["reason"] = text(reason);
            required.push("reason");
        }
        json!({
            "type": "array",
            "description": description,
            "items": {
                "type": "object",
                "properties": properties,
                "required": required,
                "additionalProperties": false,
            },
        })
    };
    json!({
        "type": "object",
        "properties": {
            "summary": text(
                "One or two sentences for the author above the card: the names that you found, and \
                 what you do not change.",
            ),
            "pairs": {
                "type": "array",
                "description": "One item for the words that the author named, and one for each \
                                other name of the same person or thing.",
                "items": {
                    "type": "object",
                    "properties": {
                        "text": text("The exact words to replace, with the same letter case."),
                        "replacement": text("The new words. An empty text removes the words."),
                        "places": {
                            "type": ["object", "null"],
                            "description": "Null when these words cannot mean someone or something \
                                            else: each match then changes. Else the result for \
                                            each match of the manuscript.",
                            "properties": {
                                "change": places("The matches that change.", /*reason*/ None),
                                "keep": places(
                                    "The matches that mean something else.",
                                    Some("What the words mean there, in a few words for the author."),
                                ),
                                "unsure": places(
                                    "The matches that the author must decide.",
                                    Some("Why you are not sure, in a few words for the author."),
                                ),
                            },
                            "required": ["change", "keep", "unsure"],
                            "additionalProperties": false,
                        },
                    },
                    "required": ["text", "replacement", "places"],
                    "additionalProperties": false,
                },
            },
        },
        "required": ["summary", "pairs"],
        "additionalProperties": false,
    })
}

/// The typed intake. The manuscript at the time of the call decides the words and the places.
pub(crate) fn intake(arguments: &Value) -> Result<ToolIntake, IntakeRefusal> {
    let proposed =
        ProposedReplacement::deserialize(arguments).map_err(|_| IntakeRefusal::Malformed)?;
    // PostgreSQL refuses U+0000 in `jsonb`, which keeps the arguments.
    let places = (proposed.pairs.iter())
        .flat_map(|pair| &pair.places)
        .flat_map(|places| [&places.change, &places.keep, &places.unsure])
        .flatten();
    let nul = (places.flat_map(|place| [Some(&place.block_id), place.reason.as_ref()]))
        .chain((proposed.pairs.iter()).flat_map(|pair| [Some(&pair.text), Some(&pair.replacement)]))
        .chain([Some(&proposed.summary)])
        .flatten()
        .any(|text| text.contains('\0'));
    match nul {
        true => Err(IntakeRefusal::UnstorableText),
        false => Ok(ToolIntake::ProposeReplacement(proposed)),
    }
}

/// Why the manuscript at the time of the call does not permit the replacement.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ReplacementRefusal {
    NoPair,
    /// The words of the pair are empty, are not one line, or are too long.
    Words(String),
    SameWords(String),
    RepeatedWords(String),
    NoMatch(String),
    /// The places with no result, or with a result that names no match, or with two results. Each
    /// one is one line.
    Places(PlaceFaults),
}

/// The places of a call that the results do not have or that are wrong, one line for each.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct PlaceFaults {
    missing: Vec<String>,
    unknown: Vec<String>,
    repeated: Vec<String>,
}

impl ReplacementRefusal {
    /// The stable label of the refusal, for the `refusal` of the ToolCall row.
    pub fn label(&self) -> &'static str {
        match self {
            Self::NoPair => "no_pair",
            Self::Words(_) => "words",
            Self::SameWords(_) => "same_words",
            Self::RepeatedWords(_) => "repeated_words",
            Self::NoMatch(_) => "no_match",
            Self::Places(_) => "places",
        }
    }

    /// The result of the refused call `call_id`: the reason, and each place to correct while the
    /// result fits in the item limit.
    pub fn result(&self, call_id: &str) -> ToolResultText {
        let quoted = |text: &str| Value::from(text).to_string();
        let reason = match self {
            Self::NoPair => "it has no pair".to_owned(),
            Self::Words(text) => format!(
                "the words {} or their new words are not one line of at most {} characters, or \
                 the words to replace are empty",
                quoted(text),
                crate::REPLACEMENT_TEXT_MAX_UTF16
            ),
            Self::SameWords(text) => {
                format!("the new words are the same as the words {}", quoted(text))
            }
            Self::RepeatedWords(text) => format!("two pairs have the words {}", quoted(text)),
            Self::NoMatch(text) => format!(
                "the manuscript text that you can read has no match of the words {} that is not a \
                 part of longer words of another pair",
                quoted(text)
            ),
            Self::Places(faults) => return faults.result(call_id),
        };
        crate::host_tool_result(&format!(
            "The Host refused this call because {reason}, so the author sees no replacement."
        ))
    }
}

impl PlaceFaults {
    fn is_empty(&self) -> bool {
        self.missing.is_empty() && self.unknown.is_empty() && self.repeated.is_empty()
    }

    fn result(&self, call_id: &str) -> ToolResultText {
        let parts: Vec<String> = [
            ("no result", &self.missing),
            ("no such match", &self.unknown),
            ("two results", &self.repeated),
        ]
        .into_iter()
        .flat_map(|(fault, lines)| lines.iter().map(move |line| format!("\n[{fault}] {line}")))
        .collect();
        let head = |_: usize| {
            format!(
                "The Host refused this call because the results are not equal to the matches in the \
                 text that you can read, so the author sees no replacement. {} matches have no \
                 result, {} results name no match, and {} matches have two results. Correct these \
                 places, and call again with the result of each match:",
                self.missing.len(),
                self.unknown.len(),
                self.repeated.len()
            )
        };
        let more = |kept: usize| format!("\n[{} more places]", parts.len() - kept);
        bounded_result(&parts, head, more, call_id).0
    }
}

/// The start of each match of `text` in `block`, also of one that starts inside another one. So the
/// number of a match does not change with the other pairs of the call.
fn numbered_starts(block: &str, text: &str) -> Vec<usize> {
    (block.char_indices())
        .map(|(start, _)| start)
        .filter(|&start| block[start..].starts_with(text))
        .collect()
}

/// The number of the match of `text` at `start` in `block`, from 1, as the model names a place.
pub(crate) fn match_number(block: &str, text: &str, start: usize) -> u32 {
    let earlier = (numbered_starts(block, text).into_iter()).take_while(|&found| found <= start);
    u32::try_from(earlier.count()).unwrap_or(u32::MAX)
}

impl ProposedReplacement {
    pub fn arguments(&self) -> Value {
        json!({ "summary": self.summary, "pairs": self.pairs })
    }

    /// The record of the call against the live Chapters `chapters`, of which the call can read `readable`.
    /// For each name with doubt, the results must be equal to the matches in `readable`, and each other match
    /// of `chapters` waits for the author. A result for words inside the longer words of another pair has no
    /// effect. `read_texts` has the text of each Block as the Run got it last: a result for a Block that
    /// changed after it is for that earlier text.
    pub fn admit(
        &self,
        chapters: &[ReadableChapter],
        readable: &ReadableManuscript,
        read_texts: &HashMap<String, String>,
    ) -> Result<ReplacementSuggestion, ReplacementRefusal> {
        let pairs = self.valid_pairs()?;
        let mut found_pairs = vec![false; pairs.len()];
        let mut matches: BTreeMap<(&str, usize), Vec<PairMatch>> = BTreeMap::new();
        let mut blocks: Vec<(i64, usize, &ReadableBlock)> = Vec::new();
        for read in &readable.chapters {
            for (block, readable) in read.blocks.iter().enumerate() {
                let found = pair_matches(&readable.text, &pairs);
                if !found.is_empty() {
                    blocks.push((read.address, block + 1, readable));
                }
                for place in found {
                    found_pairs[place.pair] = true;
                    let of_pair = matches.entry((&readable.block_id, place.pair)).or_default();
                    of_pair.push(place);
                }
            }
        }
        if let Some(pair) = found_pairs.iter().position(|&found| !found) {
            return Err(ReplacementRefusal::NoMatch(pairs[pair].text.clone()));
        }
        let texts: BTreeMap<&str, &str> = (blocks.iter())
            .map(|(_, _, block)| (block.block_id.as_str(), block.text.as_str()))
            .collect();
        let mut faults = PlaceFaults::default();
        let mut results: BTreeMap<(&str, usize, usize), PlaceResult> = BTreeMap::new();
        for (index, proposed) in self.pairs.iter().enumerate() {
            let sides = (proposed.places.iter()).flat_map(|places| {
                [
                    (PlaceSide::Change, &places.change),
                    (PlaceSide::Keep, &places.keep),
                    (PlaceSide::Unsure, &places.unsure),
                ]
            });
            for (side, named) in
                sides.flat_map(|(side, named)| named.iter().map(move |at| (side, at)))
            {
                let block_id = named.block_id.as_str();
                let line = |number: Option<u32>| {
                    let number = number.map_or("each match".to_owned(), |at| format!("match {at}"));
                    format!(
                        "{} in block_id {block_id}, {number}",
                        Value::from(&*proposed.text)
                    )
                };
                let starts = (texts.get(block_id))
                    .map(|text| numbered_starts(text, &proposed.text))
                    .unwrap_or_default();
                let named_starts: Vec<(u32, usize)> = (1..)
                    .zip(starts)
                    .filter(|(number, _)| named.number.is_none_or(|named| named == *number))
                    .collect();
                if named_starts.is_empty() {
                    faults.unknown.push(line(named.number));
                }
                for (number, start) in named_starts {
                    let place = PairMatch { pair: index, start };
                    let found = matches.get(&(block_id, index));
                    if !found.is_some_and(|found| found.contains(&place)) {
                        continue;
                    }
                    let reason = (side != PlaceSide::Change).then(|| named.reason.clone());
                    let result = PlaceResult {
                        place,
                        side,
                        reason: reason.flatten(),
                        after_caret: false,
                    };
                    if results.insert((block_id, index, start), result).is_some() {
                        faults.repeated.push(line(Some(number)));
                    }
                }
            }
        }
        for (chapter, position, block) in &blocks {
            let block_id = block.block_id.as_str();
            for (index, proposed) in self.pairs.iter().enumerate() {
                let found = matches
                    .get(&(block_id, index))
                    .filter(|_| proposed.places.is_some());
                for place in found.into_iter().flatten() {
                    if !results.contains_key(&(block_id, index, place.start)) {
                        let number = match_number(&block.text, &proposed.text, place.start);
                        faults.missing.push(format!(
                            "{} in Chapter {chapter}, block {position}, block_id {block_id}, \
                             match {number}",
                            Value::from(&*proposed.text)
                        ));
                    }
                }
            }
        }
        if !faults.is_empty() {
            return Err(ReplacementRefusal::Places(faults));
        }
        let judged = (chapters.iter().flat_map(|chapter| &chapter.blocks))
            .filter_map(|block| {
                let block_id = block.block_id.as_str();
                let mut of_block: Vec<PlaceResult> = (pair_matches(&block.text, &pairs)
                    .into_iter())
                .filter(|place| self.pairs[place.pair].places.is_some())
                .map(|place| {
                    let result = results.remove(&(block_id, place.pair, place.start));
                    result.unwrap_or(PlaceResult {
                        place,
                        side: PlaceSide::Unsure,
                        reason: None,
                        after_caret: true,
                    })
                })
                .collect();
                of_block.sort_by_key(|result| (result.place.pair, result.place.start));
                let read_text = read_texts.get(block_id).unwrap_or(&block.text);
                (!of_block.is_empty()).then(|| JudgedBlock {
                    block_id: block_id.to_owned(),
                    text_digest: crate::block_text_digest(read_text),
                    results: of_block,
                })
            })
            .collect();
        let mut suggestion = ReplacementSuggestion {
            summary: self.summary.clone(),
            pairs: (pairs.into_iter().zip(&self.pairs))
                .map(|(pair, proposed)| SuggestedPair {
                    pair,
                    doubt: proposed.places.is_some(),
                    count: 0,
                })
                .collect(),
            judged,
            revision_ids: (chapters.iter())
                .map(|chapter| chapter.revision_id.clone())
                .collect(),
        };
        let rule = crate::ReplacementRule::new(&suggestion, []);
        let blocks = chapters.iter().flat_map(|chapter| &chapter.blocks);
        let changes: Vec<usize> = blocks
            .flat_map(|block| rule.places(&block.block_id, &block.text))
            .filter(|found| found.side == PlaceSide::Change)
            .map(|found| found.place.pair)
            .collect();
        for pair in changes {
            suggestion.pairs[pair].count += 1;
        }
        Ok(suggestion)
    }

    fn valid_pairs(&self) -> Result<Vec<ReplacementPair>, ReplacementRefusal> {
        if self.pairs.is_empty() {
            return Err(ReplacementRefusal::NoPair);
        }
        let mut valid: Vec<ReplacementPair> = Vec::with_capacity(self.pairs.len());
        for ProposedPair {
            text, replacement, ..
        } in &self.pairs
        {
            let refusal = if !crate::replacement_texts_are_valid(text, replacement) {
                Some(ReplacementRefusal::Words(text.clone()))
            } else if text == replacement {
                Some(ReplacementRefusal::SameWords(text.clone()))
            } else if valid.iter().any(|pair| pair.text == *text) {
                Some(ReplacementRefusal::RepeatedWords(text.clone()))
            } else {
                None
            };
            if let Some(refusal) = refusal {
                return Err(refusal);
            }
            valid.push(ReplacementPair {
                text: text.clone(),
                replacement: replacement.clone(),
            });
        }
        Ok(valid)
    }
}

#[cfg(test)]
#[path = "propose_replacement_tests.rs"]
pub(crate) mod tests;
