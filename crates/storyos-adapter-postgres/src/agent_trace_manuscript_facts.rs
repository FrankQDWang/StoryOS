//! The stored facts of the evidence of one Run. The queries leave the text of the selected items, of the
//! changes, and of the output items in the database. They read the rest of the requirement record,
//! because Core decodes the record as a whole, and the texts of the used Memory Entries, because the
//! sentence rule is in Core. The facts have none of these texts.

use std::collections::BTreeMap;

use serde_json::Value;
use storyos_application::{CreateAgentRunError, ModelUsage, ProjectScope};
use storyos_core::{
    AgentRunKind, AgentRunStatus, EarlierText, HOST_TOOL_REGISTRATION, MANUSCRIPT_OPERATIONS,
    ManuscriptCallFacts, OpeningFacts, ToolCallState, ToolOperation,
};

use super::agent_trace_manuscript::{
    AgentTraceDraft, AgentTraceFirstParagraph, AgentTraceMemoryUse, AgentTraceRequest,
    AgentTraceRequestState, AgentTraceResearchCitation, AgentTraceScope, ResultTokens,
};
use super::{agent_run_database_error, agent_run_parse_error};
use crate::statement_cache::Client;

pub(super) struct StoredCall {
    pub attempt_id: String,
    pub state: ToolCallState,
    pub refusal: Option<String>,
    pub omission_record: bool,
}

pub(super) struct Facts {
    pub kind: AgentRunKind,
    pub state: AgentRunStatus,
    pub scope: AgentTraceScope,
    pub continued_runs: usize,
    pub opening: Vec<OpeningFacts>,
    pub requests: Vec<(AgentTraceRequest, ResultTokens)>,
    pub calls: Vec<(ManuscriptCallFacts, StoredCall)>,
    pub earlier: Vec<EarlierText>,
    pub drafts: Vec<AgentTraceDraft>,
    pub memory_uses: Vec<AgentTraceMemoryUse>,
    pub research_citations: Vec<AgentTraceResearchCitation>,
    pub first_paragraph: AgentTraceFirstParagraph,
    pub usage: Vec<(ModelUsage, Option<u64>)>,
}

// The Run, then each Run whose response its first request continues, from the last one. An earlier
// Run counts up to the request of the continued response.
const RUNS: &str = "WITH RECURSIVE chain AS (
    SELECT run.run_id, NULL::numeric AS through, 0 AS depth
      FROM storyos.agent_runs AS run
      JOIN storyos.projects USING (owner_user_id, project_id)
     WHERE (run.owner_user_id, run.project_id, run.run_id) =
           ($1::text::uuid, $2::text::uuid, $3::text::uuid)
       AND current_user = 'storyos_runtime' AND session_user = current_user
       AND row_security_active('storyos.agent_runs') AND row_security_active('storyos.tool_calls')
       AND row_security_active('storyos.model_attempts')
    UNION ALL
    SELECT prior.run_id, prior.decision_position, chain.depth + 1
      FROM chain
     CROSS JOIN LATERAL (
       SELECT first.payload #>> '{continuation,prior_continuation_binding_id}' AS binding
         FROM storyos.model_attempts AS first
        WHERE (first.owner_user_id, first.project_id, first.run_id) =
              ($1::text::uuid, $2::text::uuid, chain.run_id)
          AND first.attempt_role = 'decision'
        ORDER BY first.decision_position LIMIT 1) AS continued
      JOIN storyos.model_attempts AS prior
        ON (prior.owner_user_id, prior.project_id) = ($1::text::uuid, $2::text::uuid)
       AND prior.continuation_binding_id::text = continued.binding AND prior.run_id <> chain.run_id
  )
  SELECT run.run_id::text, chain.through::text, run.run_kind, run.status,
         run.active_decision_position::text,
         (extract(epoch FROM receipt.created_at) * 1000000)::bigint AS admitted_us
    FROM chain
    JOIN storyos.agent_runs AS run
      ON (run.owner_user_id, run.project_id, run.run_id) =
         ($1::text::uuid, $2::text::uuid, chain.run_id)
    LEFT JOIN storyos.domain_receipts AS receipt
      ON (receipt.owner_user_id, receipt.project_id, receipt.receipt_id) =
         (run.owner_user_id, run.project_id, run.receipt_id)
   ORDER BY chain.depth";

// The compacted request of a position replaces its first request, except when the Host refused the
// compaction.
const REQUESTS: &str = concat!(
    "SELECT DISTINCT ON (part.place, requirement.decision_position)
       part.place, requirement.decision_position::text,
       jsonb_set(requirement.payload, '{selected}', COALESCE((
         SELECT jsonb_agg(jsonb_set(item.value, '{content}', '\"\"') ORDER BY item.place)
           FROM jsonb_array_elements(requirement.payload -> 'selected')
                WITH ORDINALITY AS item(value, place)), '[]'::jsonb))::text
  FROM unnest($3::text[], $4::text[]) WITH ORDINALITY AS part(run_id, through, place)
  JOIN storyos.operation_requirements AS requirement
    ON (requirement.owner_user_id, requirement.project_id, requirement.run_id) =
       ($1::text::uuid, $2::text::uuid, part.run_id::uuid)
 WHERE requirement.requirement_role IN ('primary', 'later_request')
   AND (part.through IS NULL OR requirement.decision_position <= part.through::numeric)
   AND (requirement.requirement_role = 'primary' OR NOT ",
    crate::agent_run_compaction::compaction_refused!(
        "requirement.owner_user_id, requirement.project_id, requirement.run_id",
        "requirement.decision_position"
    ),
    ")
 ORDER BY part.place, requirement.decision_position, requirement.requirement_role = 'later_request' DESC"
);

// The next Run does not get the results of the response that it continues
// (`storyos_core::earlier_run_call_output`), so the calls of that response gave no earlier text.

const CALLS: &str = "SELECT part.place, call.decision_position::text, call.call_position,
       call.tool_call_id::text, call.model_attempt_id::text, call.function_name, call.state, call.refusal,
       (attempt.payload -> 'shown_chapters' -> (call.tool_call_id::text))::text AS shown,
       (attempt.payload -> 'unshown_blocks' -> (call.tool_call_id::text))::text AS unshown
  FROM unnest($3::text[], $4::text[]) WITH ORDINALITY AS part(run_id, through, place)
  JOIN storyos.tool_calls AS call
    ON (call.owner_user_id, call.project_id, call.run_id) =
       ($1::text::uuid, $2::text::uuid, part.run_id::uuid)
  JOIN storyos.model_attempts AS attempt
    ON (attempt.owner_user_id, attempt.project_id, attempt.model_attempt_id) =
       (call.owner_user_id, call.project_id, call.model_attempt_id)
 WHERE call.registration_id = $5 AND call.function_name = ANY($6::text[])
   AND (part.through IS NULL OR call.decision_position < part.through::numeric)
 ORDER BY part.place, call.decision_position, call.call_position, call.tool_call_id";

// A Retrieve reconciles usage on its original Attempt (ADR 0057), so its own row is no request.
const ATTEMPTS: &str = "SELECT attempt.decision_position::text, attempt.attempt_role,
       attempt.model_attempt_id::text,
       CASE WHEN attempt.payload ? 'rejection' THEN 'refused'
            WHEN attempt.payload ->> 'submission' = 'not_submitted'
              OR attempt.payload ->> 'observation' = 'not_submitted' THEN 'not_sent'
            WHEN attempt.dispatch_state = 'settled' OR attempt.decision_id IS NOT NULL
              OR attempt.continuation_binding_id IS NOT NULL THEN 'sent' END AS state,
       attempt.payload #>> '{usage,kind}' AS usage_kind,
       attempt.payload #>> '{usage,input_tokens}' AS input_tokens,
       attempt.payload #>> '{usage,output_tokens}' AS output_tokens,
       attempt.payload #>> '{cache,observed,cached_input_tokens}' AS cached,
       (extract(epoch FROM (attempt.payload #>> '{first_paragraph_at,change}')::timestamptz)
         * 1000000)::bigint AS change_us,
       (extract(epoch FROM (attempt.payload #>> '{first_paragraph_at,message}')::timestamptz)
         * 1000000)::bigint AS message_us,
       (SELECT jsonb_agg(jsonb_build_object(
                 'proposal_id', location.value #> '{outcome,proposal_id}',
                 'chapter_id', location.value -> 'chapter_id',
                 'base_revision_id', location.value -> 'base_authoritative_revision_id',
                 'block_id', location.value -> 'manuscript_block_id') ORDER BY location.place)::text
          FROM jsonb_array_elements(attempt.payload #> '{proposed_edit,locations}')
               WITH ORDINALITY AS location(value, place)) AS locations,
       ARRAY(SELECT item.place - 1
               FROM jsonb_array_elements(CASE WHEN jsonb_typeof(attempt.payload -> 'items') = 'array'
                                              THEN attempt.payload -> 'items' END)
                    WITH ORDINALITY AS item(value, place)
              WHERE item.value ->> 'role' = 'assistant' AND item.value ->> 'text' <> ''
              ORDER BY item.place) AS text_items,
       (SELECT call.tool_call_id::text FROM storyos.tool_calls AS call
         WHERE (call.owner_user_id, call.project_id, call.model_attempt_id) =
               (attempt.owner_user_id, attempt.project_id, attempt.model_attempt_id)
           AND attempt.payload ? 'proposed_edit'
           AND call.function_name = $4 AND call.state = 'settled' LIMIT 1) AS draft_call
  FROM storyos.model_attempts AS attempt
 WHERE (attempt.owner_user_id, attempt.project_id, attempt.run_id) =
       ($1::text::uuid, $2::text::uuid, $3::text::uuid)
   AND attempt.attempt_role IN ('compaction', 'rejected_create', 'decision', 'later_request', 'successor')
 ORDER BY attempt.decision_position, array_position(
       ARRAY['compaction', 'rejected_create', 'decision', 'later_request', 'successor'],
       attempt.attempt_role::text)";

const RESEARCH: &str =
    "SELECT artifact.research_artifact_id::text, claim.number, cited.value ->> 'kind',
       COALESCE(cited.value ->> 'source_snapshot_id', cited.value ->> 'source_gap_id'),
       artifact.decision_position::text
  FROM storyos.research_artifacts AS artifact
 CROSS JOIN LATERAL jsonb_array_elements(artifact.content -> 'claims')
            WITH ORDINALITY AS claim(value, number)
 CROSS JOIN LATERAL jsonb_array_elements(claim.value -> 'citations')
            WITH ORDINALITY AS cited(value, number)
 WHERE (artifact.owner_user_id, artifact.project_id, artifact.run_id) =
       ($1::text::uuid, $2::text::uuid, $3::text::uuid)
 ORDER BY artifact.decision_position, artifact.research_artifact_id, claim.number, cited.number";

fn damaged() -> CreateAgentRunError {
    agent_run_parse_error(std::io::Error::other("Invalid Run evidence"))
}

fn parsed<T: std::str::FromStr>(text: &str) -> Result<T, CreateAgentRunError> {
    text.parse().map_err(|_| damaged())
}

/// The facts of the Run `run_id`, or `None` when the Project Scope does not have it.
pub(super) async fn read(
    client: &Client,
    scope: &ProjectScope,
    run_id: &str,
) -> Result<Option<Facts>, CreateAgentRunError> {
    let (owner, project) = (scope.owner_user_id.as_ref(), scope.project_id.as_ref());
    let one: [&(dyn tokio_postgres::types::ToSql + Sync); 3] = [&owner, &project, &run_id];
    let runs = client
        .query(RUNS, &one)
        .await
        .map_err(agent_run_database_error)?;
    let Some(run) = runs.first() else {
        return Ok(None);
    };
    let ids: Vec<&str> = runs.iter().map(|run| run.get("run_id")).collect();
    let through: Vec<Option<&str>> = runs.iter().map(|run| run.get("through")).collect();
    let requests = client
        .query(REQUESTS, &[&owner, &project, &ids, &through])
        .await
        .map_err(agent_run_database_error)?;
    let calls = client
        .query(
            CALLS,
            &[
                &owner,
                &project,
                &ids,
                &through,
                &HOST_TOOL_REGISTRATION.id,
                &MANUSCRIPT_OPERATIONS
                    .map(ToolOperation::function_name)
                    .as_slice(),
            ],
        )
        .await
        .map_err(agent_run_database_error)?;
    let attempts = client
        .query(
            ATTEMPTS,
            &[
                &owner,
                &project,
                &run_id,
                &ToolOperation::ProposeEdit.function_name(),
            ],
        )
        .await
        .map_err(agent_run_database_error)?;
    let research = client
        .query(RESEARCH, &one)
        .await
        .map_err(agent_run_database_error)?;
    let memory = client
        .query_opt(
            concat!(
                "SELECT (",
                crate::agent_run_memory_uses::memory_use_rows!("run", "counted"),
                "), counted.decision_position::text FROM storyos.agent_runs AS run CROSS JOIN LATERAL (",
                crate::agent_run_final_answer::counted_finish_rows!("run"),
                ") AS counted
                  WHERE (run.owner_user_id, run.project_id, run.run_id) =
                        ($1::text::uuid, $2::text::uuid, $3::text::uuid)
                    AND run.status = 'completed' LIMIT 1"
            ),
            &one,
        )
        .await
        .map_err(agent_run_database_error)?;

    let state = AgentRunStatus::parse(run.get("status")).ok_or_else(damaged)?;
    let mut facts = Facts {
        kind: AgentRunKind::parse(run.get("run_kind")).ok_or_else(damaged)?,
        state,
        scope: AgentTraceScope {
            manuscript: "project",
            current_chapter: None,
        },
        continued_runs: runs.len() - 1,
        opening: Vec::new(),
        requests: Vec::new(),
        calls: Vec::new(),
        earlier: Vec::new(),
        drafts: Vec::new(),
        memory_uses: Vec::new(),
        research_citations: (research.iter())
            .map(|row| {
                Ok(AgentTraceResearchCitation {
                    position: parsed(row.get(/*idx*/ 4))?,
                    research_artifact_id: row.get(/*idx*/ 0),
                    claim: usize::try_from(row.get::<_, i64>(/*idx*/ 1)).map_err(|_| damaged())?,
                    kind: row.get(/*idx*/ 2),
                    source_id: row.get(/*idx*/ 3),
                })
            })
            .collect::<Result<_, CreateAgentRunError>>()?,
        first_paragraph: AgentTraceFirstParagraph::default(),
        usage: Vec::new(),
    };
    let senders = facts.add_attempts(
        &attempts,
        run.get("admitted_us"),
        (state == AgentRunStatus::Completed).then(|| run.get("active_decision_position")),
    )?;
    facts.add_requests(&requests, senders)?;
    facts.add_calls(&calls)?;
    if let Some(row) = memory {
        facts.add_memory_uses(row.get(/*idx*/ 0), parsed(row.get(/*idx*/ 1))?)?;
    }
    Ok(Some(facts))
}

type Senders = BTreeMap<u64, AgentTraceRequest>;

impl Facts {
    /// Adds the usage, the time of the first paragraph, and the drafts. It gives the Attempt that sent
    /// the request of each position: a later Attempt replaces one that the provider did not answer.
    fn add_attempts(
        &mut self,
        rows: &[tokio_postgres::Row],
        admitted_us: Option<i64>,
        final_position: Option<&str>,
    ) -> Result<Senders, CreateAgentRunError> {
        let mut senders = Senders::new();
        for row in rows {
            let tokens = |name| (row.get::<_, Option<&str>>(name)).and_then(|n| n.parse().ok());
            let usage = match (
                row.get::<_, Option<&str>>("usage_kind"),
                tokens("input_tokens").zip(tokens("output_tokens")),
            ) {
                (Some("reported"), Some((input_tokens, output_tokens))) => ModelUsage::Reported {
                    input_tokens,
                    output_tokens,
                },
                (Some("estimated"), Some((input_tokens, output_tokens))) => ModelUsage::Estimated {
                    input_tokens,
                    output_tokens,
                },
                _ => ModelUsage::Unknown,
            };
            let state = match row.get::<_, Option<&str>>("state") {
                Some("sent") => AgentTraceRequestState::Sent,
                Some("refused") => AgentTraceRequestState::Refused,
                Some("not_sent") => AgentTraceRequestState::NotSent,
                _ => AgentTraceRequestState::Unknown,
            };
            // A request that did not leave has no usage.
            if state != AgentTraceRequestState::NotSent {
                self.usage.push((usage, tokens("cached")));
            }
            if row.get::<_, &str>("attempt_role") == "compaction" {
                continue;
            }
            let position: &str = row.get("decision_position");
            let number = parsed(position)?;
            let attempt_id: String = row.get("model_attempt_id");
            let answered = (senders.get(&number))
                .is_some_and(|sender| sender.state == AgentTraceRequestState::Sent);
            if !answered {
                let request = AgentTraceRequest {
                    position: number,
                    attempt_id: Some(attempt_id.clone()),
                    state,
                    text_items: row.get("text_items"),
                };
                senders.insert(number, request);
            }
            let elapsed = |name| Some(row.get::<_, Option<i64>>(name)? - admitted_us?);
            if final_position == Some(position) {
                let first = &mut self.first_paragraph;
                first.answer_us = first.answer_us.or(elapsed("message_us"));
            }
            let has_change = |drafts: &[AgentTraceDraft]| {
                (drafts.iter()).any(|draft| draft.proposal_id.is_some())
            };
            let changed = has_change(&self.drafts);
            let locations: Option<&str> = row.get("locations");
            let locations: Option<Vec<Value>> =
                serde_json::from_str(locations.unwrap_or("null")).map_err(agent_run_parse_error)?;
            for location in locations.iter().flatten() {
                let text = |value: &Value| value.as_str().map(str::to_owned);
                self.drafts.push(AgentTraceDraft {
                    position: number,
                    attempt_id: attempt_id.clone(),
                    tool_call_id: row.get("draft_call"),
                    proposal_id: text(&location["proposal_id"]),
                    chapter_id: text(&location["chapter_id"]).ok_or_else(damaged)?,
                    base_revision_id: text(&location["base_revision_id"]).ok_or_else(damaged)?,
                    block_id: text(&location["block_id"]).ok_or_else(damaged)?,
                    block: None,
                });
            }
            if !changed && has_change(&self.drafts) {
                self.first_paragraph.change_us = elapsed("change_us");
            }
        }
        Ok(senders)
    }

    fn add_requests(
        &mut self,
        rows: &[tokio_postgres::Row],
        mut senders: Senders,
    ) -> Result<(), CreateAgentRunError> {
        for row in rows {
            let position = parsed(row.get(/*idx*/ 1))?;
            let payload: Value =
                serde_json::from_str(row.get(/*idx*/ 2)).map_err(agent_run_parse_error)?;
            let record = storyos_core::decode_assembly_record(&payload).ok_or_else(damaged)?;
            let chapters = storyos_core::request_chapters(&record);
            if row.get::<_, i64>(/*idx*/ 0) > 1 {
                self.earlier.push(EarlierText {
                    shown: chapters,
                    unshown: storyos_core::UnshownBlocks::default(),
                    limited_blocks: record.operation_requirement.limited_blocks,
                    by_place: true,
                });
                continue;
            }
            self.opening.push(OpeningFacts {
                decision_position: position,
                chapters,
                limited_blocks: record.operation_requirement.limited_blocks.clone(),
            });
            let requirement = record.operation_requirement;
            if self.requests.is_empty() {
                self.scope.current_chapter =
                    (requirement.chapter_id).zip(requirement.chapter_revision_id);
            }
            let request = senders.remove(&position).unwrap_or(AgentTraceRequest {
                position,
                attempt_id: None,
                state: AgentTraceRequestState::Unknown,
                text_items: Vec::new(),
            });
            let results = (requirement.tool_results.into_iter().flatten())
                .map(|result| (result.tool_call_id, result.kept_result_tokens))
                .collect();
            self.requests.push((request, results));
        }
        Ok(())
    }

    fn add_calls(&mut self, rows: &[tokio_postgres::Row]) -> Result<(), CreateAgentRunError> {
        for row in rows {
            let name: &str = row.get("function_name");
            let operation = (MANUSCRIPT_OPERATIONS.into_iter())
                .find(|operation| operation.function_name() == name)
                .ok_or_else(damaged)?;
            let unshown: Option<&str> = row.get("unshown");
            let shown: Option<&str> = row.get("shown");
            let shown =
                serde_json::from_str(shown.unwrap_or("[]")).map_err(agent_run_parse_error)?;
            let unshown_blocks =
                serde_json::from_str(unshown.unwrap_or("{}")).map_err(agent_run_parse_error)?;
            if row.get::<_, i64>("place") > 1 {
                self.earlier.push(EarlierText {
                    shown,
                    unshown: unshown_blocks,
                    limited_blocks: Vec::new(),
                    by_place: operation == ToolOperation::ReadChapter,
                });
                continue;
            }
            let call = ManuscriptCallFacts {
                tool_call_id: row.get("tool_call_id"),
                decision_position: parsed(row.get("decision_position"))?,
                call_position: row.get("call_position"),
                operation,
                shown,
                unshown: unshown_blocks,
            };
            let stored = StoredCall {
                attempt_id: row.get("model_attempt_id"),
                state: ToolCallState::parse(row.get("state")).ok_or_else(damaged)?,
                refusal: row.get("refusal"),
                omission_record: unshown.is_some(),
            };
            self.calls.push((call, stored));
        }
        Ok(())
    }

    fn add_memory_uses(&mut self, rows: &str, position: u64) -> Result<(), CreateAgentRunError> {
        for used in crate::agent_run_memory_uses::entry_uses(rows)? {
            self.memory_uses.push(AgentTraceMemoryUse {
                position,
                memory_entry_id: (used.row["memory_entry_id"].as_str())
                    .ok_or_else(damaged)?
                    .to_owned(),
                version: used.row["version"].as_i64().ok_or_else(damaged)?,
                read: used.row["read_text"].is_string(),
                sentence_found: used.sentence.is_some(),
            });
        }
        Ok(())
    }
}
