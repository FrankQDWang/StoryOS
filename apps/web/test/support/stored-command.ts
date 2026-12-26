import type { TestProject } from "./http-harness.ts";
import { queryStoryOSPostgres } from "./node-integration.ts";

/** The Challenge Rate Class of the Author Edit and of the Author Undo (ADR 0038). */
const POLICY = "storyos.project-command-challenge-rate.author-edit.fixed-window.v1";

/** The rows of the Author Edit or the Author Undo of `key` in the store, and the count of its rate class. */
export async function storedCommand(project: TestProject, key: string): Promise<Record<string, unknown>> {
  const of = (table: string) => `(SELECT json_agg(row_to_json(row)) FROM storyos.${table} AS row
    WHERE project_id = '${project.projectId}'::uuid AND idempotency_key = '${key}'::uuid)`;
  return JSON.parse(await queryStoryOSPostgres(`SELECT json_build_object('challenge', ${of("project_command_challenges")},
    'key', ${of("command_idempotency")}, 'admission', ${of("author_command_admissions")},
    'issued', (SELECT sum(issued_count) FROM storyos.project_command_challenge_rate_windows
      WHERE project_id = '${project.projectId}'::uuid AND policy_revision = '${POLICY}'))::text`)) as Record<string, unknown>;
}
/** What `storedCommand` gives for a key with no row in a Project with no Author Edit and no Author Undo. */
export const NOTHING_STORED = { challenge: null, key: null, admission: null, issued: null };

/** The value with each ID as its order of appearance, and with no digest and no time. */
export function named(value: unknown): unknown {
  const ids = new Map<string, string>();
  return JSON.parse(JSON.stringify(value)
    .replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, (uuid) =>
      ids.get(uuid) ?? ids.set(uuid, `id ${ids.size}`).get(uuid)!)
    .replace(/[0-9a-f]{64}/g, "digest")
    .replace(/\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:\d\d)/g, "time"));
}

/** Puts the rate class at its limit in the present window and the next one, so that a new minute does not open it. */
export async function fillRateWindow(project: TestProject): Promise<void> {
  await queryStoryOSPostgres(`INSERT INTO storyos.project_command_challenge_rate_windows AS windows
      (owner_user_id, project_id, client_session_generation, policy_revision, window_started_at, issued_count)
    SELECT owner_user_id, project_id, client_session_generation, policy_revision,
        to_timestamp(floor(extract(epoch FROM clock_timestamp()) / 60) * 60 + later), 120
      FROM storyos.project_command_challenge_rate_guards, (VALUES (0), (60)) AS next (later)
      WHERE project_id = '${project.projectId}'::uuid AND policy_revision = '${POLICY}'
    ON CONFLICT (owner_user_id, project_id, client_session_generation, policy_revision, window_started_at)
      DO UPDATE SET issued_count = 120`);
}
