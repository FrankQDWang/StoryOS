-- The settlement of an export discards its Pinned Export Source (issue 2267), so the runtime role gets the DELETE
-- right. This file also discards the source of each export that settled before it. The owner role reads no row of a
-- table that forces Row Level Security, so each table of the DELETE stops the force for the DELETE only.

SET LOCAL ROLE storyos_owner;

GRANT DELETE ON TABLE storyos.pinned_export_sources TO storyos_runtime;

ALTER TABLE storyos.pinned_export_sources NO FORCE ROW LEVEL SECURITY;
ALTER TABLE storyos.project_export_operations NO FORCE ROW LEVEL SECURITY;
ALTER TABLE storyos.human_readable_manuscript_export_operations NO FORCE ROW LEVEL SECURITY;

DELETE FROM storyos.pinned_export_sources AS source
 WHERE EXISTS (
         SELECT 1 FROM storyos.project_export_operations AS operation
          WHERE operation.owner_user_id = source.owner_user_id
            AND operation.project_id = source.project_id
            AND operation.export_id = source.export_id
            AND operation.settled_result IS NOT NULL
       )
    OR EXISTS (
         SELECT 1 FROM storyos.human_readable_manuscript_export_operations AS operation
          WHERE operation.owner_user_id = source.owner_user_id
            AND operation.project_id = source.project_id
            AND operation.export_id = source.export_id
            AND operation.settled_result IS NOT NULL
       );

ALTER TABLE storyos.pinned_export_sources FORCE ROW LEVEL SECURITY;
ALTER TABLE storyos.project_export_operations FORCE ROW LEVEL SECURITY;
ALTER TABLE storyos.human_readable_manuscript_export_operations FORCE ROW LEVEL SECURITY;
