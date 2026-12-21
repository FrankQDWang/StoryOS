-- The Work Note of a ToolCall (ADR 0144): one short sentence of the model for the author in the
-- argument `note` of a call of a Run of the author. The validation of the call takes it out of the
-- arguments, so the stored arguments, their digest, the Tool effect, and a research server do not
-- have it. Only a validated call with a note that has a character that is not white space has a
-- value. A row of before this migration has no value.

SET LOCAL ROLE storyos_owner;

ALTER TABLE storyos.tool_calls ADD COLUMN work_note text;
