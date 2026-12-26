import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import updateProjectFixture from "../../../../generated/golden-wire/storyos-public-release-1/update-project.json";
import { P, RUN_START, VOLUME } from "./chapter-arrival-harness.ts";
import { sendMessage } from "./assistant-workspace.ts";
import { ONE, READY, RECOVERY, ROUTES, SCOPE, cards, click, open, page, useDecisionPage, type Control, type Workspace }
  from "./decision-page.ts";
import { CHAPTER, PROJECT, jsonResponse } from "./scenario.ts";

// Issue 2669: the page sends each command of the author as one request (ADR 0165). The harness records each request, and
// a request with the header of a Command Challenge is unexpected. `save-in-one-request` has the save and the Chapter switch, and
// `undo-with-no-answer` has the Undo.

useDecisionPage();

/** Each request after `from` that is not a read. */
const commands = ({ server }: Workspace, from = 0) => server.requests.slice(from).filter((name) => !name.startsWith("GET"));

it.each(["accept", "reject", "withdraw"] satisfies Control[])("sends the decision %s with one request", async (control) => {
  const workspace = await open(control === "withdraw" ? { ...ONE, ...RECOVERY } : ONE);
  const before = workspace.server.requests.length;
  await click(`[data-proposal-${control}]`);
  await expect.poll(() => [workspace.server.answered.includes(ROUTES[control]), cards(), page(workspace)])
    .toEqual([true, [], READY]);
  expect([commands(workspace, before), workspace.server.unexpected]).toEqual([[ROUTES[control]], []]);
});

it("renames a Volume with one request", async () => {
  const RENAME = `PATCH ${P}/volumes/${VOLUME}`;
  const workspace = await open(ONE, (server) => { server.undoEdits = true; });
  const before = workspace.server.requests.length;
  await click(`[data-create-chapter-menu="${VOLUME}"]`);
  await click('[data-menu-row="rename"]');
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}New{Enter}");
  await expect.poll(() => workspace.server.answered.includes(RENAME)).toBe(true);
  await expect.poll(() => [document.querySelector("[data-volume-title]")?.textContent?.trim(),
    document.querySelector("[aria-busy]")]).toEqual(["New", null]);
  expect([commands(workspace, before), workspace.server.unexpected]).toEqual([[RENAME], []]);
});

it("changes a setting of the Project with one request", async () => {
  const UPDATE = `PATCH ${P}`;
  const workspace = await open(ONE, (server) => {
    // The card reads the settings, and this test is not about them.
    for (const read of ["instruction", "memory-entries"]) {
      server.routes.set(`GET ${P}/${read}`, () => jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable",
        message: "Not found." }, 404));
    }
    server.routes.set(UPDATE, () => jsonResponse({ ...updateProjectFixture, project_scope: SCOPE,
      receipt: { ...updateProjectFixture.receipt, project_scope: SCOPE },
      project: { project_id: PROJECT, title: "Project A", open: { kind: "current_chapter", current_chapter_id: CHAPTER } },
      effect: { ...updateProjectFixture.effect, title: "Project A" } }));
  });
  const before = workspace.server.requests.length;
  await click("[data-project-settings-link]");
  await click('[data-settings-item="body"]');
  await click('[data-first-line-choice="flush"]');
  await expect.poll(() => workspace.server.answered.includes(UPDATE)).toBe(true);
  await expect.poll(() => page(workspace)).toEqual(READY);
  expect([commands(workspace, before), workspace.server.unexpected]).toEqual([[UPDATE], []]);
});

it("starts a Run with one request", async () => {
  const { workspace } = await sendMessage();
  expect([commands(workspace).filter((name) => name !== `POST ${P}/editor-sessions`),
    workspace.server.unexpected]).toEqual([[RUN_START], []]);
});
