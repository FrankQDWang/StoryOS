//! The Acceptance Compensation of Author Undo (ADR 0076). It compensates through the
//! `AuthoritativeRevision` profile and reopens or derives the Proposal. Otherwise it requires a
//! Reversal Proposal or reports the source unavailable.

use crate::statement_cache::Client;
use storyos_application::{ManuscriptBlock, ProjectCommandError, UndoRecords};
use storyos_core::AuthorUndoFrontierKind;
use uuid::Uuid;

use crate::author_edit::{
    ObservedProseFrontier, compensate_revision, decode_revision_compensation,
    load_revision_evidence,
};
use crate::command_replay::ReplayFault;
use crate::command_sequence::{
    AuthoritativeRevision, CommitCounters, RevisionSequences, SettlementProfile, SingleRecordSet,
    ZeroRowsWrite, one_row,
};
use crate::undo_compensation::{
    CompensationAction, CompensationAdapter, CompensationReplay, UndoRequest,
};

mod acceptance_evidence;
mod proposal_placement;
use acceptance_evidence::enrich;
use proposal_placement::{LinkMode, evidence_usable, place_proposal, reservation_blocked};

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
        let Some(revision) = load_revision_evidence(client, command, sequence).await? else {
            return Ok(None);
        };
        let split_added_blocks = split_added_blocks(
            client,
            command,
            &revision.resulting_revision_id,
            &revision.prior_revision_id,
        )
        .await?;
        let loaded = LoadedAcceptance {
            revision,
            prior_evidence_usable: false,
            split_added_blocks,
            prior_members_mismatch: false,
            prior_blocks: Vec::new(),
            facts: None,
        };
        enrich(client, command, loaded).await.map(Some)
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
        let mut records = compensate_revision(
            client,
            command,
            &evidence.revision,
            sequences,
            source_sequence,
        )
        .await?;
        let UndoRecords::Revision {
            authoritative_commit_id,
            revision_id,
            project_activity_position,
            proposal_id,
            proposal_revision_id,
            ..
        } = &mut records
        else {
            return Err(ProjectCommandError::BindingConflict);
        };
        (*proposal_id, *proposal_revision_id) = link_after_compensation(
            client,
            command,
            evidence,
            authoritative_commit_id,
            revision_id,
            *project_activity_position,
        )
        .await?;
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

/// True when the resulting Revision of an Acceptance has a Block member that its prior Revision
/// does not have.
async fn split_added_blocks(
    client: &Client,
    command: &UndoRequest,
    resulting_revision_id: &str,
    prior_revision_id: &str,
) -> Result<bool, ProjectCommandError> {
    Ok(client
        .query_one(
            "SELECT EXISTS (
               SELECT 1 FROM storyos.manuscript_revision_members AS resulting
                WHERE resulting.owner_user_id = $1::text::uuid
                  AND resulting.project_id = $2::text::uuid
                  AND resulting.revision_id = $3::text::uuid
                  AND NOT EXISTS (
                    SELECT 1 FROM storyos.manuscript_revision_members AS prior
                     WHERE prior.owner_user_id = resulting.owner_user_id
                       AND prior.project_id = resulting.project_id
                       AND prior.revision_id = $4::text::uuid
                       AND prior.manuscript_block_id = resulting.manuscript_block_id))",
            &[
                &command.project_scope.owner_user_id.as_ref(),
                &command.project_scope.project_id.as_ref(),
                &resulting_revision_id,
                &prior_revision_id,
            ],
        )
        .await
        .map_err(database_error)?
        .get(/*idx*/ 0))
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
    block_ids: Vec<String>,
    /// The Blocks of the selected removal Operations (ADR 0116).
    removed_block_ids: Vec<String>,
    /// An open Operation has one of the Blocks, or the Acceptance has no Block.
    reservation_blocked: bool,
}

async fn link_after_compensation(
    client: &crate::statement_cache::Client,
    command: &UndoRequest,
    loaded: &LoadedAcceptance,
    authoritative_commit_id: &str,
    base_revision_id: &str,
    activity_position: u64,
) -> Result<(Option<String>, Option<String>), ProjectCommandError> {
    let Some(facts) = loaded.facts.as_ref() else {
        return Err(ProjectCommandError::BindingConflict);
    };
    let link = storyos_core::undo_acceptance_link(storyos_core::UndoAcceptanceLinkFacts {
        source_run_replaced: facts.source_run_replaced,
        head_current: facts.reopening_head_revision_id.is_some(),
        reservation_blocked: facts.reservation_blocked,
    });
    let linked = match link.map(|link| match link {
        storyos_core::UndoAcceptanceLink::Reopen => LinkMode::Reopen,
        storyos_core::UndoAcceptanceLink::Derived => LinkMode::Derived,
    }) {
        Some(mode) => Some(place_proposal(client, command, facts, base_revision_id, mode).await?),
        None => None,
    };
    insert_child(
        client,
        command,
        &facts.acceptance_receipt_id,
        ChildReceipt {
            source_sequence: loaded.revision.sequence,
            outcome: "compensated",
            commit_id: Some(authoritative_commit_id),
            proposal_id: linked.as_ref().map(|(proposal_id, _)| proposal_id.as_str()),
            proposal_revision_id: linked.as_ref().map(|(_, revision_id)| revision_id.as_str()),
            reason: None,
            activity_position,
        },
    )
    .await?;
    Ok(match linked {
        Some((proposal_id, revision_id)) => (Some(proposal_id), Some(revision_id)),
        None => (None, None),
    })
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
    let facts = loaded
        .facts
        .as_ref()
        .ok_or(ProjectCommandError::BindingConflict)?;
    let (proposal_id, proposal_revision_id) = place_proposal(
        client,
        command,
        facts,
        &loaded.revision.current_head_revision_id,
        LinkMode::Reversal {
            blocks: &loaded.prior_blocks,
        },
    )
    .await?;
    client
        .execute(
            "INSERT INTO storyos.author_action_entries
               (owner_user_id, project_id, author_action_sequence, disposition,
                receipt_id, receipt_result_kind)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::numeric, 'forward',
                     $4::text::uuid, 'authoritative_applied')",
            &[
                &command.project_scope.owner_user_id.as_ref(),
                &command.project_scope.project_id.as_ref(),
                &sequences.author_action_sequence.to_string(),
                &command.ids.receipt_id,
            ],
        )
        .await
        .map_err(database_error)?;
    insert_child(
        client,
        command,
        &facts.acceptance_receipt_id,
        ChildReceipt {
            source_sequence,
            outcome: "reversal_required",
            commit_id: None,
            proposal_id: Some(proposal_id.as_str()),
            proposal_revision_id: Some(proposal_revision_id.as_str()),
            reason: None,
            activity_position: sequences.project_activity_position,
        },
    )
    .await?;
    Ok(UndoRecords::ReversalRequired {
        proposal_id,
        proposal_revision_id,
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
                source_sequence,
                outcome: "unavailable",
                commit_id: None,
                proposal_id: None,
                proposal_revision_id: None,
                reason: Some("source_unavailable"),
                activity_position: 0,
            };
            insert_child(client, &request, &acceptance_receipt_id, child).await
        })
    }))
}

struct ChildReceipt<'a> {
    source_sequence: u64,
    outcome: &'a str,
    commit_id: Option<&'a str>,
    proposal_id: Option<&'a str>,
    proposal_revision_id: Option<&'a str>,
    reason: Option<&'a str>,
    activity_position: u64,
}

async fn insert_child(
    client: &crate::statement_cache::Client,
    command: &UndoRequest,
    acceptance_receipt_id: &str,
    child: ChildReceipt<'_>,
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
                &acceptance_receipt_id,
                &child.source_sequence.to_string(),
                &child.outcome,
                &child.commit_id,
                &child.proposal_id,
                &child.proposal_revision_id,
                &child.reason,
                &child.activity_position.to_string(),
            ],
        )
        .await;
    one_row(inserted, "the child Receipt of the Acceptance has no row")
}

fn database_error(error: tokio_postgres::Error) -> ProjectCommandError {
    ProjectCommandError::Unavailable(Box::new(error))
}
