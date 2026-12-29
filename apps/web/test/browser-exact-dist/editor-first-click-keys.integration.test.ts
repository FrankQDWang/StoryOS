import { afterEach, expect, it } from "vitest";

import { getChapter } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import {
  applyTrustedInput,
  recordFrameRequests,
  updateClientSessionCookie,
  updateClipboardPermission,
} from "../support/browser-command-client.ts";
import { focusManuscriptEnd, manuscriptBody, manuscriptEditor } from "../support/manuscript-surface.ts";
import {
  appRoot,
  applicationWindow,
  chapterButton,
  closeApplicationFrame,
  makeCurrent,
  openApplicationFrame,
  openProjectWithChapters,
  reloadProject,
  typeIntoCurrent,
  waitSaved,
} from "../support/exact-dist-frame.ts";

afterEach(async () => {
  await closeApplicationFrame();
  await updateClientSessionCookie({ action: "clear" });
  await updateClipboardPermission({ action: "clear" });
  document.body.replaceChildren();
});

async function storedBlocks(frame: HTMLIFrameElement, projectId: string, chapterId: string) {
  const realm = applicationWindow(frame);
  const chapter = await getChapter({ baseUrl: realm.location.origin, projectId, chapterId,
    fetchImpl: realm.fetch.bind(realm) });
  return chapter.chapter.current_revision.blocks;
}

/** Types the paragraphs at the end of the Current Chapter, one Enter between two of them. The first can be empty. */
async function typeParagraphs(frame: HTMLIFrameElement, paragraphs: readonly string[]): Promise<void> {
  for (const [index, text] of paragraphs.entries()) {
    if (index > 0) await applyTrustedInput({ operation: "enter" });
    else focusManuscriptEnd(manuscriptEditor(appRoot(frame), applicationWindow(frame)), applicationWindow(frame));
    if (text !== "") await typeIntoCurrent(frame, text, paragraphs.slice(0, index + 1).join("\n"));
  }
}

/** In the frame of 300 x 150 px, the end of the text is outside the window at the left end of its scroll. */
function showBlockEnd(frame: HTMLIFrameElement, block: number): void {
  manuscriptEditor(appRoot(frame), applicationWindow(frame)).querySelectorAll(":scope > :is(p, h1)")[block]
    ?.scrollIntoView({ block: "center", inline: "end" });
}

/**
 * Holds the selection reports of the page from the click to the key. The editor reads a click from the selection report
 * of the browser, which can come after a key that comes at once (#1914). The hold makes this order certain.
 */
async function clickBlockAndPress(frame: HTMLIFrameElement, place: "end" | "start", block: number,
  key: "backspace" | "delete" | "enter" | "move_block_down" | "move_block_up" | "paragraph_menu" | "retype_block")
  : Promise<void> {
  if (place === "end") showBlockEnd(frame, block);
  const realm = applicationWindow(frame);
  const hold = (event: Event) => { event.stopImmediatePropagation(); };
  realm.addEventListener("selectionchange", hold, true);
  try {
    await applyTrustedInput({ operation: place === "end" ? "click_block_end" : "click_block_start", block, key });
  } finally {
    realm.removeEventListener("selectionchange", hold, true);
    realm.document.dispatchEvent(new realm.Event("selectionchange"));
  }
}

/** Focuses the editor and puts the selection of the page from `from` to `to`, each a block index and an offset. */
function selectInEditor(frame: HTMLIFrameElement, from: readonly [number, number], to = from): void {
  const realm = applicationWindow(frame);
  const editor = manuscriptEditor(appRoot(frame), realm);
  const point = ([block, offset]: readonly [number, number]) => {
    const element = editor.querySelectorAll(":scope > p, :scope > h1")[block];
    if (element?.firstChild == null) throw new Error("the block has no text");
    return [element.firstChild, offset] as const;
  };
  editor.focus();
  realm.getSelection()?.setBaseAndExtent(...point(from), ...point(to));
  realm.document.dispatchEvent(new realm.Event("selectionchange"));
}

/**
 * Makes `away` and then `back` the Current Chapter. A Chapter opens at the last place of the author with the focus, so
 * the caret goes to the start of the text before, and the editor of `back` loses the focus after. Its selection is then
 * at the start of the Chapter. Returns the saved revision.
 */
async function reopenWithNoFocus(frame: HTMLIFrameElement, away: string, back: string): Promise<string> {
  const realm = applicationWindow(frame);
  const editor = manuscriptEditor(appRoot(frame), realm);
  editor.focus();
  realm.getSelection()?.setPosition(editor.querySelector(":scope > :is(p, h1)"), 0);
  realm.document.dispatchEvent(new realm.Event("selectionchange"));
  await makeCurrent(frame, away, "Chapter B");
  await makeCurrent(frame, back, "Chapter A");
  await expect.poll(() => realm.document.activeElement).toBe(manuscriptEditor(appRoot(frame), realm));
  manuscriptEditor(appRoot(frame), realm).blur();
  expect(frame.contentDocument?.activeElement?.closest("[data-manuscript-editor]") ?? null).toBe(null);
  return waitSaved(appRoot(frame));
}

/** The number of Author Edit requests in the recorded requests of the frame. */
function authorEditCount(requests: readonly string[], projectId: string): number {
  return requests.filter((request) => request === `POST /api/v1/projects/${projectId}/manuscript/author-edits`).length;
}

/** The text and the kinds of the editor and the stored blocks of the Chapter, after a new load. */
async function reloadedChapter(frame: HTMLIFrameElement, projectId: string, chapterId: string) {
  const loaded = await reloadProject(frame, projectId);
  const editor = manuscriptEditor(loaded, applicationWindow(frame));
  return { body: manuscriptBody(editor), kinds: editor.getAttribute("data-manuscript-block-kinds"),
    stored: (await storedBlocks(frame, projectId, chapterId)).map(({ block_kind, text }) => [block_kind, text]) };
}

function savedRevision(frame: HTMLIFrameElement): string {
  return appRoot(frame).querySelector("[data-save-state]")?.getAttribute("data-authoritative-revision-id") ?? "";
}

it("moves and retypes the block that has the caret, right after the first click into an editor with no focus (#1914)", {
  timeout: 120_000,
}, async () => {
  const frame = await openApplicationFrame("Editor first click keys");
  const projectId = await openProjectWithChapters(frame, "Editor first click keys", ["Chapter A", "Chapter B"]);
  const root = () => appRoot(frame);
  const [chapterA = "", chapterB = ""] = ["Chapter A", "Chapter B"]
    .map((title) => chapterButton(root(), title)?.getAttribute("data-chapter-id") ?? "");
  await typeParagraphs(frame, ["甲段。", "乙段。", "丙段。"]);
  const switchAwayAndBack = () => reopenWithNoFocus(frame, chapterB, chapterA);
  // The proof of the stored text reads it after a new load.
  const reloaded = () => reloadedChapter(frame, projectId, chapterA);

  // The last block cannot move down, so the key changes nothing. The typed text after it shows where the caret is.
  const opened = await switchAwayAndBack();
  await clickBlockAndPress(frame, "end", 2, "move_block_down");
  await applyTrustedInput({ operation: "insert_text", text: "!" });
  await waitSaved(root(), opened);
  expect(await reloaded()).toEqual({ body: "甲段。\n乙段。\n丙段。!", kinds: "paragraph paragraph paragraph",
    stored: [["paragraph", "甲段。"], ["paragraph", "乙段。"], ["paragraph", "丙段。!"]] });

  const moving = await switchAwayAndBack();
  await clickBlockAndPress(frame, "end", 2, "move_block_up");
  await waitSaved(root(), moving);
  expect(await reloaded()).toEqual({ body: "甲段。\n丙段。!\n乙段。", kinds: "paragraph paragraph paragraph",
    stored: [["paragraph", "甲段。"], ["paragraph", "丙段。!"], ["paragraph", "乙段。"]] });

  // The caret stays in the retyped block, so the typed text after the key goes to its end.
  const reopened = await switchAwayAndBack();
  await clickBlockAndPress(frame, "end", 2, "retype_block");
  const retyped = await waitSaved(root(), reopened);
  await applyTrustedInput({ operation: "insert_text", text: "?" });
  await waitSaved(root(), retyped);
  expect(await reloaded()).toEqual({ body: "甲段。\n丙段。!\n乙段。?", kinds: "paragraph paragraph heading",
    stored: [["paragraph", "甲段。"], ["paragraph", "丙段。!"], ["heading", "乙段。?"]] });
});

it("opens with ⌘/ the paragraph menu of the clicked block, right after the first click into an editor with no focus", {
  timeout: 120_000,
}, async () => {
  const frame = await openApplicationFrame("Editor first click menu");
  await openProjectWithChapters(frame, "Editor first click menu", ["Chapter A", "Chapter B"]);
  const root = () => appRoot(frame);
  const [chapterA = "", chapterB = ""] = ["Chapter A", "Chapter B"]
    .map((title) => chapterButton(root(), title)?.getAttribute("data-chapter-id") ?? "");
  await typeParagraphs(frame, ["甲段。", "乙段。", "丙段。"]);
  await reopenWithNoFocus(frame, chapterB, chapterA);
  // The editor has its caret at the start of the first block. The click goes to the second block.
  await clickBlockAndPress(frame, "end", 1, "paragraph_menu");
  const editor = manuscriptEditor(root(), applicationWindow(frame));
  const handle = () => root().querySelector("[data-paragraph-handle]")?.getAttribute("data-paragraph-handle");
  await expect.poll(() => root().querySelector("[data-paragraph-menu]") !== null).toBe(true);
  expect(handle()).toBe(editor.getAttribute("data-manuscript-block-ids")?.split(" ")[1]);
});

it("removes the selected text of the Chapter with Backspace after a select-all, as one Author Edit (#2015)", {
  timeout: 120_000,
}, async () => {
  const frame = await openApplicationFrame("Editor select-all Backspace");
  const projectId = await openProjectWithChapters(frame, "Editor select-all Backspace", ["Chapter A"]);
  const root = () => appRoot(frame);
  const chapterA = chapterButton(root(), "Chapter A")?.getAttribute("data-chapter-id") ?? "";
  const revision = () => root().querySelector("[data-save-state]")?.getAttribute("data-authoritative-revision-id") ?? "";
  await typeIntoCurrent(frame, "甲段。");
  const typed = revision();
  await applyTrustedInput({ operation: "enter" });
  const split = await waitSaved(root(), typed);
  const [first, second] = await storedBlocks(frame, projectId, chapterA);
  expect([first?.text, second?.text]).toEqual(["甲段。", ""]);

  /** Clicks at the end of the block `block`, presses `Cmd+A` and Backspace, and reads the result after a new load. */
  const clearAll = async (block: number, saved: string) => {
    await recordFrameRequests({ action: "start" });
    showBlockEnd(frame, block);
    await applyTrustedInput({ operation: "click_block_end", block, key: "select_all" });
    await applyTrustedInput({ operation: "backspace" });
    await expect.poll(() => manuscriptBody(manuscriptEditor(root(), applicationWindow(frame))), { timeout: 10_000 })
      .toBe("");
    await waitSaved(root(), saved);
    const requests = await recordFrameRequests({ action: "read" });
    const reloaded = await reloadProject(frame, projectId);
    return { body: manuscriptBody(manuscriptEditor(reloaded, applicationWindow(frame))),
      authorEdits: authorEditCount(requests, projectId),
      stored: await storedBlocks(frame, projectId, chapterA) };
  };
  expect(await clearAll(0, split)).toEqual({ body: "", authorEdits: 1, stored: [{ ...first, text: "" }] });

  // The first block and the last block are empty.
  focusManuscriptEnd(manuscriptEditor(root(), applicationWindow(frame)), applicationWindow(frame));
  await applyTrustedInput({ operation: "enter" });
  await typeIntoCurrent(frame, "正文", "\n正文");
  const typedText = revision();
  await applyTrustedInput({ operation: "enter" });
  const three = await waitSaved(root(), typedText);
  expect((await storedBlocks(frame, projectId, chapterA)).map(({ text }) => text)).toEqual(["", "正文", ""]);
  expect(await clearAll(1, three)).toEqual({ body: "", authorEdits: 1, stored: [{ ...first, text: "" }] });
});

// After `reopenWithNoFocus`, the selection of the editor is at the start of the Chapter. The keys that act there differ from
// the keys that act at the clicked place. Delete differs only when the first block is empty.
it.each([
  { key: "enter" as const, paragraphs: ["一甲", "二乙", "三丙"], block: 1, body: "一甲\n二乙\n\n三丙" },
  { key: "backspace" as const, paragraphs: ["一甲", "二乙", "三丙"], block: 1, body: "一甲\n二\n三丙" },
  { key: "delete" as const, paragraphs: ["", "二乙", "三丙"], block: 1, body: "\n二乙三丙" },
])("acts at the clicked place with $key right after the first click into an editor with no focus (#2019)", {
  timeout: 120_000,
}, async ({ key, paragraphs, block, body }) => {
  const frame = await openApplicationFrame("Editor first click edit keys");
  const projectId = await openProjectWithChapters(frame, "Editor first click edit keys", ["Chapter A", "Chapter B"]);
  const [chapterA = "", chapterB = ""] = ["Chapter A", "Chapter B"]
    .map((title) => chapterButton(appRoot(frame), title)?.getAttribute("data-chapter-id") ?? "");
  await typeParagraphs(frame, paragraphs);

  const opened = await reopenWithNoFocus(frame, chapterB, chapterA);
  await clickBlockAndPress(frame, "end", block, key);
  await waitSaved(appRoot(frame), opened);

  const texts = body.split("\n");
  expect(await reloadedChapter(frame, projectId, chapterA)).toEqual({ body,
    kinds: texts.map(() => "paragraph").join(" "), stored: texts.map((text) => ["paragraph", text]) });
});

it("keeps the caret at its place in the moved block after a move key (#2019)", { timeout: 120_000 }, async () => {
  const frame = await openApplicationFrame("Editor move caret");
  const projectId = await openProjectWithChapters(frame, "Editor move caret", ["Chapter A"]);
  const chapterA = chapterButton(appRoot(frame), "Chapter A")?.getAttribute("data-chapter-id") ?? "";
  await typeParagraphs(frame, ["一甲", "二乙", "三丙"]);

  // The typed text after the key shows where the caret is.
  for (const [key, text] of [["move_block_up", "!"], ["move_block_down", "?"]] as const) {
    selectInEditor(frame, [1, 1]);
    const before = savedRevision(frame);
    await applyTrustedInput({ operation: key });
    const moved = await waitSaved(appRoot(frame), before);
    await applyTrustedInput({ operation: "insert_text", text });
    await waitSaved(appRoot(frame), moved);
  }

  expect(await reloadedChapter(frame, projectId, chapterA)).toEqual({ body: "二!乙\n三丙\n一?甲",
    kinds: "paragraph paragraph paragraph",
    stored: [["paragraph", "二!乙"], ["paragraph", "三丙"], ["paragraph", "一?甲"]] });
});

it("removes a selection from the start of a block into a later block with Backspace, Delete, and cut, as one Author Edit each (#2018)", {
  timeout: 120_000,
}, async () => {
  const frame = await openApplicationFrame("Editor delete from block start");
  const projectId = await openProjectWithChapters(frame, "Editor delete from block start", ["Chapter A"]);
  const root = () => appRoot(frame);
  const chapterA = chapterButton(root(), "Chapter A")?.getAttribute("data-chapter-id") ?? "";
  await typeParagraphs(frame, ["一甲", "二乙", "三丙", "四丁", "五戊", "六己"]);
  // The block after the start of the first selection is a heading, so the result shows the kind that stays.
  selectInEditor(frame, [2, 1]);
  const typed = savedRevision(frame);
  await applyTrustedInput({ operation: "retype_block" });
  await waitSaved(root(), typed);
  const [first, second, , fourth, fifth, sixth] = await storedBlocks(frame, projectId, chapterA);
  await updateClipboardPermission({ action: "grant" });

  /** Selects from `from` to `to`, removes the selection with `key`, and reads the result after a new load. */
  const removeSelection = async (from: readonly [number, number], to: readonly [number, number],
    key: "backspace" | "cut" | "delete") => {
    const saved = savedRevision(frame);
    await recordFrameRequests({ action: "start" });
    selectInEditor(frame, from, to);
    await applyTrustedInput({ operation: key });
    await waitSaved(root(), saved);
    const requests = await recordFrameRequests({ action: "read" });
    const loaded = await reloadProject(frame, projectId);
    return { body: manuscriptBody(manuscriptEditor(loaded, applicationWindow(frame))),
      authorEdits: authorEditCount(requests, projectId),
      stored: await storedBlocks(frame, projectId, chapterA) };
  };

  expect(await removeSelection([1, 0], [2, 1], "backspace")).toEqual({ body: "一甲\n丙\n四丁\n五戊\n六己", authorEdits: 1,
    stored: [first, { ...second, text: "丙" }, fourth, fifth, sixth] });
  expect(await removeSelection([2, 0], [3, 1], "delete")).toEqual({ body: "一甲\n丙\n戊\n六己", authorEdits: 1,
    stored: [first, { ...second, text: "丙" }, { ...fourth, text: "戊" }, sixth] });
  expect(await removeSelection([0, 0], [3, 1], "cut")).toEqual({ body: "己", authorEdits: 1,
    stored: [{ ...first, text: "己" }] });
});

/**
 * Makes the paragraph `block` flush with Backspace at its start. Backspace at the start of an indented paragraph makes
 * it flush, and only the next Backspace joins (ADR 0126).
 */
async function makeFlush(frame: HTMLIFrameElement, block: number) {
  const typed = savedRevision(frame);
  await applyTrustedInput({ operation: "click_block_start", block, key: "backspace" });
  await waitSaved(appRoot(frame), typed);
  expect(manuscriptEditor(appRoot(frame), applicationWindow(frame)).querySelectorAll(":scope > :is(p, h1)")[block]
    ?.getAttribute("data-first-line")).toBe("flush");
}

// The default join of the editor removes an empty first block, and the next block keeps its identity. The first block
// must keep its identity and kind (#2021, ADR 0017).
it.each([
  { key: "delete" as const, block: 0, kind: "paragraph" },
  { key: "backspace" as const, block: 1, kind: "paragraph" },
  { key: "delete" as const, block: 0, kind: "heading" },
  { key: "backspace" as const, block: 1, kind: "heading" },
])("joins the next block into an empty first $kind with $key right after the first click, as one Author Edit (#2021)", {
  timeout: 120_000,
}, async ({ key, block, kind }) => {
  const frame = await openApplicationFrame("Editor empty first block");
  const projectId = await openProjectWithChapters(frame, "Editor empty first block", ["Chapter A", "Chapter B"]);
  const root = () => appRoot(frame);
  const [chapterA = "", chapterB = ""] = ["Chapter A", "Chapter B"]
    .map((title) => chapterButton(root(), title)?.getAttribute("data-chapter-id") ?? "");
  await typeParagraphs(frame, ["", "一甲", "二乙"]);
  if (kind === "heading") {
    const typed = savedRevision(frame);
    await applyTrustedInput({ operation: "click_block_start", block: 0, key: "retype_block" });
    await waitSaved(root(), typed);
  }
  if (key === "backspace") await makeFlush(frame, block);
  const blocks = () => storedBlocks(frame, projectId, chapterA);
  const [first, second, third] = await blocks();
  expect([first?.block_kind, first?.text, second?.text, third?.text]).toEqual([kind, "", "一甲", "二乙"]);

  const opened = await reopenWithNoFocus(frame, chapterB, chapterA);
  await recordFrameRequests({ action: "start" });
  await clickBlockAndPress(frame, "start", block, key);
  const joined = await waitSaved(root(), opened);
  expect(authorEditCount(await recordFrameRequests({ action: "read" }), projectId)).toBe(1);
  expect(await reloadedChapter(frame, projectId, chapterA)).toEqual({ body: "一甲\n二乙", kinds: `${kind} paragraph`,
    stored: [[kind, "一甲"], ["paragraph", "二乙"]] });
  expect(await blocks()).toEqual([{ ...first, text: "一甲" }, third]);

  focusManuscriptEnd(manuscriptEditor(root(), applicationWindow(frame)), applicationWindow(frame));
  await applyTrustedInput({ operation: "undo_latest_author_action" });
  const undone = await waitSaved(root(), joined);
  expect(await blocks()).toEqual([first, second, third]);

  // The typed text after the key shows that the caret is at the start of 一甲. In the frame of 300 x 150 px, the
  // status line at the bottom of the panel covers the last lines, so the Block of the click goes to the middle first.
  manuscriptEditor(root(), applicationWindow(frame)).querySelectorAll(":scope > :is(p, h1)")[block]
    ?.scrollIntoView({ block: "center" });
  await clickBlockAndPress(frame, "start", block, key);
  const again = await waitSaved(root(), undone);
  await applyTrustedInput({ operation: "insert_text", text: "!" });
  await waitSaved(root(), again);
  expect(await reloadedChapter(frame, projectId, chapterA)).toEqual({ body: "!一甲\n二乙", kinds: `${kind} paragraph`,
    stored: [[kind, "!一甲"], ["paragraph", "二乙"]] });
  expect(await blocks()).toEqual([{ ...first, text: "!一甲" }, third]);
});

it.each([
  { key: "delete" as const, block: 1 },
  { key: "backspace" as const, block: 2 },
])("removes an empty block after another block with one $key, as before (#2021)", {
  timeout: 120_000,
}, async ({ key, block }) => {
  const frame = await openApplicationFrame("Editor empty middle block");
  const projectId = await openProjectWithChapters(frame, "Editor empty middle block", ["Chapter A"]);
  const chapterA = chapterButton(appRoot(frame), "Chapter A")?.getAttribute("data-chapter-id") ?? "";
  await typeParagraphs(frame, ["一甲", "", "二乙"]);
  if (key === "backspace") await makeFlush(frame, block);
  const typed = savedRevision(frame);
  await recordFrameRequests({ action: "start" });
  await applyTrustedInput({ operation: "click_block_start", block, key });
  await waitSaved(appRoot(frame), typed);
  expect(authorEditCount(await recordFrameRequests({ action: "read" }), projectId)).toBe(1);
  expect(await reloadedChapter(frame, projectId, chapterA)).toEqual({ body: "一甲\n二乙", kinds: "paragraph paragraph",
    stored: [["paragraph", "一甲"], ["paragraph", "二乙"]] });
});
