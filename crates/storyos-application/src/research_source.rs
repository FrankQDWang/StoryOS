//! The read port of the Research Artifact query (S5-07).

use storyos_contracts::ResearchArtifactInspect;

use crate::{CreateAgentRunError, ProjectScope};

/// Reads one immutable Research Artifact in exact Project Scope, with each citation resolved to
/// its Source Snapshot or Source Gap. An Artifact of another Scope reads as `None`.
pub trait ResearchArtifactReadStore: Sync {
    fn get_research_artifact(
        &self,
        scope: &ProjectScope,
        research_artifact_id: &str,
    ) -> impl Future<Output = Result<Option<ResearchArtifactInspect>, CreateAgentRunError>> + Send;
}
