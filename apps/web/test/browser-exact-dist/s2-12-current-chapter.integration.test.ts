import { selectTreeChapter } from "../support/inline-chapter-creation.ts";
import { afterEach, expect, it } from "vitest";

import { getChapter } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { applyTrustedInput, updateClientSessionCookie } from "../support/browser-command-client.ts";
import {
  manuscriptBody,
  manuscriptEditor,
  manuscriptIsEditable,
  MANUSCRIPT_EDITOR_SELECTOR,
} from "../support/manuscript-surface.ts";
import {
  applicationWindow,
  appRoot,
  chapterButton,
  closeApplicationFrame,
  nextFrameLoad,
  openApplicationFrame,
  openProjectWithChapters,
  reloadProject,
  typeIntoCurrent,
} from "../support/exact-dist-frame.ts";

afterEach(async () => {
  await closeApplicationFrame();
  await updateClientSessionCookie({ action: "clear" });
  document.body.replaceChildren();
});

it("writes in each selected Chapter, keeps the Chapter at the undo key, and reopens the Current Chapter", async () => {
  const frame = await openApplicationFrame("StoryOS exact-dist current Chapter");
  await openProjectWithChapters(frame, "Current Chapter Novel", ["Chapter A", "Chapter B"]);

  const root = appRoot(frame);
  expect(root.querySelector("h2")?.textContent).toBe("Chapter A");
  await typeIntoCurrent(frame, "Alpha prose");
  const projectId = root.querySelector("[data-project-id]")?.getAttribute("data-project-id");
  const chapterAId = chapterButton(root, "Chapter A")?.getAttribute("data-chapter-id");
  const chapterBId = chapterButton(root, "Chapter B")?.getAttribute("data-chapter-id");
  if (projectId === null || projectId === undefined
    || chapterAId === null || chapterAId === undefined
    || chapterBId === null || chapterBId === undefined) {
    throw new Error("the Project or Chapter identity is missing");
  }
  const selectEditable = async (name: string) => {
    await selectTreeChapter(appRoot(frame), name === "Chapter A" ? chapterAId : chapterBId);
    await expect.poll(() => {
      const nextRoot = appRoot(frame);
      const editor = nextRoot.querySelector(MANUSCRIPT_EDITOR_SELECTOR);
      return nextRoot.querySelector("h2")?.textContent === name
        && editor !== null
        && editor !== undefined
        && manuscriptIsEditable(editor);
    }, { timeout: 15_000 }).toBe(true);
  };
  await selectEditable("Chapter B");
  expect(manuscriptBody(manuscriptEditor(appRoot(frame), applicationWindow(frame)))).toBe("");
  await typeIntoCurrent(frame, "Beta prose");

  await selectEditable("Chapter A");
  expect(manuscriptBody(manuscriptEditor(appRoot(frame), applicationWindow(frame)))).toBe("Alpha prose");
  await typeIntoCurrent(frame, ", again", "Alpha prose, again");

  // No Author Undo takes a switch back. The latest action is in Chapter A, so the page of Chapter B names it.
  await selectEditable("Chapter B");
  // With no reload, the page takes the text of Chapter B back first (#2577).
  await reloadProject(frame, projectId);
  manuscriptEditor(appRoot(frame), applicationWindow(frame)).focus();
  await applyTrustedInput({ operation: "undo_latest_author_action" });
  await expect.poll(() => {
    const nextRoot = appRoot(frame);
    const editor = nextRoot.querySelector(MANUSCRIPT_EDITOR_SELECTOR);
    return {
      title: nextRoot.querySelector("h2")?.textContent,
      body: editor === null ? undefined : manuscriptBody(editor),
      editable: editor !== null && manuscriptIsEditable(editor),
      alert: nextRoot.querySelector('.editor-panel [role="alert"]')?.textContent,
    };
  }, { timeout: 15_000 }).toEqual({ title: "Chapter B", body: "Beta prose", editable: true,
    alert: "无法撤销：最近的修改在《Chapter A》里，请先到那一章撤销。" });

  // After a look at Chapter B, the undo key in Chapter A takes its latest text back.
  await selectEditable("Chapter A");
  expect(appRoot(frame).querySelector('.editor-panel [role="alert"]')).toBeNull();
  // The key does nothing until the switch ends, so the page loads again.
  await reloadProject(frame, projectId);
  manuscriptEditor(appRoot(frame), applicationWindow(frame)).focus();
  await applyTrustedInput({ operation: "undo_latest_author_action" });
  await expect.poll(() => manuscriptBody(manuscriptEditor(appRoot(frame), applicationWindow(frame))), { timeout: 15_000 })
    .toBe("Alpha prose");

  const childWindow = applicationWindow(frame);
  const authoritativeA = await getChapter({
    baseUrl: childWindow.location.origin,
    projectId,
    chapterId: chapterAId,
    fetchImpl: childWindow.fetch.bind(childWindow),
  });
  const authoritativeB = await getChapter({
    baseUrl: childWindow.location.origin,
    projectId,
    chapterId: chapterBId,
    fetchImpl: childWindow.fetch.bind(childWindow),
  });
  expect(authoritativeA.chapter.current_revision.body).toBe("Alpha prose");
  expect(authoritativeB.chapter.current_revision.body).toBe("Beta prose");

  const reopened = nextFrameLoad(frame);
  frame.src = `/projects/${projectId}`;
  await reopened;
  await expect.poll(() =>
    frame.contentDocument?.querySelector("#app")?.getAttribute("data-boot-state")
  ).toBe("project-ready");
  const reopenedRoot = appRoot(frame);
  expect(reopenedRoot.querySelector("h2")?.textContent).toBe("Chapter A");
  const reopenedEditor = manuscriptEditor(reopenedRoot, applicationWindow(frame));
  await expect.poll(() => manuscriptBody(reopenedEditor)).toBe("Alpha prose");
  expect(manuscriptIsEditable(reopenedEditor)).toBe(true);
});
