import { afterEach, expect, it } from "vitest";

import { getChapter } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { applyTrustedInput, updateClientSessionCookie, updateClipboardPermission }
  from "../support/browser-command-client.ts";
import { focusManuscriptEnd, manuscriptEditor, MANUSCRIPT_EDITOR_SELECTOR } from "../support/manuscript-surface.ts";
import {
  appRoot,
  applicationWindow,
  closeApplicationFrame,
  destroyApplicationFrame,
  openApplicationFrame,
  openChapterEditor,
  waitSaved,
} from "../support/exact-dist-frame.ts";

// A paste of 1,000 lines is one Author Edit and one undo step with the real Server (ADR 0136, #2385).

afterEach(async () => {
  await closeApplicationFrame();
  await updateClipboardPermission({ action: "clear" });
  await updateClientSessionCookie({ action: "clear" });
  document.body.replaceChildren();
});

async function readRevision(frame: HTMLIFrameElement, projectId: string, chapterId: string) {
  const childWindow = applicationWindow(frame);
  const chapter = await getChapter({ baseUrl: childWindow.location.origin, projectId, chapterId,
    fetchImpl: childWindow.fetch.bind(childWindow) });
  return chapter.chapter.current_revision;
}

const LINES = Array.from({ length: 1000 }, (_, index) => `第${index + 1}行，雨夜。`);

it("saves a paste of 1,000 lines as one Author Edit, undoes it in one step, and shows it after a reload", async () => {
  const { frame, projectId, chapterId } = await openChapterEditor("StoryOS exact-dist long paste", "Long Paste Novel");
  const root = appRoot(frame);
  const childWindow = applicationWindow(frame);
  const editor = manuscriptEditor(root, childWindow);
  editor.focus();
  focusManuscriptEnd(editor, childWindow);
  await applyTrustedInput({ operation: "insert_text", text: "开头" });
  const typed = await waitSaved(root);
  const before = await readRevision(frame, projectId, chapterId);

  await updateClipboardPermission({ action: "grant" });
  await childWindow.navigator.clipboard.writeText(`\n${LINES.join("\n")}`);
  focusManuscriptEnd(editor, childWindow);
  await applyTrustedInput({ operation: "paste" });
  await expect.poll(() => editor.querySelectorAll(":scope > p").length, { timeout: 10_000 }).toBe(1001);
  await waitSaved(root, typed, { timeout: 30_000 });
  const pasted = await readRevision(frame, projectId, chapterId);
  const requests = childWindow.performance.getEntriesByType("resource")
    .filter((entry) => entry.name.endsWith("/manuscript/author-edits"));
  expect({ texts: pasted.blocks.map((block) => block.text), first: pasted.blocks[0]?.manuscript_block_id,
    kinds: new Set(pasted.blocks.map((block) => block.block_kind)), requests: requests.length })
    .toEqual({ texts: ["开头", ...LINES], first: before.blocks[0]?.manuscript_block_id, kinds: new Set(["paragraph"]),
      requests: 2 });

  await applyTrustedInput({ operation: "undo_latest_author_action" });
  await expect.poll(() => editor.querySelectorAll(":scope > p").length, { timeout: 30_000 }).toBe(1);
  const undone = await waitSaved(root, pasted.revision_id, { timeout: 30_000 });
  expect({ blocks: (await readRevision(frame, projectId, chapterId)).blocks, editable: editor.getAttribute("contenteditable") })
    .toEqual({ blocks: before.blocks, editable: "true" });
  focusManuscriptEnd(editor, childWindow);
  await applyTrustedInput({ operation: "paste" });
  await expect.poll(() => editor.querySelectorAll(":scope > p").length, { timeout: 10_000 }).toBe(1001);
  await waitSaved(root, undone, { timeout: 30_000 });

  await destroyApplicationFrame(frame);
  const reopened = await openApplicationFrame("StoryOS exact-dist long paste reload", `/projects/${projectId}`);
  await expect.poll(() => {
    const nextRoot = reopened.contentDocument?.querySelector("#app");
    return nextRoot?.getAttribute("data-boot-state") === "project-ready"
      && nextRoot.querySelector(MANUSCRIPT_EDITOR_SELECTOR) !== null;
  }, { timeout: 10_000 }).toBe(true);
  const reopenedEditor = manuscriptEditor(appRoot(reopened), applicationWindow(reopened));
  await expect.poll(() => [...reopenedEditor.querySelectorAll(":scope > p")].map((block) => block.textContent))
    .toEqual(["开头", ...LINES]);
});

// #2389: the store holds a Chapter of 1 MiB or less. A second paste of 1,000 long lines makes the Chapter larger: the
// editor refuses it with a sentence and sends no request, and the Chapter on the Server stays as it was.
it("refuses a paste that makes the Chapter larger than the store holds, and sends no request", async () => {
  const { frame, projectId, chapterId } = await openChapterEditor("StoryOS exact-dist full Chapter",
    "Full Chapter Novel");
  const root = appRoot(frame);
  const childWindow = applicationWindow(frame);
  const editor = manuscriptEditor(root, childWindow);
  const long = Array.from({ length: 1000 }, (_, index) => `第${index + 1}行${"雨".repeat(200)}`);
  const requests = () => childWindow.performance.getEntriesByType("resource")
    .filter((entry) => entry.name.endsWith("/manuscript/author-edits")).length;
  const initial = await readRevision(frame, projectId, chapterId);
  await updateClipboardPermission({ action: "grant" });
  await childWindow.navigator.clipboard.writeText(`\n${long.join("\n")}`);
  editor.focus();
  focusManuscriptEnd(editor, childWindow);
  await applyTrustedInput({ operation: "paste" });
  await expect.poll(() => editor.querySelectorAll(":scope > p").length, { timeout: 10_000 }).toBe(1001);
  await waitSaved(root, initial.revision_id, { timeout: 30_000 });
  const saved = await readRevision(frame, projectId, chapterId);
  const sent = requests();

  focusManuscriptEnd(editor, childWindow);
  await applyTrustedInput({ operation: "paste" });
  const alert = () => root.querySelector('.editor-panel [role="alert"]')?.textContent;
  await expect.poll(alert, { timeout: 10_000 }).toBe("这一章已经太长，这次改动没有执行。请把一部分内容放到新的一章。");
  const revision = (await readRevision(frame, projectId, chapterId)).revision_id;
  expect({ blocks: editor.querySelectorAll(":scope > p").length, requests: requests(), sent, revision,
    editable: editor.getAttribute("contenteditable") })
    .toEqual({ blocks: 1001, requests: sent, sent: 1, revision: saved.revision_id, editable: "true" });
});
