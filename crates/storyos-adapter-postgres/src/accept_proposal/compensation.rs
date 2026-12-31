//! The Acceptance Compensation of Author Undo (ADR 0076). It compensates through the
//! `AuthoritativeRevision` profile and reopens or derives the Proposal. Otherwise it requires a
//! Reversal Proposal or reports the source unavailable.

use crate::statement_cache::Client;
use storyos_application::{ManuscriptBlock, ProjectCommandError, UndoRecords};
use storyos_core::AuthorUndoFrontierKind;
use uuid::Uuid;

use crate::author_edit::{
    ObservedProseFrontier, compensate_revision, decode_revision_compensation,
};
use crate::command_replay::ReplayFault;
use crate::command_sequence::{
    ActionDisposition, AuthoritativeRevision, CommitCounters, RevisionSequences, SettlementProfile,
    SingleRecordSet, ZeroRowsWrite, insert_author_action, one_row,
};
use crate::undo_compensation::{
    CompensationAction, CompensationAdapter, CompensationReplay, UndoRequest,
};

mod acceptance_evidence;
mod proposal_placement;
use acceptance_evidence::load_acceptance;
use proposal_placement::Placement;

/// Compensates one applied Acceptance and links its Proposal again.
pub(crate) struct AcceptanceCompensation;

impl CompensationAdapter for AcceptanceCompensation {
    type Forward = ();
    type Evidence = LoadedAcceptance;
    type Sequences = RevisionSequences;

    async fn load(
        client: &Client,
        command: &UndoRequest,
        (): (),
        sequence: u64,
    ) -> Result<Option<LoadedAcceptance>, ProjectCommandError> {
        load_acceptance(client, command, sequence).await
    }

    fn frontier_kind(evidence: &LoadedAcceptance) -> AuthorUndoFrontierKind {
        AuthorUndoFrontierKind::ReversibleAcceptance {
            resulting_revision_id: evidence.revision.resulting_revision_id.clone(),
            prior_evidence_usable: evidence.prior_evidence_usable,
            split_added_blocks: evidence.split_added_blocks,
            removed_blocks: (evidence.facts.as_ref())
                .is_some_and(|facts| !facts.removed_block_ids.is_empty()),
            prior_members_mismatch: evidence.prior_members_mismatch,
        }
    }

    fn allocate(counters: &mut CommitCounters) -> RevisionSequences {
        AuthoritativeRevision::allocate(counters)
    }

    fn commit_ids(sequences: &RevisionSequences) -> Vec<String> {
        AuthoritativeRevision::commit_ids(sequences)
    }

    async fn compensate(
        client: &Client,
        command: &UndoRequest,
        evidence: &LoadedAcceptance,
        sequences: RevisionSequences,
        source_sequence: u64,
    ) -> Result<UndoRecords, ProjectCommandError> {
        let facts = (evidence.facts.as_ref()).ok_or(ProjectCommandError::BindingConflict)?;
        let link = storyos_core::undo_acceptance_link(storyos_core::UndoAcceptanceLinkFacts {
            source_run_replaced: facts.source_run_replaced,
            head_current: facts.reopening_head_revision_id.is_some(),
            reservation_blocked: facts.reservation_blocked,
        });
        let placement = link
            .map(|link| Placement::linked(facts, link))
            .transpose()?;
        let (commit_id, base) = (
            sequences.commit.authoritative_commit_id.clone(),
            sequences.commit.revision_id.clone(),
        );
        let child = ChildReceipt {
            commit_id: Some(&commit_id),
            ..ChildReceipt::new(
                facts,
                source_sequence,
                "compensated",
                placement.as_ref(),
                sequences.project_activity_position,
            )
        };
        let (records, placed, child) = tokio::join!(
            biased;
            compensate_revision(client, command, &evidence.revision, sequences, source_sequence),
            async {
                match &placement {
                    Some(placement) => placement.write(client, command, facts, &base).await,
                    None => Ok(()),
                }
            },
            insert_child(client, command, &child),
        );
        let mut records = records?;
        placed?;
        child?;
        if let UndoRecords::Revision {
            proposal_id,
            proposal_revision_id,
            ..
        } = &mut records
            && let Some(placement) = placement
        {
            *proposal_id = Some(placement.proposal_id);
            *proposal_revision_id = Some(placement.revision_id);
        }
        Ok(records)
    }

    fn decode(replay: &CompensationReplay) -> Result<UndoRecords, ReplayFault> {
        let mut records = decode_revision_compensation(replay)?;
        if let (
            UndoRecords::Revision {
                proposal_id,
                proposal_revision_id,
                ..
            },
            Some(child),
        ) = (&mut records, replay.acceptance.as_ref())
            && child.outcome == "compensated"
        {
            proposal_id.clone_from(&child.proposal_id);
            proposal_revision_id.clone_from(&child.proposal_revision_id);
        }
        Ok(records)
    }
}

pub(crate) struct LoadedAcceptance {
    /// The Chapter Revision of the Acceptance.
    pub(crate) revision: ObservedProseFrontier,
    prior_evidence_usable: bool,
    /// The resulting Revision has a Block that the prior Revision does not have: the split of the
    /// accepted candidate added it (ADR 0106).
    split_added_blocks: bool,
    /// The Acceptance removed a Block, and the ordered member Blocks of the prior Revision are not
    /// the ordered Blocks of its payload (ADR 0116).
    prior_members_mismatch: bool,
    prior_blocks: Vec<ManuscriptBlock>,
    facts: Option<AcceptanceFacts>,
}

struct AcceptanceFacts {
    acceptance_receipt_id: String,
    proposal_id: String,
    proposal_revision_id: String,
    candidate_text: String,
    manuscript_block_id: String,
    /// The open head, when it is the accepted Revision or only Undos of a Rejection came after it.
    reopening_head_revision_id: Option<String>,
    /// A later version of the turn of the source Run is admitted (ADR 0139).
    source_run_replaced: bool,
    selected_operation_ids: Vec<String>,
    first_operation: Option<FirstOperation>,
    block_ids: Vec<String>,
    /// The Blocks of the selected removal Operations (ADR 0116).
    removed_block_ids: Vec<String>,
    /// An open Operation has one of the Blocks, or the Acceptance has no Block.
    reservation_blocked: bool,
}

/// The selected Operation with the lowest identity. A new Proposal is placed on its Block with its
/// candidate, as `open_block_proposal` places a Proposal on its first target.
struct FirstOperation {
    operation_id: String,
    manuscript_block_id: String,
    candidate_text: String,
}

impl LoadedAcceptance {
    /// Whether a Reversal Proposal can open. If not, the Undo Acceptance can only report the source
    /// unavailable.
    pub(crate) fn permits_reversal(&self) -> bool {
        self.facts.as_ref().is_some_and(|facts| {
            !facts.reservation_blocked
                && facts.block_ids.iter().all(|block_id| {
                    (self.prior_blocks.iter()).any(|block| &block.manuscript_block_id == block_id)
                })
        })
    }
}

/// Places the Reversal Proposal and records the Forward Author Action of an Undo Acceptance
/// that requires a reversal.
pub(crate) async fn persist_reversal(
    client: &Client,
    command: &UndoRequest,
    loaded: &LoadedAcceptance,
    sequences: CompensationAction,
    source_sequence: u64,
) -> Result<UndoRecords, ProjectCommandError> {
    let facts = (loaded.facts.as_ref()).ok_or(ProjectCommandError::BindingConflict)?;
    let placement = Placement::reversal(facts, &loaded.prior_blocks)?;
    let child = ChildReceipt::new(
        facts,
        source_sequence,
        "reversal_required",
        Some(&placement),
        sequences.project_activity_position,
    );
    let (placed, action, child) = tokio::join!(
        biased;
        placement.write(
            client,
            command,
            facts,
            &loaded.revision.current_head_revision_id,
        ),
        insert_author_action(
            client,
            &command.project_scope,
            sequences.author_action_sequence,
            &ActionDisposition::Forward,
            /*authoritative_commit_id*/ None,
            &command.ids.receipt_id,
        ),
        insert_child(client, command, &child),
    );
    placed?;
    action?;
    child?;
    Ok(UndoRecords::ReversalRequired {
        proposal_id: placement.proposal_id,
        proposal_revision_id: placement.revision_id,
    })
}

/// The write of the child Receipt of an unavailable Undo Acceptance. An Acceptance with no evidence
/// has none.
pub(crate) fn unavailable_rows(
    loaded: &LoadedAcceptance,
    request: UndoRequest,
) -> Option<ZeroRowsWrite> {
    let source_sequence = loaded.revision.sequence;
    let acceptance_receipt_id = loaded.facts.as_ref()?.acceptance_receipt_id.clone();
    Some(Box::new(move |client, _envelope| {
        Box::pin(async move {
            let child = ChildReceipt {
                acceptance_receipt_id: &acceptance_receipt_id,
                source_sequence,
                outcome: "unavailable",
                commit_id: None,
                placement: None,
                reason: Some("source_unavailable"),
                activity_position: 0,
            };
            insert_child(client, &request, &child).await
        })
    }))
}

struct ChildReceipt<'a> {
    acceptance_receipt_id: &'a str,
    source_sequence: u64,
    outcome: &'static str,
    commit_id: Option<&'a str>,
    placement: Option<&'a Placement<'a>>,
    reason: Option<&'static str>,
    activity_position: u64,
}

impl<'a> ChildReceipt<'a> {
    fn new(
        facts: &'a AcceptanceFacts,
        source_sequence: u64,
        outcome: &'static str,
        placement: Option<&'a Placement<'a>>,
        activity_position: u64,
    ) -> Self {
        Self {
            acceptance_receipt_id: &facts.acceptance_receipt_id,
            source_sequence,
            outcome,
            commit_id: None,
            placement,
            reason: None,
            activity_position,
        }
    }
}

async fn insert_child(
    client: &Client,
    command: &UndoRequest,
    child: &ChildReceipt<'_>,
) -> Result<(), ProjectCommandError> {
    let inserted = client
        .execute(
            "INSERT INTO storyos.undo_acceptance_receipts
               (owner_user_id, project_id, undo_acceptance_receipt_id, author_undo_receipt_id,
                acceptance_receipt_id, source_author_action_sequence, outcome,
                authoritative_commit_id, proposal_id, proposal_revision_id, reason,
                reported_activity_position)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid,
                     $5::text::uuid, $6::text::numeric, $7, $8::text::uuid, $9::text::uuid,
                     $10::text::uuid, $11, $12::text::numeric)",
            &[
                &command.project_scope.owner_user_id.as_ref(),
                &command.project_scope.project_id.as_ref(),
                &Uuid::now_v7().to_string(),
                &command.ids.receipt_id,
                &child.acceptance_receipt_id,
                &child.source_sequence.to_string(),
                &child.outcome,
                &child.commit_id,
                &child.placement.map(|placement| &placement.proposal_id),
                &child.placement.map(|placement| &placement.revision_id),
                &child.reason,
                &child.activity_position.to_string(),
            ],
        )
        .await;
    one_row(inserted, "the child Receipt of the Acceptance has no row")
}
