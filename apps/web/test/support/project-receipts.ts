import assert from "node:assert/strict";

import type { Page } from "playwright";
import { queryStoryOSPostgres } from "./node-integration";

const USER_A = "018f0000-0000-7001-8000-000000000001";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

type ProjectReceiptExpectation = Readonly<{
  /** The count of the Projects that the journey made. */
  projects: number;
  /** The Receipt count of each command kind. */
  receipts: Readonly<Record<string, number>>;
  /** `listed` counts only the command kinds of `receipts`. The default `all` counts each kind. */
  kinds?: "all" | "listed";
  authorActions?: number;
  /** The result kind and the resulting heads of the last Receipts of the one listed command kind, in their order. */
  lastResults?: readonly Readonly<{ result: string; heads: readonly string[] }>[];
}>;

/** Asserts the Project count and the Receipts of the Projects that one journey made, so that a changed count names that journey. */
export async function assertProjectReceipts(
  projectIds: readonly string[],
  expected: ProjectReceiptExpectation,
): Promise<void> {
  assert.ok(projectIds.length > 0 && projectIds.every((projectId) => UUID.test(projectId)));
  const projects = projectIds.map((projectId) => `'${projectId}'::uuid`).join(", ");
  const observed = JSON.parse(await queryStoryOSPostgres(`
    SELECT json_build_object(
      'projects', (SELECT count(*) FROM storyos.projects
        WHERE owner_user_id = '${USER_A}'::uuid AND project_id IN (${projects})),
      'receipts', (SELECT coalesce(json_object_agg(command_kind, count), '{}') FROM (
        SELECT command_kind, count(*) FROM storyos.domain_receipts
        WHERE owner_user_id = '${USER_A}'::uuid AND project_id IN (${projects})
        GROUP BY command_kind) AS receipts),
      'author_actions', (SELECT count(*) FROM storyos.author_action_entries
        WHERE owner_user_id = '${USER_A}'::uuid AND project_id IN (${projects}))
    )::text`)) as { projects: number; receipts: Record<string, number>; author_actions: number };
  const kinds = expected.kinds === "listed"
    ? Object.keys(expected.receipts)
    : Object.keys(observed.receipts);
  assert.equal(projectIds.length, expected.projects);
  assert.deepEqual({
    projects: observed.projects,
    receipts: Object.fromEntries(kinds.map((kind) => [kind, observed.receipts[kind] ?? 0])),
    authorActions: expected.authorActions === undefined ? undefined : observed.author_actions,
  }, { projects: expected.projects, receipts: expected.receipts, authorActions: expected.authorActions });
  if (expected.lastResults !== undefined) {
    const kind = Object.keys(expected.receipts)[0]!;
    assert.match(kind, /^[A-Za-z]+$/u);
    const last = JSON.parse(await queryStoryOSPostgres(`
      SELECT coalesce(json_agg(json_build_object('result', result_kind, 'heads', resulting_heads) ORDER BY created_at),
        '[]')::text
      FROM (SELECT result_kind, resulting_heads, created_at FROM storyos.domain_receipts
        WHERE owner_user_id = '${USER_A}'::uuid AND project_id IN (${projects}) AND command_kind = '${kind}'
        ORDER BY created_at DESC LIMIT ${expected.lastResults.length}) AS last`)) as unknown;
    assert.deepEqual(last, expected.lastResults);
  }
}

/** Types each paragraph, and each Enter between them, after the save of the input before it, so each is one save (ADR 0159). */
export async function typeWithSaves(page: Page, paragraphs: readonly string[]): Promise<void> {
  for (const text of paragraphs.flatMap((paragraph) => ["\n", paragraph]).slice(1)) {
    const answer = page.waitForResponse((response) => response.url().endsWith("/manuscript/author-edits"));
    await (text === "\n" ? page.keyboard.press("Enter") : page.keyboard.insertText(text));
    await answer;
    await page.locator('[data-save-state="saved"][data-unsettled-intent-count="0"]').waitFor();
  }
}
