-- The path of a Run of the author (ADR 0137). predecessor_run_id is the Run before the Run, and
-- version_of_run_id is the first version of the turn of a version. A row of before this migration has
-- the two columns null, and its Run before it is the author Run of its Conversation that was admitted
-- last before it. The owner role reads no row of a table that forces Row Level Security, so the
-- validation of the foreign key needs the force off for this file only.

SET LOCAL ROLE storyos_owner;

ALTER TABLE storyos.agent_runs NO FORCE ROW LEVEL SECURITY;

ALTER TABLE storyos.agent_runs
  ADD COLUMN version_of_run_id uuid,
  ADD CONSTRAINT agent_runs_version_of_fk
    FOREIGN KEY (owner_user_id, project_id, version_of_run_id)
    REFERENCES storyos.agent_runs (owner_user_id, project_id, run_id),
  ADD CONSTRAINT agent_runs_version_of_check CHECK (version_of_run_id <> run_id),
  ADD CONSTRAINT agent_runs_path_kind_check
    CHECK (run_kind = 'author' OR (predecessor_run_id IS NULL AND version_of_run_id IS NULL));

ALTER TABLE storyos.agent_runs FORCE ROW LEVEL SECURITY;
