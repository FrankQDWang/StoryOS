-- The kind of a Proposal Operation (ADR 0116): a replacement of the text of its Block, or the
-- removal of its Block. A removal has the empty candidate text. A row of before this migration is a
-- replacement.

SET LOCAL ROLE storyos_owner;

ALTER TABLE storyos.proposal_operations
    ADD COLUMN operation_kind text NOT NULL DEFAULT 'replacement',
    ADD CONSTRAINT proposal_operations_operation_kind_check
        CHECK (operation_kind = ANY (ARRAY['replacement'::text, 'removal'::text])),
    ADD CONSTRAINT proposal_operations_removal_candidate_check
        CHECK (operation_kind = 'replacement' OR candidate_text = '');
