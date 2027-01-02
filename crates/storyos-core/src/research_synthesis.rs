//! The research synthesis of an AgentRun (S5-07, ADR 0087). The model gives a summary and an
//! ordered list of claims, and each claim cites Source Snapshots or Source Gaps of this AgentRun
//! by their identities. Core checks each citation against the sources that the Run captured. The
//! Host does no claim splitting and no support classification.

use serde::Deserialize;

use crate::{SourceGapReason, SourceKind};

/// What a citable identity names.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CitedSource {
    Snapshot(SourceKind),
    Gap(SourceGapReason),
}

/// One Source Snapshot or Source Gap that a ToolCall captured, as the store reads it.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CitableSource {
    pub id: String,
    pub cited: CitedSource,
    pub locator: String,
    /// The title of a Snapshot, when the result gave one.
    pub title: Option<String>,
    /// The date of a Snapshot, as the server reported it.
    pub published: Option<String>,
    pub owner_user_id: String,
    pub project_id: String,
    pub run_id: String,
}

/// The sources that the AgentRun `run_id` of one exact Project Scope can cite.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct CitableSources {
    pub owner_user_id: String,
    pub project_id: String,
    pub run_id: String,
    pub sources: Vec<CitableSource>,
}

/// One claim as the model gave it: its text and the identities that it cites. It is also the
/// strict form of one claim in the arguments of `submit_research`.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct ClaimCandidate {
    pub text: String,
    pub citations: Vec<String>,
}

/// One citation of a valid claim.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Citation {
    Snapshot { source_snapshot_id: String },
    Gap { source_gap_id: String },
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ResearchClaim {
    pub text: String,
    pub citations: Vec<Citation>,
}

/// A valid research synthesis. A claim that cites only Gaps, or a summary that states an unmet
/// objective, is a valid partial deliverable.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ResearchSynthesis {
    pub summary: String,
    pub claims: Vec<ResearchClaim>,
}

/// Why Core refuses a research synthesis. The whole Decision is then invalid.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum SynthesisRefusal {
    NoClaim,
    EmptyText,
    UncitedClaim,
    /// These citations name no Snapshot and no Gap that this AgentRun captured. Each one is here one time.
    UncapturedCitation(Vec<String>),
    /// A citation names a source of another Project Scope or another AgentRun.
    OtherScopeCitation,
}

impl SynthesisRefusal {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::NoClaim => "no_claim",
            Self::EmptyText => "empty_text",
            Self::UncitedClaim => "uncited_claim",
            Self::UncapturedCitation(_) => "uncaptured_citation",
            Self::OtherScopeCitation => "other_scope_citation",
        }
    }
}

/// Validates the synthesis of the model against the sources that its AgentRun captured.
pub fn validate_research_synthesis(
    summary: &str,
    claims: &[ClaimCandidate],
    citable: &CitableSources,
) -> Result<ResearchSynthesis, SynthesisRefusal> {
    if claims.is_empty() {
        return Err(SynthesisRefusal::NoClaim);
    }
    if summary.trim().is_empty() || claims.iter().any(|claim| claim.text.trim().is_empty()) {
        return Err(SynthesisRefusal::EmptyText);
    }
    let claims = claims
        .iter()
        .map(|claim| {
            if claim.citations.is_empty() {
                return Err(SynthesisRefusal::UncitedClaim);
            }
            let citations = claim
                .citations
                .iter()
                .map(|id| {
                    let source = (citable.sources.iter().find(|source| source.id == *id))
                        .ok_or_else(|| uncaptured(claims, citable))?;
                    citation(source, citable)
                })
                .collect::<Result<_, _>>()?;
            Ok(ResearchClaim {
                text: claim.text.clone(),
                citations,
            })
        })
        .collect::<Result<_, _>>()?;
    Ok(ResearchSynthesis {
        summary: summary.to_owned(),
        claims,
    })
}

/// The refusal with each citation of all claims that is no id of a source.
fn uncaptured(claims: &[ClaimCandidate], citable: &CitableSources) -> SynthesisRefusal {
    let mut ids: Vec<String> = Vec::new();
    for id in claims.iter().flat_map(|claim| &claim.citations) {
        if !ids.contains(id) && citable.sources.iter().all(|source| source.id != *id) {
            ids.push(id.clone());
        }
    }
    SynthesisRefusal::UncapturedCitation(ids)
}

fn citation(
    source: &CitableSource,
    citable: &CitableSources,
) -> Result<Citation, SynthesisRefusal> {
    if (&source.owner_user_id, &source.project_id, &source.run_id)
        != (&citable.owner_user_id, &citable.project_id, &citable.run_id)
    {
        return Err(SynthesisRefusal::OtherScopeCitation);
    }
    Ok(match source.cited {
        CitedSource::Snapshot(_) => Citation::Snapshot {
            source_snapshot_id: source.id.clone(),
        },
        CitedSource::Gap(_) => Citation::Gap {
            source_gap_id: source.id.clone(),
        },
    })
}

impl ResearchSynthesis {
    /// The stored content of the Research Artifact: the summary and the claims in order.
    pub fn content(&self) -> serde_json::Value {
        let claims: Vec<_> = self
            .claims
            .iter()
            .map(|claim| {
                let citations: Vec<_> = claim
                    .citations
                    .iter()
                    .map(|citation| match citation {
                        Citation::Snapshot { source_snapshot_id } => serde_json::json!({
                            "kind": "snapshot", "source_snapshot_id": source_snapshot_id
                        }),
                        Citation::Gap { source_gap_id } => {
                            serde_json::json!({"kind": "gap", "source_gap_id": source_gap_id})
                        }
                    })
                    .collect();
                serde_json::json!({"text": claim.text, "citations": citations})
            })
            .collect();
        serde_json::json!({"summary": self.summary, "claims": claims})
    }

    /// The SHA-256 of the canonical JSON of `content`.
    pub fn content_digest(&self) -> String {
        let content = crate::canonical_json(&self.content());
        format!("sha256:{}", crate::hex_sha256(content.as_bytes()))
    }
}

/// The citable identities of one ToolCall output, as data in their own tag after the result
/// boundary. The Host made each identity, so the model can copy it exactly. A ToolCall with no
/// Snapshot and no Gap has no tag.
pub fn citable_sources_tag(call_id: &str, sources: &[CitableSource]) -> String {
    if sources.is_empty() {
        return String::new();
    }
    let entries: String = (sources.iter())
        .map(|source| source_entry(source, EntryTitle::Omitted))
        .collect();
    format!(
        "<tool_sources source=\"{}\">{entries}</tool_sources>",
        crate::tool_result::escape(call_id)
    )
}

/// Whether the entry of a source in a `tool_sources` tag has its title. Next to the full result it
/// does not: the result has the title.
#[derive(Clone, Copy)]
pub(crate) enum EntryTitle {
    Shown,
    Omitted,
}

/// The entry of one source in a `tool_sources` tag: a Snapshot with its kind and its date, or a Gap
/// with its reason.
pub(crate) fn source_entry(source: &CitableSource, title: EntryTitle) -> String {
    let escape = crate::tool_result::escape;
    let (id, locator) = (escape(&source.id), escape(&source.locator));
    match source.cited {
        CitedSource::Snapshot(kind) => {
            let title = match (title, &source.title) {
                (EntryTitle::Shown, Some(title)) => format!(" title=\"{}\"", escape(title)),
                (EntryTitle::Shown, None) | (EntryTitle::Omitted, _) => String::new(),
            };
            let date = source.published.as_deref().unwrap_or("no date");
            format!(
                "<source id=\"{id}\"{title} kind=\"{}\" date=\"{}\" locator=\"{locator}\"/>",
                kind.as_str(),
                escape(date)
            )
        }
        CitedSource::Gap(reason) => format!(
            "<gap id=\"{id}\" locator=\"{locator}\" reason=\"{}\"/>",
            reason.as_str()
        ),
    }
}

#[cfg(test)]
#[path = "research_synthesis_tests.rs"]
mod tests;
