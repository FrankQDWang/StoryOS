-- The Reasoning Effort of an AgentRun (ADR 0110 section 1). Admission writes the value, and it does
-- not change after admission. Each model request of the Run sends it, except the probe. A row of
-- before this migration has no value, and its requests send no effort.

SET LOCAL ROLE storyos_owner;

ALTER TABLE storyos.agent_runs ADD COLUMN reasoning_effort text;
