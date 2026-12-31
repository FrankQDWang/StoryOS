//! `replaceAllMatches`: the new text in the place of each match in the live manuscript that a search of
//! the author (issue 2653) or a suggestion of the assistant (ADR 0170) changes.

use std::collections::HashSet;

use storyos_application::{
    EditorSessionId, ManuscriptSearchChapterFact, MatchesReplaced, NothingReplaced,
    ProjectCommandEnvelope, ProjectCommandError, ReplaceAllMatchesInput,
    ReplaceAllMatchesSettlement, ReplacementSource,
};
use storyos_contracts::CommandKind;
use storyos_core::{
    ManuscriptBlock, ReplaceAllMatches, ReplaceAllMatchesApplied, ReplacementChapter,
    TransitionOutcome, replace_all_matches, search_choices,
};

use crate::PostgresProjectReader;
use crate::chapter_capture_schedule::ChapterDueTimes;
use crate::command_replay::{CommandReplay, ReplayFault};
use crate::command_sequence::{
    ActionDisposition, Admission, AppliedReceipt, AppliedVariant, AuthoritativeRevisions,
    ChapterWrite, Classification, CommandResponse, CommandSpec, CommandWrite, CommitCounters,
    EditorAdmission, LockedProject, ProjectCommand, REVISIONS_REPLAY_EFFECT, ReceiptHeads,
    ReceiptRefs, ReplayEffect, RevisionMembers, RevisionsSequences, RevisionsWrite, SelectsRecords,
    ZeroReceipt, settle_project_command, unavailable,
};
use crate::manuscript_search::{LiveChapterReadExtent, read_live_chapter_blocks};
use crate::open_candidates::suggested_blocks;
use crate::replacement_card::{StoredSuggestion, read_suggestion};
use crate::statement_cache::Client;
use crate::undo_compensation::ForwardCommand;

mod compensation;
pub(crate) use compensation::{
    ObservedReplacement, compensate_replacement, decode_replacement_compensation, load_replacement,
};

/// The key of `MatchesReplaced::kept_block_ids` in the payload of the Domain Receipt.
const KEPT_BLOCK_IDS: &str = "kept_block_ids";
const REPLACED_COUNT: &str = "replaced_count";
/// The keys of a replacement of a suggestion: `replacement_card` reads them.
const TOOL_CALL_ID: &str = "tool_call_id";
const PAIR_COUNTS: &str = "pair_counts";
/// The key of `NothingReplaced::too_large_chapter_id`.
const CHAPTER_ID: &str = "chapter_id";

impl PostgresProjectReader {
    /// Settles one replacement of each match in the manuscript.
    pub async fn replace_all_matches(
        &self,
        envelope: &ProjectCommandEnvelope,
        input: &ReplaceAllMatchesInput,
    ) -> Result<ReplaceAllMatchesSettlement, ProjectCommandError> {
        settle_project_command(self, envelope, input).await
    }
}

fn replaced_count(applied: &ReplaceAllMatchesApplied) -> u64 {
    applied.pair_counts.iter().sum()
}

/// The live manuscript at the time of the command.
pub(crate) struct ManuscriptReads {
    /// The suggestion of the assistant. A search of the author has none.
    stored: Option<StoredSuggestion>,
    chapters: Vec<ManuscriptSearchChapterFact>,
    suggested_block_ids: HashSet<String>,
    due_times: ChapterDueTimes,
}

/// The facts of an applied replacement that its writes use.
pub(crate) struct ReplacementPlan {
    changed_chapters: usize,
    kept_block_ids: Vec<String>,
    due_times: ChapterDueTimes,
}

impl SelectsRecords<AuthoritativeRevisions> for ReplacementPlan {
    fn allocate_records(&self, counters: &mut CommitCounters) -> RevisionsSequences {
        RevisionsSequences::new(counters, self.changed_chapters)
    }
}

impl ProjectCommand for ReplaceAllMatchesInput {
    const SPEC: CommandSpec = CommandSpec {
        kind: CommandKind::ReplaceAllMatches,
        applied: &[AppliedVariant::Forward(ForwardCommand::ReplaceAllMatches)],
        // The `AuthoritativeRevisions` profile writes the Activity record.
        activity_kind: "",
        replay_effect: ReplayEffect::Query(REVISIONS_REPLAY_EFFECT),
        response: CommandResponse::Project,
        receipt_payload: "{}",
    };
    type Error = ProjectCommandError;
    type Profile = AuthoritativeRevisions;
    type Applied = ReplaceAllMatchesApplied;
    type Plan = ReplacementPlan;
    type Settlement = ReplaceAllMatchesSettlement;
    type Reads = ManuscriptReads;

    async fn read(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
    ) -> Result<ManuscriptReads, ProjectCommandError> {
        let scope = &envelope.project_scope;
        let suggestion = async {
            match &self.source {
                ReplacementSource::Search { .. } => Ok(None),
                ReplacementSource::Suggestion { tool_call_id } => {
                    let stored = read_suggestion(client, scope, tool_call_id).await;
                    (stored.map_err(unavailable)?)
                        .ok_or(ProjectCommandError::MissingProject)
                        .map(Some)
                }
            }
        };
        let (stored, chapters, suggested_block_ids, due_times) = tokio::join!(
            biased;
            suggestion,
            read_live_chapter_blocks(client, scope, LiveChapterReadExtent::AllChapters),
            suggested_blocks(client, scope),
            ChapterDueTimes::read(client, scope),
        );
        Ok(ManuscriptReads {
            stored: stored?,
            chapters: chapters.map_err(unavailable)?,
            suggested_block_ids: suggested_block_ids.map_err(unavailable)?,
            due_times: due_times.map_err(unavailable)?,
        })
    }

    async fn classify(
        &self,
        _client: &Client,
        _envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        reads: ManuscriptReads,
    ) -> Result<Classification<Self>, ProjectCommandError> {
        let stored = match (&self.source, reads.stored) {
            (ReplacementSource::Search { pair, choices }, _) => {
                let choices = search_choices(pair, choices, |id| {
                    (reads.chapters.iter().flat_map(|chapter| &chapter.blocks))
                        .find(|block| block.manuscript_block_id == id)
                        .map(|block| block.text.as_str())
                });
                StoredSuggestion::of_search(pair.clone(), choices)
            }
            (ReplacementSource::Suggestion { .. }, stored) => {
                stored.ok_or(ProjectCommandError::MissingProject)?
            }
        };
        let result = replace_all_matches(ReplaceAllMatches {
            suggestion: &stored.suggestion,
            decided: stored.decided(),
            choices: &stored.decisions.choices,
            chapters: reads.chapters.into_iter().map(live_chapter).collect(),
            suggested_block_ids: reads.suggested_block_ids,
        });
        let kept_block_ids = result.kept_block_ids;
        let prior = match &result.outcome {
            TransitionOutcome::Applied(applied) => (applied.chapters.iter())
                .map(|chapter| chapter.prior_revision_id.clone())
                .collect(),
            TransitionOutcome::NoEffect(_)
            | TransitionOutcome::Conflicted(_)
            | TransitionOutcome::Refused(_) => Vec::new(),
        };
        let mut fields = serde_json::Map::new();
        fields.insert(KEPT_BLOCK_IDS.to_owned(), serde_json::json!(kept_block_ids));
        if let Some(chapter_id) = &result.too_large_chapter_id {
            fields.insert(CHAPTER_ID.to_owned(), serde_json::json!(chapter_id));
        }
        Ok(Classification {
            outcome: result.outcome.map_applied(|applied| {
                let plan = ReplacementPlan {
                    changed_chapters: applied.chapters.len(),
                    kept_block_ids: kept_block_ids.clone(),
                    due_times: reads.due_times,
                };
                (applied, plan)
            }),
            admission: Admission::ExplicitEditorCommand(EditorAdmission {
                editor_session_id: self.editor_session_id.as_ref().to_owned(),
                chapter_object_id: None,
                expected_authoritative_revision_id: None,
                target_refs: Vec::new(),
            }),
            // The command names no Head, because it changes the text at the time of its transaction.
            heads: ReceiptHeads {
                expected: Vec::new(),
                prior,
                resulting: Vec::new(),
            },
            zero_receipt: ZeroReceipt::Observed {
                fields,
                refs: ReceiptRefs::default(),
                effect: NothingReplaced {
                    kept_block_ids,
                    too_large_chapter_id: result.too_large_chapter_id,
                },
            },
            zero_rows: None,
        })
    }

    fn applied_receipt(
        &self,
        applied: &ReplaceAllMatchesApplied,
        plan: &ReplacementPlan,
        _counters: &CommitCounters,
    ) -> AppliedReceipt {
        let mut payload = serde_json::json!({
            REPLACED_COUNT: replaced_count(applied).to_string(),
            KEPT_BLOCK_IDS: plan.kept_block_ids,
        });
        if let ReplacementSource::Suggestion { tool_call_id } = &self.source {
            payload[TOOL_CALL_ID] = tool_call_id.clone().into();
            payload[PAIR_COUNTS] = applied.pair_counts.clone().into();
        }
        AppliedReceipt {
            variant: Self::SPEC.applied[0],
            payload: payload.to_string(),
            refs: ReceiptRefs::default(),
        }
    }

    fn apply(
        &self,
        _envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        _sequences: &RevisionsSequences,
        plan: ReplacementPlan,
        applied: ReplaceAllMatchesApplied,
    ) -> Result<CommandWrite<'_, Self>, ProjectCommandError> {
        let replaced_count = replaced_count(&applied);
        let chapters = (applied.chapters.into_iter())
            .map(|chapter| ChapterWrite {
                capture_due_at: plan.due_times.of(&chapter.chapter_id),
                chapter_id: chapter.chapter_id,
                payload: chapter.text.bytes,
                // The act makes, removes, and moves no Block.
                members: RevisionMembers::CopyFrom {
                    revision_id: chapter.prior_revision_id.clone(),
                    count: chapter.text.blocks.len(),
                },
                prior_revision_id: chapter.prior_revision_id,
            })
            .collect();
        Ok(CommandWrite::new(RevisionsWrite {
            effect: MatchesReplaced {
                replaced_count,
                kept_block_ids: plan.kept_block_ids,
            },
            chapters,
            disposition: ActionDisposition::Forward,
            editor_session_id: self.editor_session_id.as_ref().to_owned(),
        }))
    }

    fn answer_session(&self) -> Option<&EditorSessionId> {
        Some(&self.editor_session_id)
    }

    fn decode(&self, replay: &CommandReplay) -> Result<MatchesReplaced, ReplayFault> {
        let replaced_count = (replay.receipt_historical_decimal(REPLACED_COUNT)?)
            .ok_or_else(|| ReplayFault::Unavailable("the replacement has no count".into()))?;
        Ok(MatchesReplaced {
            replaced_count,
            kept_block_ids: kept_block_ids(replay)?,
        })
    }

    fn decode_zero_authority_effect(
        &self,
        replay: &CommandReplay,
    ) -> Result<Option<NothingReplaced>, ReplayFault> {
        let chapter_id = replay.receipt_fields().get(CHAPTER_ID);
        Ok(Some(NothingReplaced {
            kept_block_ids: kept_block_ids(replay)?,
            too_large_chapter_id: chapter_id
                .and_then(serde_json::Value::as_str)
                .map(str::to_owned),
        }))
    }
}

fn kept_block_ids(replay: &CommandReplay) -> Result<Vec<String>, ReplayFault> {
    let kept = replay.receipt_fields().get(KEPT_BLOCK_IDS).cloned();
    serde_json::from_value(kept.unwrap_or_default())
        .map_err(|error| ReplayFault::Unavailable(Box::new(error)))
}

fn live_chapter(fact: ManuscriptSearchChapterFact) -> ReplacementChapter {
    ReplacementChapter {
        chapter_id: fact.chapter_id.as_ref().to_owned(),
        revision_id: fact.head_revision_id,
        blocks: (fact.blocks.into_iter())
            .map(|block| ManuscriptBlock {
                manuscript_block_id: block.manuscript_block_id,
                block_kind: block.block_kind,
                text: block.text,
                first_line: block.first_line,
            })
            .collect(),
    }
}

#[cfg(test)]
#[path = "replace_all_matches_tests.rs"]
mod tests;
