-- A human-readable export of the profile v3 has each title as the author wrote it, with no mark before it (issue 2753).
-- An export of the profile v1 or v2 keeps its profile and its bytes.

SET LOCAL ROLE storyos_owner;

ALTER TABLE storyos.human_readable_manuscript_exports
  DROP CONSTRAINT human_readable_manuscript_exports_export_profile_check,
  ADD CONSTRAINT human_readable_manuscript_exports_export_profile_check
    CHECK (export_profile IN ('storyos.readable-export.utf8-lf.v1', 'storyos.readable-export.utf8-lf.v2',
      'storyos.readable-export.utf8-lf.v3'));

ALTER TABLE storyos.human_readable_manuscript_export_operations
  DROP CONSTRAINT human_readable_manuscript_export_operation_export_profile_check,
  ADD CONSTRAINT human_readable_manuscript_export_operation_export_profile_check
    CHECK (export_profile IN ('storyos.readable-export.utf8-lf.v1', 'storyos.readable-export.utf8-lf.v2',
      'storyos.readable-export.utf8-lf.v3'));
