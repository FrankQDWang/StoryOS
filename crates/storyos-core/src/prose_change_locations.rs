use serde::{Deserialize, Serialize};

/// One complete producer change bound to an admitted paragraph and base.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ProseChangeCandidate {
    pub chapter_id: String,
    pub manuscript_block_id: String,
    pub base_authoritative_revision_id: String,
    pub candidate_text: String,
    pub explanation: String,
}

/// Whether a declared target is a Chapter block or the block of an open suggestion.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DeclaredTargetKind {
    ChapterBlock,
    PendingCandidate,
    /// A Chapter block that can join the Proposal of the referenced candidate (ADR 0071).
    /// `distance` is the signed block count from the pending Operations of that Proposal.
    /// -1 is the block above them, and 1 is the block below them.
    JoinableBlock {
        distance: i32,
    },
}

/// One declared target location that a prose change must name with its exact base.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DeclaredLocation {
    pub chapter_id: String,
    pub block_id: String,
    pub base_revision_id: String,
    pub kind: DeclaredTargetKind,
    /// The text of the block that the model read last, also in an earlier Run whose response the Run continues
    /// (ADR 0173). `None` for the block of an open suggestion.
    pub block_text: Option<String>,
    /// The hidden text of a Block that the Run read last as one range.
    pub limited: Option<crate::LimitedBlock>,
}

impl DeclaredLocation {
    /// True when an Acceptance of `candidate` gives the block as it is (`split_accepted_candidate`). The empty text
    /// removes the block (ADR 0116).
    pub(crate) fn stays_as_it_is(&self, candidate: &str) -> bool {
        let mut parts = crate::accept_proposal::candidate_parts(candidate);
        !candidate.is_empty()
            && self.block_text.as_deref() == Some(parts.next().unwrap_or_default())
            && parts.next().is_none()
    }
}

/// Why the prose change validation refuses a prose change result.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ProseChangeRefusal {
    /// The result has no change.
    NoChange,
    /// Each change gives its block the text that it has.
    SameText,
    /// The declared targets repeat a block.
    Targets,
    RepeatedBlock,
    /// The change names a block that is not a declared target, or not with its declared base.
    UndeclaredBlock,
    EmptyExplanation,
    /// A candidate text or an explanation is above the token limit of one context item.
    OversizedText,
}

/// The first rule that the prose changes break, or `None`. Each change is for a
/// different declared target with its declared base, and one or more changes are necessary.
pub fn prose_change_refusal(
    targets: &[DeclaredLocation],
    candidates: &[ProseChangeCandidate],
) -> Option<ProseChangeRefusal> {
    let declared: std::collections::BTreeMap<_, _> = targets
        .iter()
        .map(|target| ((&target.chapter_id, &target.block_id), target))
        .collect();
    let actual: std::collections::BTreeSet<_> = candidates
        .iter()
        .map(|candidate| (&candidate.chapter_id, &candidate.manuscript_block_id))
        .collect();
    let within_limit = |text: &str| {
        crate::assemble_context::count_context_item_tokens(text)
            <= crate::assemble_context::CONTEXT_ITEM_TOKEN_LIMIT
    };
    if candidates.is_empty() {
        return Some(ProseChangeRefusal::NoChange);
    }
    // The request bounds the count of its targets. The open set of ADR 0117 also has each Block
    // of each Chapter that the Run got, so here only a repeated target refuses.
    if declared.len() != targets.len() {
        return Some(ProseChangeRefusal::Targets);
    }
    if actual.len() != candidates.len() {
        return Some(ProseChangeRefusal::RepeatedBlock);
    }
    candidates.iter().find_map(|candidate| {
        let target = declared
            .get(&(&candidate.chapter_id, &candidate.manuscript_block_id))
            .filter(|target| target.base_revision_id == candidate.base_authoritative_revision_id);
        if target.is_none() {
            Some(ProseChangeRefusal::UndeclaredBlock)
        } else if candidate.explanation.trim().is_empty() {
            Some(ProseChangeRefusal::EmptyExplanation)
        } else if !within_limit(&candidate.candidate_text) || !within_limit(&candidate.explanation)
        {
            Some(ProseChangeRefusal::OversizedText)
        } else {
            None
        }
    })
}

/// Whether a changed joinable block at `distance` joins the Proposal (ADR 0071): each block between
/// it and the Proposal is also in `changed`, the distances of the changed joinable blocks.
pub fn joins_with_no_gap(distance: i32, changed: &std::collections::BTreeSet<i32>) -> bool {
    distance != 0 && (1..=distance.abs()).all(|step| changed.contains(&(step * distance.signum())))
}
