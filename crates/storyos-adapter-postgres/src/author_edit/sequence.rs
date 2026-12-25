//! `applyAuthorEdit` through the admit step and the settle step of the command sequence
//! (ADR 0076).

use crate::statement_cache::Client;
use storyos_application::{
    ApplyAuthorEditCommand, AuthorEditCommandSettlement, AuthorEditError, ProjectCommandEnvelope,
    ProjectCommandError,
};
use storyos_contracts::CommandKind;
use storyos_core::{AuthorEditApplied, StoredChapter, TransitionOutcome, chapter_display_body};
use uuid::Uuid;

use super::profile::{
    AuthorEditProfile, AuthorEditProfileApplied, AuthorEditSelector, AuthorEditWrite, project_error,
};
use super::replay::{AUTHOR_EDIT_REPLAY_EFFECT, check_replay_records, replayed_record};
use super::takes_back::{candidate_disposition, chapter_disposition};
use super::{
    AuthorEditFault, ClassifiedAuthorEdit, author_edit_reads, classify_author_edit, fault_error,
};
use crate::author_edit_proposal::{ProposalEditContext, append_proposal_revision_as};
use crate::command_replay::{CommandReplay, ReplayFault};
use crate::command_sequence::{
    ActionDisposition, Admission, AdmittedCommand, AdmittedRefusal, AppliedReceipt, AppliedVariant,
    Classification, CommandError, CommandResponse, CommandSpec, CommandWrite,
    DirectEditorAdmission, LockedProject, ProfileSequences, ProjectCommand, ReceiptHeads,
    ReceiptRefs, ReplayEffect, RevisionBase, RevisionMembers, RevisionWrite, ZeroAuthority,
    ZeroReceipt, unavailable,
};
use crate::undo_compensation::{AuthorEditVariant, ForwardCommand};

/// The settlement error of an Author Edit. The sequence error is the Author Edit error.
pub(crate) struct AuthorEditFailure(pub(crate) AuthorEditError);

impl From<ProjectCommandError> for AuthorEditFailure {
    fn from(error: ProjectCommandError) -> Self {
        Self(match error {
            ProjectCommandError::BindingConflict | ProjectCommandError::MissingProject => {
                AuthorEditError::BindingConflict
            }
            ProjectCommandError::InvalidChallenge => AuthorEditError::InvalidChallenge,
            ProjectCommandError::HistoricalAcknowledgementUnavailable => {
                AuthorEditError::Unavailable(Box::new(std::io::Error::other(
                    "the Author Edit acknowledgement is unavailable",
                )))
            }
            ProjectCommandError::Unavailable(source) => AuthorEditError::Unavailable(source),
        })
    }
}

impl From<AuthorEditError> for AuthorEditFailure {
    fn from(error: AuthorEditError) -> Self {
        Self(error)
    }
}

impl CommandError for AuthorEditFailure {
    fn sequence_error(&self) -> Option<&ProjectCommandError> {
        None
    }

    fn reason_code(&self) -> &'static str {
        match self.0 {
            AuthorEditError::BindingConflict => "binding_conflict",
            AuthorEditError::InvalidChallenge => "invalid_challenge",
            AuthorEditError::AdmissionExpired => "admission_expired",
            AuthorEditError::Unavailable(_) => "unavailable",
        }
    }
}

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
}

/// One Author Edit command. It has its fault point for the process-cut tests.
pub(crate) struct AuthorEdit<'a> {
    pub(crate) command: &'a ApplyAuthorEditCommand,
    pub(crate) fault: AuthorEditFault,
    /// The identity of a Proposal Revision that the edit can append.
    proposal_revision_id: String,
    /// The settlement has the Editor Session state after a base move (ADR 0106).
    reports_session: bool,
}

impl<'a> AuthorEdit<'a> {
    pub(crate) fn new(command: &'a ApplyAuthorEditCommand, fault: AuthorEditFault) -> Self {
        Self {
            command,
            fault,
            proposal_revision_id: Uuid::now_v7().to_string(),
            reports_session: true,
        }
    }

    /// The same edit with no Editor Session state in its settlement, so it reads no Editor Session.
    pub(crate) fn without_session(self) -> Self {
        Self {
            reports_session: false,
            ..self
        }
    }

    fn record(&self) -> AuthorEditRecord {
        AuthorEditRecord {
            completed_intent_record_id: self.command.completed_intent_record_id.clone(),
            local_intent_sequence: self.command.local_intent_sequence,
        }
    }

    /// The error of an Admission that the head query does not find: expired, or a binding conflict.
    async fn diagnose_closed_admission(&self, client: &Client) -> AuthorEditFailure {
        let command = self.command;
        let diagnosis = client
            .query_one(
                "SELECT EXISTS (
                   SELECT 1 FROM storyos.author_command_admissions
                    WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                      AND author_command_admission_id = $3::text::uuid
                      AND challenge_expires_at <= clock_timestamp())",
                &[
                    &command.project_scope.owner_user_id.as_ref(),
                    &command.project_scope.project_id.as_ref(),
                    &command.ids.author_command_admission_id,
                ],
            )
            .await;
        AuthorEditFailure(match diagnosis {
            Ok(row) if row.get::<_, bool>(/*idx*/ 0) => AuthorEditError::AdmissionExpired,
            Ok(_) => AuthorEditError::BindingConflict,
            Err(error) => AuthorEditError::Unavailable(Box::new(error)),
        })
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
    const SPEC: CommandSpec<AuthorEditFailure> = CommandSpec {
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
    type Error = AuthorEditFailure;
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
    ) -> Result<Classification<Self>, AuthorEditFailure> {
        let command = self.command;
        let scope = &command.project_scope;
        // The Admission, the Chapter head under its lock, and whether the Project has the Chapter.
        let head = async {
            client
                .query_opt(
                    "SELECT head.current_revision_id::text,
                        convert_from(payload.canonical_bytes, 'UTF8'),
                        EXISTS (
                          SELECT 1 FROM storyos.chapter_removal_decisions AS removal
                           WHERE (removal.owner_user_id, removal.project_id, removal.chapter_id) =
                                 (admission.owner_user_id, admission.project_id,
                                  admission.chapter_object_id)
                        )
                   FROM storyos.author_command_admissions AS admission
                   JOIN storyos.authoritative_heads AS head
                     ON (head.owner_user_id, head.project_id, head.manuscript_object_id) =
                        (admission.owner_user_id, admission.project_id,
                         admission.chapter_object_id)
                   JOIN storyos.authoritative_revisions AS revision
                     ON (revision.owner_user_id, revision.project_id,
                         revision.manuscript_object_id, revision.revision_id) =
                        (head.owner_user_id, head.project_id,
                         head.manuscript_object_id, head.current_revision_id)
                   JOIN storyos.authoritative_payloads AS payload
                     ON (payload.owner_user_id, payload.project_id, payload.payload_id) =
                        (revision.owner_user_id, revision.project_id, revision.payload_id)
                  WHERE admission.owner_user_id = $1::text::uuid
                    AND admission.project_id = $2::text::uuid
                    AND admission.author_command_admission_id = $3::text::uuid
                    AND admission.challenge_expires_at > clock_timestamp()
                   AND NOT EXISTS (
                     SELECT 1 FROM storyos.author_command_admission_settlements AS settlement
                      WHERE (settlement.owner_user_id, settlement.project_id,
                             settlement.author_command_admission_id) =
                            (admission.owner_user_id, admission.project_id,
                             admission.author_command_admission_id)
                   )
                  FOR UPDATE OF head",
                    &[
                        &scope.owner_user_id.as_ref(),
                        &scope.project_id.as_ref(),
                        &command.ids.author_command_admission_id,
                    ],
                )
                .await
        };
        // The other reads need no answer about the head, so they go with it. A removed Chapter and a
        // closed Admission do not use them, so a failed one must not end the transaction. The
        // savepoint takes it back, and the command goes on with no reads.
        let (row, savepoint, reads, released) = tokio::join!(
            biased;
            head,
            client.execute("SAVEPOINT author_edit_reads", &[]),
            author_edit_reads(client, command),
            client.execute("RELEASE SAVEPOINT author_edit_reads", &[]),
        );
        let row = row.map_err(unavailable)?;
        savepoint.map_err(unavailable)?;
        let reads = match (reads, released) {
            (Ok(reads), Ok(_)) => Some(reads),
            (Err(_), _) | (_, Err(_)) => {
                client
                    .batch_execute("ROLLBACK TO SAVEPOINT author_edit_reads")
                    .await
                    .map_err(unavailable)?;
                None
            }
        };
        let Some(row) = row else {
            return Err(self.diagnose_closed_admission(client).await);
        };
        let current_revision_id: String = row.get(/*idx*/ 0);
        let current_body: String = row.get(/*idx*/ 1);
        let ClassifiedAuthorEdit {
            result,
            successor,
            proposal_context,
            candidate_text,
        } = match storyos_core::removed_chapter_refusal(
            row.get(/*idx*/ 2),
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
                classify_author_edit(client, command, &current_revision_id, current_body, reads)
                    .await?
            }
        };
        let candidate = proposal_context.as_ref().zip(candidate_text);
        let disposition = match (command.compensated_source_sequence, &successor, &candidate) {
            (Some(named), Some(chapter), _) => {
                chapter_disposition(client, scope, &command.chapter_id, &chapter.blocks, named)
                    .await?
            }
            (Some(named), None, Some((context, text))) => {
                candidate_disposition(client, scope, context, text, named).await?
            }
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
                            return Err(ProjectCommandError::BindingConflict.into());
                        }
                        AuthorEditSelector::Proposal
                    }
                };
                TransitionOutcome::Applied((
                    applied,
                    AuthorEditPlan {
                        kind,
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

    async fn diagnose_missing_admission(
        &self,
        _client: &Client,
        _envelope: &ProjectCommandEnvelope,
    ) -> AuthorEditFailure {
        AuthorEditFailure(AuthorEditError::BindingConflict)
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
        client: &Client,
        envelope: &ProjectCommandEnvelope,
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
                    reports_session: self.reports_session,
                }))
            }
            AuthorEditApplied::ProposalRevised { candidate_text } => {
                let context = plan
                    .proposal_context
                    .ok_or(ProjectCommandError::BindingConflict)?;
                let proposal_revision_id = append_proposal_revision_as(
                    client,
                    &envelope.project_scope,
                    &context,
                    &candidate_text,
                    self.proposal_revision_id.clone(),
                )
                .await
                .map_err(project_error)?;
                AuthorEditWrite::Proposal {
                    effect: AuthorEditEffect {
                        record,
                        proposal_revision_id: Some(proposal_revision_id),
                    },
                    disposition: plan.disposition,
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

impl AdmittedCommand for AuthorEdit<'_> {
    fn admission(&self, _envelope: &ProjectCommandEnvelope) -> Admission {
        self.direct_editor_admission()
    }

    fn admitted_refusal(refusal: AdmittedRefusal) -> AuthorEditFailure {
        AuthorEditFailure(match refusal {
            AdmittedRefusal::Expired => AuthorEditError::AdmissionExpired,
        })
    }

    fn before_commit(&self) -> Result<(), AuthorEditFailure> {
        if self.fault == AuthorEditFault::CoreBeforeCommit {
            return Err(AuthorEditFailure(fault_error("CFP-CORE-BEFORE-COMMIT")));
        }
        Ok(())
    }
}
