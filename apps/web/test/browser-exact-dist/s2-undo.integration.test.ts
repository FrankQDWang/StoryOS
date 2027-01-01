import { afterEach, expect, it } from "vitest";

import { getChapter } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { applyTrustedInput, recordFrameRequests, updateClientSessionCookie } from "../support/browser-command-client.ts";
import { beginTreeAction, nothingWaits } from "../support/inline-chapter-creation.ts";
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
  openProjectWithChapters,
  submitVolumeForm,
  waitSaved,
} from "../support/exact-dist-frame.ts";
import { withoutNumber } from "../support/chapter-name.ts";

afterEach(async () => {
  await closeApplicationFrame();
  await updateClientSessionCookie({ action: "clear" });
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

/** 撤销 is disabled, and a press of the key sends no Undo before the request of the next act `act`, which would go after it. */
async function takesNothing(root: Element, act: () => Promise<unknown>): Promise<void> {
  const more = root.querySelector<HTMLButtonElement>("[data-manuscript-more]")!;
  more.click();
  await expect.poll(() => root.ownerDocument.querySelector<HTMLButtonElement>('[data-manuscript-menu] [data-menu-row="undo"]')?.disabled).toBe(true);
  more.click();
  more.focus();
  await recordFrameRequests({ action: "start" });
  await applyTrustedInput({ operation: "undo_latest_author_action" });
  await act();
  const commands = (await recordFrameRequests({ action: "read" })).filter((request) => !request.startsWith("GET "));
  expect([commands.length > 0, commands.filter((request) => request.endsWith("/author-actions/undo"))]).toEqual([true, []]);
}

it("undoes only the latest Author Action, and nothing from before a reload", async () => {
  const { frame, projectId, chapterId } = await openChapterEditor(
    "StoryOS exact-dist undo",
    "Undo Novel",
  );
  const root = appRoot(frame);
  const childWindow = applicationWindow(frame);
  const editor = manuscriptEditor(root, childWindow);
  const before = await readRevision(frame, projectId, chapterId);
  const blockId = before.blocks[0]?.manuscript_block_id;
  if (before.blocks.length !== 1 || blockId === undefined) {
    throw new Error("the starting Block is missing");
  }

  editor.focus();
  focusManuscriptEnd(editor, childWindow);
  await applyTrustedInput({ operation: "insert_text", text: "Hello" });
  await expect.poll(() => manuscriptBody(editor), { timeout: 10_000 }).toBe("Hello");
  await waitSaved(root, before.revision_id);
  const hello = await readRevision(frame, projectId, chapterId);
  expect(hello.blocks).toEqual([
    { manuscript_block_id: blockId, block_kind: "paragraph", text: "Hello" },
  ]);
  await expect.poll(() =>
    root.querySelector("[data-save-state]")?.getAttribute("data-author-undo-frontier")
  ).toMatch(/^[1-9][0-9]*$/);
  const helloFrontier = root.querySelector("[data-save-state]")
    ?.getAttribute("data-author-undo-frontier") ?? "";

  // A caret move ends the run of typing, so the page takes only the second edit back (#2577). The save names its action,
  // so the Server makes the first edit the latest one again (ADR 0150).
  await applyTrustedInput({ operation: "click_block_start", block: 0 });
  await applyTrustedInput({ operation: "insert_text", text: "World " });
  await expect.poll(() => manuscriptBody(editor), { timeout: 10_000 }).toBe("World Hello");
  await waitSaved(root, hello.revision_id);
  await expect.poll(() =>
    root.querySelector("[data-save-state]")?.getAttribute("data-author-undo-frontier")
  ).not.toBe(helloFrontier);

  await applyTrustedInput({ operation: "undo_latest_author_action" });
  await expect.poll(() => manuscriptBody(editor), { timeout: 10_000 }).toBe("Hello");
  await waitSaved(root);
  const undone = await readRevision(frame, projectId, chapterId);
  expect(undone.blocks).toEqual([
    { manuscript_block_id: blockId, block_kind: "paragraph", text: "Hello" },
  ]);
  await expect.poll(() =>
    root.querySelector("[data-save-state]")?.getAttribute("data-author-undo-frontier")
  ).toBe(helloFrontier);

  await destroyApplicationFrame(frame);
  const reopened = await openApplicationFrame("StoryOS exact-dist undo reload", `/projects/${projectId}`);
  await expect.poll(() => {
    const nextRoot = reopened.contentDocument?.querySelector("#app");
    return nextRoot?.getAttribute("data-boot-state") === "project-ready"
      && nextRoot.querySelector(MANUSCRIPT_EDITOR_SELECTOR) !== null;
  }, { timeout: 10_000 }).toBe(true);
  const reopenedRoot = appRoot(reopened);
  const reopenedEditor = manuscriptEditor(reopenedRoot, applicationWindow(reopened));
  await expect.poll(() => manuscriptBody(reopenedEditor)).toBe("Hello");
  const reopenedRevision = await readRevision(reopened, projectId, chapterId);
  expect(reopenedRevision.blocks).toEqual([
    { manuscript_block_id: blockId, block_kind: "paragraph", text: "Hello" },
  ]);
  await expect.poll(() =>
    reopenedRoot.querySelector("[data-save-state]")?.getAttribute("data-author-undo-frontier")
  ).toBe(helloFrontier);

  // The earlier edit is from before the load, so it stays (#2632).
  const reopenedWindow = applicationWindow(reopened);
  await takesNothing(reopenedRoot, async () => {
    expect(manuscriptBody(reopenedEditor)).toBe("Hello");
    reopenedEditor.focus();
    focusManuscriptEnd(reopenedEditor, reopenedWindow);
    await applyTrustedInput({ operation: "insert_text", text: "!" });
    await waitSaved(reopenedRoot, reopenedRevision.revision_id);
  });
  expect((await readRevision(reopened, projectId, chapterId)).blocks).toEqual([
    { manuscript_block_id: blockId, block_kind: "paragraph", text: "Hello!" },
  ]);
});

it("takes a rename and the letters before and after it back in the order of the author", async () => {
  const { frame } = await openChapterEditor("StoryOS exact-dist undo order", "Undo Order Novel");
  const root = appRoot(frame);
  const editor = manuscriptEditor(root, applicationWindow(frame));
  const shown = () => [withoutNumber(root.querySelector("[data-chapter-title]")?.textContent?.trim()), manuscriptBody(editor)];
  const title = shown()[0]!;
  editor.focus();
  focusManuscriptEnd(editor, applicationWindow(frame));
  await applyTrustedInput({ operation: "insert_text", text: "one" });
  await waitSaved(root);
  await beginTreeAction(frame.contentDocument!, "li[data-chapter-id]", "[data-begin-rename-chapter]");
  root.querySelector<HTMLButtonElement>("[data-begin-rename-chapter]")!.click();
  await expect.poll(() => root.querySelector('form[data-rename-chapter] input[name="chapter-title"]')).not.toBeNull();
  const input = root.querySelector<HTMLInputElement>('form[data-rename-chapter] input[name="chapter-title"]')!;
  input.value = "New title";
  input.form!.requestSubmit();
  await expect.poll(shown).toEqual(["New title", "one"]);
  await expect.poll(() => root.querySelector('nav[aria-label="稿件目录"]:not([aria-busy])')).not.toBeNull();
  editor.focus();
  focusManuscriptEnd(editor, applicationWindow(frame));
  await applyTrustedInput({ operation: "insert_text", text: "two" });
  await expect.poll(shown).toEqual(["New title", "onetwo"]);
  await waitSaved(root);
  for (const expected of [["New title", "one"], [title, "one"], [title, ""]]) {
    await applyTrustedInput({ operation: "undo_latest_author_action" });
    await expect.poll(shown, { timeout: 10_000 }).toEqual(expected);
    await waitSaved(root);
  }
});

it("gives the deleted only Chapter back with its text, and not after a reload", async () => {
  const { frame, projectId } = await openChapterEditor("StoryOS exact-dist undo empty", "Undo Empty Novel");
  const type = async (root: Element) => {
    const editor = manuscriptEditor(root, applicationWindow(frame));
    editor.focus();
    focusManuscriptEnd(editor, applicationWindow(frame));
    await applyTrustedInput({ operation: "insert_text", text: "Kept" });
    await waitSaved(root);
  };
  await type(appRoot(frame));
  const removeAndUndo = async (shown: HTMLIFrameElement, reload: boolean): Promise<HTMLIFrameElement> => {
    const state = (of: HTMLIFrameElement) => of.contentDocument?.querySelector("#app")?.getAttribute("data-boot-state");
    await beginTreeAction(shown.contentDocument!, "li[data-chapter-id]", "[data-delete-chapter]");
    appRoot(shown).querySelector<HTMLButtonElement>("[data-delete-chapter]")!.click();
    await expect.poll(() => appRoot(shown).querySelector("[data-confirm-delete-chapter]")).not.toBeNull();
    appRoot(shown).querySelector<HTMLButtonElement>("[data-confirm-delete-chapter]")!.click();
    await expect.poll(() => state(shown), { timeout: 15_000 }).toBe("empty-project-ready");
    let next = shown;
    if (reload) {
      await destroyApplicationFrame(shown);
      next = await openApplicationFrame("StoryOS exact-dist undo empty reload", `/projects/${projectId}`);
      await expect.poll(() => state(next), { timeout: 10_000 }).toBe("empty-project-ready");
    }
    if (reload) {
      await takesNothing(appRoot(next), async () => {
        await submitVolumeForm(next, "Later");
        await nothingWaits(appRoot(next));
      });
      expect(state(next)).toBe("empty-project-ready");
      return next;
    }
    // The key works from each place that is no text field, and the test command needs a focused element.
    appRoot(next).querySelector<HTMLButtonElement>("[data-manuscript-more]")!.focus();
    await applyTrustedInput({ operation: "undo_latest_author_action" });
    await expect.poll(() => next.contentDocument?.querySelector(MANUSCRIPT_EDITOR_SELECTOR) ?? null, { timeout: 15_000 })
      .not.toBeNull();
    await expect.poll(() => manuscriptBody(manuscriptEditor(appRoot(next), applicationWindow(next)))).toBe("Kept");
    return next;
  };
  await removeAndUndo(await removeAndUndo(frame, false), true);
});

it("gives a deleted Chapter back at its place after two Chapters were created below another one", async () => {
  const frame = await openApplicationFrame("StoryOS exact-dist undo place");
  await openProjectWithChapters(frame, "Undo Place Novel", ["A", "B", "C", "D"]);
  const root = appRoot(frame);
  const shown = () => [...root.querySelectorAll("[data-chapter-title]")].map((title) => withoutNumber(title.textContent?.trim()));
  const row = (title: string) => {
    const item = [...root.querySelectorAll("li[data-chapter-id]")]
      .find((chapter) => withoutNumber(chapter.querySelector("[data-chapter-title]")?.textContent?.trim()) === title)!;
    return `li[data-chapter-id="${item.getAttribute("data-chapter-id")}"]`;
  };
  await expect.poll(shown).toEqual(["A", "B", "C", "D"]);
  await beginTreeAction(frame.contentDocument, row("B"), "[data-delete-chapter]");
  root.querySelector<HTMLButtonElement>("[data-delete-chapter]")!.click();
  await expect.poll(() => root.querySelector("[data-confirm-delete-chapter]")).not.toBeNull();
  root.querySelector<HTMLButtonElement>("[data-confirm-delete-chapter]")!.click();
  await expect.poll(shown).toEqual(["A", "C", "D"]);
  for (const [title, expected] of [["X", ["A", "C", "X", "D"]], ["Y", ["A", "C", "Y", "X", "D"]]] as const) {
    const action = '[data-chapter-placement="after"]';
    await beginTreeAction(frame.contentDocument, row("C"), action);
    root.querySelector<HTMLButtonElement>(action)!.click();
    await expect.poll(() => root.querySelector("form[data-create-chapter] input")).not.toBeNull();
    const input = root.querySelector<HTMLInputElement>("form[data-create-chapter] input")!;
    input.value = title;
    input.form!.requestSubmit();
    await expect.poll(shown).toEqual(expected);
    await nothingWaits(root);
    // A refused command takes its row back before the wait ends.
    expect(shown()).toEqual(expected);
  }
  for (const expected of [["A", "C", "X", "D"], ["A", "C", "D"], ["A", "B", "C", "D"]]) {
    root.querySelector<HTMLButtonElement>("[data-manuscript-more]")!.focus();
    await applyTrustedInput({ operation: "undo_latest_author_action" });
    await expect.poll(shown, { timeout: 15_000 }).toEqual(expected);
    await nothingWaits(root);
    expect(shown()).toEqual(expected);
  }
});
