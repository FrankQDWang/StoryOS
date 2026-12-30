-- Nothing starts a Run again that stopped with no result, so it does not hold its Conversation, and the next message of
-- the author gets a Run (issue 2656). The rule is `live_run` of `agent_run_path.rs`.

SET LOCAL ROLE storyos_owner;

DROP INDEX storyos.agent_runs_one_live_conversation;

CREATE UNIQUE INDEX agent_runs_one_live_conversation ON storyos.agent_runs (owner_user_id, project_id, conversation_id)
 WHERE status IN ('queued', 'claimed')
    OR (status IN ('waiting', 'paused')
        AND COALESCE(settlement->>'kind', '') NOT IN ('outcome_unknown', 'unknown_create_successor'));
