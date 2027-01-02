use storyos_application::{AgentRunDecisionInspect, CreateAgentRunError, ProjectScope};
use storyos_contracts::{
    ProseChangeLocationCurrent, ProseChangeLocationInspect, ProseChangeLocationOutcome,
};

/// The locations of a change of the Model Attempt `$attempt`, in both stored forms: of a Decision from
/// before the Host Tool `propose_edit`, and of a `propose_edit` call. An Attempt with no change has an
/// empty list.
macro_rules! stored_locations {
    ($attempt:literal) => {
        concat!(
            "(COALESCE(",
            $attempt,
            ".payload #> '{decision,locations}', '[]'::jsonb)
              || COALESCE(",
            $attempt,
            ".payload #> '{proposed_edit,locations}', '[]'::jsonb))"
        )
    };
}
pub(crate) use stored_locations;

pub(crate) async fn hydrate_locations(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    decision: &mut AgentRunDecisionInspect,
) -> Result<(), CreateAgentRunError> {
    let AgentRunDecisionInspect::ProseChange {
        decision_id,
        locations: Some(locations),
        ..
    } = decision
    else {
        return Ok(());
    };
    hydrate(client, scope, decision_id, locations).await
}

/// Gives each opened or revised location of the Decision `decision_id` the current state of its
/// Proposal operation. The reads of all locations go together.
pub(crate) async fn hydrate(
    client: &crate::statement_cache::Client,
    scope: &ProjectScope,
    decision_id: &str,
    locations: &mut [ProseChangeLocationInspect],
) -> Result<(), CreateAgentRunError> {
    let reads = locations.iter_mut().filter_map(|location| {
        let (ProseChangeLocationOutcome::Opened {
            proposal_id,
            operation_id,
            ..
        }
        | ProseChangeLocationOutcome::Revised {
            proposal_id,
            operation_id,
            ..
        }) = &location.outcome
        else {
            return None;
        };
        let (proposal_id, operation_id) = (proposal_id.clone(), operation_id.clone());
        Some(async move {
        location.current = client.query_opt(
            "SELECT head.current_revision_id::text, revision.generation, revision.validation,
                    revision.closure, operation.resolution, operation.reservation_state
               FROM storyos.proposals AS proposal
               JOIN storyos.proposal_heads AS head USING (owner_user_id, project_id, proposal_id)
               JOIN storyos.proposal_revisions AS revision ON
                 (revision.owner_user_id, revision.project_id, revision.proposal_id, revision.revision_id) =
                 (head.owner_user_id, head.project_id, head.proposal_id, head.current_revision_id)
               JOIN storyos.proposal_operations AS operation ON
                 (operation.owner_user_id, operation.project_id, operation.proposal_id) =
                 (proposal.owner_user_id, proposal.project_id, proposal.proposal_id)
              WHERE proposal.owner_user_id = $1::text::uuid AND proposal.project_id = $2::text::uuid
                AND proposal.proposal_id = $3::text::uuid AND operation.operation_id = $4::text::uuid
                AND (proposal.source_decision_id = $5::text::uuid OR EXISTS (
                  SELECT 1 FROM storyos.proposal_generations AS generation
                  JOIN storyos.proposal_stream_events AS event USING (owner_user_id,project_id,generation_id)
                  JOIN storyos.model_attempts AS attempt USING (owner_user_id,project_id,run_id)
                  WHERE generation.proposal_id=proposal.proposal_id AND attempt.decision_id=$5::text::uuid
                    -- The settled Decision records each Operation that it revised or that its growth added.
                    AND jsonb_path_exists(attempt.payload,
                      '$.proposed_edit.locations[*].outcome ? (@.operation_id == $id && @.revision_id == $revision)',
                      jsonb_build_object('id', operation.operation_id::text, 'revision', event.revision_id::text))
                )) AND proposal.chapter_id = $6::text::uuid
                AND operation.manuscript_block_id = $7::text::uuid",
            &[&scope.owner_user_id.as_ref(), &scope.project_id.as_ref(), &proposal_id, &operation_id,
              &decision_id, &location.chapter_id, &location.manuscript_block_id],
        ).await.map_err(super::create_agent_run::agent_run_database_error)?.map(|row| ProseChangeLocationCurrent {
            revision_id: row.get(0), generation: row.get(1), validation: row.get(2), closure: row.get(3),
            resolution: row.get(4), reservation_state: row.get(5),
        });
        Ok(())
        })
    });
    crate::create_agent_run::in_statement_order(crate::statement_cache::together(reads).await)
        .map(|_| ())
}
