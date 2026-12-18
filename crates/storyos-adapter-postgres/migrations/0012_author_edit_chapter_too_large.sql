-- An Author Edit whose Chapter is larger than the store holds is a refusal with the reason `chapter_too_large`
-- (issue 2389, ADR 0136). The receipt shape of a refused Author Edit gets this reason. The statement changes only the
-- list of the refusal reasons of `applyAuthorEdit`, and keeps each other part of the constraint.

SET LOCAL ROLE storyos_owner;

DO $$
DECLARE
  reasons constant text := $r$ARRAY['unsupported_intent_shape'::text, 'invalid_selection'::text, 'target_mismatch'::text]$r$;
  definition text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_catalog.pg_constraint
   WHERE conrelid = 'storyos.domain_receipts'::regclass AND conname = 'domain_receipts_result_shape';
  IF array_length(string_to_array(definition, reasons), 1) <> 2 THEN
    RAISE EXCEPTION 'the constraint domain_receipts_result_shape does not have the refusal reasons of an Author Edit';
  END IF;
  EXECUTE 'ALTER TABLE storyos.domain_receipts DROP CONSTRAINT domain_receipts_result_shape, '
    || 'ADD CONSTRAINT domain_receipts_result_shape '
    || replace(definition, reasons, rtrim(reasons, ']') || $r$, 'chapter_too_large'::text]$r$);
END;
$$;
