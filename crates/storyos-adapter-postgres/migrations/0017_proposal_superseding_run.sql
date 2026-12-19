-- The admission of a version of a turn closes each open change of the replaced answer (ADR 0139).
-- superseding_run_id is the admitted version that gave a Proposal Revision the closure superseded.
-- A Revision has it exactly when its closure is superseded; a row of before this migration has no
-- superseded closure, so it has the column null. The owner role reads no row of a table that forces
-- Row Level Security, so the validation of the constraints needs the force off for this file only.

SET LOCAL ROLE storyos_owner;

ALTER TABLE storyos.proposal_revisions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE storyos.agent_runs NO FORCE ROW LEVEL SECURITY;

ALTER TABLE storyos.proposal_revisions
  ADD COLUMN superseding_run_id uuid,
  ADD CONSTRAINT proposal_revisions_superseding_run_fk
    FOREIGN KEY (owner_user_id, project_id, superseding_run_id)
    REFERENCES storyos.agent_runs (owner_user_id, project_id, run_id),
  ADD CONSTRAINT proposal_revisions_superseding_run_check
    CHECK ((closure = 'superseded') = (superseding_run_id IS NOT NULL));

ALTER TABLE storyos.agent_runs FORCE ROW LEVEL SECURITY;
ALTER TABLE storyos.proposal_revisions FORCE ROW LEVEL SECURITY;

-- The exact retry of an admission reads the Proposals that it closed by this index.
CREATE INDEX proposal_revisions_superseding_run_idx
  ON storyos.proposal_revisions (owner_user_id, project_id, superseding_run_id)
  WHERE superseding_run_id IS NOT NULL;
