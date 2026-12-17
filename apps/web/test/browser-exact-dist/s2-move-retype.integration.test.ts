import { afterEach, expect, it } from "vitest";

import { getChapter } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import {
  applyTrustedInput,
  recordFrameRequests,
  updateClientSessionCookie,
  updateClipboardPermission,
} from "../support/browser-command-client.ts";
import {
  focusManuscriptEnd,
  manuscriptBody,
  manuscriptEditor,
  MANUSCRIPT_EDITOR_SELECTOR,
} from "../support/manuscript-surface.ts";
import {
  appRoot,
  applicationWindow,
  closeApplicationFrame,
  destroyApplicationFrame,
  openApplicationFrame,
  openChapterEditor,
  waitSaved,
} from "../support/exact-dist-frame.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

afterEach(async () => {
  await closeApplicationFrame();
  await updateClientSessionCookie({ action: "clear" });
  await updateClipboardPermission({ action: "clear" });
  document.body.replaceChildren();
});

async function readRevision(frame: HTMLIFrameElement, projectId: string, chapterId: string) {
  const childWindow = applicationWindow(frame);
  const chapter = await getChapter({
    baseUrl: childWindow.location.origin,
    projectId,
    chapterId,
    fetchImpl: childWindow.fetch.bind(childWindow),
  });
  return chapter.chapter.current_revision;
}

function focusBlock(
  editor: HTMLElement,
  realm: Window & typeof globalThis,
  index: number,
): void {
  const block = editor.querySelectorAll("p, h1")[index];
  if (block === undefined) throw new Error("the Block is missing");
  editor.focus();
  const selection = realm.getSelection();
  if (selection === null) throw new Error("the manuscript selection is unavailable");
  const range = editor.ownerDocument.createRange();
  range.setStart(block, 0);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
  // The editor reads the new selection now, as after a click, and not after the next key.
  realm.document.dispatchEvent(new realm.Event("selectionchange"));
}

it("moves and retypes Blocks with stable identity and refuses copy as a move", async () => {
  const { frame, projectId, chapterId } = await openChapterEditor(
    "StoryOS exact-dist move and retype",
    "Move Retype Novel",
  );
  const root = appRoot(frame);
  const childWindow = applicationWindow(frame);
  const editor = manuscriptEditor(root, childWindow);
  const before = await readRevision(frame, projectId, chapterId);
  const leftId = before.blocks[0]?.manuscript_block_id;
  if (before.blocks.length !== 1 || leftId === undefined) {
    throw new Error("the starting Block is missing");
  }

  editor.focus();
  focusManuscriptEnd(editor, childWindow);
  await applyTrustedInput({ operation: "insert_text", text: "Hello" });
  await expect.poll(() => manuscriptBody(editor), { timeout: 10_000 }).toBe("Hello");
  await waitSaved(root, before.revision_id);
  const helloRevisionId = root.querySelector("[data-save-state]")
    ?.getAttribute("data-authoritative-revision-id") ?? "";

  await applyTrustedInput({ operation: "enter" });
  await expect.poll(() => editor.querySelectorAll("p, h1").length, { timeout: 10_000 }).toBe(2);
  await waitSaved(root, helloRevisionId);
  const splitRevisionId = root.querySelector("[data-save-state]")
    ?.getAttribute("data-authoritative-revision-id") ?? "";

  await applyTrustedInput({ operation: "insert_text", text: "World" });
  await expect.poll(() => manuscriptBody(editor), { timeout: 10_000 }).toBe("Hello\nWorld");
  await waitSaved(root, splitRevisionId);
  const split = await readRevision(frame, projectId, chapterId);
  const rightId = split.blocks[1]?.manuscript_block_id;
  expect(split.blocks.map((block) => block.manuscript_block_id)).toEqual([leftId, rightId]);
  expect(rightId).toMatch(UUID);
  expect(rightId).not.toBe(leftId);

  focusBlock(editor, childWindow, 1);
  await applyTrustedInput({ operation: "move_block_up" });
  await expect.poll(() => manuscriptBody(editor), { timeout: 10_000 }).toBe("World\nHello");
  await waitSaved(root, split.revision_id);
  const moved = await readRevision(frame, projectId, chapterId);
  expect(moved.blocks).toEqual([
    { manuscript_block_id: rightId, block_kind: "paragraph", text: "World" },
    { manuscript_block_id: leftId, block_kind: "paragraph", text: "Hello" },
  ]);

  await updateClipboardPermission({ action: "grant" });
  await childWindow.navigator.clipboard.writeText("Copied\nExtra");
  focusManuscriptEnd(editor, childWindow);
  await applyTrustedInput({ operation: "paste" });
  await expect.poll(() => manuscriptBody(editor), { timeout: 10_000 })
    .toBe("World\nHelloCopied\nExtra");
  await waitSaved(root, moved.revision_id);
  const pasted = await readRevision(frame, projectId, chapterId);
  const copiedId = pasted.blocks[2]?.manuscript_block_id;
  expect(pasted.blocks).toEqual([
    { manuscript_block_id: rightId, block_kind: "paragraph", text: "World" },
    { manuscript_block_id: leftId, block_kind: "paragraph", text: "HelloCopied" },
    { manuscript_block_id: copiedId, block_kind: "paragraph", text: "Extra" },
  ]);
  expect(copiedId).toMatch(UUID);
  expect(copiedId).not.toBe(leftId);
  expect(copiedId).not.toBe(rightId);

  focusBlock(editor, childWindow, 0);
  await applyTrustedInput({ operation: "retype_block" });
  await expect.poll(() => editor.getAttribute("data-manuscript-block-kinds"), { timeout: 10_000 })
    .toBe("heading paragraph paragraph");
  await waitSaved(root, pasted.revision_id);
  const retyped = await readRevision(frame, projectId, chapterId);
  expect(retyped.blocks).toEqual([
    { manuscript_block_id: rightId, block_kind: "heading", text: "World" },
    { manuscript_block_id: leftId, block_kind: "paragraph", text: "HelloCopied" },
    { manuscript_block_id: copiedId, block_kind: "paragraph", text: "Extra" },
  ]);

  await destroyApplicationFrame(frame);
  const reopened = await openApplicationFrame(
    "StoryOS exact-dist move and retype reload",
    `/projects/${projectId}`,
  );
  await expect.poll(() => {
    const nextRoot = reopened.contentDocument?.querySelector("#app");
    return nextRoot?.getAttribute("data-boot-state") === "project-ready"
      && nextRoot.querySelector(MANUSCRIPT_EDITOR_SELECTOR) !== null;
  }, { timeout: 10_000 }).toBe(true);
  const reopenedEditor = manuscriptEditor(appRoot(reopened), applicationWindow(reopened));
  await expect.poll(() => reopenedEditor.getAttribute("data-manuscript-block-kinds"))
    .toBe("heading paragraph paragraph");
  expect(manuscriptBody(reopenedEditor)).toBe("World\nHelloCopied\nExtra");
  const reopenedRevision = await readRevision(reopened, projectId, chapterId);
  expect(reopenedRevision.blocks).toEqual([
    { manuscript_block_id: rightId, block_kind: "heading", text: "World" },
    { manuscript_block_id: leftId, block_kind: "paragraph", text: "HelloCopied" },
    { manuscript_block_id: copiedId, block_kind: "paragraph", text: "Extra" },
  ]);
});

/** Opens the menu of the Block at `index` from its handle, and chooses the row of `action`. */
async function chooseFromHandle(root: Element, realm: Window & typeof globalThis, editor: HTMLElement, index: number,
  action: string): Promise<void> {
  const block = editor.querySelectorAll<HTMLElement>(":scope > :is(p, h1)")[index];
  if (block === undefined) throw new Error("the Block is missing");
  // The handle shows only for a first line in the view of the small frame.
  block.scrollIntoView({ block: "center" });
  const box = block.getBoundingClientRect();
  block.dispatchEvent(new realm.PointerEvent("pointermove", { bubbles: true, clientX: box.left + 20,
    clientY: box.top + 6 }));
  const handle = `[data-paragraph-handle="${block.dataset.id}"]`;
  await expect.poll(() => root.querySelector(handle)).not.toBeNull();
  root.querySelector<HTMLElement>(handle)!.click();
  const row = `[data-paragraph-menu] [data-paragraph-action="${action}"]`;
  await expect.poll(() => root.querySelector(row)).not.toBeNull();
  root.querySelector<HTMLElement>(row)!.click();
}

/**
 * A paragraph menu in the Chapter: `step` chooses a row, waits for the save, reads the stored Blocks, presses Undo, and
 * reads them again. `local` is true when the editor shows the stored Blocks, so the local path gives the same Blocks as
 * the Server.
 */
function paragraphMenu(frame: HTMLIFrameElement, projectId: string, chapterId: string, revision: string) {
  const root = appRoot(frame);
  const realm = applicationWindow(frame);
  const editor = manuscriptEditor(root, realm);
  let ids: string[] = [];
  const stored = async () => (await readRevision(frame, projectId, chapterId)).blocks;
  const shape = (blocks: Awaited<ReturnType<typeof stored>>) => blocks.map((block) =>
    `${ids.indexOf(block.manuscript_block_id)}:${block.block_kind}:${block.text}`);
  const local = (blocks: Awaited<ReturnType<typeof stored>>) =>
    editor.getAttribute("data-manuscript-block-ids") === blocks.map((block) => block.manuscript_block_id).join(" ")
    && editor.getAttribute("data-manuscript-block-kinds") === blocks.map((block) => block.block_kind).join(" ")
    && manuscriptBody(editor) === blocks.map((block) => block.text).join("\n");
  return {
    editor, realm,
    /** Waits for the save of the edits before, and takes the stored Blocks as the start. */
    async begin() {
      revision = await waitSaved(root, revision);
      ids = (await stored()).map((block) => block.manuscript_block_id);
    },
    async step(index: number, action: string) {
      await recordFrameRequests({ action: "start" });
      await chooseFromHandle(root, realm, editor, index, action);
      revision = await waitSaved(root, revision);
      const requests = await recordFrameRequests({ action: "read" });
      const after = await stored();
      const afterLocal = local(after);
      await applyTrustedInput({ operation: "undo_latest_author_action" });
      revision = await waitSaved(root, revision);
      // The Undo ends after the editor shows the Blocks of the Server again, which puts the caret in the last Block.
      await expect.poll(() => root.querySelector("[data-save-state]")?.textContent?.includes("正在撤销"),
        { timeout: 10_000 }).toBe(false);
      const undone = await stored();
      return { edits: requests.filter((request) =>
        request === `POST /api/v1/projects/${projectId}/manuscript/author-edits`).length, after: shape(after),
      undone: shape(undone), local: afterLocal && local(undone) };
    },
  };
}

it("does each row of the paragraph menu as one Author Edit, and one Undo takes it back", async () => {
  const { frame, projectId, chapterId } = await openChapterEditor(
    "StoryOS exact-dist paragraph menu",
    "Paragraph Menu Novel",
  );
  const menu = paragraphMenu(frame, projectId, chapterId, (await readRevision(frame, projectId, chapterId)).revision_id);
  menu.editor.focus();
  focusManuscriptEnd(menu.editor, menu.realm);
  for (const [index, text] of ["标题", "乙", "丙"].entries()) {
    if (index > 0) await applyTrustedInput({ operation: "enter" });
    await applyTrustedInput({ operation: "insert_text", text });
  }
  await expect.poll(() => manuscriptBody(menu.editor), { timeout: 10_000 }).toBe("标题\n乙\n丙");
  await menu.begin();
  focusBlock(menu.editor, menu.realm, 0);
  await applyTrustedInput({ operation: "retype_block" });
  await menu.begin();
  const undone = ["0:heading:标题", "1:paragraph:乙", "2:paragraph:丙"];
  expect({
    retype: await menu.step(1, "retype"),
    down: await menu.step(1, "down"),
    deleteMiddle: await menu.step(1, "delete"),
    deleteFirst: await menu.step(0, "delete"),
  }).toEqual({
    retype: { edits: 1, after: ["0:heading:标题", "1:heading:乙", "2:paragraph:丙"], undone, local: true },
    down: { edits: 1, after: ["0:heading:标题", "2:paragraph:丙", "1:paragraph:乙"], undone, local: true },
    deleteMiddle: { edits: 1, after: ["0:heading:标题", "2:paragraph:丙"], undone, local: true },
    // The first Block keeps its identity, with the text and the kind of the second Block.
    deleteFirst: { edits: 1, after: ["0:paragraph:乙", "2:paragraph:丙"], undone, local: true },
  });
}, 120_000);

it("keeps 删除段落 as its own Undo step when the author types at once after it", async () => {
  const { frame, projectId, chapterId } = await openChapterEditor(
    "StoryOS exact-dist paragraph menu then typing",
    "Paragraph Menu Typing Novel",
  );
  const menu = paragraphMenu(frame, projectId, chapterId, (await readRevision(frame, projectId, chapterId)).revision_id);
  menu.editor.focus();
  focusManuscriptEnd(menu.editor, menu.realm);
  for (const [index, text] of ["甲", "乙", "丙"].entries()) {
    if (index > 0) await applyTrustedInput({ operation: "enter" });
    await applyTrustedInput({ operation: "insert_text", text });
  }
  await expect.poll(() => manuscriptBody(menu.editor), { timeout: 10_000 }).toBe("甲\n乙\n丙");
  await menu.begin();
  // The letter comes at once after the delete, at the caret at the start of the next Block.
  await chooseFromHandle(appRoot(frame), menu.realm, menu.editor, 1, "delete");
  await applyTrustedInput({ operation: "insert_text", text: "x" });
  await expect.poll(() => manuscriptBody(menu.editor), { timeout: 10_000 }).toBe("甲\nx丙");
  await menu.begin();
  const texts = async () => (await readRevision(frame, projectId, chapterId)).blocks.map((block) => block.text);
  const typed = await texts();
  await applyTrustedInput({ operation: "undo_latest_author_action" });
  await expect.poll(texts, { timeout: 10_000 }).toEqual(["甲", "丙"]);
  await applyTrustedInput({ operation: "undo_latest_author_action" });
  await expect.poll(texts, { timeout: 10_000 }).toEqual(["甲", "乙", "丙"]);
  expect(typed).toEqual(["甲", "x丙"]);
}, 120_000);

it("saves 删除段落 on the first Block when no text changes: two empty Blocks, and two Blocks with equal text", async () => {
  const { frame, projectId, chapterId } = await openChapterEditor(
    "StoryOS exact-dist paragraph menu with no text change",
    "Paragraph Menu Equal Novel",
  );
  const menu = paragraphMenu(frame, projectId, chapterId, (await readRevision(frame, projectId, chapterId)).revision_id);
  menu.editor.focus();
  focusManuscriptEnd(menu.editor, menu.realm);
  await applyTrustedInput({ operation: "enter" });
  await expect.poll(() => menu.editor.querySelectorAll("p, h1").length, { timeout: 10_000 }).toBe(2);
  await menu.begin();
  focusBlock(menu.editor, menu.realm, 0);
  await applyTrustedInput({ operation: "retype_block" });
  await menu.begin();
  const empty = await menu.step(0, "delete");
  focusBlock(menu.editor, menu.realm, 0);
  await applyTrustedInput({ operation: "insert_text", text: "甲" });
  focusBlock(menu.editor, menu.realm, 1);
  await applyTrustedInput({ operation: "insert_text", text: "甲" });
  await expect.poll(() => manuscriptBody(menu.editor), { timeout: 10_000 }).toBe("甲\n甲");
  await menu.begin();
  expect({ empty, equal: await menu.step(0, "delete") }).toEqual({
    empty: { edits: 1, after: ["0:paragraph:"], undone: ["0:heading:", "1:paragraph:"], local: true },
    equal: { edits: 1, after: ["0:paragraph:甲"], undone: ["0:heading:甲", "1:paragraph:甲"], local: true },
  });
}, 120_000);
