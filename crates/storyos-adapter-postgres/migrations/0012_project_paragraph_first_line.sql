-- The first line of a paragraph that has no value of its own, for each paragraph of a Project
-- (ADR 0126). The author changes it with Update Project. A row of before this migration is
-- indented, as the page showed each paragraph before.

SET LOCAL ROLE storyos_owner;

ALTER TABLE storyos.projects ADD COLUMN paragraph_first_line text NOT NULL DEFAULT 'indented'
    CONSTRAINT projects_paragraph_first_line_check
    CHECK (paragraph_first_line IN ('indented', 'flush'));
