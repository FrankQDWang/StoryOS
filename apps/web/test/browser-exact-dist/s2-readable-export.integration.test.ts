import { selectTreeChapter } from "../support/inline-chapter-creation.ts";
import { afterEach, expect, it } from "vitest";

import { updateClientSessionCookie } from "../support/browser-command-client.ts";
import { expectedFile, exportThroughCard, shownFile } from "../support/exact-dist-export.ts";
import {
  manuscriptEditor,
  manuscriptIsEditable,
  MANUSCRIPT_EDITOR_SELECTOR,
} from "../support/manuscript-surface.ts";
import {
  appRoot,
  applicationWindow,
  closeApplicationFrame,
  openApplicationFrame,
  openFirstChapterForm,
  submitChapterForm,
  openEmptyProject,
  submitVolumeForm,
  typeIntoCurrent,
} from "../support/exact-dist-frame.ts";

const CHAPTER_A = "Hello world";
const CHAPTER_B = "雨落在窗沿。";

afterEach(async () => {
  await closeApplicationFrame();
  await updateClientSessionCookie({ action: "clear" });
  document.body.replaceChildren();
});

async function typeIntoEditableChapter(frame: HTMLIFrameElement, text: string): Promise<void> {
  await expect.poll(() => {
    const root = frame.contentDocument?.querySelector("#app");
    const editor = root?.querySelector(MANUSCRIPT_EDITOR_SELECTOR);
    return editor !== null && editor !== undefined && manuscriptIsEditable(editor);
  }, { timeout: 10_000 }).toBe(true);
  const realm = applicationWindow(frame);
  realm.focus();
  manuscriptEditor(appRoot(frame), realm).click();
  await typeIntoCurrent(frame, text);
}

it("exports a durable human-readable manuscript through the Worker", { timeout: 120_000 }, async () => {
  const frame = await openApplicationFrame("StoryOS exact-dist readable export");
  await openEmptyProject(frame, "Readable Export Novel");
  await submitVolumeForm(frame, "Volume A");
  await openFirstChapterForm(frame);
  await submitChapterForm(frame, "Chapter A");
  await expect.poll(() =>
    frame.contentDocument?.querySelector("#app")?.getAttribute("data-boot-state")
  ).toBe("project-ready");
  await typeIntoEditableChapter(frame, CHAPTER_A);
  const first = await exportThroughCard(frame);
  expect(shownFile(first.file)).toEqual(expectedFile("Readable Export Novel", first.artifact));
  expect(shownFile(first.file).text).toBe("# Volume A\n\n## Chapter A\n\nHello world\n");
  await submitChapterForm(frame, "Chapter B");
  await expect.poll(() =>
    [...appRoot(frame).querySelectorAll('nav[aria-label="稿件目录"] button[data-chapter-id]')]
      .some((button) => button.textContent === "Chapter B")
  ).toBe(true);
  const chapterBId = [...appRoot(frame).querySelectorAll<HTMLButtonElement>(
    'nav[aria-label="稿件目录"] button[data-chapter-id]',
  )].find((button) => button.textContent === "Chapter B")?.getAttribute("data-chapter-id");
  if (chapterBId === null || chapterBId === undefined) throw new Error("Chapter B is missing");
  await selectTreeChapter(appRoot(frame), chapterBId);
  await expect.poll(() => {
    const nextRoot = appRoot(frame);
    const editor = nextRoot.querySelector(MANUSCRIPT_EDITOR_SELECTOR);
    return nextRoot.querySelector("h2")?.textContent === "Chapter B"
      && editor !== null
      && manuscriptIsEditable(editor);
  }, { timeout: 15_000 }).toBe(true);
  await typeIntoEditableChapter(frame, CHAPTER_B);
  const second = await exportThroughCard(frame);
  expect(second.artifact.export_id).not.toBe(first.artifact.export_id);
  expect(shownFile(second.file)).toEqual(expectedFile("Readable Export Novel", second.artifact));
  expect(shownFile(second.file).text)
    .toBe(`# Volume A\n\n## Chapter A\n\n${CHAPTER_A}\n\n## Chapter B\n\n${CHAPTER_B}\n`);
});
