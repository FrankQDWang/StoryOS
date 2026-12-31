//! `chooseReplacementPlace`: the author puts one place of a replacement suggestion on the other side
//! (ADR 0170). It changes no text and it is no Author Action, so an Author Undo goes past it.

use storyos_application::{
    ChapterId, ChooseReplacementPlaceInput, ChooseReplacementPlaceSettlement,
    ManuscriptSearchChapterFact, ProjectCommandEnvelope, ProjectCommandError,
};
use storyos_contracts::CommandKind;
use storyos_core::{ChooseReplacementPlace, RecordedChoice, choose_replacement_place};

use crate::PostgresProjectReader;
use crate::command_replay::{CommandReplay, ReplayFault};
use crate::command_sequence::{
    ActivityOnly, ActivitySequences, ActivityWrite, AppliedReceipt, AppliedVariant, Classification,
    CommandResponse, CommandSpec, CommandWrite, CommitCounters, LockedProject, ProjectCommand,
    ReceiptRefs, ReplayEffect, settle_project_command, unavailable,
};
use crate::manuscript_search::{LiveChapterReadExtent, read_live_chapter_blocks};
use crate::replacement_card::{StoredSuggestion, read_suggestion};
use crate::statement_cache::Client;

impl PostgresProjectReader {
    /// Settles the side of one place of a replacement suggestion.
    pub async fn choose_replacement_place(
        &self,
        envelope: &ProjectCommandEnvelope,
        input: &ChooseReplacementPlaceInput,
    ) -> Result<ChooseReplacementPlaceSettlement, ProjectCommandError> {
        settle_project_command(self, envelope, input).await
    }
}

/// The suggestion, and the live Chapter of the place.
pub(crate) struct PlaceReads {
    stored: Option<StoredSuggestion>,
    chapters: Vec<ManuscriptSearchChapterFact>,
}

impl ProjectCommand for ChooseReplacementPlaceInput {
    const SPEC: CommandSpec = CommandSpec {
        kind: CommandKind::ChooseReplacementPlace,
        applied: &[AppliedVariant::NoAuthorAction],
        activity_kind: "replacement_place_chosen",
        replay_effect: ReplayEffect::NoQuery,
        response: CommandResponse::Project,
        receipt_payload: "{}",
    };
    type Error = ProjectCommandError;
    type Profile = ActivityOnly;
    type Applied = RecordedChoice;
    type Plan = ();
    type Settlement = ChooseReplacementPlaceSettlement;
    type Reads = PlaceReads;

    async fn read(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
    ) -> Result<PlaceReads, ProjectCommandError> {
        let scope = &envelope.project_scope;
        let chapter_id = ChapterId::new(self.chapter_id.clone());
        // One Chapter, and not the manuscript, because each choice is one press.
        let extent = LiveChapterReadExtent::CurrentChapter {
            chapter_id: &chapter_id,
        };
        let (stored, chapters) = tokio::join!(
            biased;
            read_suggestion(client, scope, &self.tool_call_id),
            read_live_chapter_blocks(client, scope, extent),
        );
        Ok(PlaceReads {
            stored: stored.map_err(unavailable)?,
            chapters: chapters.map_err(unavailable)?,
        })
    }

    async fn classify(
        &self,
        _client: &Client,
        _envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        reads: PlaceReads,
    ) -> Result<Classification<Self>, ProjectCommandError> {
        let stored = reads.stored.ok_or(ProjectCommandError::MissingProject)?;
        let block = (reads.chapters.iter())
            .flat_map(|chapter| &chapter.blocks)
            .find(|block| block.manuscript_block_id == self.manuscript_block_id);
        let outcome = choose_replacement_place(&ChooseReplacementPlace {
            decided: stored.decided(),
            suggestion: &stored.suggestion,
            choices: &stored.decisions.choices,
            block_id: &self.manuscript_block_id,
            text: block.map(|block| block.text.as_str()),
            text_digest: &self.text_digest,
            place: self.place,
            change: self.change,
        });
        Ok(Classification::project_command(
            outcome.map_applied(|recorded| (recorded, ())),
        ))
    }

    fn applied_receipt(
        &self,
        applied: &RecordedChoice,
        _plan: &(),
        _counters: &CommitCounters,
    ) -> AppliedReceipt {
        let mut payload = serde_json::json!(applied);
        payload["tool_call_id"] = self.tool_call_id.clone().into();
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
        _sequences: &ActivitySequences,
        (): (),
        _applied: RecordedChoice,
    ) -> Result<CommandWrite<'_, Self>, ProjectCommandError> {
        Ok(CommandWrite::new(ActivityWrite {
            effect: (),
            activity: serde_json::json!({ "tool_call_id": self.tool_call_id }),
        }))
    }

    fn decode(&self, replay: &CommandReplay) -> Result<(), ReplayFault> {
        replay.require_receipt_text("tool_call_id", &self.tool_call_id)
    }
}
