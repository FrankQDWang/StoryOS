//! Which changes of a `propose_edit` call apply to a Proposal that is open (ADR 0117), and whether
//! the call grows it (ADR 0071).

use serde::{Deserialize, Serialize};

use crate::{CurrentPassageAssemblyRecord, OpenBlockProposalResult, OpenCandidate};

/// A change of one Block of the Proposal, with the stored facts that decide it.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ProposalChange<'a> {
    /// A new version of a suggestion: the text that the model read, and the text that it has now.
    /// `None`: the suggestion is not open now.
    NewVersion { read: &'a str, now: Option<&'a str> },
    /// A Joinable Block, with the result of its check at the base of the Proposal.
    Joined(OpenBlockProposalResult),
}

impl ProposalChange<'_> {
    fn refusal(&self) -> Option<&'static str> {
        match self {
            Self::NewVersion { read, now } => (*now != Some(*read)).then_some("stale_candidate"),
            Self::Joined(result) => result.refusal_reason(),
        }
    }
}

/// The reason of the refusal of each of `changes`, or `None` when it applies. A suggestion that the
/// author changed or decided after the model read it stays. The changes of a growth are one group:
/// when one of them is refused, no change of the group applies.
pub fn proposal_change_refusals(changes: &[ProposalChange<'_>]) -> Vec<Option<&'static str>> {
    let own: Vec<_> = changes.iter().map(ProposalChange::refusal).collect();
    let grows = (changes.iter()).any(|change| matches!(change, ProposalChange::Joined(_)));
    let group = (grows && own.iter().any(Option::is_some)).then_some("group_precondition_failed");
    own.into_iter().map(|refusal| refusal.or(group)).collect()
}

/// The open suggestions that the references of `record` name, when all of them are of one Proposal.
/// Only that Proposal can grow. Empty: no Proposal can grow.
pub fn referenced_suggestions(record: &CurrentPassageAssemblyRecord) -> Vec<&OpenCandidate> {
    let requirement = &record.operation_requirement;
    let named: Vec<&OpenCandidate> = (requirement.selection_references.iter().flatten())
        .filter_map(|admitted| {
            let (target, _) = admitted.candidate()?;
            (requirement.open_candidates.iter().flatten()).find(|candidate| {
                candidate.proposal_id == target.proposal_id
                    && candidate.operation_id == target.operation_id
            })
        })
        .collect();
    let one_proposal = (named.windows(2)).all(|pair| pair[0].proposal_id == pair[1].proposal_id);
    if one_proposal { named } else { Vec::new() }
}

/// The Proposal that the changed Joinable Blocks of a call join: the call also gives a new version
/// of a suggestion that a reference names. `revised` has the suggestions that the call changes.
pub fn growing_proposal<'a>(
    record: &'a CurrentPassageAssemblyRecord,
    revised: &[&OpenCandidate],
) -> Option<&'a str> {
    (referenced_suggestions(record).into_iter())
        .find(|named| (revised.iter()).any(|changed| changed.operation_id == named.operation_id))
        .map(|named| named.proposal_id.as_str())
}

/// The text and the kind of a suggestion.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct SuggestionState {
    pub candidate_text: String,
    pub operation_kind: String,
}

/// One suggestion that a call changed, in the record of the call on its Model Attempt.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct ReplacedState {
    pub proposal_id: String,
    pub operation_id: String,
    /// The Revision that the call made.
    pub revision_id: String,
    /// The bundle policy of the Proposal before the call.
    pub bundle_policy: String,
    /// `None` for a Block that joined the Proposal in the call (ADR 0071).
    pub before: Option<SuggestionState>,
}

/// A stored step of one open suggestion.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum SuggestionStep<T> {
    /// A change of an answer of the turn that a version replaces.
    Answer(T),
    /// An edit or a decision of the author, or a change of an answer of another turn.
    Other,
}

/// The changes of `newest_first` that a version of the turn takes back, the newest first: the state
/// of before the last one goes back (ADR 0139). What another step made or decided stays, so only
/// the changes after the newest other step go.
pub fn changes_to_take_back<T>(newest_first: &[SuggestionStep<T>]) -> Vec<&T> {
    (newest_first.iter())
        .map_while(|step| match step {
            SuggestionStep::Answer(change) => Some(change),
            SuggestionStep::Other => None,
        })
        .collect()
}

#[cfg(test)]
#[path = "proposal_changes_tests.rs"]
mod tests;
