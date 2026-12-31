//! The facts of a Memory Entry that more than one of its versions gives.

/// The facts of the entry of the row `latest`:
///
/// - `changed_at`: the time of the last version that changed the text (ADR 0094, ADR 0101).
/// - `author_text`: the text that the author wrote with `updateMemoryEntry`, until a later
///   `write_memory` changes it. `author_text_at` is its time (ADR 0171).
/// - `author_named`: that command gave the entry its name (ADR 0171).
/// - The flag: the last conflict flag that no later version of the author ended.
pub(crate) const ENTRY_FACTS: &str = "CROSS JOIN LATERAL (
    SELECT (array_agg(entry.recorded_at ORDER BY entry.version DESC) FILTER (
              WHERE entry.kind NOT IN ('conflict_flag', 'intent_pass', 'author_rename',
                                       'author_rename_part')))[1] AS changed_at,
           (array_agg(CASE WHEN entry.kind = 'author_edit' THEN entry.text END
                      ORDER BY entry.version DESC) FILTER (
              WHERE entry.kind IN ('author_edit', 'author_request')))[1] AS author_text,
           (array_agg(CASE WHEN entry.kind = 'author_edit' THEN entry.recorded_at END
                      ORDER BY entry.version DESC) FILTER (
              WHERE entry.kind IN ('author_edit', 'author_request')))[1] AS author_text_at,
           COALESCE(bool_or(entry.kind IN ('author_edit', 'author_rename', 'author_rename_part')),
                    false) AS author_named,
           (array_agg(entry.flag_reason ORDER BY entry.version DESC) FILTER (
              WHERE entry.sets_flag))[1] AS flag_reason,
           (array_agg(entry.flag_source ORDER BY entry.version DESC) FILTER (
              WHERE entry.sets_flag))[1] AS flag_source,
           (array_agg(entry.recorded_at ORDER BY entry.version DESC) FILTER (
              WHERE entry.sets_flag))[1] AS flagged_at
      FROM (SELECT version.*, COALESCE(version.cause ->> 'kind', '') AS kind,
                   COALESCE(version.cause ->> 'kind' IN ('conflict_flag', 'author_edit',
                            'author_request', 'author_rename'), false) AS sets_flag
              FROM storyos.memory_entry_versions AS version
             WHERE (version.owner_user_id, version.project_id, version.memory_entry_id) =
                   (latest.owner_user_id, latest.project_id, latest.memory_entry_id)
               AND version.version <= latest.version) AS entry) AS facts";
