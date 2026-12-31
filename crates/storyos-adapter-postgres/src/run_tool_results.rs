//! The stored ToolCalls of a Run, and the `tool_result` Context Candidates that a request makes from
//! them. A request gets the text of an earlier result only from here (S5-05, ADR 0093).

use storyos_application::{ClaimedAgentRun, CompleteAgentRunError};
use storyos_core::{
    CurrentPassageAssemblyRecord, ToolCallState, ToolResultCandidate, ToolResultForm,
    ToolResultOutput,
};

use crate::agent_run_output_calls::canonical_arguments;
use crate::agent_run_tool_authority::damaged;
use crate::agent_run_work::complete_unavailable;

/// One stored ToolCall of the Run.
struct StoredToolCall {
    tool_call_id: String,
    call_id: String,
    owner_user_id: String,
    project_id: String,
    run_id: String,
    model_attempt_id: String,
    decision_id: String,
    state: ToolCallState,
    result_text: Option<String>,
    sources: Vec<storyos_core::CitableSource>,
    output: ToolResultOutput,
    function_name: String,
    /// The canonical arguments of the call.
    arguments: String,
    /// Whether an installed compaction of the Run sent this result as a stub (ADR 0093).
    installed_stub: bool,
    /// The Skill of the pinned catalog of the Run that a `load_skill` or a `read_skill_resource`
    /// call names.
    skill: Option<storyos_core::SkillPackageReference>,
    /// The path that a `read_skill_resource` call names.
    resource_path: Option<String>,
    /// The Chapters that the result shows (ADR 0117).
    shown_chapters: Vec<storyos_core::ShownChapter>,
}

/// Each resolved ToolCall of the Run, in item order across its RunSteps.
pub(crate) struct RunToolResults(Vec<StoredToolCall>);

impl RunToolResults {
    pub(crate) async fn load(
        client: &crate::statement_cache::Client,
        claim: &ClaimedAgentRun,
    ) -> Result<Self, CompleteAgentRunError> {
        stored_tool_calls(client, claim).await.map(Self)
    }

    /// The Chapters that the results of the Run show, oldest first.
    pub(crate) fn shown_chapters(&self) -> Vec<storyos_core::ShownChapter> {
        (self.0.iter())
            .flat_map(|call| call.shown_chapters.iter().cloned())
            .collect()
    }

    /// One `tool_result` Context Candidate for each ToolCall of a decision request. The Core
    /// rule gives the form of each result from its stored facts (ADR 0093).
    pub(crate) fn candidates(&self) -> Vec<ToolResultCandidate<'_>> {
        self.candidates_in(|call| ToolResultForm::in_decision_request(call.installed_stub))
    }

    /// The candidates of the later request of a compaction whose summary request continued the
    /// response of the Decision `waiting_decision_id` (ADR 0093).
    pub(crate) fn later_request_candidates(
        &self,
        waiting_decision_id: Option<&str>,
    ) -> Vec<ToolResultCandidate<'_>> {
        self.candidates_in(|call| {
            ToolResultForm::in_later_request(
                call.installed_stub,
                &call.decision_id,
                waiting_decision_id,
            )
        })
    }

    /// The call of each function output of `record`, in item order, from the loaded ToolCalls
    /// of the Run.
    pub(crate) fn calls_of(
        &self,
        record: &CurrentPassageAssemblyRecord,
    ) -> Result<Vec<storyos_core::CallText>, CompleteAgentRunError> {
        (storyos_core::function_outputs(record).into_iter())
            .map(|(source, _)| {
                let call = (self.0.iter())
                    .find(|call| {
                        call.tool_call_id == source.tool_call_id && call.call_id == source.call_id
                    })
                    .ok_or_else(|| damaged("The ToolCall of a tool_result is missing"))?;
                Ok(storyos_core::CallText {
                    name: call.function_name.clone(),
                    arguments: call.arguments.clone(),
                })
            })
            .collect()
    }

    fn candidates_in(
        &self,
        form: impl Fn(&StoredToolCall) -> ToolResultForm,
    ) -> Vec<ToolResultCandidate<'_>> {
        self.0
            .iter()
            .map(|call| ToolResultCandidate {
                tool_call_id: &call.tool_call_id,
                call_id: &call.call_id,
                owner_user_id: &call.owner_user_id,
                project_id: &call.project_id,
                run_id: &call.run_id,
                model_attempt_id: &call.model_attempt_id,
                decision_id: &call.decision_id,
                state: call.state,
                result_text: call.result_text.as_deref(),
                sources: &call.sources,
                output: call.output,
                function_name: &call.function_name,
                arguments: &call.arguments,
                form: form(call),
                skill: call.skill.as_ref(),
                resource_path: call.resource_path.as_deref(),
            })
            .collect()
    }
}

async fn stored_tool_calls(
    client: &crate::statement_cache::Client,
    claim: &ClaimedAgentRun,
) -> Result<Vec<StoredToolCall>, CompleteAgentRunError> {
    let rows = client
        .query(
            "SELECT call.tool_call_id::text, call.call_id, call.owner_user_id::text,
                    call.project_id::text, call.run_id::text, call.model_attempt_id::text,
                    call.decision_id::text, call.state, call.result_text,
                    call.tool_spec_revision, call.function_name, call.arguments::text,
                    EXISTS (SELECT 1 FROM storyos.active_context_compactions AS record
                             WHERE (record.owner_user_id, record.project_id, record.run_id) =
                                   (call.owner_user_id, call.project_id, call.run_id)
                               AND record.install_state = 'installed'
                               AND record.stub_tool_call_ids ? call.tool_call_id::text),
                    entry.skill_name, entry.package_digest,
                    CASE WHEN call.tool_spec_revision = $5 THEN call.arguments ->> 'path' END,
                    (attempt.payload -> 'shown_chapters' -> (call.tool_call_id::text))::text
               FROM storyos.tool_calls AS call
               LEFT JOIN storyos.model_attempts AS attempt
                 ON (attempt.owner_user_id, attempt.project_id, attempt.model_attempt_id) =
                    (call.owner_user_id, call.project_id, call.model_attempt_id)
               -- The pinned catalog entry of the Skill that a `load_skill` or a
               -- `read_skill_resource` call names.
               LEFT JOIN storyos.agent_run_skill_catalog_entries AS entry
                 ON (entry.owner_user_id, entry.project_id, entry.run_id) =
                    (call.owner_user_id, call.project_id, call.run_id)
                AND call.tool_spec_revision IN ($4, $5)
                AND entry.skill_name = call.arguments ->> 'skill'
              WHERE call.owner_user_id = $1::text::uuid AND call.project_id = $2::text::uuid
                AND call.run_id = $3::text::uuid
              ORDER BY call.decision_position, call.call_position",
            &[
                &claim.project_scope.owner_user_id.as_ref(),
                &claim.project_scope.project_id.as_ref(),
                &claim.run_id,
                &storyos_core::LOAD_SKILL_TOOL_SPEC.revision,
                &storyos_core::READ_SKILL_RESOURCE_TOOL_SPEC.revision,
            ],
        )
        .await
        .map_err(complete_unavailable)?;
    let sources = crate::research_artifact::run_sources(client, claim).await?;
    rows.into_iter()
        .map(|row| {
            let tool_call_id: String = row.get(/*idx*/ 0);
            Ok(StoredToolCall {
                sources: sources
                    .iter()
                    .filter(|(call, _)| *call == tool_call_id)
                    .map(|(_, source)| source.clone())
                    .collect(),
                tool_call_id,
                call_id: row.get(/*idx*/ 1),
                owner_user_id: row.get(/*idx*/ 2),
                project_id: row.get(/*idx*/ 3),
                run_id: row.get(/*idx*/ 4),
                model_attempt_id: row.get(/*idx*/ 5),
                decision_id: row.get(/*idx*/ 6),
                state: ToolCallState::parse(row.get(/*idx*/ 7))
                    .ok_or_else(|| damaged("The ToolCall is damaged"))?,
                result_text: row.get(/*idx*/ 8),
                output: ToolResultOutput::of_spec(row.get(/*idx*/ 9)),
                function_name: row.get(/*idx*/ 10),
                arguments: canonical_arguments(row.get(/*idx*/ 11))?,
                installed_stub: row.get(/*idx*/ 12),
                skill: row.get::<_, Option<String>>(/*idx*/ 13).map(|name| {
                    storyos_core::SkillPackageReference {
                        name,
                        package_digest: row.get(/*idx*/ 14),
                    }
                }),
                resource_path: row.get(/*idx*/ 15),
                shown_chapters: (row.get::<_, Option<&str>>(/*idx*/ 16))
                    .map_or(Ok(Vec::new()), serde_json::from_str)
                    .map_err(complete_unavailable)?,
            })
        })
        .collect()
}
