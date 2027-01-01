import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { openControlledProject } from "../../src/boot.ts";
import { chooseLook } from "../../src/appearance.ts";
import { askToEdit, editsProject, leaveEdit, projectEditLock } from "../../src/project-edit-lock.ts";
import { AUTHOR_EDITS, CHAPTER_B, CHAPTER_C, P, READ_B, RUN_START, SEARCH, SWITCH, openWorkspace } from "./chapter-arrival-harness.ts";
import { ONE, PROPOSAL_READ, RECOVERY, ROUTES, SCOPE, answer, cards, click, decide, element, keyOf, open, reroute, suggest, useDecisionPage } from "./decision-page.ts";
import { editInOtherTab } from "./other-page-lock.ts";
import { BLOCK, CHAPTER, PROJECT, jsonResponse } from "./scenario.ts";

// ADR 0166: one tab of a browser edits a Project, and each other tab is read-only.

useDecisionPage();

let closeOtherTab = () => {};
/** The author comes to this tab, or leaves it. */
const author = (does: "comes" | "leaves") => { window.dispatchEvent(new Event(does === "comes" ? "focus" : "blur")); };
const comesBack = () => { author("leaves"); author("comes"); };
afterEach(async () => {
  closeOtherTab();
  author("comes");
  await expect.poll(() => editsProject(PROJECT)).toBe(true);
});
const otherTabEdits = async () => { closeOtherTab = await editInOtherTab(PROJECT); };

const SESSION_CREATE = `POST ${P}/editor-sessions`;
const LINE = "这个项目正在另一个标签页中编辑。在这里编辑";
const lockIsHeld = async (projectId: string) =>
  (await navigator.locks.query()).held?.some(({ name }) => name === projectEditLock(projectId));
const line = () => element("[data-read-only-line]")?.textContent;
type Page = Awaited<ReturnType<typeof openWorkspace>>;
/** Each request that is no read. The search is a query with a body. */
const commands = ({ server }: Page) => server.requests.filter((name) => !name.startsWith("GET ") && name !== SEARCH);
/** The names of the controls in `place` that take input or a click. */
const enabled = (place: string) => [...document.querySelectorAll(["button", "input", "textarea", "[contenteditable=true]"]
  .map((control) => `${place} ${control}:not(:disabled, [readonly], [aria-disabled=true])`).join())]
  .map((control) => control.getAttribute("aria-label") ?? control.textContent);
/** The reads of the settings card. */
const settings = ({ routes }: Page["server"]) => {
  const read = (name: string, body: object) => routes.set(`GET ${P}/${name}`, () => jsonResponse({
    schema_id: `storyos.query.${name === "instruction" ? "project-instruction" : name}.response.v1`,
    correlation_id: "018f0000-0000-7001-8000-0000000a2102", project_scope: SCOPE, ...body }));
  read("instruction", { instruction: { instruction_revision_id: "018f0000-0000-7001-8000-0000000a2103", revision: "1",
    text: "Old rule." } });
  read("memory-entries", { entries: [{ memory_entry_id: "018f0000-0000-7001-8000-0000000a2101", entry_number: "1",
    version: "1", entry_type: "other", title: "铜铃", description: "铃声。", text: "铜铃会再响。", origin: "author_request",
    source: null, changed_at: "2026-11-17T08:30:00.000Z" }, { memory_entry_id: "018f0000-0000-7001-8000-0000000a2104",
    entry_number: "2", version: "1", entry_type: "character", title: "阿禾", description: "船夫。", text: "他不说话。",
    origin: "chapter", source: null, changed_at: "2026-11-17T08:30:00.000Z" }] });
};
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
  expect(enabled(":is(.manuscript-symbols, .editor-panel)")).toEqual(["外观", "专注模式", "更多", "在这里编辑", "复制", "本章 4 字"]);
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
  await expect.poll(() => element("[data-search-each]")).not.toBeNull();
  expect(element("[data-replace-open]")).toBeNull();
  expect(commands(page)).toEqual([]);
  expect(page.server.requests.filter((name) => name.includes("/editor-sessions"))).toEqual([]);
});

it("shows the settings of the Project in a read-only tab with no control of an act", async () => {
  await otherTabEdits();
  const page = await openWorkspace(settings, { editable: false });
  await click("[data-project-settings-link]");
  await expect.poll(() => element<HTMLTextAreaElement>("[data-project-instruction]")?.value).toBe("Old rule.");
  // The entry of a list only shows its text, and the search only reads.
  for (const [section, controls] of [["instruction", []], ["body", []], ["memory", ["铜铃"]],
    ["characters", ["搜索人物", "阿禾"]],
    // The look, the font, and the text size are choices of the browser, and no act in the Project.
    ["appearance", ["自动", "宣纸白", "旧书页", "雾苔", "瑞士刊物", "松烟夜", "月夜", "宋体", "思源宋体", "仿宋", "楷体", "文楷",
      "悠哉", "黑体", "圆体", "字号"]]] as const) {
    await click(`[data-settings-item="${section}"]`);
    await expect.poll(() => ({ section, enabled: enabled(`[data-settings-panel="${section}"]`) }))
      .toEqual({ section, enabled: controls });
  }
  onTestFinished(() => { chooseLook("auto"); });
  await click('[data-choice="ink"]');
  expect(document.documentElement.dataset.look).toBe("ink");
  expect(commands(page)).toEqual([]);
});

it("reads the shown Chapter again when a read-only tab comes to the front", async () => {
  await otherTabEdits();
  const page = await openWorkspace(undefined, { editable: false });
  page.server.editElsewhere(CHAPTER);
  comesBack();
  await expect.poll(() => page.shown().body).toBe("Base~");
  expect(commands(page)).toEqual([]);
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

it("shows the result of a decision that was in flight when another tab took the edit", async () => {
  const keys: string[] = [];
  const page = await open(ONE, (server) => {
    server.sessionBases = true;
    reroute(server, ROUTES.accept, (before, init) => { keys.push(keyOf(init)); return before(init); });
  });
  await decide(page, "accept");
  await otherTabEdits();
  await expect.poll(line).toBe(LINE);
  await answer(page, "accept");
  await click("[data-edit-here]");
  // The tab that takes the edit shows what the Server has, as after a reload.
  await expect.poll(() => [page.shown(), cards()]).toEqual(
    [{ title: "Chapter A", body: "First new.\nSecond\nThird", editable: true, alert: undefined }, []]);
  expect([page.server.texts[CHAPTER]!.body, keys.length, new Set(keys).size]).toEqual(["First new.\nSecond\nThird", 1, 1]);
});

it("edits when the author comes to it after the tab that edited closed, and not before, at its own Chapter", async () => {
  await otherTabEdits();
  const page = await openWorkspace((server) => { Object.assign(server, { acceptEdits: true, sessionBases: true }); }, { editable: false });
  await userEvent.click(page.button(CHAPTER_B));
  await expect.poll(() => page.shown().title).toBe("Chapter B");
  author("leaves");
  closeOtherTab();
  await expect.poll(() => lockIsHeld(PROJECT)).toBe(false);
  expect([line(), page.shown().editable, commands(page)]).toEqual([LINE, false, []]);
  author("comes");
  await expect.poll(page.ready).toEqual({ title: "Chapter B", body: "Beta", editable: true, alert: undefined });
  expect(line()).toBeUndefined();
  await page.typeAtEnd("!");
  await expect.poll(() => page.server.texts[CHAPTER_B]!.body).toBe("Beta!");
});

// A new tab opens in front of the author, and the browser sends no `focus` event for that.
it("edits after the tab that edited closed, in a read-only tab that opened in front", async () => {
  const front = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  onTestFinished(() => { front.mockRestore(); });
  await otherTabEdits();
  const page = await openWorkspace((server) => { Object.assign(server, { acceptEdits: true, sessionBases: true }); }, { editable: false });
  expect([line(), page.shown().editable, commands(page)]).toEqual([LINE, false, []]);
  closeOtherTab();
  await expect.poll(page.ready).toEqual({ title: "Chapter A", body: "Base", editable: true, alert: undefined });
  expect(line()).toBeUndefined();
  await page.typeAtEnd("!");
  await expect.poll(() => page.server.texts[CHAPTER]!.body).toBe("Base!");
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

it("edits and shows no line in a browser with no Web Locks", async () => {
  leaveEdit(PROJECT);
  vi.spyOn(navigator, "locks", "get").mockReturnValue(undefined as never);
  try {
    const page = await openWorkspace((server) => { server.acceptEdits = true; });
    await page.typeAtEnd(" and more");
    await expect.poll(() => page.server.texts[CHAPTER]!.body).toBe("Base and more");
    expect(line()).toBeUndefined();
  } finally {
    vi.restoreAllMocks();
    leaveEdit(PROJECT);
  }
});

it("lets another tab edit when the open of a Project fails, and asks in a browser that blocks the site data", async () => {
  const other = "018f0000-0000-7001-8000-000000268501";
  const held = () => lockIsHeld(other);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("No storage", "SecurityError"); });
  try {
    await askToEdit(other);
    expect([await held(), editsProject(other)]).toEqual([true, true]);
  } finally {
    vi.restoreAllMocks();
    leaveEdit(other);
  }
  await expect.poll(held).toBe(false);
  const opened = await openControlledProject({ baseUrl: location.origin, projectId: other,
    fetchImpl: () => Promise.reject(new TypeError("Failed to fetch")) });
  expect(opened.kind).toBe("protocol-blocked");
  await expect.poll(held).toBe(false);
});

it("lets another tab edit when a later open of the Project fails", async () => {
  const page = await openWorkspace();
  expect(await lockIsHeld(PROJECT)).toBe(true);
  page.server.editElsewhere(CHAPTER);
  page.server.refuse.add(`GET ${P}`);
  document.dispatchEvent(new Event("visibilitychange"));
  await expect.poll(() => element("[data-manuscript-editor]")).toBeNull();
  await expect.poll(() => lockIsHeld(PROJECT)).toBe(false);
});

const nativeClick = (selector: string) => { for (const each of document.querySelectorAll<HTMLElement>(selector)) each.click(); };
/** An Enter in a field of the form, which a disabled button does not stop here. */
const enter = (form: string) => { element<HTMLFormElement>(form)?.requestSubmit(); };
const undoKey = () => userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
const treeRow = (row: string, menu = `[data-chapter-menu="${CHAPTER}"]`) => async () => { await click(menu); await click(row); };
const settingsCard = (section: string, control: string) => async () => {
  await click("[data-project-settings-link]");
  await click(`[data-settings-item="${section}"]`);
  await click(control);
};
const nothing = async () => {};
// Each entry of an act of the author: what the author did before the loss, and the act after it.
const ENTRIES: Record<string, [() => Promise<unknown>, () => unknown, target?: string]> = {
  "a letter": [() => click("[data-manuscript-editor]"), () => userEvent.keyboard("x")],
  "a paste": [nothing, () => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "PASTE");
    element("[data-manuscript-editor] p")!.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  }],
  "the paragraph menu": [async () => {
    await userEvent.hover(document.querySelectorAll("[data-manuscript-editor] > p")[1]!);
    await click("[data-paragraph-handle]");
  }, () => { nativeClick("[data-paragraph-menu] button"); }, "[data-paragraph-menu] button"],
  "the card of a selection": [async () => {
    await userEvent.tripleClick(document.querySelectorAll("[data-manuscript-editor] > p")[1]!);
    await expect.poll(() => element("[data-paragraph-action=heading]")).not.toBeNull();
  }, () => { nativeClick("[data-paragraph-action=heading], [data-paragraph-action=flush], [data-selection-card-send]"); }, "[data-paragraph-action=heading], [data-paragraph-action=flush], [data-selection-card-send]"],
  "接受": [nothing, () => { nativeClick("[data-proposal-accept]"); }, "[data-proposal-accept]"],
  "拒绝": [nothing, () => { nativeClick("[data-proposal-reject]"); }, "[data-proposal-reject]"],
  "撤回": [nothing, () => { nativeClick("[data-proposal-withdraw]"); }, "[data-proposal-withdraw]"],
  "⌘Z": [nothing, undoKey],
  "a rename in the tree": [treeRow("[data-begin-rename-chapter]"), () => {
    element<HTMLInputElement>("[data-rename-chapter] input")!.value = "New";
    enter("form[data-rename-chapter]");
  }, "form[data-rename-chapter]"],
  "a delete in the tree": [treeRow('[data-menu-row="delete"]'), () => { nativeClick("[data-confirm-delete-chapter]"); }, "[data-confirm-delete-chapter]"],
  "a row of the menu at the pointer": [async () => {
    await userEvent.click(element(`li[data-chapter-id="${CHAPTER}"]`)!, { button: "right" });
    await expect.poll(openRows).not.toEqual([]);
  }, () => { nativeClick("[data-begin-rename-chapter], [data-menu-row=delete], [data-chapter-placement=after]"); nativeClick("[data-confirm-delete-chapter]"); },
  "[data-menu-row=delete]"],
  "a new Volume": [async () => {
    await click("[data-add-chapter]");
    await click("[data-create-volume-action]");
    await userEvent.keyboard("New");
  }, () => { enter("form[data-create-volume]"); }, "form[data-create-volume]"],
  "a rename of the Project": [treeRow("[data-begin-rename-project]", "[data-project-menu]"), () => {
    element<HTMLInputElement>("[data-rename] input")!.value = "New";
    enter("form[data-rename]");
  }, "form[data-rename]"],
  "a message": [async () => {
    await click("[name=assistant-message]");
    await userEvent.keyboard("Write");
  }, () => {
    element("[name=assistant-message]")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  }, "[name=assistant-message]"],
  "the Project Instruction": [async () => {
    await settingsCard("instruction", "[data-project-instruction]")();
    await userEvent.keyboard("New");
  }, () => { enter("form:has([data-project-instruction])"); }, "form:has([data-project-instruction])"],
  "the first line of the Project": [settingsCard("body", "[data-first-line-choice=flush]:not([aria-pressed=true]), [data-first-line-choice=indented]"),
    () => { nativeClick("[data-first-line-choice=flush]"); }, "[data-first-line-choice=flush]"],
  "a change of a Memory Entry": [async () => {
    await settingsCard("memory", "[data-memory-edit]")();
    await userEvent.keyboard("New");
  }, () => { enter("[data-memory-edit-form]"); }, "[data-memory-edit-form]"],
  "a delete of a Memory Entry": [settingsCard("memory", "[data-memory-item]"), async () => {
    nativeClick("[data-memory-delete]");
    await userEvent.keyboard("{Escape}");
  }, "[data-memory-delete]"],
  "a click on another Chapter": [nothing, () => { nativeClick(`button[data-chapter-id="${CHAPTER_B}"]`); }, `button[data-chapter-id="${CHAPTER_B}"]`],
};
it.each(Object.keys(ENTRIES))("sends no command after another tab took the edit: %s", async (entry) => {
  const [before, act, target = "[data-manuscript-editor] p"] = ENTRIES[entry]!;
  const page = await open(entry === "撤回" ? { ...ONE, ...RECOVERY } : ONE, (server) => {
    settings(server);
    Object.assign(server, { assistance: true, undoEdits: true, deleteChapter: true });
  });
  await page.typeAtEnd("!");
  await expect.poll(page.saveState).toBe("saved");
  await before();
  await expect.poll(() => element(target)).not.toBeNull();
  const sent = commands(page);
  // The page of before the loss stays while the read of the Project waits.
  page.server.hold(`GET ${P}`);
  await otherTabEdits();
  await expect.poll(() => page.server.isHeld(`GET ${P}`)).toBe(true);
  expect(line()).toBe(LINE);
  await act();
  page.server.release(`GET ${P}`);
  await expect.poll(() => page.server.answered.filter((name) => name === PROPOSAL_READ).length).toBeGreaterThan(1);
  await expect.poll(() => [page.shown().title, page.shown().editable])
    .toEqual([entry === "a click on another Chapter" ? "Chapter B" : "Chapter A", false]);
  await undoKey();
  const reads = () => page.server.answered.filter((name) => name === `GET ${P}/manuscript/tree`).length;
  const earlier = reads();
  // The open of after the loss can still run at the first return to the front.
  await expect.poll(() => { comesBack(); return reads(); }).toBeGreaterThan(earlier);
  expect(commands(page)).toEqual(sent);
});

it("ends a switch that waited for its Chapter, and shows that Chapter", async () => {
  const page = await openWorkspace();
  const sent = commands(page);
  page.server.hold(READ_B);
  await userEvent.click(page.button(CHAPTER_B));
  await expect.poll(() => page.server.isHeld(READ_B)).toBe(true);
  await otherTabEdits();
  await expect.poll(line).toBe(LINE);
  page.server.release(READ_B);
  await expect.poll(page.shown).toEqual({ title: "Chapter B", body: "Beta", editable: false, alert: undefined });
  expect(commands(page)).toEqual(sent);
});

it("exports from a read-only tab", async () => {
  await otherTabEdits();
  const name = `POST ${P}/manuscript/exports`;
  const page = await openWorkspace((server) => { server.routes.set(name, () => jsonResponse({}, 503)); }, { editable: false });
  await click("[data-export-entry]");
  await click("[data-export-start]");
  await expect.poll(() => commands(page).includes(name)).toBe(true);
  expect(new Set(commands(page))).toEqual(new Set([name]));
});

it("ends a ⌘Z that waited for a delete, which ends normally", async () => {
  const page = await openWorkspace((server) => {
    Object.assign(server, { deleteChapter: true, undoEdits: true, acceptEdits: true });
  });
  const sent = commands(page);
  const remove = `DELETE ${P}/chapters/${CHAPTER_C}`;
  page.server.holdAnswer(remove);
  await treeRow('[data-menu-row="delete"]', `[data-chapter-menu="${CHAPTER_C}"]`)();
  await click("[data-confirm-delete-chapter]");
  await expect.poll(() => page.server.isHeld(remove)).toBe(true);
  await undoKey();
  await otherTabEdits();
  await expect.poll(line).toBe(LINE);
  page.server.release(remove);
  await expect.poll(() => [page.shown(), element("[aria-busy]")]).toEqual(
    [{ title: "Chapter A", body: "Base", editable: false, alert: undefined }, null]);
  expect([commands(page), page.button(CHAPTER_C)]).toEqual([[...sent, remove], null]);
});

// A Block that two browsers changed has the two changes (ADR 0107).
it("ends a catch-up that ran, and keeps its text for the tab that takes the edit", async () => {
  const page = await openWorkspace((server) => { Object.assign(server, { acceptEdits: true, sessionBases: true, undoEdits: true }); });
  page.stopIdle();
  await page.typeAtEnd(" and more");
  page.server.editElsewhere(CHAPTER);
  page.server.hold(`GET ${P}`);
  await expect.poll(page.runIdle).toBe(true);
  await expect.poll(() => page.server.isHeld(`GET ${P}`)).toBe(true);
  const sent = commands(page);
  await otherTabEdits();
  await expect.poll(line).toBe(LINE);
  page.server.release(`GET ${P}`);
  await expect.poll(page.shown).toEqual({ title: "Chapter A", body: "Base~", editable: false, alert: undefined });
  expect(commands(page)).toEqual(sent);
  page.stopIdle(false);
  await click("[data-edit-here]");
  await expect.poll(() => page.server.texts[CHAPTER]!.body).toBe("Base~ and more");
});

it.each([["the read of the Chapter", `GET ${P}/chapters/${CHAPTER}`, 0], ["the creation of the Session", SESSION_CREATE, 1]] as const)(
  "stores no name of an Editor Session when another tab takes the edit during %s", async (_name, request, made) => {
    const page = await openWorkspace();
    const name = `active_session:${SCOPE.owner_user_id}:${PROJECT}`;
    localStorage.setItem(name, "");
    const before = commands(page).length;
    page.server.hold(request);
    const loads = page.reload();
    await expect.poll(() => page.server.isHeld(request)).toBe(true);
    await otherTabEdits();
    await expect.poll(() => editsProject(PROJECT)).toBe(false);
    page.server.release(request);
    await loads;
    expect([line(), page.shown().editable, commands(page).length, localStorage.getItem(name)])
      .toEqual([LINE, false, before + made, ""]);
  });

it("gives a message that waited for the save back to the message field", async () => {
  const page = await openWorkspace((server) => { Object.assign(server, { acceptEdits: true, assistance: true }); });
  page.server.holdAnswer(AUTHOR_EDITS);
  await page.typeAtEnd("!");
  await expect.poll(() => page.server.isHeld(AUTHOR_EDITS)).toBe(true);
  await click("[name=assistant-message]");
  await userEvent.keyboard("Write{Enter}");
  const field = () => element<HTMLTextAreaElement>("[name=assistant-message]");
  await expect.poll(() => field()?.value).toBe("");
  await otherTabEdits();
  await expect.poll(() => [line(), field()?.value, field()?.disabled]).toEqual([LINE, "Write", true]);
  page.server.release(AUTHOR_EDITS);
  await expect.poll(() => page.shown().editable).toBe(false);
  expect(page.server.requests).not.toContain(RUN_START);
});

it.each(["before the click", "in a read at the click", "during the open"])("goes to the Chapter that the author chose: %s", async (time) => {
  await otherTabEdits();
  const page = await openWorkspace((server) => { server.sessionBases = true; }, { editable: false });
  const choose = () => userEvent.click(page.button(CHAPTER_B));
  if (time !== "during the open") {
    if (time !== "before the click") page.server.hold(READ_B);
    await choose();
    await expect.poll(() => page.server.isHeld(READ_B) || page.shown().title === "Chapter B").toBe(true);
  }
  page.server.hold(`GET ${P}`);
  await click("[data-edit-here]");
  await expect.poll(() => page.server.isHeld(`GET ${P}`)).toBe(true);
  // The line stays until the page takes input.
  expect([line(), page.shown().editable, element<HTMLButtonElement>("[data-edit-here]")?.disabled]).toEqual([LINE, false, true]);
  if (time === "during the open") await choose();
  page.server.release(`GET ${P}`);
  if (time === "in a read at the click") page.server.release(READ_B);
  await expect.poll(page.ready).toEqual({ title: "Chapter B", body: "Beta", editable: true, alert: undefined });
  expect([line(), commands(page)]).toEqual([undefined, [SESSION_CREATE, SWITCH]]);
});

it.each([false, true])("gives the unsaved text to the tab that takes the edit, which saves it one time and then goes to its own Chapter; the save gets no answer: %s", async (lost) => {
  const page = await openWorkspace((server) => { Object.assign(server, { acceptEdits: true, sessionBases: true }); });
  page.stopIdle();
  await page.typeAtEnd(" and more");
  const before = commands(page).length;
  await otherTabEdits();
  await expect.poll(() => [line(), page.shown().editable]).toEqual([LINE, false]);
  await userEvent.click(page.button(CHAPTER_B));
  await expect.poll(() => page.shown().title).toBe("Chapter B");
  // The text is in the Journal, and the first tab sends nothing.
  page.runIdle();
  expect(commands(page).length).toBe(before);
  if (lost) page.server.refuse.add(AUTHOR_EDITS);
  page.stopIdle(false);
  await click("[data-edit-here]");
  await expect.poll(page.shown).toEqual(lost
    ? { title: "Chapter A", body: "Base and more", editable: true, alert: "无法切换章节：请先完成当前输入。" }
    : { title: "Chapter B", body: "Beta", editable: true, alert: undefined });
  const sent = commands(page).slice(before);
  expect([lost ? sent.filter((name) => name !== AUTHOR_EDITS) : sent, page.server.texts[CHAPTER]!.body])
    .toEqual(lost ? [[], "Base"] : [[AUTHOR_EDITS, SWITCH], "Base and more"]);
});

it("opens the Chapter of its address in a read-only tab", async () => {
  await otherTabEdits();
  const address = location.href;
  history.replaceState(null, "", `?chapter=${CHAPTER_B}`);
  try {
    const page = await openWorkspace(undefined, { editable: false });
    await expect.poll(page.shown).toEqual({ title: "Chapter B", body: "Beta", editable: false, alert: undefined });
    expect(commands(page)).toEqual([]);
  } finally {
    history.replaceState(null, "", address);
  }
});

it("takes no ⌘Z in a read-only Project with no Chapter, and reads it again at the return to the front", async () => {
  const page = await openWorkspace((server) => {
    for (const id of [CHAPTER, CHAPTER_B]) Reflect.deleteProperty(server.texts, id);
    server.moveTo(CHAPTER_C);
    Object.assign(server, { deleteChapter: true, undoEdits: true });
  });
  const deleted = page.server.texts[CHAPTER_C]!;
  await treeRow('[data-menu-row="delete"]', `[data-chapter-menu="${CHAPTER_C}"]`)();
  await click("[data-confirm-delete-chapter]");
  await expect.poll(() => element(".no-chapter-line")).not.toBeNull();
  await expect.poll(() => element("[aria-busy]")).toBeNull();
  // This press waits for a command of the tree, which ends normally.
  const volumes = `POST ${P}/volumes`;
  page.server.holdAnswer(volumes);
  await click("[data-add-chapter]");
  await click("[data-create-volume-action]");
  await userEvent.keyboard("New{Enter}");
  await expect.poll(() => page.server.isHeld(volumes)).toBe(true);
  await undoKey();
  const sent = commands(page);
  await otherTabEdits();
  await expect.poll(line).toBe(LINE);
  await undoKey();
  page.server.release(volumes);
  await expect.poll(() => element("[aria-busy]")).toBeNull();
  await undoKey();
  page.server.texts[CHAPTER_C] = deleted;
  page.server.moveTo(CHAPTER_C);
  // The open of after the loss can still run at the first return to the front.
  await expect.poll(() => {
    comesBack();
    return element(".no-chapter-line");
  }).toBeNull();
  await expect.poll(page.shown).toEqual({ title: "Chapter C", body: "Gamma", editable: false, alert: undefined });
  expect(commands(page)).toEqual(sent);
});
