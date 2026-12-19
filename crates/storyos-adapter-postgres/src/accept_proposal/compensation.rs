//! The Acceptance Compensation of Author Undo (ADR 0076). It compensates through the
//! `AuthoritativeRevision` profile and reopens or derives the Proposal. Otherwise it requires a
//! Reversal Proposal or reports the source unavailable.

use crate::statement_cache::Client;
use storyos_application::{ManuscriptBlock, ProjectCommandError, ProjectScope, UndoRecords};
use storyos_core::AuthorUndoFrontierKind;
use uuid::Uuid;

use crate::author_edit::{
    ObservedProseFrontier, compensate_revision, decode_revision_compensation,
    load_revision_evidence,
};
use crate::command_replay::ReplayFault;
use crate::command_sequence::{
    AuthoritativeRevision, RevisionSequences, SettlementProfile, SingleRecordSet,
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
        let Some(row) = load_revision_evidence(client, command, sequence).await? else {
            return Ok(None);
        };
        let (Some(chapter_id), Some(resulting_revision_id), Some(prior_revision_id)): (
            Option<String>,
            Option<String>,
            Option<String>,
        ) = (row.get(/*idx*/ 0), row.get(/*idx*/ 1), row.get(/*idx*/ 2)) else {
            return Ok(None);
        };
        let Some(current_head_revision_id) = row.get(/*idx*/ 4) else {
            return Ok(None);
        };
        let prior_payload: Option<String> = row.get(/*idx*/ 3);
        let split_added_blocks =
            split_added_blocks(client, command, &resulting_revision_id, &prior_revision_id).await?;
        let loaded = LoadedAcceptance {
            sequence,
            chapter_id,
            resulting_revision_id,
            prior_revision_id,
            prior_payload_present: prior_payload.is_some(),
            prior_payload: prior_payload.unwrap_or_default(),
            current_head_revision_id,
            prior_evidence_usable: false,
            split_added_blocks,
            prior_members_mismatch: false,
            facts: None,
        };
        enrich(client, command, loaded).await.map(Some)
    }

    fn frontier_kind(evidence: &LoadedAcceptance) -> AuthorUndoFrontierKind {
        AuthorUndoFrontierKind::ReversibleAcceptance {
            resulting_revision_id: evidence.resulting_revision_id.clone(),
            prior_evidence_usable: evidence.prior_evidence_usable,
            split_added_blocks: evidence.split_added_blocks,
            removed_blocks: (evidence.facts.as_ref())
                .is_some_and(|facts| !facts.removed_block_ids.is_empty()),
            prior_members_mismatch: evidence.prior_members_mismatch,
        }
    }

    async fn allocate(
        client: &Client,
        scope: &ProjectScope,
    ) -> Result<RevisionSequences, ProjectCommandError> {
        AuthoritativeRevision::allocate(client, scope).await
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
        let prose = ObservedProseFrontier {
            sequence: evidence.sequence,
            chapter_id: evidence.chapter_id.clone(),
            resulting_revision_id: evidence.resulting_revision_id.clone(),
            prior_revision_id: evidence.prior_revision_id.clone(),
            prior_payload: evidence.prior_payload.clone(),
            current_head_revision_id: evidence.current_head_revision_id.clone(),
        };
        let mut records =
            compensate_revision(client, command, &prose, sequences, source_sequence).await?;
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
    pub sequence: u64,
    pub chapter_id: String,
    pub resulting_revision_id: String,
    pub prior_revision_id: String,
    pub prior_payload: String,
    pub current_head_revision_id: String,
    pub prior_evidence_usable: bool,
    /// The resulting Revision has a Block that the prior Revision does not have: the split of the
    /// accepted candidate added it (ADR 0106).
    split_added_blocks: bool,
    /// The Acceptance removed a Block, and the ordered member Blocks of the prior Revision are not
    /// the ordered Blocks of its payload (ADR 0116).
    prior_members_mismatch: bool,
    prior_payload_present: bool,
    facts: Option<AcceptanceFacts>,
}

/// The head of the accepted Proposal against the accepted Revision.
#[derive(Clone, Copy)]
enum Lineage {
    /// The head is the accepted Revision and it is open: the Undo opens it again.
    Current,
    /// The head moved or was withdrawn: the Undo places a derived Proposal.
    Drifted,
    /// The admission of a version closed the Proposal (ADR 0139): the Undo places no Proposal.
    Superseded,
}

struct AcceptanceFacts {
    acceptance_receipt_id: String,
    proposal_id: String,
    proposal_revision_id: String,
    candidate_text: String,
    manuscript_block_id: String,
    lineage: Lineage,
    selected_operation_ids: Vec<String>,
    block_ids: Vec<String>,
    /// The Blocks of the selected removal Operations (ADR 0116).
    removed_block_ids: Vec<String>,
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
    // After the admission of a version closed the Proposal, no change of the replaced answer
    // comes back: the Undo takes the text back and places no Proposal (ADR 0139).
    let mode = match facts.lineage {
        Lineage::Superseded => None,
        Lineage::Drifted => Some(LinkMode::Derived),
        Lineage::Current => Some(LinkMode::Reopen),
    };
    let linked = match mode {
        Some(mode) if !reservation_blocked(client, command, &facts.block_ids).await? => {
            Some(place_proposal(client, command, facts, base_revision_id, mode).await?)
        }
        _ => None,
    };
    insert_child(
        client,
        command,
        facts,
        ChildReceipt {
            source_sequence: loaded.sequence,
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

/// The prior Revision Blocks of a Reversal Proposal, or `None` when the Undo Acceptance can only
/// report the source unavailable.
pub(crate) async fn reversal_blocks(
    client: &Client,
    command: &UndoRequest,
    loaded: &LoadedAcceptance,
) -> Result<Option<Vec<ManuscriptBlock>>, ProjectCommandError> {
    let Some(facts) = loaded.facts.as_ref() else {
        return Ok(None);
    };
    if reservation_blocked(client, command, &facts.block_ids).await? {
        return Ok(None);
    }
    let blocks = crate::manuscript_block::load_revision_blocks(
        client,
        command.project_scope.owner_user_id.as_ref(),
        command.project_scope.project_id.as_ref(),
        &loaded.chapter_id,
        &loaded.prior_revision_id,
        &loaded.prior_payload,
    )
    .await
    .map_err(database_error)?;
    if facts.block_ids.iter().any(|block_id| {
        blocks
            .iter()
            .all(|block| &block.manuscript_block_id != block_id)
    }) {
        return Ok(None);
    }
    Ok(Some(blocks))
}

/// Places the Reversal Proposal and records the Forward Author Action of an Undo Acceptance
/// that requires a reversal.
pub(crate) async fn persist_reversal(
    client: &Client,
    command: &UndoRequest,
    loaded: &LoadedAcceptance,
    blocks: &[ManuscriptBlock],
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
        &loaded.current_head_revision_id,
        LinkMode::Reversal { blocks },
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
        facts,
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

/// Records the child Receipt of an unavailable Undo Acceptance.
pub(crate) async fn record_unavailable(
    client: &Client,
    command: &UndoRequest,
    loaded: &LoadedAcceptance,
) -> Result<(), ProjectCommandError> {
    let Some(facts) = loaded.facts.as_ref() else {
        return Ok(());
    };
    insert_child(
        client,
        command,
        facts,
        ChildReceipt {
            source_sequence: loaded.sequence,
            outcome: "unavailable",
            commit_id: None,
            proposal_id: None,
            proposal_revision_id: None,
            reason: Some("source_unavailable"),
            activity_position: 0,
        },
    )
    .await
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
    facts: &AcceptanceFacts,
    child: ChildReceipt<'_>,
) -> Result<(), ProjectCommandError> {
    client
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
                &facts.acceptance_receipt_id,
                &child.source_sequence.to_string(),
                &child.outcome,
                &child.commit_id,
                &child.proposal_id,
                &child.proposal_revision_id,
                &child.reason,
                &child.activity_position.to_string(),
            ],
        )
        .await
        .map_err(database_error)?;
    Ok(())
}

fn database_error(error: tokio_postgres::Error) -> ProjectCommandError {
    ProjectCommandError::Unavailable(Box::new(error))
}
