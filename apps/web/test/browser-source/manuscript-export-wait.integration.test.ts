import { afterEach, expect, it } from "vitest";

import exportedFixture from "../../../../generated/golden-wire/storyos-public-release-1/export-human-readable-manuscript.json";
import readyExportFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-human-readable-manuscript-export.json";
import { NOT_SAVED_SENTENCE } from "../../src/manuscript-readable-export.tsx";
import { captureDownloads } from "../support/download-capture.ts";
import { beginTreeAction } from "../support/inline-chapter-creation.ts";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { focusManuscriptEnd } from "../support/manuscript-surface.ts";
import { AUTHOR_EDITS, CHAPTER_B, CHAPTER_C, P, PROPOSAL, READ_B, SWITCH, UNDO, openProposals, openWorkspace,
  useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { BLOCK, CHAPTER, PROJECT, REVISION, jsonResponse } from "./scenario.ts";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";

// The export of the manuscript that the author sees at the click of 导出 (#2342): the Server fixes the exported version
// at the command, so the command goes after the save and the change of the tree that the click shows. The card is a
// modal dialog, so during the wait the author can only close it.
useArrivalWorkspace();

const FIXTURE_PROJECT = exportedFixture.project_scope.project_id;
const forProject = <T,>(value: T): T => JSON.parse(JSON.stringify(value).replaceAll(FIXTURE_PROJECT, PROJECT)) as T;
const EXPORT = `POST ${P}/manuscript/exports`;
const DELETE_C = `DELETE ${P}/chapters/${CHAPTER_C}`;

let files: ReturnType<typeof captureDownloads> | undefined;
afterEach(() => { files?.stop(); });

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
type Server = Workspace["server"];
/** Serves the export, and records for each export command the number of answers of `saved` before it. */
function exportRoutes(server: Server, saved: string) {
  const during: number[] = [];
  server.routes.set(EXPORT, () => {
    during.push(server.answered.filter((name) => name === saved).length);
    return jsonResponse(forProject(exportedFixture), 202);
  });
  server.routes.set(`GET ${P}/manuscript/exports/${readyExportFixture.export_id}`, () =>
    jsonResponse(forProject(readyExportFixture)));
  return during;
}

const click = (selector: string) => document.querySelector<HTMLElement>(selector)!.click();
const outcome = () => document.querySelector("[data-readable-export]")?.getAttribute("data-export-outcome");
const card = () => ({ outcome: outcome(), button: document.querySelector("[data-export-start]")?.textContent,
  sentence: document.querySelector(".export-card [role=status]")?.textContent });
const counts = () => document.querySelector(".export-choice small")?.textContent;

async function removeChapterC() {
  await beginTreeAction(document, `li[data-chapter-id="${CHAPTER_C}"]`, "[data-delete-chapter]");
  click(`[data-delete-chapter="${CHAPTER_C}"]`);
  await expect.poll(() => document.querySelector(`[data-confirm-delete-chapter="${CHAPTER_C}"]`)).not.toBeNull();
  click(`[data-confirm-delete-chapter="${CHAPTER_C}"]`);
}

/** Clicks 导出 in the card, and gives the card when the wait for the state of the click shows. */
async function startExport() {
  await expect.poll(() => document.querySelector("[data-export-start]")).not.toBeNull();
  click("[data-export-start]");
  await expect.poll(outcome).toBe("waiting");
  return card();
}
const WAITING = { outcome: "waiting", button: "正在导出…", sentence: "" };

it.each([
  { name: "a delete of a Chapter", held: DELETE_C, saved: DELETE_C, counts: "1 卷 2 章",
    prepare: (server: Server) => { server.deleteChapter = true; },
    start: removeChapterC },
  // The delete opens the editor part of the next Chapter, which then has the wait.
  { name: "a delete of the open Chapter", held: DELETE_C, saved: DELETE_C, counts: "1 卷 2 章",
    prepare: (server: Server) => { server.deleteChapter = true; server.moveTo(CHAPTER_C); },
    start: removeChapterC },
  // The text of the last second: its save did not start before the click.
  { name: "a save of the editor", held: AUTHOR_EDITS, saved: AUTHOR_EDITS, counts: "1 卷 3 章",
    prepare: (server: Server) => { server.acceptEdits = true; },
    start: async (workspace: Workspace) => {
      workspace.stopIdle();
      await workspace.typeAtEnd("!");
    } },
  // The Arrival Input goes to the editor part of the Arriving Chapter, which saves it after the switch.
  { name: "a switch with Arrival Input", held: SWITCH, saved: AUTHOR_EDITS, counts: "1 卷 3 章",
    prepare: (server: Server) => { server.acceptEdits = true; },
    start: async (workspace: Workspace) => {
      await workspace.copy(CHAPTER_B);
      workspace.button(CHAPTER_B).click();
      await expect.poll(() => workspace.server.isHeld(SWITCH)).toBe(true);
      await workspace.typeAtEnd("?");
    } },
])("sends the export after $name that the click shows", async ({ held, saved, counts: shown, prepare, start }) => {
  let during: number[] = [];
  const workspace = await openWorkspace((server) => {
    prepare(server);
    during = exportRoutes(server, saved);
  });
  files = captureDownloads(window);
  if (held === AUTHOR_EDITS) workspace.server.holdAnswer(held);
  else workspace.server.hold(held);
  await start(workspace);
  click("[data-export-entry]");
  await expect.poll(counts).toBe(shown);
  expect(await startExport()).toEqual(WAITING);
  await expect.poll(() => workspace.server.isHeld(held)).toBe(true);
  workspace.server.release(held);

  await expect.poll(() => files!.count()).toBe(1);
  // The export command went after the last answer that the click waited for.
  const answers = workspace.server.answered.filter((name) => name === saved).length;
  expect({ during, answers, unexpected: workspace.server.unexpected })
    .toEqual({ during: [answers], answers: 1, unexpected: [] });
});

it.each([
  { name: "a delete of a Chapter", refused: DELETE_C,
    prepare: (server: Server) => { server.refuse.add(DELETE_C); },
    start: removeChapterC },
  { name: "a save of the editor", refused: AUTHOR_EDITS,
    prepare: (server: Server) => { server.refuse.add(AUTHOR_EDITS); },
    start: (workspace: Workspace) => workspace.typeAtEnd("!") },
])("gives one sentence and 重试 and sends no command when $name fails, and 重试 waits again",
  async ({ refused, prepare, start }) => {
    let during: number[] = [];
    const workspace = await openWorkspace((server) => {
      prepare(server);
      during = exportRoutes(server, refused);
    });
    files = captureDownloads(window);
    workspace.server.hold(refused);
    await start(workspace);
    await expect.poll(() => workspace.server.isHeld(refused)).toBe(true);
    click("[data-export-entry]");
    expect(await startExport()).toEqual(WAITING);
    workspace.server.release(refused);
    await expect.poll(card).toEqual({ outcome: "not_saved", button: "重试", sentence: NOT_SAVED_SENTENCE });
    expect(during).toEqual([]);

    // 重试 starts the waits again. The failed change of the tree no longer waits, so the export goes.
    click("[data-export-start]");
    if (refused === DELETE_C) {
      await expect.poll(() => files!.count()).toBe(1);
      expect(during).toEqual([workspace.server.answered.filter((name) => name === DELETE_C).length]);
    } else {
      await expect.poll(card).toEqual({ outcome: "not_saved", button: "重试", sentence: NOT_SAVED_SENTENCE });
      expect(during).toEqual([]);
    }
    expect(workspace.server.unexpected).toEqual([]);
  });

it("sends no command for a click of 导出 whose wait ended with a close of the card", async () => {
  let during: number[] = [];
  const workspace = await openWorkspace((server) => {
    server.deleteChapter = true;
    during = exportRoutes(server, DELETE_C);
  });
  files = captureDownloads(window);
  workspace.server.hold(DELETE_C);
  await removeChapterC();
  await expect.poll(() => workspace.server.isHeld(DELETE_C)).toBe(true);
  click("[data-export-entry]");
  expect(await startExport()).toEqual(WAITING);
  click(".export-cancel");
  click("[data-export-entry]");
  expect(await startExport()).toEqual(WAITING);
  workspace.server.release(DELETE_C);

  await expect.poll(() => files!.count()).toBe(1);
  expect({ during, unexpected: workspace.server.unexpected }).toEqual({ during: [1], unexpected: [] });
});

// The failed read of the open suggestions of the Arriving Chapter sends the Arrival Input to the notice of input that is
// not saved, so the manuscript of the Server does not have the text that the click showed.
it("gives one sentence and 重试 and sends no command when the Arrival Input goes to the notice", async () => {
  let during: number[] = [];
  const workspace = await openWorkspace((server) => {
    server.acceptEdits = true;
    during = exportRoutes(server, AUTHOR_EDITS);
  });
  files = captureDownloads(window);
  await workspace.copy(CHAPTER_B);
  workspace.server.hold(READ_B);
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  await workspace.typeAtEnd("?");
  workspace.server.hold(openProposals(CHAPTER_B));
  workspace.server.refuse.add(openProposals(CHAPTER_B));
  click("[data-export-entry]");
  expect(await startExport()).toEqual(WAITING);
  workspace.server.release(READ_B);
  await expect.poll(() => workspace.server.isHeld(openProposals(CHAPTER_B))).toBe(true);
  workspace.server.release(openProposals(CHAPTER_B));

  await expect.poll(card).toEqual({ outcome: "not_saved", button: "重试", sentence: NOT_SAVED_SENTENCE });
  expect({ notice: workspace.notice()?.text, during, unexpected: workspace.server.unexpected })
    .toEqual({ notice: "Beta?", during: [], unexpected: [] });
});

const ACCEPT = `POST ${P}/proposals/${PROPOSAL}/acceptances`;
const PROPOSAL_REVISION = "018f0000-0000-7001-8000-000000000474";
/** The one open suggestion of Chapter A: a replacement of its Block. */
function suggest(server: Server) {
  server.lists[CHAPTER] = PROPOSAL_REVISION;
  const proposal = proposalFixture.proposal;
  server.routes.set(`GET ${P}/proposals/${PROPOSAL}`, () => jsonResponse(forProject({ ...proposalFixture,
    proposal: { ...proposal, proposal_id: PROPOSAL, revision_id: PROPOSAL_REVISION, chapter_id: CHAPTER,
      manuscript_block_id: BLOCK, base_authoritative_revision_id: REVISION,
      source: { kind: "agent_run_decision", run_id: "018f0000-0000-7001-8000-000000000472",
        decision_id: "018f0000-0000-7001-8000-000000000473" },
      operations: proposal.operations.map((operation) => ({ ...operation, manuscript_block_id: BLOCK })) } })));
  // The Server applied nothing that the tab knows: the answer is a 503.
  server.routes.set(ACCEPT, () => jsonResponse({ schema_id: "storyos.problem.v1", code: "service_unavailable",
    message: "Unavailable." }, 503));
}

// A 接受 or 撤销 that works at the click is a part of the state that the click shows. With no known result, the
// Server can have the earlier text.
it.each([
  { name: "an Accept with no known result", held: ACCEPT,
    prepare: suggest,
    start: async () => {
      await expect.poll(() => document.querySelector("button[data-proposal-accept]")).not.toBeNull();
      click("button[data-proposal-accept]");
    } },
  { name: "an Author Undo that fails", held: UNDO,
    prepare: (server: Server) => { server.undo = true; },
    start: async (workspace: Workspace) => {
      focusManuscriptEnd(workspace.editor(), window);
      await applyTrustedInput({ operation: "undo_latest_author_action" });
    } },
])("gives one sentence and 重试 and sends no command after $name", async ({ held, prepare, start }) => {
  let during: number[] = [];
  const workspace = await openWorkspace((server) => {
    prepare(server);
    during = exportRoutes(server, held);
  });
  files = captureDownloads(window);
  workspace.server.hold(held);
  await start(workspace);
  await expect.poll(() => workspace.server.isHeld(held)).toBe(true);
  click("[data-export-entry]");
  expect(await startExport()).toEqual(WAITING);
  workspace.server.release(held);

  await expect.poll(card).toEqual({ outcome: "not_saved", button: "重试", sentence: NOT_SAVED_SENTENCE });
  expect({ during, unexpected: workspace.server.unexpected }).toEqual({ during: [], unexpected: [] });
});
