//! The `UndoCompensation` settlement profile: the records of one Author Undo, which the
//! compensation adapter of the Forward command kind writes (ADR 0076).

use crate::statement_cache::Client;
use storyos_application::{
    ManuscriptBlock, ProjectCommandEnvelope, ProjectCommandError, ProjectScope, UndoApplied,
};
use storyos_core::UndoLatestAuthorActionApplied;

use super::replay::{UndoReplay, frontier_as_of_receipt};
use crate::accept_proposal::{AcceptanceCompensation, LoadedAcceptance, reversal_blocks};
use crate::author_edit::{ObservedProseFrontier, ProseCompensation};
use crate::author_edit_proposal::{ObservedProposalFrontier, ProposalEditCompensation};
use crate::command_replay::{CommandReplay, ReplayFault};
use crate::command_sequence::{
    AppliedVariant, AuthoritativeRevision, ReceiptHeads, RevisionSequences, SelectsRecords,
    SettlementProfile, SingleRecordSet, unavailable,
};
use crate::open_author_action::latest_open_author_action;
use crate::reject_proposal_operations::{ObservedRejection, RejectionCompensation};
use crate::set_current_chapter::decode_current_chapter_compensation;
use crate::structural_authority_settlement::{
    ObservedStructureFrontier, StructureCompensation, StructureTransitionSequences,
};
use crate::undo_compensation::{
    CompensationAction, CompensationAdapter, ForwardCommand, UndoDisposition, UndoRequest,
    allocate_compensation_action,
};
use crate::undo_frontier::ObservedFrontier;
use crate::withdraw_proposal::{AuthorWithdrawalCompensation, ObservedAuthorWithdrawal};

/// The applied plan of one Author Undo: its compensation family and the Forward evidence.
pub(crate) struct UndoPlan {
    family: UndoFamily,
    source_sequence: u64,
    receipt_payload: serde_json::Map<String, serde_json::Value>,
}

/// The compensation family of one applied Author Undo and its Forward evidence.
enum UndoFamily {
    Prose(ObservedProseFrontier),
    Acceptance(LoadedAcceptance),
    Structure(ObservedStructureFrontier),
    ProposalEdit(ObservedProposalFrontier),
    AuthorWithdrawal(ObservedAuthorWithdrawal),
    Rejection(ObservedRejection),
    /// The Forward Author Action of an Undo Acceptance that requires a Reversal Proposal.
    Reversal {
        loaded: LoadedAcceptance,
        blocks: Vec<ManuscriptBlock>,
    },
}

/// The scope sequences of one Author Undo.
pub(crate) enum UndoSequences {
    Revision(RevisionSequences),
    Structure(StructureTransitionSequences),
    Action(CompensationAction),
}

/// The applied writes of one Author Undo.
pub(crate) struct UndoWrite<E> {
    pub(crate) effect: E,
    pub(crate) request: UndoRequest,
    pub(crate) plan: UndoPlan,
}

impl UndoPlan {
    /// The plan of an applied Core outcome. `None` makes a required Reversal unavailable.
    pub(super) async fn new(
        client: &Client,
        request: &UndoRequest,
        applied: UndoLatestAuthorActionApplied,
        observed: Option<ObservedFrontier>,
    ) -> Result<Option<Self>, ProjectCommandError> {
        let (source_sequence, family) = match (applied, observed) {
            (
                UndoLatestAuthorActionApplied::ReversalRequired { source_sequence },
                Some(ObservedFrontier::Acceptance(loaded)),
            ) => match reversal_blocks(client, request, &loaded).await? {
                Some(blocks) => (source_sequence, UndoFamily::Reversal { loaded, blocks }),
                None => return Ok(None),
            },
            (UndoLatestAuthorActionApplied::ReversalRequired { .. }, _)
            | (UndoLatestAuthorActionApplied::Compensated { .. }, None) => {
                return Err(ProjectCommandError::BindingConflict);
            }
            (UndoLatestAuthorActionApplied::Compensated { source_sequence }, Some(observed)) => {
                (source_sequence, UndoFamily::from_frontier(observed)?)
            }
        };
        let receipt_payload = family
            .receipt_payload(client, &request.project_scope)
            .await?;
        Ok(Some(Self {
            family,
            source_sequence,
            receipt_payload,
        }))
    }

    pub(super) fn variant(&self) -> AppliedVariant {
        match &self.family {
            UndoFamily::Reversal { .. } => {
                AppliedVariant::Forward(ForwardCommand::UndoReversalRequired)
            }
            UndoFamily::Prose(_)
            | UndoFamily::Acceptance(_)
            | UndoFamily::Structure(_)
            | UndoFamily::ProposalEdit(_)
            | UndoFamily::AuthorWithdrawal(_)
            | UndoFamily::Rejection(_) => AppliedVariant::Compensation,
        }
    }

    /// The head arrays of the Undo Receipt. The profile gives the resulting head of a Revision. With
    /// no Editor Session there is no head.
    pub(super) fn heads(&self, expected: Option<&str>) -> ReceiptHeads {
        let Some(expected) = expected else {
            return ReceiptHeads::default();
        };
        let prior = match &self.family {
            UndoFamily::Prose(frontier) => frontier.current_head_revision_id.clone(),
            UndoFamily::Acceptance(loaded) | UndoFamily::Reversal { loaded, .. } => {
                loaded.current_head_revision_id.clone()
            }
            UndoFamily::Structure(_)
            | UndoFamily::ProposalEdit(_)
            | UndoFamily::AuthorWithdrawal(_)
            | UndoFamily::Rejection(_) => expected.to_owned(),
        };
        ReceiptHeads {
            expected: vec![expected.to_owned()],
            prior: vec![prior.clone()],
            resulting: vec![prior],
        }
    }

    pub(super) fn receipt_payload(&self) -> serde_json::Map<String, serde_json::Value> {
        self.receipt_payload.clone()
    }
}

impl UndoFamily {
    fn from_frontier(observed: ObservedFrontier) -> Result<Self, ProjectCommandError> {
        Ok(match observed {
            ObservedFrontier::Prose(frontier) => Self::Prose(frontier),
            ObservedFrontier::Acceptance(loaded) => Self::Acceptance(loaded),
            ObservedFrontier::Structure(frontier) => Self::Structure(frontier),
            ObservedFrontier::Proposal(frontier) => Self::ProposalEdit(frontier),
            ObservedFrontier::AuthorWithdrawal(withdrawal) => Self::AuthorWithdrawal(withdrawal),
            ObservedFrontier::Rejection(rejection) => Self::Rejection(rejection),
            ObservedFrontier::Barrier { .. } => return Err(ProjectCommandError::BindingConflict),
        })
    }

    /// The Receipt payload of the family. Only the Undo of a Proposal change holds the current
    /// Project Activity position.
    async fn receipt_payload(
        &self,
        client: &Client,
        scope: &ProjectScope,
    ) -> Result<serde_json::Map<String, serde_json::Value>, ProjectCommandError> {
        Ok(match self {
            Self::ProposalEdit(evidence) => ProposalEditCompensation::receipt_payload(
                evidence,
                current_activity_position(client, scope).await?,
            ),
            Self::AuthorWithdrawal(evidence) => AuthorWithdrawalCompensation::receipt_payload(
                evidence,
                current_activity_position(client, scope).await?,
            ),
            Self::Rejection(evidence) => RejectionCompensation::receipt_payload(
                evidence,
                current_activity_position(client, scope).await?,
            ),
            Self::Prose(_) | Self::Acceptance(_) | Self::Structure(_) | Self::Reversal { .. } => {
                serde_json::Map::new()
            }
        })
    }
}

/// The compensation family of the plan selects the record set.
impl SelectsRecords<UndoCompensation> for UndoPlan {
    async fn allocate_records(
        &self,
        client: &Client,
        scope: &ProjectScope,
    ) -> Result<UndoSequences, ProjectCommandError> {
        Ok(match &self.family {
            UndoFamily::Prose(_) | UndoFamily::Acceptance(_) => {
                UndoSequences::Revision(AuthoritativeRevision::allocate(client, scope).await?)
            }
            UndoFamily::Structure(_) => {
                UndoSequences::Structure(StructureCompensation::allocate(client, scope).await?)
            }
            UndoFamily::ProposalEdit(_)
            | UndoFamily::AuthorWithdrawal(_)
            | UndoFamily::Rejection(_)
            | UndoFamily::Reversal { .. } => {
                UndoSequences::Action(allocate_compensation_action(client, scope).await?)
            }
        })
    }
}

/// The records of one Author Undo. Each family writes them through its compensation adapter.
pub(crate) struct UndoCompensation;

impl SettlementProfile for UndoCompensation {
    type Sequences = UndoSequences;
    type Write<E: Send> = UndoWrite<E>;
    type Applied<E: Send> = UndoApplied<E>;
    type Input = ();

    fn commit_ids(sequences: &UndoSequences) -> Vec<String> {
        match sequences {
            UndoSequences::Revision(sequences) => AuthoritativeRevision::commit_ids(sequences),
            UndoSequences::Structure(sequences) => StructureCompensation::commit_ids(sequences),
            UndoSequences::Action(_) => Vec::new(),
        }
    }

    fn revision_ids(sequences: &UndoSequences) -> Vec<String> {
        match sequences {
            UndoSequences::Revision(sequences) => AuthoritativeRevision::revision_ids(sequences),
            UndoSequences::Structure(_) | UndoSequences::Action(_) => Vec::new(),
        }
    }

    async fn persist<E: Send>(
        client: &Client,
        envelope: &ProjectCommandEnvelope,
        (): (),
        sequences: UndoSequences,
        write: UndoWrite<E>,
    ) -> Result<UndoApplied<E>, ProjectCommandError> {
        let UndoWrite {
            effect,
            request,
            plan,
        } = write;
        let source = plan.source_sequence;
        let author_action_sequence = match &sequences {
            UndoSequences::Revision(sequences) => sequences.author_action_sequence,
            UndoSequences::Structure(sequences) => sequences.author_action_sequence,
            UndoSequences::Action(sequences) => sequences.author_action_sequence,
        };
        let request = &request;
        let mismatch = || unavailable("the Undo sequences do not match the compensation family");
        let records = match (&plan.family, sequences) {
            (UndoFamily::Prose(evidence), UndoSequences::Revision(sequences)) => {
                ProseCompensation::compensate(client, request, evidence, sequences, source).await?
            }
            (UndoFamily::Acceptance(evidence), UndoSequences::Revision(sequences)) => {
                AcceptanceCompensation::compensate(client, request, evidence, sequences, source)
                    .await?
            }
            (UndoFamily::Structure(evidence), UndoSequences::Structure(sequences)) => {
                StructureCompensation::compensate(client, request, evidence, sequences, source)
                    .await?
            }
            (UndoFamily::ProposalEdit(evidence), UndoSequences::Action(sequences)) => {
                ProposalEditCompensation::compensate(client, request, evidence, sequences, source)
                    .await?
            }
            (UndoFamily::AuthorWithdrawal(evidence), UndoSequences::Action(sequences)) => {
                AuthorWithdrawalCompensation::compensate(
                    client, request, evidence, sequences, source,
                )
                .await?
            }
            (UndoFamily::Rejection(evidence), UndoSequences::Action(sequences)) => {
                RejectionCompensation::compensate(client, request, evidence, sequences, source)
                    .await?
            }
            (UndoFamily::Reversal { loaded, blocks }, UndoSequences::Action(sequences)) => {
                crate::accept_proposal::persist_reversal(
                    client, request, loaded, blocks, sequences, source,
                )
                .await?
            }
            (_, _) => return Err(mismatch()),
        };
        let author_undo_frontier_sequence = match &plan.family {
            UndoFamily::Reversal { .. } => None,
            UndoFamily::Prose(_)
            | UndoFamily::Acceptance(_)
            | UndoFamily::Structure(_)
            | UndoFamily::ProposalEdit(_)
            | UndoFamily::AuthorWithdrawal(_)
            | UndoFamily::Rejection(_) => {
                latest_open_author_action(client, &envelope.project_scope)
                    .await
                    .map_err(unavailable)?
                    .map(|frontier| frontier.sequence)
            }
        };
        Ok(UndoApplied {
            effect,
            source_sequence: source,
            author_action_sequence,
            author_undo_frontier_sequence,
            records,
        })
    }

    fn replay<E: Send>(
        decode: impl FnOnce() -> Result<E, ReplayFault>,
        replay: &CommandReplay,
    ) -> Result<UndoApplied<E>, ReplayFault> {
        let damaged = || ReplayFault::Unavailable("the Author Undo evidence is damaged".into());
        let stored = UndoReplay::parse(replay)?;
        let author_action_sequence = replay
            .author_action_sequence
            .as_deref()
            .ok_or_else(damaged)?
            .parse()
            .map_err(|_| damaged())?;
        let compensation = stored.compensation(replay)?;
        let disposition = stored.disposition()?;
        let expected_action = match disposition {
            Some(_) => "compensation",
            None => "forward",
        };
        if replay.author_action_disposition.as_deref() != Some(expected_action) {
            return Err(damaged());
        }
        let (source_sequence, records, author_undo_frontier_sequence) = match disposition {
            Some(UndoDisposition::Prose) => (
                stored.compensated_source_sequence()?,
                ProseCompensation::decode(&compensation)?,
                frontier_as_of_receipt(replay)?,
            ),
            Some(UndoDisposition::Acceptance) => (
                stored.compensated_source_sequence()?,
                AcceptanceCompensation::decode(&compensation)?,
                frontier_as_of_receipt(replay)?,
            ),
            Some(UndoDisposition::Structure(_)) => (
                stored.compensated_source_sequence()?,
                StructureCompensation::decode(&compensation)?,
                frontier_as_of_receipt(replay)?,
            ),
            // Only from before ADR 0152: a switch of the Chapter has no Author Undo now.
            Some(UndoDisposition::CurrentChapter) => (
                stored.compensated_source_sequence()?,
                decode_current_chapter_compensation(&compensation)?,
                frontier_as_of_receipt(replay)?,
            ),
            Some(UndoDisposition::ProposalEdit) => (
                stored.compensated_source_sequence()?,
                ProposalEditCompensation::decode(&compensation)?,
                frontier_as_of_receipt(replay)?,
            ),
            Some(UndoDisposition::AuthorWithdrawal) => (
                stored.compensated_source_sequence()?,
                AuthorWithdrawalCompensation::decode(&compensation)?,
                frontier_as_of_receipt(replay)?,
            ),
            Some(UndoDisposition::Rejection) => (
                stored.compensated_source_sequence()?,
                RejectionCompensation::decode(&compensation)?,
                frontier_as_of_receipt(replay)?,
            ),
            Some(UndoDisposition::Barrier) => return Err(damaged()),
            None => stored.reversal()?,
        };
        Ok(UndoApplied {
            effect: decode()?,
            source_sequence,
            author_action_sequence,
            author_undo_frontier_sequence,
            records,
        })
    }
}

/// The current Project Activity position of `scope`.
async fn current_activity_position(
    client: &Client,
    scope: &ProjectScope,
) -> Result<u64, ProjectCommandError> {
    client
        .query_one(
            "SELECT project_activity_position::text FROM storyos.scope_counters
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid",
            &[&scope.owner_user_id.as_ref(), &scope.project_id.as_ref()],
        )
        .await
        .map_err(unavailable)?
        .get::<_, String>(/*idx*/ 0)
        .parse()
        .map_err(unavailable)
}
