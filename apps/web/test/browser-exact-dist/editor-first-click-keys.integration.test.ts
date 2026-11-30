import { afterEach, expect, it } from "vitest";

import { getChapter } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { applyTrustedInput, recordFrameRequests, updateClientSessionCookie } from "../support/browser-command-client.ts";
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
  document.body.replaceChildren();
});

async function storedBlocks(frame: HTMLIFrameElement, projectId: string, chapterId: string) {
  const realm = applicationWindow(frame);
  const chapter = await getChapter({ baseUrl: realm.location.origin, projectId, chapterId,
    fetchImpl: realm.fetch.bind(realm) });
  return chapter.chapter.current_revision.blocks;
}

/** Types the paragraphs at the end of the Current Chapter, one Enter between two of them. */
async function typeParagraphs(frame: HTMLIFrameElement, paragraphs: readonly string[]): Promise<void> {
  for (const [index, text] of paragraphs.entries()) {
    if (index > 0) await applyTrustedInput({ operation: "enter" });
    await typeIntoCurrent(frame, text, paragraphs.slice(0, index + 1).join("\n"));
  }
}

/**
 * Holds the selection reports of the page from the click to the key. The editor reads a click from the selection report
 * of the browser, which can come after a key that comes at once (#1914). The hold makes this order certain.
 */
async function clickBlockEndAndPress(frame: HTMLIFrameElement, block: number,
  key: "move_block_down" | "move_block_up" | "retype_block"): Promise<void> {
  const realm = applicationWindow(frame);
  const hold = (event: Event) => { event.stopImmediatePropagation(); };
  realm.addEventListener("selectionchange", hold, true);
  try {
    await applyTrustedInput({ operation: "click_block_end", block, key });
  } finally {
    realm.removeEventListener("selectionchange", hold, true);
    realm.document.dispatchEvent(new realm.Event("selectionchange"));
  }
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

  const switchAwayAndBack = async () => {
    await makeCurrent(frame, chapterB, "Chapter B");
    await makeCurrent(frame, chapterA, "Chapter A");
    expect(frame.contentDocument?.activeElement?.closest("[data-manuscript-editor]") ?? null).toBe(null);
    return waitSaved(root());
  };

  // The proof of the stored text reads it after a new load.
  const reloaded = async () => {
    const loaded = await reloadProject(frame, projectId);
    const editor = manuscriptEditor(loaded, applicationWindow(frame));
    return { body: manuscriptBody(editor), kinds: editor.getAttribute("data-manuscript-block-kinds"),
      stored: (await storedBlocks(frame, projectId, chapterA)).map(({ block_kind, text }) => [block_kind, text]) };
  };

  // The last block cannot move down, so the key changes nothing. The typed text after it shows where the caret is.
  const opened = await switchAwayAndBack();
  await clickBlockEndAndPress(frame, 2, "move_block_down");
  await applyTrustedInput({ operation: "insert_text", text: "!" });
  await waitSaved(root(), opened);
  expect(await reloaded()).toEqual({ body: "甲段。\n乙段。\n丙段。!", kinds: "paragraph paragraph paragraph",
    stored: [["paragraph", "甲段。"], ["paragraph", "乙段。"], ["paragraph", "丙段。!"]] });

  const moving = await switchAwayAndBack();
  await clickBlockEndAndPress(frame, 2, "move_block_up");
  await waitSaved(root(), moving);
  expect(await reloaded()).toEqual({ body: "甲段。\n丙段。!\n乙段。", kinds: "paragraph paragraph paragraph",
    stored: [["paragraph", "甲段。"], ["paragraph", "丙段。!"], ["paragraph", "乙段。"]] });

  // The caret stays in the retyped block, so the typed text after the key goes to its end.
  const reopened = await switchAwayAndBack();
  await clickBlockEndAndPress(frame, 2, "retype_block");
  const retyped = await waitSaved(root(), reopened);
  await applyTrustedInput({ operation: "insert_text", text: "?" });
  await waitSaved(root(), retyped);
  expect(await reloaded()).toEqual({ body: "甲段。\n丙段。!\n乙段。?", kinds: "paragraph paragraph heading",
    stored: [["paragraph", "甲段。"], ["paragraph", "丙段。!"], ["heading", "乙段。?"]] });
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
    await applyTrustedInput({ operation: "click_block_end", block, key: "select_all" });
    await applyTrustedInput({ operation: "backspace" });
    await expect.poll(() => manuscriptBody(manuscriptEditor(root(), applicationWindow(frame))), { timeout: 10_000 })
      .toBe("");
    await waitSaved(root(), saved);
    const requests = await recordFrameRequests({ action: "read" });
    const reloaded = await reloadProject(frame, projectId);
    return { body: manuscriptBody(manuscriptEditor(reloaded, applicationWindow(frame))),
      authorEdits: requests.filter((request) => request === `POST /api/v1/projects/${projectId}/manuscript/author-edits`)
        .length,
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
