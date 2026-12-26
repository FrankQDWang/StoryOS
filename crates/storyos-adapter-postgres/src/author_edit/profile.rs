//! The settlement profile of `applyAuthorEdit` (ADR 0076).

use crate::statement_cache::Client;
use storyos_application::{
    ActionApplied, ProjectCommandEnvelope, ProjectCommandError, ProjectScope, RevisionApplied,
};

use super::sequence::AuthorEditPlan;
use crate::author_edit_proposal::{ProposalEditContext, append_proposal_revision_as};
use crate::command_replay::{CommandReplay, ReplayFault};
use crate::command_sequence::{
    ActionDisposition, ActionOnly, ActionSequence, AppliedVariant, AuthoritativeRevision,
    CommitCounters, RevisionSequences, RevisionWrite, SelectsRecords, SettlementProfile,
    SingleRecordSet, allocate_commit_counters, unavailable,
};

/// The record set of an applied Author Edit.
#[derive(Clone, Copy)]
pub(crate) enum AuthorEditSelector {
    /// A new Authoritative Revision.
    Revision,
    /// A new Proposal Revision and an Author Action.
    Proposal,
}

impl SelectsRecords<AuthorEditProfile> for AuthorEditPlan {
    /// Takes the next numbers after those that the command read under their lock. The profile
    /// allocates them with its records.
    async fn allocate_records(
        &self,
        _client: &Client,
        _scope: &ProjectScope,
    ) -> Result<AuthorEditSequences, ProjectCommandError> {
        let mut counters = self.counters();
        counters.author_action_sequence += 1;
        let records = match self.kind() {
            AuthorEditSelector::Revision => {
                counters.authoritative_commit_sequence += 1;
                counters.project_activity_position += 1;
                RecordSequences::Revision(RevisionSequences::new(counters))
            }
            AuthorEditSelector::Proposal => {
                RecordSequences::Proposal(ActionSequence(counters.author_action_sequence))
            }
        };
        Ok(AuthorEditSequences { counters, records })
    }
}

pub(crate) struct AuthorEditSequences {
    counters: CommitCounters,
    records: RecordSequences,
}

enum RecordSequences {
    Revision(RevisionSequences),
    Proposal(ActionSequence),
}

/// The Proposal Revision that an edit of a candidate appends.
pub(crate) struct AppendedProposalRevision {
    pub(crate) revision_id: String,
    pub(crate) context: ProposalEditContext,
    pub(crate) candidate_text: String,
}

/// The applied writes of an Author Edit.
pub(crate) enum AuthorEditWrite<E> {
    Revision(Box<RevisionWrite<E>>),
    Proposal {
        effect: E,
        disposition: ActionDisposition,
        revision: AppendedProposalRevision,
    },
}

/// The applied value of an Author Edit settlement.
#[derive(Debug)]
pub(crate) enum AuthorEditProfileApplied<E> {
    Revision(RevisionApplied<E>),
    Proposal(ActionApplied<E>),
}

/// The settlement profile of `applyAuthorEdit`: `AuthoritativeRevision` for an applied
/// Authoritative Revision, and `ActionOnly` for a revised Proposal candidate.
pub(crate) struct AuthorEditProfile;

impl SettlementProfile for AuthorEditProfile {
    type Sequences = AuthorEditSequences;
    type Write<E: Send> = AuthorEditWrite<E>;
    type Applied<E: Send> = AuthorEditProfileApplied<E>;
    /// The applied variant that `ActionOnly` reads.
    type Input = AppliedVariant;

    fn commit_ids(sequences: &AuthorEditSequences) -> Vec<String> {
        match &sequences.records {
            RecordSequences::Revision(sequences) => AuthoritativeRevision::commit_ids(sequences),
            RecordSequences::Proposal(sequence) => ActionOnly::commit_ids(sequence),
        }
    }

    fn revision_ids(sequences: &AuthorEditSequences) -> Vec<String> {
        match &sequences.records {
            RecordSequences::Revision(sequences) => AuthoritativeRevision::revision_ids(sequences),
            RecordSequences::Proposal(_) => Vec::new(),
        }
    }

    async fn persist<E: Send>(
        client: &Client,
        envelope: &ProjectCommandEnvelope,
        variant: AppliedVariant,
        sequences: AuthorEditSequences,
        write: AuthorEditWrite<E>,
    ) -> Result<AuthorEditProfileApplied<E>, ProjectCommandError> {
        let scope = &envelope.project_scope;
        let counters = sequences.counters;
        let of_revision = matches!(sequences.records, RecordSequences::Revision(_));
        let allocated = async {
            if of_revision {
                return Ok(allocate_commit_counters(client, scope).await? == counters);
            }
            let ActionSequence(allocated) = ActionOnly::allocate(client, scope).await?;
            Ok::<_, ProjectCommandError>(allocated == counters.author_action_sequence)
        };
        let records = async {
            match (sequences.records, write) {
                (RecordSequences::Revision(sequences), AuthorEditWrite::Revision(revision)) => {
                    AuthoritativeRevision::persist(client, envelope, (), sequences, *revision)
                        .await
                        .map(AuthorEditProfileApplied::Revision)
                }
                (
                    RecordSequences::Proposal(sequence),
                    AuthorEditWrite::Proposal {
                        effect,
                        disposition,
                        revision,
                    },
                ) => {
                    let (applied, appended) = tokio::join!(
                        biased;
                        ActionOnly::write(client, envelope, variant, sequence, disposition, effect),
                        append_proposal_revision_as(
                            client,
                            scope,
                            &revision.context,
                            &revision.candidate_text,
                            revision.revision_id,
                        ),
                    );
                    let applied = applied?;
                    appended?;
                    Ok(AuthorEditProfileApplied::Proposal(applied))
                }
                (RecordSequences::Revision(_), AuthorEditWrite::Proposal { .. })
                | (RecordSequences::Proposal(_), AuthorEditWrite::Revision { .. }) => Err(
                    unavailable("the Author Edit write does not match its records"),
                ),
            }
        };
        let (allocated, applied) = tokio::join!(
            biased;
            allocated,
            records,
        );
        if !allocated? {
            return Err(unavailable(
                "the counters of the Project moved under their lock",
            ));
        }
        applied
    }

    fn replay<E: Send>(
        decode: impl FnOnce() -> Result<E, ReplayFault>,
        replay: &CommandReplay,
    ) -> Result<AuthorEditProfileApplied<E>, ReplayFault> {
        match replay.result_kind() {
            "authoritative_applied" => AuthoritativeRevision::replay(decode, replay)
                .map(AuthorEditProfileApplied::Revision),
            "proposal_revised" => {
                ActionOnly::replay_as(&["forward", "compensation"], decode, replay)
                    .map(AuthorEditProfileApplied::Proposal)
            }
            _ => Err(ReplayFault::BindingConflict),
        }
    }
}
