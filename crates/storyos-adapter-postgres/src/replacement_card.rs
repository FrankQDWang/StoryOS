//! The reads of a replacement suggestion and of the decisions of the author about it (ADR 0170). The
//! suggestion is the record of its `propose_replacement` call, and each decision is the Domain Receipt
//! of a command that names the call.

use std::collections::HashSet;

use storyos_application::{
    CreateAgentRunError, PlacesManuscript, ProjectReadError, ProjectScope, ReplacementPlacesPage,
    ReplacementSource, RunPlace, replacement_places_page,
};
use storyos_contracts::{
    AgentRunResultInspect, CommandKind, ReplacementPairInspect, ReplacementStateInspect,
};
use storyos_core::{
    EarlierReplacement, RecordedChoice, ReplacementCardState, ReplacementDecision, SuggestedPair,
    counts_with_choices, last_choices, replacement_card_state, search_choices,
};

use crate::create_agent_run::earlier_turns::TurnsBefore;
use crate::create_agent_run::{agent_run_database_error, agent_run_parse_error};
use crate::manuscript_search::{LiveChapterReadExtent, read_live_chapter_blocks, readable_chapter};
use crate::open_candidates::suggested_blocks;
use crate::read_error;

/// The decisions about the ToolCall `$call`, from the oldest: a JSON list of `[command kind, result]`.
/// An Author Action that an Author Undo took back is no decision. A choice of one place is no Author
/// Action, so no Author Undo takes it back.
macro_rules! replacement_decisions {
    ($owner:literal, $project:literal, $call:literal) => {
        concat!(
            "(SELECT COALESCE(jsonb_agg(jsonb_build_array(receipt.command_kind,
                                                     receipt.result_payload)
                                   ORDER BY receipt.created_at, receipt.receipt_id), '[]'::jsonb)
                FROM storyos.domain_receipts AS receipt
                LEFT JOIN storyos.author_action_entries AS action
                  ON (action.owner_user_id, action.project_id, action.receipt_id) =
                     (receipt.owner_user_id, receipt.project_id, receipt.receipt_id)
               WHERE receipt.owner_user_id = ",
            $owner,
            " AND receipt.project_id = ",
            $project,
            "
                 AND receipt.command_kind IN ('replaceAllMatches', 'refuseReplacement', 'chooseReplacementPlace')
                 AND receipt.result_payload ->> 'tool_call_id' = ",
            $call,
            "
                 AND NOT EXISTS (
                   SELECT 1 FROM storyos.author_action_entries AS undone
                    WHERE (undone.owner_user_id, undone.project_id,
                           undone.compensated_source_sequence) =
                          (action.owner_user_id, action.project_id, action.author_action_sequence)
                      AND undone.disposition = 'compensation'))"
        )
    };
}
pub(crate) use replacement_decisions;

/// The state of a suggestion and the last choice of the author for each place.
pub(crate) struct CardDecisions {
    pub(crate) state: ReplacementCardState,
    pub(crate) choices: Vec<RecordedChoice>,
}

/// The stored record of one `propose_replacement` call with the decisions of the author.
pub(crate) struct StoredSuggestion {
    pub(crate) suggestion: storyos_core::ReplacementSuggestion,
    pub(crate) decisions: CardDecisions,
    newest_version: bool,
}

impl StoredSuggestion {
    /// The replacement of the text that the author searches, which has no doubt and no decision. `choices`
    /// are the ones of the author for its places.
    pub(crate) fn of_search(
        pair: storyos_core::ReplacementPair,
        choices: Vec<RecordedChoice>,
    ) -> Self {
        Self {
            suggestion: storyos_core::ReplacementSuggestion::of_search(pair),
            decisions: CardDecisions {
                state: ReplacementCardState::Waiting,
                choices,
            },
            newest_version: true,
        }
    }

    pub(crate) fn decided(&self) -> storyos_core::DecidedSuggestion<'_> {
        storyos_core::DecidedSuggestion {
            state: &self.decisions.state,
            newest_version: self.newest_version,
        }
    }
}

const READ_SUGGESTION_SQL: &str = concat!(
    "SELECT (attempt.payload -> 'proposed_replacement')::text, ",
    replacement_decisions!("$1::text::uuid", "$2::text::uuid", "$3::text"),
    "::text,
                        NOT EXISTS (SELECT 1 FROM ",
    crate::agent_run_path::turn_versions!("call.owner_user_id", "call.project_id", "call.run_id"),
    " AS later WHERE later.run_id > call.run_id)
                   FROM storyos.tool_calls AS call
                   JOIN storyos.model_attempts AS attempt
                     ON (attempt.owner_user_id, attempt.project_id, attempt.model_attempt_id) =
                        (call.owner_user_id, call.project_id, call.model_attempt_id)
                  WHERE call.owner_user_id = $1::text::uuid AND call.project_id = $2::text::uuid
                    AND call.tool_call_id = $3::text::uuid
                    AND attempt.payload #>> '{proposed_replacement,tool_call_id}' = $3::text"
);

/// The suggestion of the ToolCall `tool_call_id`, or `None` when the Project has no such suggestion.
pub(crate) async fn read_suggestion(
    client: &impl crate::statement_cache::GenericClient,
    scope: &ProjectScope,
    tool_call_id: &str,
) -> Result<Option<StoredSuggestion>, Box<dyn std::error::Error + Send + Sync>> {
    let row = client
        .query_opt(
            READ_SUGGESTION_SQL,
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &tool_call_id,
            ],
        )
        .await?;
    let Some(row) = row else {
        return Ok(None);
    };
    Ok(Some(StoredSuggestion {
        suggestion: serde_json::from_str(row.get(/*idx*/ 0))?,
        decisions: decode_decisions(row.get(/*idx*/ 1))?,
        newest_version: row.get(/*idx*/ 2),
    }))
}

impl crate::PostgresProjectReader {
    /// The places of a replacement in the live manuscript, or `None` when the User has no such Project
    /// or the Project has no such suggestion.
    pub async fn read_replacement_places(
        &self,
        scope: &ProjectScope,
        source: &ReplacementSource,
    ) -> Result<Option<ReplacementPlacesPage>, ProjectReadError> {
        let mut client = self.connect().await?;
        let transaction = client.transaction().await.map_err(read_error)?;
        crate::set_scope(&transaction, scope).await?;
        let stored = match source {
            ReplacementSource::Suggestion { tool_call_id } => {
                read_suggestion(&transaction, scope, tool_call_id)
                    .await
                    .map_err(|error| ProjectReadError::unavailable(std::io::Error::other(error)))?
            }
            ReplacementSource::Search { pair, .. } => transaction
                .query_opt(
                    "SELECT 1 FROM storyos.projects
                      WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid",
                    &[&scope.owner_user_id.as_ref(), &scope.project_id.as_ref()],
                )
                .await
                .map_err(read_error)?
                .map(|_| StoredSuggestion::of_search(pair.clone(), Vec::new())),
        };
        let Some(StoredSuggestion {
            suggestion,
            decisions: CardDecisions { state, mut choices },
            ..
        }) = stored
        else {
            return Ok(None);
        };
        let every = LiveChapterReadExtent::AllChapters;
        let (chapters, held, earlier) = tokio::join!(
            biased;
            read_live_chapter_blocks(&transaction, scope, every),
            suggested_blocks(&transaction, scope),
            earlier_blocks(&transaction, scope, &suggestion.revision_ids),
        );
        let chapters: Vec<_> = chapters?.into_iter().map(readable_chapter).collect();
        let mut earlier = earlier.map_err(read_error)?;
        if let ReplacementSource::Search { pair, choices: of } = source {
            choices = search_choices(pair, of, |id| {
                (chapters.iter().flat_map(|chapter| &chapter.blocks))
                    .find(|block| block.block_id == id)
                    .map(|block| block.text.as_str())
            });
            // The author saw each of these paragraphs with an earlier text or with this one.
            earlier.extend(of.iter().map(|choice| choice.block_id.clone()));
        }
        let manuscript = PlacesManuscript {
            chapters: &chapters,
            held_block_ids: &held.map_err(read_error)?,
            earlier_block_ids: &earlier,
        };
        let page = replacement_places_page(&suggestion, state, &choices, &manuscript);
        transaction.commit().await.map_err(read_error)?;
        Ok(Some(page))
    }
}

/// The Blocks of the Chapter Revisions `revision_ids`.
async fn earlier_blocks(
    client: &impl crate::statement_cache::GenericClient,
    scope: &ProjectScope,
    revision_ids: &[String],
) -> Result<HashSet<String>, tokio_postgres::Error> {
    if revision_ids.is_empty() {
        return Ok(HashSet::new());
    }
    let rows = client
        .query(
            "SELECT member.manuscript_block_id::text
               FROM storyos.manuscript_revision_members AS member
              WHERE member.owner_user_id = $1::text::uuid AND member.project_id = $2::text::uuid
                AND member.revision_id = ANY($3::text[]::uuid[])",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &revision_ids,
            ],
        )
        .await?;
    Ok(rows.iter().map(|row| row.get(/*idx*/ 0)).collect())
}

/// Decodes the list of `replacement_decisions`.
pub(crate) fn decode_decisions(list: &str) -> Result<CardDecisions, serde_json::Error> {
    let list: Vec<(String, serde_json::Value)> = serde_json::from_str(list)?;
    let mut decisions = Vec::new();
    let mut choices = Vec::new();
    for (command_kind, result) in list {
        match CommandKind::parse(&command_kind) {
            Some(CommandKind::ChooseReplacementPlace) => {
                choices.push(serde_json::from_value(result)?);
            }
            Some(CommandKind::RefuseReplacement) => decisions.push(ReplacementDecision::Refused),
            Some(CommandKind::ReplaceAllMatches) => decisions.push(ReplacementDecision::Replaced {
                counts: serde_json::from_value(result["pair_counts"].clone())?,
                kept_block_ids: serde_json::from_value(result["kept_block_ids"].clone())?,
            }),
            _ => {
                return Err(serde_json::Error::io(std::io::Error::other(format!(
                    "no decision about a suggestion: {command_kind}"
                ))));
            }
        }
    }
    Ok(CardDecisions {
        state: replacement_card_state(&decisions),
        choices: last_choices(choices),
    })
}

/// The public result of the call with the record `record` (ADR 0170).
pub(crate) fn result(
    decision_id: String,
    record: &str,
    decisions: &str,
) -> Result<AgentRunResultInspect, serde_json::Error> {
    let mut record: serde_json::Value = serde_json::from_str(record)?;
    let tool_call_id = serde_json::from_value(record["tool_call_id"].take())?;
    let summary = serde_json::from_value(record["summary"].take())?;
    let pairs: Vec<SuggestedPair> = serde_json::from_value(record["pairs"].take())?;
    let CardDecisions { state, choices } = decode_decisions(decisions)?;
    let (state, counted) = match state {
        ReplacementCardState::Waiting => (ReplacementStateInspect::Waiting, None),
        ReplacementCardState::Refused => (
            ReplacementStateInspect::Refused,
            Some(counts_with_choices(&pairs, &choices)),
        ),
        ReplacementCardState::Replaced {
            counts,
            kept_block_ids,
        } => match kept_block_ids.is_empty() {
            true => (ReplacementStateInspect::Replaced, Some(counts)),
            false => (ReplacementStateInspect::PartlyReplaced, Some(counts)),
        },
    };
    let counts = counted.unwrap_or_else(|| pairs.iter().map(|pair| pair.count).collect());
    Ok(AgentRunResultInspect::Replacement {
        decision_id,
        tool_call_id,
        summary,
        pairs: (pairs.into_iter())
            .map(|pair| ReplacementPairInspect {
                text: pair.pair.text,
                replacement: pair.pair.replacement,
            })
            .collect(),
        counts: counts.iter().map(u64::to_string).collect(),
        state,
    })
}

/// The last replacement suggestion on the path that ends before `before` (ADR 0137), with the decisions
/// of the author.
pub(crate) async fn read_earlier(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    before: TurnsBefore<'_>,
) -> Result<Option<EarlierReplacement>, CreateAgentRunError> {
    let (run_id, conversation_id, (kind, named)) = match before {
        TurnsBefore::Run(run_id) => (Some(run_id), None, ("", None)),
        TurnsBefore::Place(None, RunPlace::AfterNewest) => return Ok(None),
        TurnsBefore::Place(conversation_id, place) => (
            None,
            conversation_id,
            crate::agent_run_path::place_params(place),
        ),
    };
    let row = client
        .query_opt(
            concat!(
                "SELECT suggestion.tool_call_id, suggestion.pairs::text, ",
                replacement_decisions!(
                    "$1::text::uuid",
                    "$2::text::uuid",
                    "suggestion.tool_call_id"
                ),
                "::text
               FROM (
                 SELECT attempt.payload #>> '{proposed_replacement,tool_call_id}' AS tool_call_id,
                        attempt.payload #> '{proposed_replacement,pairs}' AS pairs
                   FROM ",
                crate::agent_run_path::run_path_rows!(
                    "$1::text::uuid",
                    "$2::text::uuid",
                    concat!(
                        "COALESCE($3::text::uuid, ",
                        crate::agent_run_path::placed_run_before!(
                            "$1::text::uuid",
                            "$2::text::uuid",
                            "$4::text::uuid",
                            "$5::text",
                            "$6::text::uuid"
                        ),
                        ")"
                    )
                ),
                " AS path
                   JOIN storyos.model_attempts AS attempt
                     ON (attempt.owner_user_id, attempt.project_id, attempt.run_id) =
                        ($1::text::uuid, $2::text::uuid, path.run_id)
                    AND attempt.payload ? 'proposed_replacement'
                  WHERE $3::text IS NULL OR path.depth > 0
                  ORDER BY path.depth, attempt.decision_position DESC
                  LIMIT 1) AS suggestion"
            ),
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &run_id,
                &conversation_id,
                &kind,
                &named,
            ],
        )
        .await
        .map_err(agent_run_database_error)?;
    let Some(row) = row else {
        return Ok(None);
    };
    let pairs: Vec<SuggestedPair> =
        serde_json::from_str(row.get(/*idx*/ 1)).map_err(agent_run_parse_error)?;
    let decisions = decode_decisions(row.get(/*idx*/ 2)).map_err(agent_run_parse_error)?;
    Ok(Some(EarlierReplacement {
        tool_call_id: row.get(/*idx*/ 0),
        pairs: pairs.into_iter().map(|pair| pair.pair).collect(),
        state: decisions.state,
        choices: decisions.choices,
    }))
}

#[cfg(test)]
#[path = "replacement_card_tests.rs"]
mod tests;
