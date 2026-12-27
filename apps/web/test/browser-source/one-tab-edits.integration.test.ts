import { afterEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { askToEdit, editsProject } from "../../src/project-edit-lock.ts";
import { AUTHOR_EDITS, CHAPTER_B, P, SEARCH, openWorkspace } from "./chapter-arrival-harness.ts";
import { ONE, SCOPE, answer, cards, click, decide, element, open, suggest, useDecisionPage } from "./decision-page.ts";
import { editInOtherTab } from "./other-page-lock.ts";
import { BLOCK, CHAPTER, PROJECT, jsonResponse } from "./scenario.ts";

// ADR 0166: one tab of a browser edits a Project, and each other tab is read-only.

useDecisionPage();

let closeOtherTab = () => {};
afterEach(async () => {
  closeOtherTab();
  await expect.poll(() => editsProject(PROJECT)).toBe(true);
});
const otherTabEdits = async () => { closeOtherTab = await editInOtherTab(PROJECT); };

const LINE = "这个项目正在另一个标签页中编辑。在这里编辑";
const line = () => element("[data-read-only-line]")?.textContent;
type Page = Awaited<ReturnType<typeof openWorkspace>>;
/** Each request that is no read. The search is a query with a body. */
const commands = ({ server }: Page) => server.requests.filter((name) => !name.startsWith("GET ") && name !== SEARCH);
/** The names of the controls in `place` that take input or a click. */
const enabled = (place: string) => [...document.querySelectorAll(["button", "input", "textarea", "[contenteditable=true]"]
  .map((control) => `${place} ${control}:not(:disabled, [readonly], [aria-disabled=true])`).join())]
  .map((control) => control.getAttribute("aria-label") ?? control.textContent);
/** The names of the rows of the open menu that take a click. */
const openRows = () => [...document.querySelectorAll("[role^=menuitem]:not(:disabled)")].map((row) => row.textContent);

it("shows the Project in a tab that does not edit, with no command and no Editor Session", async () => {
  await otherTabEdits();
  const page = await openWorkspace((server) => {
    server.assistance = true;
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks: [{ manuscript_block_id: BLOCK, text: "Base" }] };
    suggest(server, ONE);
  }, { editable: false });
  await expect.poll(line).toBe(LINE);
  await expect.poll(() => cards().length).toBe(1);
  expect(page.shown()).toEqual({ title: "Chapter A", body: "Base", editable: false, alert: undefined });
  expect([page.saveState(), page.footer(), element("[data-local-recovery]")]).toEqual(["saved", "", null]);

  // The suggestion has only its copy, and the composer has nothing.
  expect(enabled(".editor-panel")).toEqual(["更多", "在这里编辑", "复制"]);
  expect([...document.querySelectorAll(".editor-panel [role=status]")].map((status) => status.textContent).join("")).toBe("");
  await expect.poll(() => element("[data-model-choice]")).not.toBeNull();
  expect(enabled("form")).toEqual([]);
  // The menus open, and only a link and a choice take a click.
  for (const [control, rows] of [["[data-add-chapter]", 0], [`[data-chapter-menu="${CHAPTER}"]`, 0], ["[data-manuscript-more]", 0],
    ["[data-project-menu]", 2]] as const) {
    await click(control);
    await expect.poll(() => element("[role=menu]")).not.toBeNull();
    expect({ control, rows: openRows().length }).toEqual({ control, rows });
    await userEvent.keyboard("{Escape}");
  }
  await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");

  // Another Chapter and the search only read.
  await userEvent.click(page.button(CHAPTER_B));
  await expect.poll(page.shown).toEqual({ title: "Chapter B", body: "Beta", editable: false, alert: undefined });
  await click("[data-search-toggle]");
  await userEvent.keyboard("Beta");
  await expect.poll(() => element("[data-search-match]")).not.toBeNull();
  expect(commands(page)).toEqual([]);
  expect(page.server.requests.filter((name) => name.includes("/editor-sessions"))).toEqual([]);
});

it("shows the settings of the Project in a read-only tab with no control of an act", async () => {
  await otherTabEdits();
  const page = await openWorkspace(({ routes }) => {
    const read = (name: string, body: object) => routes.set(`GET ${P}/${name}`, () => jsonResponse({
      schema_id: `storyos.query.${name === "instruction" ? "project-instruction" : name}.response.v1`,
      correlation_id: "018f0000-0000-7001-8000-0000000a2102", project_scope: SCOPE, ...body }));
    read("instruction", { instruction: { instruction_revision_id: "018f0000-0000-7001-8000-0000000a2103", revision: "1",
      text: "Old rule." } });
    read("memory-entries", { entries: [{ memory_entry_id: "018f0000-0000-7001-8000-0000000a2101", entry_number: "1",
      version: "1", entry_type: "other", title: "铜铃", description: "铃声。", text: "铜铃会再响。", origin: "author_request",
      source: null, changed_at: "2026-11-17T08:30:00.000Z" }] });
  }, { editable: false });
  await click("[data-project-settings-link]");
  await expect.poll(() => element<HTMLTextAreaElement>("[data-project-instruction]")?.value).toBe("Old rule.");
  // The entry of the list only shows its text.
  for (const [section, controls] of [["instruction", []], ["body", []], ["memory", ["铜铃"]]] as const) {
    await click(`[data-settings-item="${section}"]`);
    await expect.poll(() => ({ section, enabled: enabled(`[data-settings-panel="${section}"]`) }))
      .toEqual({ section, enabled: controls });
  }
  expect(commands(page)).toEqual([]);
});

it("reads the shown Chapter again when a read-only tab comes to the front", async () => {
  await otherTabEdits();
  const page = await openWorkspace(undefined, { editable: false });
  page.server.editElsewhere(CHAPTER);
  document.dispatchEvent(new Event("visibilitychange"));
  await expect.poll(() => page.shown().body).toBe("Base~");
  expect(commands(page)).toEqual([]);
});

it("gives the unsaved text to the tab that takes the edit, and sends it one time", async () => {
  const page = await openWorkspace((server) => { server.acceptEdits = true; });
  page.stopIdle();
  await page.typeAtEnd(" and more");
  expect(page.shown().body).toBe("Base and more");
  const before = commands(page).length;
  await otherTabEdits();
  // The first tab: the text is in the Journal, and no request goes.
  await expect.poll(line).toBe(LINE);
  expect(page.shown()).toEqual({ title: "Chapter A", body: "Base", editable: false, alert: undefined });
  page.runIdle();
  expect(commands(page).length).toBe(before);
  // The tab that takes the edit.
  await click("[data-edit-here]");
  await expect.poll(page.shown).toEqual({ title: "Chapter A", body: "Base and more", editable: true, alert: undefined });
  expect(line()).toBeUndefined();
  page.stopIdle(false);
  page.runIdle();
  await expect.poll(page.saveState).toBe("saved");
  expect([commands(page).slice(before), page.server.texts[CHAPTER]!.body]).toEqual([[AUTHOR_EDITS], "Base and more"]);
});

it("ends a save that was in flight when another tab took the edit with one stored text", async () => {
  const page = await openWorkspace((server) => { server.acceptEdits = true; });
  page.server.holdAnswer(AUTHOR_EDITS);
  await page.typeAtEnd(" and more");
  await expect.poll(() => page.server.isHeld(AUTHOR_EDITS)).toBe(true);
  await otherTabEdits();
  await expect.poll(line).toBe(LINE);
  page.server.release(AUTHOR_EDITS);
  await expect.poll(() => page.server.answered.includes(AUTHOR_EDITS)).toBe(true);
  expect([line(), page.shown().editable]).toEqual([LINE, false]);
  await click("[data-edit-here]");
  await expect.poll(page.shown).toEqual({ title: "Chapter A", body: "Base and more", editable: true, alert: undefined });
  await expect.poll(page.saveState).toBe("saved");
  expect(new Set(page.server.saveKeys).size).toBe(1);
  await page.typeAtEnd("!");
  await expect.poll(() => page.server.texts[CHAPTER]!.body).toBe("Base and more!");
});

it("offers the retry of a decision that was in flight when another tab took the edit", async () => {
  const page = await open(ONE, (server) => { server.sessionBases = true; });
  await decide(page, "accept");
  await otherTabEdits();
  await expect.poll(line).toBe(LINE);
  await answer(page, "accept");
  await click("[data-edit-here]");
  // The tab that takes the edit does not know the answer, as after a reload.
  await click("[data-proposal-decision] button");
  await expect.poll(() => [page.shown(), cards()]).toEqual(
    [{ title: "Chapter A", body: "First new.\nSecond\nThird", editable: true, alert: undefined }, []]);
  expect(page.server.texts[CHAPTER]!.body).toBe("First new.\nSecond\nThird");
});

it("edits with no act of the author when the tab that edited closes", async () => {
  await otherTabEdits();
  const page = await openWorkspace((server) => { server.acceptEdits = true; }, { editable: false });
  await expect.poll(line).toBe(LINE);
  closeOtherTab();
  await expect.poll(() => [page.shown().editable, line()]).toEqual([true, undefined]);
  await page.typeAtEnd(" and more");
  await expect.poll(() => page.server.texts[CHAPTER]!.body).toBe("Base and more");
});

it("shows the line in a Project with no Chapter, and edits after the click", async () => {
  await otherTabEdits();
  const page = await openWorkspace(undefined, { editable: false });
  page.server.removeChapters();
  await page.reload();
  await expect.poll(line).toBe(LINE);
  await click("[data-add-chapter]");
  await expect.poll(() => element("[role=menu]")).not.toBeNull();
  expect(openRows()).toEqual([]);
  await click("[data-edit-here]");
  await expect.poll(line).toBeUndefined();
  await click("[data-add-chapter]");
  await expect.poll(openRows).not.toEqual([]);
  expect(commands(page)).toEqual([]);
});

it("lets each tab edit in a browser with no Web Locks", async () => {
  vi.spyOn(navigator, "locks", "get").mockReturnValue(undefined as never);
  await askToEdit("no-locks");
  expect(editsProject("no-locks")).toBe(true);
  vi.restoreAllMocks();
});
