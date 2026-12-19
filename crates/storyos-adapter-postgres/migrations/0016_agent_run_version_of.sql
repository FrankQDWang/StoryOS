-- The path of a Run of the author (ADR 0137). predecessor_run_id is the Run before the Run, and
-- version_of_run_id is the first version of the turn of a version. A row of before this migration has
-- the two columns null, and its Run before it is the Run of its Conversation with the greatest run_id
-- below it that also has the two columns null. In a Conversation the order of run_id is the order of
-- admission, so a stored Run before a Run and a first version have a smaller run_id, and no path has a
-- cycle. The owner role reads no row of a table that forces Row Level Security, so the validation of
-- the constraints needs the force off for this file only.

SET LOCAL ROLE storyos_owner;

ALTER TABLE storyos.agent_runs NO FORCE ROW LEVEL SECURITY;

ALTER TABLE storyos.agent_runs
  ADD COLUMN version_of_run_id uuid,
  ADD CONSTRAINT agent_runs_version_of_fk
    FOREIGN KEY (owner_user_id, project_id, version_of_run_id)
    REFERENCES storyos.agent_runs (owner_user_id, project_id, run_id),
  ADD CONSTRAINT agent_runs_predecessor_order_check CHECK (predecessor_run_id < run_id),
  ADD CONSTRAINT agent_runs_version_of_order_check CHECK (version_of_run_id < run_id),
  ADD CONSTRAINT agent_runs_path_kind_check
    CHECK (run_kind = 'author' OR (predecessor_run_id IS NULL AND version_of_run_id IS NULL));

ALTER TABLE storyos.agent_runs FORCE ROW LEVEL SECURITY;

-- Each step of a walk of a path reads one of these indexes (ADR 0137): the Runs of a Conversation in
-- the order of admission, the Runs of the old form, the Runs that name a Run before them, and the
-- versions of a turn.
CREATE INDEX agent_runs_conversation_order_idx
  ON storyos.agent_runs (owner_user_id, project_id, conversation_id, run_id);
CREATE INDEX agent_runs_old_form_order_idx
  ON storyos.agent_runs (owner_user_id, project_id, conversation_id, run_id)
  WHERE predecessor_run_id IS NULL AND version_of_run_id IS NULL;
CREATE INDEX agent_runs_predecessor_idx
  ON storyos.agent_runs (owner_user_id, project_id, predecessor_run_id)
  WHERE predecessor_run_id IS NOT NULL;
CREATE INDEX agent_runs_version_of_idx
  ON storyos.agent_runs (owner_user_id, project_id, version_of_run_id)
  WHERE version_of_run_id IS NOT NULL;
