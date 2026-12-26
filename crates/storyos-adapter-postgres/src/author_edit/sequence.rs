//! `applyAuthorEdit` in the command sequence (ADR 0076). It settles in one transaction (ADR 0163).

use std::time::SystemTime;

use crate::statement_cache::Client;
use storyos_application::{
    ApplyAuthorEditCommand, AuthorEditCommandSettlement, ProjectCommandEnvelope,
    ProjectCommandError,
};
use storyos_contracts::CommandKind;
use storyos_core::{AuthorEditApplied, StoredChapter, TransitionOutcome, chapter_display_body};
use uuid::Uuid;

use super::profile::{
    AppendedProposalRevision, AuthorEditProfile, AuthorEditProfileApplied, AuthorEditSelector,
    AuthorEditWrite,
};
use super::reads::read_author_edit;
use super::replay::{AUTHOR_EDIT_REPLAY_EFFECT, check_replay_records, replayed_record};
use super::{ClassifiedAuthorEdit, classify_author_edit};
use crate::author_edit_proposal::ProposalEditContext;
use crate::command_replay::{CommandReplay, ReplayFault};
use crate::command_sequence::{
    ActionDisposition, Admission, AppliedReceipt, AppliedVariant, Classification, CommandResponse,
    CommandSpec, CommandWrite, CommitCounters, DirectEditorAdmission, LockedProject,
    ProfileSequences, ProjectCommand, ReadsWithItsKey, ReceiptHeads, ReceiptRefs, ReplayEffect,
    RevisionBase, RevisionMembers, RevisionWrite, ZeroAuthority, ZeroReceipt,
};
use crate::undo_compensation::{AuthorEditVariant, ForwardCommand};

/// The facts that the acknowledgement of every Author Edit outcome records.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct AuthorEditRecord {
    pub(crate) completed_intent_record_id: String,
    pub(crate) local_intent_sequence: u64,
}

/// The applied effect of an Author Edit besides its profile records.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct AuthorEditEffect {
    pub(crate) record: AuthorEditRecord,
    /// The new Proposal Revision of a `proposal_revised` outcome.
    pub(crate) proposal_revision_id: Option<String>,
}

/// The effect of a zero-authority Author Edit outcome.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct AuthorEditZeroEffect {
    pub(crate) record: AuthorEditRecord,
    pub(crate) current_authoritative_revision_id: String,
}

/// The locked facts of an applied Author Edit that `apply` and the profile reuse.
pub(crate) struct AuthorEditPlan {
    kind: AuthorEditSelector,
    /// The last used numbers of the Project, and the due time of the capture of the Chapter.
    counters: CommitCounters,
    capture_due_at: Option<SystemTime>,
    current_revision_id: String,
    successor: Option<StoredChapter>,
    disposition: ActionDisposition,
    proposal_context: Option<ProposalEditContext>,
}

impl AuthorEditPlan {
    /// The record set that the plan selects.
    pub(super) fn kind(&self) -> AuthorEditSelector {
        self.kind
    }

    pub(super) fn counters(&self) -> CommitCounters {
        self.counters
    }
}

/// One Author Edit command.
pub(crate) struct AuthorEdit<'a> {
    pub(crate) command: &'a ApplyAuthorEditCommand,
    /// The identity of a Proposal Revision that the edit can append.
    proposal_revision_id: String,
}

impl<'a> AuthorEdit<'a> {
    pub(crate) fn new(command: &'a ApplyAuthorEditCommand) -> Self {
        Self {
            command,
            proposal_revision_id: Uuid::now_v7().to_string(),
        }
    }

    fn record(&self) -> AuthorEditRecord {
        AuthorEditRecord {
            completed_intent_record_id: self.command.completed_intent_record_id.clone(),
            local_intent_sequence: self.command.local_intent_sequence,
        }
    }

    fn direct_editor_admission(&self) -> Admission {
        let command = self.command;
        Admission::DirectEditorAction(DirectEditorAdmission {
            editor_session_id: command.editor_session_id.as_ref().to_owned(),
            chapter_object_id: command.chapter_id.clone(),
            expected_authoritative_revision_id: command.expected_authoritative_revision_id.clone(),
            expected_proposal_head_revision_ids: command
                .expected_proposal_head_revision_ids
                .clone(),
            target_refs: command.target_refs.clone(),
            observed_ownership_partition: command.observed_ownership_partition.clone(),
            editor_contract_revision: command.editor_contract_revision.clone(),
            undo_group_id: command.undo_group_id.clone(),
            completed_intent_record_id: command.completed_intent_record_id.clone(),
            local_intent_sequence: command.local_intent_sequence,
        })
    }
}

impl ProjectCommand for AuthorEdit<'_> {
    const SPEC: CommandSpec<ProjectCommandError> = CommandSpec {
        kind: CommandKind::ApplyAuthorEdit,
        applied: &[
            AppliedVariant::Forward(ForwardCommand::AuthorEdit(
                AuthorEditVariant::AuthoritativeApplied,
            )),
            AppliedVariant::Forward(ForwardCommand::AuthorEdit(
                AuthorEditVariant::ProposalRevised,
            )),
            // A save that takes back what it names (ADR 0150).
            AppliedVariant::Compensation,
            AppliedVariant::CandidateCompensation,
        ],
        // The `AuthoritativeRevision` profile writes the Activity record.
        activity_kind: "",
        replay_effect: ReplayEffect::Query(AUTHOR_EDIT_REPLAY_EFFECT),
        response: CommandResponse::None,
        contention_refusal: None,
        receipt_payload: "{}",
    };
    type Error = ProjectCommandError;
    type Profile = AuthorEditProfile;
    type Plan = AuthorEditPlan;
    type Applied = AuthorEditApplied;
    type Settlement = AuthorEditCommandSettlement<
        AuthorEditProfileApplied<AuthorEditEffect>,
        AuthorEditZeroEffect,
    >;

    async fn classify(
        &self,
        client: &Client,
        _envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
    ) -> Result<Classification<Self>, ProjectCommandError> {
        self.classify_with_key(client).await
    }

    fn applied_receipt(
        &self,
        applied: &AuthorEditApplied,
        plan: &AuthorEditPlan,
    ) -> AppliedReceipt {
        let variant = match (applied, plan.disposition) {
            (
                AuthorEditApplied::AuthoritativeApplied { .. },
                ActionDisposition::Compensation { .. },
            ) => AppliedVariant::Compensation,
            (AuthorEditApplied::AuthoritativeApplied { .. }, ActionDisposition::Forward) => {
                AppliedVariant::Forward(ForwardCommand::AuthorEdit(
                    AuthorEditVariant::AuthoritativeApplied,
                ))
            }
            (AuthorEditApplied::ProposalRevised { .. }, ActionDisposition::Compensation { .. }) => {
                AppliedVariant::CandidateCompensation
            }
            (AuthorEditApplied::ProposalRevised { .. }, ActionDisposition::Forward) => {
                AppliedVariant::Forward(ForwardCommand::AuthorEdit(
                    AuthorEditVariant::ProposalRevised,
                ))
            }
        };
        let mut refs = ReceiptRefs::default();
        if let AuthorEditSelector::Proposal = plan.kind {
            refs.proposal_revision_ids = vec![self.proposal_revision_id.clone()];
        }
        AppliedReceipt {
            variant,
            payload: Self::SPEC.receipt_payload.to_owned(),
            refs,
        }
    }

    async fn apply(
        &self,
        _client: &Client,
        _envelope: &ProjectCommandEnvelope,
        _project: &LockedProject,
        _sequences: &ProfileSequences<Self>,
        plan: AuthorEditPlan,
        applied: AuthorEditApplied,
    ) -> Result<CommandWrite<'_, Self>, ProjectCommandError> {
        let command = self.command;
        let record = self.record();
        let profile = match applied {
            AuthorEditApplied::AuthoritativeApplied { .. } => {
                // Only the Block path applies an authoritative edit, and it gives the Blocks.
                let StoredChapter {
                    blocks,
                    bytes: payload,
                } = plan.successor.ok_or(ProjectCommandError::BindingConflict)?;
                let members = RevisionMembers::Blocks(blocks);
                AuthorEditWrite::Revision(Box::new(RevisionWrite {
                    effect: AuthorEditEffect {
                        record,
                        proposal_revision_id: None,
                    },
                    chapter_id: command.chapter_id.clone(),
                    prior_revision_id: plan.current_revision_id,
                    payload,
                    members,
                    disposition: plan.disposition,
                    editor_session_id: command.editor_session_id.as_ref().to_owned(),
                    session_base: RevisionBase::Required,
                    capture_due_at: plan.capture_due_at,
                    reports_session: true,
                }))
            }
            AuthorEditApplied::ProposalRevised { candidate_text } => {
                let context = plan
                    .proposal_context
                    .ok_or(ProjectCommandError::BindingConflict)?;
                AuthorEditWrite::Proposal {
                    effect: AuthorEditEffect {
                        record,
                        proposal_revision_id: Some(self.proposal_revision_id.clone()),
                    },
                    disposition: plan.disposition,
                    revision: AppendedProposalRevision {
                        revision_id: self.proposal_revision_id.clone(),
                        context,
                        candidate_text,
                    },
                }
            }
        };
        Ok(CommandWrite {
            profile,
            after_authority: None,
        })
    }

    /// Requires the request payload, the Admission facts, and the expected head of the stored
    /// Receipt. A Receipt of another request is a binding conflict.
    fn check_replay_binding(&self, replay: &CommandReplay) -> Result<(), ReplayFault> {
        let command = self.command;
        let effect = replay.effect();
        let expected: Option<Vec<String>> = effect
            .fields()
            .get("expected_heads")
            .and_then(|value| serde_json::from_value(value.clone()).ok());
        let target_refs: Option<Vec<String>> = effect
            .fields()
            .get("admission_target_refs")
            .and_then(|value| serde_json::from_value(value.clone()).ok());
        if !replay.admission_matches
            || !replay.fence_digest_matches
            || effect.text("admission_chapter_id")?.as_deref() != Some(command.chapter_id.as_str())
            || effect.text("admission_expected_revision_id")?.as_deref()
                != Some(command.expected_authoritative_revision_id.as_str())
            || target_refs.as_ref() != Some(&command.target_refs)
            || expected.as_deref()
                != Some(std::slice::from_ref(
                    &command.expected_authoritative_revision_id,
                ))
        {
            return Err(ReplayFault::BindingConflict);
        }
        check_replay_records(replay)
    }

    fn decode(&self, replay: &CommandReplay) -> Result<AuthorEditEffect, ReplayFault> {
        let effect = replay.effect();
        Ok(AuthorEditEffect {
            record: replayed_record(replay)?,
            proposal_revision_id: match replay.result_kind() {
                "proposal_revised" => Some(effect.required("proposal_revision_id")?),
                _ => None,
            },
        })
    }

    fn zero_authority(&self) -> Option<&(impl ZeroAuthority<Self> + Sync)> {
        Some(self)
    }
}

impl<'a> ZeroAuthority<AuthorEdit<'a>> for AuthorEdit<'a> {
    fn decode_zero_authority_effect(
        &self,
        replay: &CommandReplay,
    ) -> Result<Option<AuthorEditZeroEffect>, ReplayFault> {
        Ok(Some(AuthorEditZeroEffect {
            record: replayed_record(replay)?,
            current_authoritative_revision_id: replay
                .resulting_heads
                .first()
                .cloned()
                .ok_or_else(|| ReplayFault::Unavailable("the Receipt has no head".into()))?,
        }))
    }
}

impl ReadsWithItsKey for AuthorEdit<'_> {
    async fn classify_with_key(
        &self,
        client: &Client,
    ) -> Result<Classification<Self>, ProjectCommandError> {
        let command = self.command;
        let reads = read_author_edit(client, command).await?;
        let (expected_member_ids, capture_due_at) = match reads.blocks {
            Some(blocks) => (
                Some(blocks.expected_member_ids),
                Some(blocks.capture_due_at),
            ),
            None => (None, None),
        };
        let current_revision_id = reads.head.revision_id;
        let ClassifiedAuthorEdit {
            result,
            successor,
            proposal_context,
            candidate_text,
        } = match storyos_core::removed_chapter_refusal(
            reads.head.chapter_removed,
            &command.expected_authoritative_revision_id,
            &current_revision_id,
        ) {
            Some(refusal) => ClassifiedAuthorEdit {
                result: TransitionOutcome::Refused(refusal),
                successor: None,
                proposal_context: None,
                candidate_text: None,
            },
            None => {
                classify_author_edit(
                    client,
                    command,
                    &current_revision_id,
                    reads.head.body,
                    reads.proposals,
                    expected_member_ids,
                )
                .await?
            }
        };
        let candidate = proposal_context.as_ref().zip(candidate_text);
        let disposition = match (reads.named_actions, &successor, &candidate) {
            (Some(named), Some(chapter), _) => named.of_chapter(&chapter.blocks),
            (Some(named), None, Some((_, text))) => named.of_candidate(text),
            _ => ActionDisposition::Forward,
        };
        // An edit and its deletion are two open actions, and the text after them is the text before
        // them. The Compensation writes its Revision also then, as an Author Undo does, so the
        // lineage of the Head (ADR 0067, ADR 0068) goes to the text before the edit.
        let result = match (result, disposition) {
            (TransitionOutcome::NoEffect(reason), ActionDisposition::Compensation { .. }) => {
                match (&successor, candidate) {
                    (Some(chapter), _) => {
                        TransitionOutcome::Applied(AuthorEditApplied::AuthoritativeApplied {
                            body: chapter_display_body(&chapter.blocks),
                        })
                    }
                    (None, Some((_, candidate_text))) => {
                        TransitionOutcome::Applied(AuthorEditApplied::ProposalRevised {
                            candidate_text,
                        })
                    }
                    (None, None) => TransitionOutcome::NoEffect(reason),
                }
            }
            (result, _) => result,
        };
        let heads = ReceiptHeads {
            expected: vec![command.expected_authoritative_revision_id.clone()],
            prior: vec![current_revision_id.clone()],
            resulting: vec![current_revision_id.clone()],
        };
        let mut fields = serde_json::Map::new();
        let outcome = match result {
            TransitionOutcome::Applied(applied) => {
                let kind = match &applied {
                    AuthorEditApplied::AuthoritativeApplied { .. } => AuthorEditSelector::Revision,
                    AuthorEditApplied::ProposalRevised { .. } => {
                        if proposal_context.is_none() {
                            return Err(ProjectCommandError::BindingConflict);
                        }
                        AuthorEditSelector::Proposal
                    }
                };
                TransitionOutcome::Applied((
                    applied,
                    AuthorEditPlan {
                        kind,
                        counters: reads.counters,
                        capture_due_at,
                        current_revision_id: current_revision_id.clone(),
                        successor,
                        disposition,
                        proposal_context,
                    },
                ))
            }
            TransitionOutcome::NoEffect(reason) => TransitionOutcome::NoEffect(reason),
            TransitionOutcome::Conflicted(reason) => {
                fields.insert(
                    "current_authoritative_revision_id".to_owned(),
                    current_revision_id.clone().into(),
                );
                TransitionOutcome::Conflicted(reason)
            }
            TransitionOutcome::Refused(reason) => TransitionOutcome::Refused(reason),
        };
        let effect = AuthorEditZeroEffect {
            record: self.record(),
            current_authoritative_revision_id: current_revision_id,
        };
        Ok(Classification {
            outcome,
            admission: self.direct_editor_admission(),
            heads,
            zero_receipt: ZeroReceipt::Observed {
                fields,
                refs: ReceiptRefs::default(),
                effect,
            },
        })
    }
}
