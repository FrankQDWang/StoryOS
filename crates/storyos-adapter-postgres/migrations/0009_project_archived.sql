-- The archive flag of a Project (ADR 0120). Only the Project list reads it, and an archived Project
-- keeps each record and still opens. A row of before this migration is not archived.

SET LOCAL ROLE storyos_owner;

ALTER TABLE storyos.projects ADD COLUMN archived boolean NOT NULL DEFAULT false;
