import { expect, it } from "vitest";

import type { CancelAgentRunRequest } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { keepEffort } from "../../src/reasoning-effort-choice.ts";
import { saveRunControl } from "../../src/run-control-intent.ts";
import { ACTIVITY, AUTHOR_EDITS, openWorkspace, refusedSave, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { OWNER, PROJECT, deleteJournal } from "./scenario.ts";

// #2225: an open tab of a Project that is deleted elsewhere shows 此项目已删除 with a link to the home page, closes its
// Local Edit Journal, and removes its storage keys of the Project (ADR 0120).

useArrivalWorkspace();

const PROSE_KEY = `prose_request:${OWNER}:${PROJECT}`;

async function openTab(prepare?: Parameters<typeof openWorkspace>[0]) {
  const tab = await openWorkspace(prepare);
  sessionStorage.setItem(PROSE_KEY, "kept");
  const shown = () => ({
    state: tab.page().dataset.bootState,
    heading: tab.page().querySelector("[data-project-deleted] h1")?.textContent,
    link: tab.page().querySelector("[data-project-deleted] a")?.getAttribute("href"),
    kept: sessionStorage.getItem(PROSE_KEY) !== null,
  });
  return { ...tab, shown };
}

const DELETED = { state: "project-deleted", heading: "此项目已删除", link: "/", kept: false };
const OPEN = { state: "project-ready", heading: undefined, link: undefined, kept: true };
const toFront = () => { document.dispatchEvent(new Event("visibilitychange")); };

it("closes the Journal and shows 此项目已删除 when another tab of this browser deletes the Journal", async () => {
  const { shown, journal } = await openTab();
  // The delete of the Journal ends only after this tab closes its connection.
  await deleteJournal(journal);
  await expect.poll(shown).toEqual(DELETED);
});

it("shows 此项目已删除 when the tab that deletes the Project tells the other tabs", async () => {
  const { shown } = await openTab();
  const otherTab = new BroadcastChannel("storyos-project-deleted");
  otherTab.postMessage({ owner_user_id: OWNER, project_id: PROJECT });
  otherTab.close();
  await expect.poll(shown).toEqual(DELETED);
});

it("makes no new Journal when the Project is deleted while a letter waits for its save", async () => {
  const { shown, journal, server, typeAtEnd } = await openTab();
  server.refuse.add(AUTHOR_EDITS);
  await typeAtEnd("!");
  await expect.poll(() => server.requests.includes(AUTHOR_EDITS)).toBe(true);
  const otherTab = new BroadcastChannel("storyos-project-deleted");
  otherTab.postMessage({ owner_user_id: OWNER, project_id: PROJECT });
  otherTab.close();
  await deleteJournal(journal);
  await expect.poll(shown).toEqual(DELETED);
  toFront();
  globalThis.dispatchEvent(new Event("online"));
  // Longer than the first two pauses of a save with no answer.
  await new Promise((resolve) => { setTimeout(resolve, 900); });
  expect((await indexedDB.databases()).map(({ name }) => name)).not.toContain(journal);
});

it("stores no copy of the deleted Project for an answer that comes after the delete", async () => {
  const { shown } = await openTab();
  const otherTab = new BroadcastChannel("storyos-project-deleted");
  otherTab.postMessage({ owner_user_id: OWNER, project_id: PROJECT });
  otherTab.close();
  await expect.poll(shown).toEqual(DELETED);
  const scope = { owner_user_id: OWNER, project_id: PROJECT };
  saveRunControl({ scope, runId: "018f0000-0000-7001-8000-000000222521",
    conversationId: "018f0000-0000-7001-8000-000000222522", idempotencyKey: "018f0000-0000-7001-8000-000000222523",
    kind: "cancel", request: {} as CancelAgentRunRequest });
  keepEffort(scope, "high");
  expect({ runControl: sessionStorage.getItem(`run_control:${OWNER}:${PROJECT}`),
    effort: localStorage.getItem(`reasoning_effort:${OWNER}:${PROJECT}`) }).toEqual({ runControl: null, effort: null });
});

it("shows 此项目已删除 at the return to the front when the list does not name the Project", async () => {
  const { shown, server } = await openTab();
  server.deleted = true;
  toFront();
  await expect.poll(shown).toEqual(DELETED);
});

it("shows 此项目已删除 at the return to the front also while an unsent edit waits for its outcome", async () => {
  // The Chapter check of the return does not run while an edit is unsettled, and the list check still runs.
  const { shown, server, typeAtEnd, saveState } = await openTab((fake) => {
    Object.assign(fake, { sessionBases: true, acceptEdits: true, saveAnswer: refusedSave });
  });
  await typeAtEnd("!");
  await expect.poll(saveState, { timeout: 10_000 }).toBe("needs_attention");
  server.deleted = true;
  toFront();
  await expect.poll(shown).toEqual(DELETED);
});

it("shows 此项目已删除 after a 404 of the Activity stream when the list does not name the Project", async () => {
  const { shown, server } = await openTab((fake) => { fake.hold(ACTIVITY); });
  await expect.poll(() => server.isHeld(ACTIVITY)).toBe(true);
  server.deleted = true;
  server.release(ACTIVITY);
  await expect.poll(shown).toEqual(DELETED);
});
