//! The settlement profile of `applyAuthorEdit` (ADR 0076).

use crate::statement_cache::Client;
use storyos_application::{
    ActionApplied, ProjectCommandEnvelope, ProjectCommandError, RevisionApplied,
};

use super::sequence::AuthorEditPlan;
use crate::author_edit_proposal::{
    ProposalEditContext, append_proposal_revision, read_edited_operation,
};
use crate::command_replay::{CommandReplay, ReplayFault};
use crate::command_sequence::{
    ActionDisposition, ActionOnly, ActionSequence, AppliedVariant, AuthoritativeRevision,
    CommitCounters, RevisionSequences, RevisionWrite, SelectsRecords, SettlementProfile,
    SingleRecordSet, unavailable,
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
    fn allocate_records(&self, counters: &mut CommitCounters) -> AuthorEditSequences {
        match self.kind() {
            AuthorEditSelector::Revision => {
                AuthorEditSequences::Revision(AuthoritativeRevision::allocate(counters))
            }
            AuthorEditSelector::Proposal => {
                AuthorEditSequences::Proposal(ActionOnly::allocate(counters))
            }
        }
    }
}

pub(crate) enum AuthorEditSequences {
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
        match sequences {
            AuthorEditSequences::Revision(sequences) => {
                AuthoritativeRevision::commit_ids(sequences)
            }
            AuthorEditSequences::Proposal(sequence) => ActionOnly::commit_ids(sequence),
        }
    }

    fn revision_ids(sequences: &AuthorEditSequences) -> Vec<String> {
        match sequences {
            AuthorEditSequences::Revision(sequences) => {
                AuthoritativeRevision::revision_ids(sequences)
            }
            AuthorEditSequences::Proposal(_) => Vec::new(),
        }
    }

    async fn persist<E: Send>(
        client: &Client,
        envelope: &ProjectCommandEnvelope,
        variant: AppliedVariant,
        sequences: AuthorEditSequences,
        write: AuthorEditWrite<E>,
    ) -> Result<AuthorEditProfileApplied<E>, ProjectCommandError> {
        match (sequences, write) {
            (AuthorEditSequences::Revision(sequences), AuthorEditWrite::Revision(revision)) => {
                AuthoritativeRevision::persist(client, envelope, (), sequences, *revision)
                    .await
                    .map(AuthorEditProfileApplied::Revision)
            }
            (
                AuthorEditSequences::Proposal(sequence),
                AuthorEditWrite::Proposal {
                    effect,
                    disposition,
                    revision,
                },
            ) => {
                let (applied, appended) = tokio::join!(
                    biased;
                    ActionOnly::write(client, envelope, variant, sequence, disposition, effect),
                    // The box keeps the future of a save small on the stack.
                    Box::pin(async {
                        let scope = &envelope.project_scope;
                        let context = &revision.context;
                        let edited = read_edited_operation(client, scope, context).await?;
                        append_proposal_revision(
                            client,
                            scope,
                            context,
                            edited,
                            &revision.candidate_text,
                            &revision.revision_id,
                        )
                        .await
                    }),
                );
                let applied = applied?;
                appended?;
                Ok(AuthorEditProfileApplied::Proposal(applied))
            }
            (AuthorEditSequences::Revision(_), AuthorEditWrite::Proposal { .. })
            | (AuthorEditSequences::Proposal(_), AuthorEditWrite::Revision { .. }) => Err(
                unavailable("the Author Edit write does not match its records"),
            ),
        }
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
