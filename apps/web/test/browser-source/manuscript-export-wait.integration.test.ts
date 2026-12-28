import { afterEach, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import exportedFixture from "../../../../generated/golden-wire/storyos-public-release-1/export-human-readable-manuscript.json";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import readyExportFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-human-readable-manuscript-export.json";
import undoFixture from "../../../../generated/golden-wire/storyos-public-release-1/undo-latest-author-action.json";
import { NOT_SAVED_SENTENCE } from "../../src/manuscript-readable-export.tsx";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { captureDownloads } from "../support/download-capture.ts";
import { beginTreeAction } from "../support/inline-chapter-creation.ts";
import { focusManuscriptEnd } from "../support/manuscript-surface.ts";
import { AUTHOR_EDITS, CHAPTER_B, CHAPTER_C, CHAPTER_D, CHAPTER_E, P, PROPOSAL, READ_B, SWITCH, UNDO, openProposals, openWorkspace,
  VOLUME, suggestBlockEdit, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { acceptanceAnswer, rejectionAnswer, type AnswerWorkspace } from "./decision-answer-fixture.ts";
import { CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";
import { rename } from "./undo-decision-page.ts";

// The export of the manuscript that the author sees at the click of 导出 (#2342): the Server fixes the exported version
// at the command, so the command goes after the end of each work that the click shows. The card is a modal dialog, so
// during the wait the author can only close it.
useArrivalWorkspace();

const FIXTURE_PROJECT = exportedFixture.project_scope.project_id;
const forProject = <T,>(value: T): T => JSON.parse(JSON.stringify(value).replaceAll(FIXTURE_PROJECT, PROJECT)) as T;
const EXPORT = `POST ${P}/manuscript/exports`;
const DELETE_C = `DELETE ${P}/chapters/${CHAPTER_C}`;
const CREATE = `POST ${P}/volumes/${VOLUME}/chapters`;
const TREE = `GET ${P}/manuscript/tree`;
// The start of a paragraph that follows the default of the Project, indented, in the profile v2.
const INDENT = "\u3000\u3000";

let files: ReturnType<typeof captureDownloads> | undefined;
afterEach(() => { files?.stop(); });

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
type Server = Workspace["server"];
/**
 * Serves the export. The file is the manuscript of the fake at the command, with only the Chapters that the command
 * names, and `made` has each file. `named` gets the `chapter_ids` of each command.
 */
function exportRoutes(server: Server, named: (readonly string[] | undefined)[] = []) {
  const made: string[] = [];
  server.routes.set(EXPORT, (init) => {
    const { chapter_ids: chapterIds } = (JSON.parse(String(init?.body)) as { export_human_readable_manuscript_input:
      { chapter_ids?: string[] } }).export_human_readable_manuscript_input;
    named.push(chapterIds);
    made.push(server.manuscript(chapterIds));
    return jsonResponse(forProject(exportedFixture), 202);
  });
  server.routes.set(`GET ${P}/manuscript/exports/${readyExportFixture.export_id}`, () =>
    jsonResponse({ ...forProject(readyExportFixture), export_profile: exportedFixture.effect.export_profile, manuscript_utf8: made.at(-1) }));
  return made;
}

const click = (selector: string) => document.querySelector<HTMLElement>(selector)!.click();
const outcome = () => document.querySelector("[data-readable-export]")?.getAttribute("data-export-outcome");
const card = () => ({ outcome: outcome(), button: document.querySelector("[data-export-start]")?.textContent,
  sentence: document.querySelector(".export-card [role=status]")?.textContent });
/** The Chapters of the tree and the counts of the card. */
const page = () => ({
  chapters: [...document.querySelectorAll(".tree-panel li:is([data-new-chapter], [data-chapter-id]) [data-chapter-title]")]
    .map((title) => title.textContent),
  counts: document.querySelector(".export-choice small")?.textContent,
});
/** The Chapters and the counts of a file. */
const fileView = (text: string) => {
  const lines = text.split("\n");
  const chapters = lines.filter((line) => line.startsWith("## ")).map((line) => line.slice(3));
  return { chapters, counts: `${lines.filter((line) => line.startsWith("# ")).length} 卷 ${chapters.length} 章` };
};
/** Records each outcome of the card from now. */
function watchOutcomes() {
  const seen: (string | null | undefined)[] = [];
  new MutationObserver(() => { seen.push(outcome()); }).observe(document.querySelector("[data-readable-export]")!,
    { attributes: true, attributeFilter: ["data-export-outcome"] });
  return seen;
}
const downloaded = async () => new TextDecoder().decode((await files!.downloads()).at(-1)!.bytes);

async function removeChapterC() {
  await beginTreeAction(document, `li[data-chapter-id="${CHAPTER_C}"]`, "[data-delete-chapter]");
  click(`[data-delete-chapter="${CHAPTER_C}"]`);
  await expect.poll(() => document.querySelector(`[data-confirm-delete-chapter="${CHAPTER_C}"]`)).not.toBeNull();
  click(`[data-confirm-delete-chapter="${CHAPTER_C}"]`);
}

/** Starts a create of Chapter D. Another change of the tree waits, so its row waits too. */
async function createChapterD() {
  click("[data-add-chapter]");
  await expect.poll(() => document.querySelector('[data-chapter-placement="append"]')).not.toBeNull();
  click('[data-chapter-placement="append"]');
  await expect.poll(() => document.querySelector("form[data-create-chapter] input")).not.toBeNull();
  const input = document.querySelector<HTMLInputElement>("form[data-create-chapter] input")!;
  input.value = "Chapter D";
  input.form!.requestSubmit();
  await expect.poll(() => document.querySelector("[data-new-chapter]")?.textContent).toBe("Chapter D");
}

/** Opens the card, clicks 导出, and gives the page at the click and the card when the wait shows. */
async function startExport() {
  click("[data-export-entry]");
  await expect.poll(() => document.querySelector("[data-export-start]")).not.toBeNull();
  const shown = page();
  click("[data-export-start]");
  await expect.poll(outcome).toBe("waiting");
  return { shown, card: card() };
}
const WAITING = { outcome: "waiting", button: "正在导出…", sentence: "" };

const ACCEPT = `POST ${P}/proposals/${PROPOSAL}/acceptances`;
function suggest(server: Server) {
  suggestBlockEdit(server);
  // The store of the Server is unavailable (`crates/storyos-server/src/command_admission.rs`), so no request gets an answer.
  server.routes.set(ACCEPT, () => jsonResponse({ schema_id: "storyos.problem.v1", code: "project_store_unavailable",
    message: "The Project store is unavailable." }, 503));
}
/** The Project and the Chapter that the answers of a decision name. */
const SCOPE: AnswerWorkspace = { partition: { project_scope: { owner_user_id: OWNER, project_id: PROJECT } },
  session: { base_snapshot: { chapter_id: CHAPTER } } };
const CANDIDATE = proposalFixture.proposal.operations[0]!.candidate_text;
/** The suggestion of `suggest`, and an Acceptance that the Server applies to the text of Chapter A. */
function suggestAndApply(server: Server) {
  suggest(server);
  server.routes.set(ACCEPT, async (init) => {
    const revision = "018f0000-0000-7001-8000-000000000475";
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, revision, body: CANDIDATE };
    Reflect.deleteProperty(server.lists, CHAPTER);
    return jsonResponse(await acceptanceAnswer(String(init?.body), new Headers(init?.headers).get("idempotency-key") ?? "",
      SCOPE, PROPOSAL, { kind: "applied", authoritative_revision: { revision_id: revision,
        body: CANDIDATE, blocks: [{ ...proposalFixture.proposal.operations[0]!, text: CANDIDATE }] },
        authoritative_commit_id: "018f0000-0000-7001-8000-000000000476" }));
  });
}
async function clickAccept() {
  await expect.poll(() => document.querySelector("button[data-proposal-accept]")).not.toBeNull();
  click("button[data-proposal-accept]");
}


it.each([
  { name: "a delete of a Chapter", held: DELETE_C, input: "Base", opened: "Chapter A",
    prepare: (server: Server) => { server.deleteChapter = true; },
    start: removeChapterC },
  // The Server opens the previous Chapter, so the next editor part shows Chapter B.
  { name: "a delete of the open Chapter", held: DELETE_C, input: "Beta", opened: "Chapter B",
    prepare: (server: Server) => { server.deleteChapter = true; server.moveTo(CHAPTER_C); },
    start: removeChapterC },
  // The row of the create shows during the delete, and its command goes after the delete. The export waits for the
  // answer of the create too.
  { name: "a create that waits behind a delete", held: DELETE_C, input: "Base", opened: "Chapter D", answer: CREATE,
    prepare: (server: Server) => { server.deleteChapter = true; },
    start: async () => {
      await removeChapterC();
      await createChapterD();
    } },
  // The text of the last second: its save did not start before the click.
  { name: "a save of the editor", held: AUTHOR_EDITS, input: "Base!", opened: "Chapter A",
    prepare: (server: Server) => { server.acceptEdits = true; },
    start: async (workspace: Workspace) => {
      workspace.stopIdle();
      await workspace.typeAtEnd("!");
    } },
  // The Server has the text of the Acceptance at its answer, before the reopen of the editor shows it.
  { name: "an Accept", held: ACCEPT, input: CANDIDATE, opened: "Chapter A",
    prepare: suggestAndApply,
    start: clickAccept },
  // Input abandons the Undo of a rename while it waits for a save, so the Undo no longer shows, and the save of the input goes.
  { name: "an Author Undo that input abandons", held: AUTHOR_EDITS, input: "Base!", opened: "Chapter A",
    prepare: (server: Server) => { server.undoEdits = true; server.acceptEdits = true; },
    start: async (workspace: Workspace) => {
      await rename();
      await expect.poll(() => [workspace.button(CHAPTER_B).textContent, document.querySelector("[aria-busy]")])
        .toEqual(["Chapter B!", null]);
      await workspace.typeAtEnd("x");
      await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
      await userEvent.keyboard("{Backspace}");
      await applyTrustedInput({ operation: "undo_latest_author_action" });
      await expect.poll(() => workspace.footer()).toBe("正在撤销…");
      await workspace.typeAtEnd("!");
    } },
  // The Arrival Input goes to the editor part of the Arriving Chapter, which saves it after the switch.
  { name: "a switch with Arrival Input", held: SWITCH, input: "Beta?", opened: "Chapter B",
    prepare: (server: Server) => { server.acceptEdits = true; },
    start: async (workspace: Workspace) => {
      await workspace.copy(CHAPTER_B);
      workspace.button(CHAPTER_B).click();
      await expect.poll(() => workspace.server.isHeld(SWITCH)).toBe(true);
      await workspace.typeAtEnd("?");
    } },
])("exports after $name the manuscript that the click shows", async ({ held, input, opened, answer, prepare, start }) => {
  let made: string[] = [];
  const workspace = await openWorkspace((server) => {
    prepare(server);
    made = exportRoutes(server);
  });
  files = captureDownloads(window);
  if (held === AUTHOR_EDITS) workspace.server.holdAnswer(held);
  else workspace.server.hold(held);
  if (answer !== undefined) workspace.server.holdAnswer(answer);
  await start(workspace);
  const { shown, card: waiting } = await startExport();
  expect(waiting).toEqual(WAITING);
  await expect.poll(() => workspace.server.isHeld(held)).toBe(true);
  workspace.server.release(held);
  if (answer !== undefined) {
    await expect.poll(() => workspace.server.isHeld(answer)).toBe(true);
    // The command of the create is in flight: its row counts one time.
    expect({ made, counts: page().counts }).toEqual({ made: [], counts: shown.counts });
    workspace.server.release(answer);
  }

  await expect.poll(() => files!.count()).toBe(1);
  const file = await downloaded();
  await expect.poll(() => workspace.shown().title).toBe(opened);
  expect({ file: fileView(file), input: file.includes(`\n${INDENT}${input}\n`), made: made.length,
    unexpected: workspace.server.unexpected })
    .toEqual({ file: shown, input: true, made: 1, unexpected: [] });
});

const ALL = ["Chapter A", "Chapter B", "Chapter C"];
it.each([
  { name: "a delete of a Chapter fails", refused: DELETE_C, after: ALL,
    prepare: (server: Server) => { server.refuse.add(DELETE_C); },
    start: removeChapterC },
  // After a failed save, the editor shows 需要处理, so 重试 gives the sentence again.
  { name: "a save of the editor fails", refused: AUTHOR_EDITS, after: undefined,
    prepare: (server: Server) => { server.refuse.add(AUTHOR_EDITS); },
    start: (workspace: Workspace) => workspace.typeAtEnd("!") },
  // The Server applied the delete, and the tab does not know it: no answer and no tree read came. The tree shows
  // Chapter C again until the read of the tree that 重试 starts.
  { name: "a delete has no known result", refused: DELETE_C, after: ["Chapter A", "Chapter B"],
    prepare: (server: Server) => {
      server.routes.set(DELETE_C, () => {
        server.deleteElsewhere(CHAPTER_C);
        server.refuse.add(TREE);
        throw new TypeError("Failed to fetch");
      });
    },
    start: removeChapterC },
])("gives one sentence and 重试 and sends no command when $name, and 重试 waits again",
  async ({ refused, after, prepare, start }) => {
    let made: string[] = [];
    const workspace = await openWorkspace((server) => {
      prepare(server);
      made = exportRoutes(server);
    });
    files = captureDownloads(window);
    workspace.server.hold(refused);
    await start(workspace);
    await expect.poll(() => workspace.server.isHeld(refused)).toBe(true);
    expect((await startExport()).card).toEqual(WAITING);
    workspace.server.release(refused);
    await expect.poll(card, { timeout: 5_000 }).toEqual({ outcome: "not_saved", button: "重试", sentence: NOT_SAVED_SENTENCE });
    expect(made).toEqual([]);
    workspace.server.refuse.delete(TREE);

    // 重试 starts the waits again.
    const seen = watchOutcomes();
    click("[data-export-start]");
    if (after === undefined) {
      await expect.poll(() => seen).toEqual(["waiting", "not_saved"]);
      expect(made).toEqual([]);
    } else {
      await expect.poll(() => files!.count()).toBe(1);
      expect({ file: fileView(await downloaded()), page: page().chapters })
        .toEqual({ file: { chapters: after, counts: `1 卷 ${after.length} 章` }, page: after });
    }
    expect(workspace.server.unexpected).toEqual([]);
  });

it.each([
  { name: "no more tree read after a refused rename whose tree read came", fails: false, reads: 0 },
  { name: "one more tree read after a refused rename whose tree read failed", fails: true, reads: 1 },
])("exports with $name", async ({ fails, reads }) => {
  const workspace = await openWorkspace((server) => {
    exportRoutes(server);
    server.routes.set(`PATCH ${P}/chapters/${CHAPTER_C}`, () => {
      if (fails) server.refuse.add(TREE);
      return jsonResponse({ effect: { kind: "refused", reason: "invalid_title" } });
    });
  });
  files = captureDownloads(window);
  await beginTreeAction(document, `li[data-chapter-id="${CHAPTER_C}"]`, "[data-begin-rename-chapter]");
  click("[data-begin-rename-chapter]");
  await expect.poll(() => document.querySelector("form[data-rename-chapter] input")).not.toBeNull();
  const input = document.querySelector<HTMLInputElement>("form[data-rename-chapter] input")!;
  input.value = "C!";
  input.form!.requestSubmit();
  await expect.poll(() => document.querySelector("[data-rename-chapter-error]"), { timeout: 5_000 }).not.toBeNull();
  workspace.server.refuse.delete(TREE);
  // The blur of an open form sends the typed name again.
  document.querySelector("form[data-rename-chapter] input")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await expect.poll(() => document.querySelector("form[data-rename-chapter]")).toBeNull();
  const before = workspace.server.requests.length;
  click("[data-export-entry]");
  await expect.poll(() => document.querySelector("[data-export-start]")).not.toBeNull();
  click("[data-export-start]");
  await expect.poll(() => files!.count()).toBe(1);
  expect({ reads: workspace.server.requests.slice(before).filter((name) => name === TREE).length,
    file: fileView(await downloaded()).chapters, unexpected: workspace.server.unexpected })
    .toEqual({ reads, file: ALL, unexpected: [] });
});

it("sends no command for a click of 导出 whose wait ended with a close of the card", async () => {
  let made: string[] = [];
  const workspace = await openWorkspace((server) => {
    server.deleteChapter = true;
    made = exportRoutes(server);
  });
  files = captureDownloads(window);
  workspace.server.hold(DELETE_C);
  await removeChapterC();
  await expect.poll(() => workspace.server.isHeld(DELETE_C)).toBe(true);
  expect((await startExport()).card).toEqual(WAITING);
  click(".card-cancel");
  const { shown, card: waiting } = await startExport();
  expect(waiting).toEqual(WAITING);
  workspace.server.release(DELETE_C);

  await expect.poll(() => files!.count()).toBe(1);
  expect({ file: fileView(await downloaded()), made: made.length, unexpected: workspace.server.unexpected })
    .toEqual({ file: shown, made: 1, unexpected: [] });
});

it.each([
  // The read of the open suggestions of the Arriving Chapter fails, so the Arrival Input goes to the notice.
  { name: "the read of the open suggestions fails", refused: openProposals(CHAPTER_B),
    held: [READ_B, openProposals(CHAPTER_B)] },
  // The switch fails, so the arrival ends and the Arrival Input goes to the notice.
  { name: "the switch fails", refused: SWITCH, held: [SWITCH] },
])("gives one sentence and 重试 and sends no command when $name and the Arrival Input goes to the notice",
  async ({ refused, held }) => {
    let made: string[] = [];
    const workspace = await openWorkspace((server) => {
      server.acceptEdits = true;
      made = exportRoutes(server);
    });
    files = captureDownloads(window);
    await workspace.copy(CHAPTER_B);
    for (const name of held) workspace.server.hold(name);
    workspace.server.refuse.add(refused);
    workspace.button(CHAPTER_B).click();
    await expect.poll(() => workspace.server.isHeld(held[0]!)).toBe(true);
    await workspace.typeAtEnd("?");
    expect((await startExport()).card).toEqual(WAITING);
    for (const name of held) {
      await expect.poll(() => workspace.server.isHeld(name)).toBe(true);
      workspace.server.release(name);
    }

    await expect.poll(card).toEqual({ outcome: "not_saved", button: "重试", sentence: NOT_SAVED_SENTENCE });
    expect({ notice: workspace.notice()?.text, made, unexpected: workspace.server.unexpected })
      .toEqual({ notice: "Beta?", made: [], unexpected: [] });
  });

// A 撤销 that works at the click is a part of the state that the click shows. With no known result, the Server can have
// the earlier text.
it.each([
  { name: "an Author Undo whose answer the page does not know", held: UNDO,
    prepare: (server: Server) => {
      Object.assign(server, { undo: true, undoAnswer: { status: "ok" } });
    },
    start: async (workspace: Workspace) => {
      focusManuscriptEnd(workspace.editor(), window);
      await applyTrustedInput({ operation: "undo_latest_author_action" });
    } },
])("gives one sentence and 重试 and sends no command after $name", async ({ held, prepare, start }) => {
  let made: string[] = [];
  const workspace = await openWorkspace((server) => {
    prepare(server);
    made = exportRoutes(server);
  });
  files = captureDownloads(window);
  workspace.server.hold(held);
  await start(workspace);
  await expect.poll(() => workspace.server.isHeld(held)).toBe(true);
  expect((await startExport()).card).toEqual(WAITING);
  workspace.server.release(held);

  await expect.poll(card).toEqual({ outcome: "not_saved", button: "重试", sentence: NOT_SAVED_SENTENCE });
  expect({ made, unexpected: workspace.server.unexpected }).toEqual({ made: [], unexpected: [] });

  // The editor shows 需要处理, so 重试 gives the sentence again.
  const seen = watchOutcomes();
  click("[data-export-start]");
  await expect.poll(() => seen).toEqual(["waiting", "not_saved"]);
  expect({ save: workspace.saveState(), made }).toEqual({ save: "needs_attention", made: [] });
});

const REJECT = `POST ${P}/proposals/${PROPOSAL}/rejections`;
// A 接受 with no answer, a 拒绝 that the Server refuses, or a 撤销 that is not available, changes nothing of the text. The click showed another
// state, so the sentence shows one time, and 重试 then exports the text of the Server.
it.each([
  { name: "an Accept with no answer", held: ACCEPT, prepare: suggest, start: clickAccept },
  { name: "a refused Reject", held: REJECT,
    prepare: (server: Server) => {
      suggest(server);
      server.routes.set(REJECT, async (init) => jsonResponse(await rejectionAnswer(String(init?.body),
        new Headers(init?.headers).get("idempotency-key") ?? "", SCOPE, PROPOSAL,
        { kind: "refused", reason: "not_eligible" })));
    },
    start: async () => {
      await expect.poll(() => document.querySelector("button[data-proposal-reject]")).not.toBeNull();
      click("button[data-proposal-reject]");
    } },
  // With no answer of the test, the Server refuses the Undo with a 404.
  ...[{ name: "an unavailable Author Undo", undoAnswer: { ...forProject(undoFixture),
    receipt: { ...forProject(undoFixture).receipt, result: "refused", author_action_sequence: null,
      authoritative_commit_ids: [], authoritative_revision_ids: [] },
    effect: { kind: "unavailable", reason: "no_frontier" } } },
  { name: "a refused Author Undo", undoAnswer: undefined }].map(({ name, undoAnswer }) => ({ name, held: UNDO,
    prepare: (server: Server) => { Object.assign(server, { undo: true, undoAnswer }); },
    start: async (workspace: Workspace) => {
      focusManuscriptEnd(workspace.editor(), window);
      await applyTrustedInput({ operation: "undo_latest_author_action" });
    } })),
])("gives one sentence after $name, and 重试 exports", async ({ held, prepare, start }) => {
  let made: string[] = [];
  const workspace = await openWorkspace((server) => {
    prepare(server);
    made = exportRoutes(server);
  });
  files = captureDownloads(window);
  workspace.server.hold(held);
  await start(workspace);
  await expect.poll(() => workspace.server.isHeld(held)).toBe(true);
  expect((await startExport()).card).toEqual(WAITING);
  workspace.server.release(held);
  await expect.poll(card).toEqual({ outcome: "not_saved", button: "重试", sentence: NOT_SAVED_SENTENCE });
  expect(made).toEqual([]);

  const shown = page();
  click("[data-export-start]");
  await expect.poll(() => files!.count()).toBe(1);
  const file = await downloaded();
  expect({ file: fileView(file), base: file.includes(`\n${INDENT}Base\n`), unexpected: workspace.server.unexpected })
    .toEqual({ file: shown, base: true, unexpected: [] });
});

// A new Chapter that the page shows before the Server gives its id can be selected (#2363). Its row keeps one key of
// the page from its first show, also after the Server gave the id. The command goes after the wait, with that id.
const exportRow = (title: string) => [...document.querySelectorAll<HTMLElement>("[data-export-chapter]")]
  .filter((row) => row.textContent === title).at(-1)!;
const exportRows = () => [...document.querySelectorAll<HTMLElement>("[data-export-chapter]")]
  .map((row) => `${row.querySelector("input")!.checked ? "☑" : "☐"} ${row.textContent}`);
async function selectInCard() {
  click("[data-export-entry]");
  await expect.poll(() => document.querySelector('[data-export-range="selected"]')).not.toBeNull();
  click('[data-export-range="selected"]');
  await expect.poll(() => document.querySelector("[data-export-chapter]")).not.toBeNull();
}

it("exports a selected new Chapter after the wait for its create", async () => {
  const workspace = await openWorkspace((server) => { server.deleteChapter = true; });
  const made = exportRoutes(workspace.server);
  files = captureDownloads(window);
  workspace.server.hold(DELETE_C);
  workspace.server.holdAnswer(CREATE);
  await removeChapterC();
  await createChapterD();
  await selectInCard();
  await expect.poll(exportRows).toEqual(["☑ Chapter A", "☐ Chapter B", "☐ Chapter D"]);
  exportRow("Chapter D").querySelector("input")!.click();
  exportRow("Chapter A").querySelector("input")!.click();
  click("[data-export-start]");
  await expect.poll(outcome).toBe("waiting");
  await expect.poll(() => workspace.server.isHeld(DELETE_C)).toBe(true);
  workspace.server.release(DELETE_C);
  await expect.poll(() => workspace.server.isHeld(CREATE)).toBe(true);
  const atCreate = made.length;
  workspace.server.release(CREATE);
  await expect.poll(() => files!.count()).toBe(1);
  expect({ atCreate, file: fileView(await downloaded()).chapters, unexpected: workspace.server.unexpected })
    .toEqual({ atCreate: 0, file: ["Chapter D"], unexpected: [] });
});

it("keeps the check of a selected new Chapter when its create lands before the press", async () => {
  const workspace = await openWorkspace((server) => { server.deleteChapter = true; });
  const named = [] as (readonly string[] | undefined)[];
  exportRoutes(workspace.server, named);
  files = captureDownloads(window);
  workspace.server.holdAnswer(CREATE);
  await createChapterD();
  await selectInCard();
  exportRow("Chapter D").querySelector("input")!.click();
  exportRow("Chapter A").querySelector("input")!.click();
  const before = { key: exportRow("Chapter D").getAttribute("data-export-chapter") };
  await expect.poll(() => workspace.server.isHeld(CREATE)).toBe(true);
  workspace.server.release(CREATE);
  await expect.poll(() => document.querySelector(`.tree-panel li[data-chapter-id="${CHAPTER_D}"]`)).not.toBeNull();
  const after = { key: exportRow("Chapter D").getAttribute("data-export-chapter"), rows: exportRows(), card: card() };
  click("[data-export-start]");
  await expect.poll(() => files!.count()).toBe(1);
  expect({ keyOfPage: before.key?.startsWith("create-"), sameKey: after.key === before.key, rows: after.rows,
    card: after.card, named, file: fileView(await downloaded()).chapters, unexpected: workspace.server.unexpected })
    .toEqual({ keyOfPage: true, sameKey: true, rows: ["☐ Chapter A", "☐ Chapter B", "☐ Chapter C", "☑ Chapter D"],
      card: { outcome: "idle", button: "导出", sentence: "已选 1 章" }, named: [[CHAPTER_D]], file: ["Chapter D"],
      unexpected: [] });
});

it("sends the id of its own create for a new Chapter with the title of an earlier new Chapter", async () => {
  const workspace = await openWorkspace((server) => { server.deleteChapter = true; });
  const named = [] as (readonly string[] | undefined)[];
  exportRoutes(workspace.server, named);
  files = captureDownloads(window);
  await createChapterD();
  await expect.poll(() => document.querySelector(`.tree-panel li[data-chapter-id="${CHAPTER_D}"]`)).not.toBeNull();
  workspace.server.holdAnswer(CREATE);
  await createChapterD();
  await selectInCard();
  for (const input of document.querySelectorAll<HTMLInputElement>("[data-export-chapter] input:checked")) input.click();
  exportRow("Chapter D").querySelector("input")!.click();
  const rows = exportRows();
  click("[data-export-start]");
  await expect.poll(outcome).toBe("waiting");
  await expect.poll(() => workspace.server.isHeld(CREATE)).toBe(true);
  workspace.server.release(CREATE);
  await expect.poll(() => files!.count()).toBe(1);
  expect({ rows, named, unexpected: workspace.server.unexpected })
    .toEqual({ rows: ["☐ Chapter A", "☐ Chapter B", "☐ Chapter C", "☐ Chapter D", "☑ Chapter D"],
      named: [[CHAPTER_E]], unexpected: [] });
});

// Two new Chapters with one title and one place (#2363). The page has one create at a time: the first create landed,
// so its Chapter is in the tree, and the second create waits. The selected first row sends its own id after the wait
// for the second create, not the id of the other row with its title.
it("sends the id of the selected landed new Chapter while a new Chapter with its title and place waits", async () => {
  const workspace = await openWorkspace((server) => { server.deleteChapter = true; });
  const named = [] as (readonly string[] | undefined)[];
  exportRoutes(workspace.server, named);
  files = captureDownloads(window);
  await createChapterD();
  await expect.poll(() => document.querySelector(`.tree-panel li[data-chapter-id="${CHAPTER_D}"]`)).not.toBeNull();
  workspace.server.holdAnswer(CREATE);
  await createChapterD();
  await selectInCard();
  for (const input of document.querySelectorAll<HTMLInputElement>("[data-export-chapter] input:checked")) input.click();
  [...document.querySelectorAll<HTMLElement>("[data-export-chapter]")].find((row) => row.textContent === "Chapter D")!
    .querySelector("input")!.click();
  const rows = exportRows();
  click("[data-export-start]");
  await expect.poll(outcome).toBe("waiting");
  await expect.poll(() => workspace.server.isHeld(CREATE)).toBe(true);
  const atCreate = named.length;
  workspace.server.release(CREATE);
  await expect.poll(() => files!.count()).toBe(1);
  expect({ rows, atCreate, named, unexpected: workspace.server.unexpected })
    .toEqual({ rows: ["☐ Chapter A", "☐ Chapter B", "☐ Chapter C", "☑ Chapter D", "☐ Chapter D"], atCreate: 0,
      named: [[CHAPTER_D]], unexpected: [] });
});
