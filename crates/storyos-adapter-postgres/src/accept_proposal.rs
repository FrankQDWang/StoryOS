//! `acceptProposal`: one Acceptance of selected pending Proposal Operations through the command
//! sequence (ADR 0076). A refusal before Admission writes no row (ADR 0165).

use std::time::SystemTime;

use crate::statement_cache::Client;
use storyos_application::{
    AcceptProposalInput, AcceptProposalSettlement, AcceptanceRefusalReason, ProjectCommandEnvelope,
    ProjectCommandError, RefusableCommandError,
};
use storyos_contracts::CommandKind;
use storyos_core::{
    AcceptProposal as CoreAccept, AcceptanceBase, AcceptanceCondition, AcceptanceTargetResolution,
    AcceptanceValidation, ProposalBundlePolicy, ProposalOperationSelection,
    ProposalSelectionIntent, TransitionOutcome, accept_proposal as classify_acceptance,
    classify_proposal_selection,
};

use crate::PostgresProjectReader;
use crate::command_replay::{CommandReplay, ReplayFault};
use crate::command_sequence::{
    ActionDisposition, Admission, AppliedVariant, AuthoritativeRevision, Classification,
    CommandResponse, CommandSpec, CommandWrite, EditorAdmission, LockedProject, ProfileSequences,
    ProjectCommand, ReceiptHeads, ReceiptRefs, ReplayEffect, RevisionBase, RevisionMembers,
    RevisionWrite, ZeroAuthority, ZeroAuthorityRows, ZeroOutcome, ZeroReceipt, one_row,
    settle_project_command, unavailable,
};
use crate::undo_compensation::ForwardCommand;

mod compensation;
#[path = "accept_proposal_facts.rs"]
mod facts;
pub(crate) use compensation::{
    AcceptanceCompensation, LoadedAcceptance, persist_reversal, record_unavailable,
    reservation_blocked, reversal_blocks,
};
use facts::{AcceptanceReads, read_acceptance};

impl PostgresProjectReader {
    pub async fn accept_proposal(
        &self,
        envelope: &ProjectCommandEnvelope,
        input: &AcceptProposalInput,
    ) -> Result<AcceptProposalSettlement, RefusableCommandError<AcceptanceRefusalReason>> {
        settle_project_command(self, envelope, &AcceptProposal::new(input.clone())).await
    }
}

/// One Acceptance.
#[derive(Clone)]
pub(crate) struct AcceptProposal {
    input: AcceptProposalInput,
}

impl AcceptProposal {
    pub(crate) fn new(input: AcceptProposalInput) -> Self {
        Self { input }
    }
}

/// The new Revision text of an applied Acceptance and how it found its target.
pub(crate) struct AcceptedRevision {
    chapter_id: String,
    chapter: facts::AcceptedChapter,
    resolution: AcceptanceTargetResolution,
    capture_due_at: SystemTime,
    /// The count of the Block members of the Chapter Head.
    member_count: usize,
}

impl ProjectCommand for AcceptProposal {
    const SPEC: CommandSpec<RefusableCommandError<AcceptanceRefusalReason>> = CommandSpec {
        kind: CommandKind::AcceptProposal,
        applied: &[AppliedVariant::Forward(ForwardCommand::AcceptProposal)],
        // The AuthoritativeRevision profile writes its own Activity record.
        activity_kind: "",
        replay_effect: ReplayEffect::Query(
            "SELECT jsonb_build_object('target_resolution', target_resolution)::text
               FROM storyos.acceptance_receipts
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND acceptance_receipt_id = $3::text::uuid",
        ),
        response: CommandResponse::Project,
        contention_refusal: None,
        receipt_payload: "{}",
    };
    type Error = RefusableCommandError<AcceptanceRefusalReason>;
    type Profile = AuthoritativeRevision;
    type Plan = AcceptedRevision;
    type Applied = ();
    type Settlement = AcceptProposalSettlement;
    type Reads = AcceptanceReads;
    const IN_ONE_GROUP: bool = true;

    async fn read(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
    ) -> Result<AcceptanceReads, Self::Error> {
        Ok(read_acceptance(client, envelope, &self.input).await?)
    }

    async fn classify(
        &self,
        _client: &Client,
        _envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        reads: AcceptanceReads,
    ) -> Result<Classification<Self>, Self::Error> {
        let input = &self.input;
        let loaded = reads.proposal.ok_or(ProjectCommandError::MissingProject)?;
        let refused = |reason| Err(RefusableCommandError::RefusedBeforeAdmission(reason));
        match reads.session_is_bound {
            Some(true) => {}
            Some(false) => return refused(AcceptanceRefusalReason::SessionChanged),
            None => return refused(AcceptanceRefusalReason::InvalidChallenge),
        }
        let selection = classify_proposal_selection(
            &input.selected_operation_ids,
            &loaded
                .operations
                .iter()
                .map(|operation| ProposalOperationSelection {
                    operation_id: operation.operation_id.clone(),
                    resolution: operation.resolution.clone(),
                    predecessor_operation_ids: operation.predecessor_operation_ids.clone(),
                })
                .collect::<Vec<_>>(),
            ProposalBundlePolicy::from_stored(&loaded.bundle_policy),
            ProposalSelectionIntent::Accept,
        );
        let validation = |value: Option<&str>| match value {
            Some("valid") => AcceptanceValidation::Valid,
            Some("conflicted") => AcceptanceValidation::Conflicted,
            _ => AcceptanceValidation::Other,
        };
        let receipt_named =
            loaded.receipt_id.as_deref() == Some(input.validation_receipt_id.as_str());
        let chapter = loaded.accepted_chapter(&input.selected_operation_ids);
        let outcome = classify_acceptance(&CoreAccept {
            scope_matches: true,
            admission_valid: true,
            proposal_revision_current: loaded.current_revision_id == input.proposal_revision_id,
            retention_retained: true,
            generation_ready: loaded.generation == "ready",
            closure_open: loaded.closure == "open",
            validation: validation(Some(loaded.validation.as_str())),
            condition: match &loaded.condition {
                None => AcceptanceCondition::Absent,
                Some((_, Some(kind))) if kind == "proposal_recovery_conflict" => {
                    AcceptanceCondition::RecoveryConflict
                }
                Some((validation, _)) if validation == "conflicted" => {
                    AcceptanceCondition::ProposalConflict
                }
                Some(_) => AcceptanceCondition::Invalid,
            },
            validation_receipt: if receipt_named {
                validation(loaded.receipt_result.as_deref())
            } else {
                AcceptanceValidation::Other
            },
            validation_receipt_matches_revision: loaded.receipt_revision_id.as_deref()
                == Some(input.proposal_revision_id.as_str())
                && loaded.receipt_base_matches_revision,
            selected_operation_pending: selection.all_selected_pending,
            selection_duplicate_free: selection.duplicate_free,
            required_dependencies_met: selection.required_dependencies_met,
            bundle_closure_complete: selection.bundle_closure_complete,
            base: if loaded.base_is_head {
                AcceptanceBase::ExactHead
            } else {
                AcceptanceBase::EarlierHead {
                    target_blocks_present: loaded
                        .target_blocks_present(&input.selected_operation_ids),
                }
            },
            candidate_unaltered: loaded.candidate_unaltered(),
            accepted_chapter_fits_store: chapter.payload.is_some(),
        });
        let outcome = match outcome {
            TransitionOutcome::Applied(resolution) => TransitionOutcome::Applied((
                (),
                AcceptedRevision {
                    chapter,
                    chapter_id: loaded.chapter_id.clone(),
                    resolution,
                    capture_due_at: loaded.capture_due_at,
                    member_count: loaded.member_count,
                },
            )),
            TransitionOutcome::NoEffect(reason) => TransitionOutcome::NoEffect(reason),
            TransitionOutcome::Conflicted(reason) => TransitionOutcome::Conflicted(reason),
            TransitionOutcome::Refused(reason) => TransitionOutcome::Refused(reason),
        };
        let head = vec![input.expected_authoritative_revision_id.clone()];
        Ok(Classification {
            outcome,
            admission: Admission::ExplicitEditorCommand(EditorAdmission {
                editor_session_id: input.editor_session_id.as_ref().to_owned(),
                chapter_object_id: Some(loaded.chapter_id),
                expected_authoritative_revision_id: Some(
                    input.expected_authoritative_revision_id.clone(),
                ),
                target_refs: Vec::new(),
            }),
            heads: ReceiptHeads {
                expected: head.clone(),
                prior: head.clone(),
                resulting: head,
            },
            zero_receipt: ZeroReceipt::Observed {
                fields: serde_json::Map::new(),
                refs: ReceiptRefs::default(),
                effect: Vec::new(),
            },
        })
    }

    async fn apply(
        &self,
        _client: &Client,
        _envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        _sequences: &ProfileSequences<Self>,
        plan: AcceptedRevision,
        (): (),
    ) -> Result<CommandWrite<'_, Self>, ProjectCommandError> {
        let input = &self.input;
        let resolution = plan.resolution.code();
        let revision = RevisionWrite {
            effect: plan.resolution,
            chapter_id: plan.chapter_id,
            prior_revision_id: input.expected_authoritative_revision_id.clone(),
            payload: plan
                .chapter
                .payload
                .ok_or(ProjectCommandError::BindingConflict)?,
            members: match plan.chapter.split_blocks {
                Some(blocks) => RevisionMembers::Blocks(blocks),
                None => RevisionMembers::CopyFrom {
                    revision_id: input.expected_authoritative_revision_id.clone(),
                    count: Some(plan.member_count),
                },
            },
            disposition: ActionDisposition::Forward,
            editor_session_id: input.editor_session_id.as_ref().to_owned(),
            session_base: RevisionBase::WhenOnPrior,
            capture_due_at: Some(plan.capture_due_at),
            reports_session: true,
        };
        Ok(CommandWrite::with_rows(
            revision,
            move |command: &Self, client, envelope| {
                Box::pin(async move {
                    let (receipt, operations) = tokio::join!(
                        biased;
                        insert_acceptance_receipt(
                            client,
                            envelope,
                            &command.input,
                            "authoritative_applied",
                            Some(resolution),
                        ),
                        apply_operations(client, envelope, &command.input),
                    );
                    receipt?;
                    operations
                })
            },
        ))
    }

    fn decode(&self, replay: &CommandReplay) -> Result<AcceptanceTargetResolution, ReplayFault> {
        if replay.author_action_disposition.as_deref() != Some("forward") {
            return Err(ReplayFault::Unavailable(
                "the applied Acceptance has no Forward Author Action".into(),
            ));
        }
        replay
            .effect_text("target_resolution")?
            .as_deref()
            .and_then(AcceptanceTargetResolution::from_code)
            .ok_or_else(|| {
                ReplayFault::Unavailable("the applied Acceptance has no target resolution".into())
            })
    }

    fn zero_authority(&self) -> Option<&(impl ZeroAuthority<Self> + Sync)> {
        Some(self)
    }
}

impl ZeroAuthority<Self> for AcceptProposal {
    fn zero_authority_rows(&self, _outcome: &ZeroOutcome<'_, Self>) -> ZeroAuthorityRows {
        ZeroAuthorityRows::Effect
    }

    /// Writes the Acceptance Receipt of a zero-authority outcome, and the condition of an invalid
    /// Acceptance. `apply` writes the applied Acceptance Receipt, because only the plan holds its
    /// target resolution.
    async fn write_zero_authority_effect(
        &self,
        client: &Client,
        envelope: &ProjectCommandEnvelope,
        outcome: &ZeroOutcome<'_, Self>,
    ) -> Result<Vec<String>, ProjectCommandError> {
        let invalid = match outcome {
            ZeroOutcome::NoEffect(_) => true,
            ZeroOutcome::Refused(_) => false,
            // Since ADR 0064 no Acceptance gives a conflict. Only earlier Receipts record one.
            ZeroOutcome::Conflicted(_) => {
                return Err(unavailable("only an invalid Acceptance writes a condition"));
            }
        };
        let (receipt, condition) = tokio::join!(
            biased;
            insert_acceptance_receipt(
                client,
                envelope,
                &self.input,
                outcome.receipt_result_kind(),
                /*resolution*/ None,
            ),
            async {
                match invalid {
                    true => insert_invalid_condition(client, envelope, &self.input).await,
                    false => Ok(()),
                }
            },
        );
        receipt?;
        condition?;
        Ok(Vec::new())
    }

    fn decode_zero_authority_effect(
        &self,
        replay: &CommandReplay,
    ) -> Result<Option<Vec<String>>, ReplayFault> {
        Ok(Some(replay.condition_refs.clone()))
    }
}

/// Inserts the Acceptance Receipt of one outcome. An applied one has the resolution of its target.
async fn insert_acceptance_receipt(
    client: &Client,
    envelope: &ProjectCommandEnvelope,
    input: &AcceptProposalInput,
    result: &str,
    resolution: Option<&str>,
) -> Result<(), ProjectCommandError> {
    let applied_revision_id = resolution.map(|_| &input.expected_authoritative_revision_id);
    let inserted = client
        .execute(
            "INSERT INTO storyos.acceptance_receipts
               (owner_user_id, project_id, acceptance_receipt_id, proposal_id,
                proposal_revision_id, validation_receipt_id, selected_operation_ids, result,
                applied_authoritative_revision_id, target_resolution)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid,
                     $5::text::uuid, $6::text::uuid, $7::text[]::uuid[], $8, $9::text::uuid, $10)",
            &[
                &envelope.project_scope.owner_user_id.as_ref(),
                &envelope.project_scope.project_id.as_ref(),
                &envelope.ids.receipt_id,
                &input.proposal_id,
                &input.proposal_revision_id,
                &input.validation_receipt_id,
                &input.selected_operation_ids,
                &result,
                &applied_revision_id,
                &resolution,
            ],
        )
        .await;
    one_row(inserted, "the Acceptance Receipt has no row")
}

/// Resolves the selected Operations as applied.
async fn apply_operations(
    client: &Client,
    envelope: &ProjectCommandEnvelope,
    input: &AcceptProposalInput,
) -> Result<(), ProjectCommandError> {
    let updated = client
        .execute(
            "UPDATE storyos.proposal_operations
                SET resolution = 'applied', reservation_state = 'resolved'
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                AND proposal_id = $3::text::uuid
                AND operation_id = ANY($4::text[]::uuid[])
                AND resolution = 'pending'",
            &[
                &envelope.project_scope.owner_user_id.as_ref(),
                &envelope.project_scope.project_id.as_ref(),
                &input.proposal_id,
                &input.selected_operation_ids,
            ],
        )
        .await
        .map_err(unavailable)?;
    if usize::try_from(updated).ok() != Some(input.selected_operation_ids.len()) {
        return Err(ProjectCommandError::BindingConflict);
    }
    Ok(())
}

/// Inserts the condition of an invalid Acceptance.
async fn insert_invalid_condition(
    client: &Client,
    envelope: &ProjectCommandEnvelope,
    input: &AcceptProposalInput,
) -> Result<(), ProjectCommandError> {
    let inserted = client
        .execute(
            "INSERT INTO storyos.proposal_validation_conditions
               (owner_user_id, project_id, proposal_id, proposal_revision_id,
                acceptance_receipt_id, validation)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid,
                     $5::text::uuid, 'invalid')",
            &[
                &envelope.project_scope.owner_user_id.as_ref(),
                &envelope.project_scope.project_id.as_ref(),
                &input.proposal_id,
                &input.proposal_revision_id,
                &envelope.ids.receipt_id,
            ],
        )
        .await;
    one_row(inserted, "the condition of the Acceptance has no row")
}
