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

// A paste of 1,000 lines is one Author Edit and one Author Undo step with the real Server (ADR 0136, #2385).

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

it("saves a paste of 1,000 lines as one Author Edit, shows it after a reload, and undoes it in one step", async () => {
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

  await destroyApplicationFrame(frame);
  const reopened = await openApplicationFrame("StoryOS exact-dist long paste reload", `/projects/${projectId}`);
  await expect.poll(() => {
    const nextRoot = reopened.contentDocument?.querySelector("#app");
    return nextRoot?.getAttribute("data-boot-state") === "project-ready"
      && nextRoot.querySelector(MANUSCRIPT_EDITOR_SELECTOR) !== null;
  }, { timeout: 10_000 }).toBe(true);
  const reopenedRoot = appRoot(reopened);
  const reopenedWindow = applicationWindow(reopened);
  const reopenedEditor = manuscriptEditor(reopenedRoot, reopenedWindow);
  await expect.poll(() => [...reopenedEditor.querySelectorAll(":scope > p")].map((block) => block.textContent))
    .toEqual(["开头", ...LINES]);

  reopenedEditor.focus();
  focusManuscriptEnd(reopenedEditor, reopenedWindow);
  await applyTrustedInput({ operation: "undo_latest_author_action" });
  await expect.poll(() => reopenedEditor.querySelectorAll(":scope > p").length, { timeout: 30_000 }).toBe(1);
  await waitSaved(reopenedRoot, pasted.revision_id, { timeout: 30_000 });
  expect({ blocks: (await readRevision(reopened, projectId, chapterId)).blocks,
    editable: reopenedEditor.getAttribute("contenteditable") }).toEqual({ blocks: before.blocks, editable: "true" });
});
