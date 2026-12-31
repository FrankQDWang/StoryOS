//! Shared types of project commands that settle through one command sequence.

use storyos_core::TransitionOutcome;

use crate::{
    AuthorCommandAdmissionIds, AuthoritativeAppliedIds, EditorClientBinding, EditorSession,
    ManuscriptBlock, Project, ProjectCommandBinding, ProjectScope,
};

/// The admitted request facts that every project command carries into its Core Transition.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProjectCommandEnvelope {
    pub project_scope: ProjectScope,
    pub client_binding: EditorClientBinding,
    pub command_binding: ProjectCommandBinding,
    pub canonical_command_bytes: Vec<u8>,
    pub correlation_id: String,
    pub ids: AuthorCommandAdmissionIds,
}

#[derive(Debug)]
pub enum ProjectCommandError {
    BindingConflict,
    HistoricalAcknowledgementUnavailable,
    /// The command did not apply. With a closed idempotency key, it cannot apply later. With an Editor
    /// Session of another Client Session, it can apply later with the same key (ADR 0165).
    NotApplied,
    MissingProject,
    Unavailable(Box<dyn std::error::Error + Send + Sync>),
}

impl std::fmt::Display for ProjectCommandError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::BindingConflict => formatter.write_str("The command binding conflicts"),
            Self::HistoricalAcknowledgementUnavailable => {
                formatter.write_str("The original command acknowledgement cannot be recovered")
            }
            Self::NotApplied => formatter.write_str("The command did not apply"),
            Self::MissingProject => formatter.write_str("The Project is not in exact Scope"),
            Self::Unavailable(_) => formatter.write_str("The Project store is unavailable"),
        }
    }
}

impl std::error::Error for ProjectCommandError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Unavailable(source) => Some(source.as_ref()),
            Self::BindingConflict
            | Self::HistoricalAcknowledgementUnavailable
            | Self::NotApplied
            | Self::MissingProject => None,
        }
    }
}

/// The error of a project command that declares a refusal before its Admission.
#[derive(Debug)]
pub enum RefusableCommandError<R> {
    /// The command refused before its Admission. It wrote no row, so its idempotency
    /// key has no effect.
    RefusedBeforeAdmission(R),
    Command(ProjectCommandError),
}

impl<R> From<ProjectCommandError> for RefusableCommandError<R> {
    fn from(error: ProjectCommandError) -> Self {
        Self::Command(error)
    }
}

/// The settled outcome of one project command, equal on first delivery and replay.
///
/// `A` is the applied record of the command's settlement profile (ADR 0076). `P` is the
/// acknowledgement record that the command keeps for an exact retry. `Z` is the effect of a
/// zero-authority outcome that writes effect rows.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProjectCommandSettlement<A, N, C, R, P = Project, Z = ()> {
    pub ids: AuthorCommandAdmissionIds,
    pub receipt_created_at: String,
    pub outcome: TransitionOutcome<A, N, C, R>,
    pub response: P,
    /// Present only for a zero-authority outcome that wrote effect rows.
    pub zero_authority_effect: Option<Z>,
    /// The Editor Session after the command, for a command that answers with it (ADR 0106). A
    /// replay has none.
    pub editor_session: Option<Box<EditorSession>>,
}

/// The first admission of a command that the admit step commits (ADR 0076).
///
/// It is equal on first use and on each exact retry, also after a later settlement.
///
/// `W` is the admitted work of the command. `P` is the acknowledgement record on the fence.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdmittedProjectCommand<W, P = Project> {
    pub command_id: String,
    pub author_command_admission_id: String,
    pub work: W,
    pub response: P,
}

/// The applied value of an `ActivityOnly` command: its effect and its one Activity record.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ActivityApplied<A> {
    pub effect: A,
    pub project_activity_position: u64,
    pub project_activity_event_id: String,
}

/// The applied value of an `ActionOnly` command: its effect and its one Forward Author Action.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ActionApplied<A> {
    pub effect: A,
    pub author_action_sequence: u64,
}

/// The applied value of an `AuthoritativeRevision` command: its effect, the new Authoritative
/// Revision of one Chapter, and its Author Action and Activity record.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RevisionApplied<A> {
    pub effect: A,
    pub ids: AuthoritativeAppliedIds,
    pub author_action_sequence: u64,
    pub project_activity_position: u64,
    /// The display text of the new Revision.
    pub body: String,
    pub blocks: Vec<ManuscriptBlock>,
    /// The Editor Session of the command after it moved the base of that Session, as a read of it
    /// gives it in the same transaction. A command that did not move the base and a replay have
    /// none (ADR 0106, ADR 0107).
    pub session: Option<Box<crate::EditorSession>>,
}

/// The applied value of an `AuthoritativeRevisions` command: its effect, the new Authoritative
/// Revision of each changed Chapter, and their one Author Action and one Activity record.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RevisionsApplied<A> {
    pub effect: A,
    /// The commits in manuscript order.
    pub commits: Vec<ChapterCommit>,
    pub author_action_sequence: u64,
    pub project_activity_position: u64,
}

/// The new Authoritative Revision of one Chapter, and the Head that it replaced.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChapterCommit {
    pub chapter_id: String,
    pub prior_revision_id: String,
    pub revision_id: String,
    pub authoritative_commit_id: String,
}

/// The settled outcome of one Manuscript Structure Transition command.
pub type StructureSettlement<A, N, C, R> = ProjectCommandSettlement<StructureApplied<A>, N, C, R>;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StructureApplied<A> {
    pub effect: A,
    pub project_activity_position: u64,
    pub project_activity_event_id: String,
    pub authority: StructureAuthorityEvidence,
}

/// The authority records of one applied command.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum AuthorityEvidence<T> {
    Settled(T),
    /// A replay found no complete authority records.
    Absent,
}

impl<T> AuthorityEvidence<T> {
    pub fn into_settled(self) -> Option<T> {
        match self {
            Self::Settled(authority) => Some(authority),
            Self::Absent => None,
        }
    }
}

pub type StructureAuthorityEvidence = AuthorityEvidence<StructureAuthority>;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StructureAuthority {
    pub authoritative_commit_id: String,
    pub author_action_sequence: u64,
    pub snapshot_id: String,
    pub prior_manuscript_tree_revision: u64,
    pub resulting_manuscript_tree_revision: u64,
    /// The Authoritative Revision that the Commit binds, when it binds one.
    pub resulting_revision_id: Option<String>,
}

/// The applied record of a Current Chapter change (`ChapterSelection` settlement profile).
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChapterSelectionApplied<A> {
    pub effect: A,
    pub project_activity_position: u64,
    pub project_activity_event_id: String,
    pub authority: AuthorityEvidence<ChapterSelectionAuthority>,
}

/// The Author Action and canonical Snapshot of a Current Chapter change, which has no Commit.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChapterSelectionAuthority {
    pub author_action_sequence: u64,
    pub snapshot_id: String,
    pub manuscript_tree_revision: u64,
}
