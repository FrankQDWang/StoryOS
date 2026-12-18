import { beginInlineChapterCreation, selectTreeChapter } from "../support/inline-chapter-creation.ts";
import { afterEach, expect, it } from "vitest";

import { applyTrustedInput, resetCommandChallengeRateWindows, updateClientSessionCookie }
  from "../support/browser-command-client.ts";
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
  waitSaved,
} from "../support/exact-dist-frame.ts";

const CHAPTER_A = "Hello world";
const CHAPTER_B = "雨落在窗沿。";
const CHAPTER_C = "灯还亮着。";
// The start of an indented paragraph in the exported text (ADR 0127).
const INDENT = "\u3000\u3000";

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
  // The default of the Project is indented, and the paragraph follows it.
  expect([first.artifact.export_profile, shownFile(first.file).text])
    .toEqual(["storyos.readable-export.utf8-lf.v2", `# Volume A\n\n## Chapter A\n\n${INDENT}Hello world\n`]);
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
  // Backspace at the start of the paragraph makes it flush.
  const typed = appRoot(frame).querySelector("[data-save-state]")?.getAttribute("data-authoritative-revision-id") ?? "";
  await applyTrustedInput({ operation: "click_block_start", block: 0, key: "backspace" });
  await waitSaved(appRoot(frame), typed);
  const second = await exportThroughCard(frame);
  expect(second.artifact.export_id).not.toBe(first.artifact.export_id);
  expect(shownFile(second.file)).toEqual(expectedFile("Readable Export Novel", second.artifact));
  expect(shownFile(second.file).text)
    .toBe(`# Volume A\n\n## Chapter A\n\n${INDENT}${CHAPTER_A}\n\n## Chapter B\n\n${CHAPTER_B}\n`);

  // A selection of two Chapters from two Volumes (#2363). The new Chapter C is the Current Chapter. The journey sends
  // more Command Challenges than the rate window of the Project lets in one minute.
  await resetCommandChallengeRateWindows();
  await submitVolumeForm(frame, "Volume B");
  const volumeB = () => [...appRoot(frame).querySelectorAll<HTMLElement>("li[data-volume-id]")]
    .find((volume) => volume.querySelector("[data-volume-title]")?.textContent === "Volume B")
    ?.getAttribute("data-volume-id") ?? undefined;
  await expect.poll(volumeB).toBeTruthy();
  await beginInlineChapterCreation(frame.contentDocument, volumeB());
  await submitChapterForm(frame, "Chapter C");
  await expect.poll(() => {
    const editor = appRoot(frame).querySelector(MANUSCRIPT_EDITOR_SELECTOR);
    return appRoot(frame).querySelector("h2")?.textContent === "Chapter C" && editor !== null
      && manuscriptIsEditable(editor);
  }, { timeout: 15_000 }).toBe(true);
  await typeIntoEditableChapter(frame, CHAPTER_C);
  const third = await exportThroughCard(frame, async (page) => {
    page.querySelector<HTMLInputElement>('[data-export-range="selected"]')?.click();
    const row = (title: string) => [...page.querySelectorAll<HTMLElement>("[data-export-chapter]")]
      .find((each) => each.textContent === title);
    await expect.poll(() => row("Chapter C")?.querySelector("input")?.checked).toBe(true);
    [...page.querySelectorAll<HTMLElement>("[data-export-volume]")].find((volume) =>
      volume.querySelector(".export-volume-row")?.textContent?.startsWith("Volume A"))
      ?.querySelector<HTMLButtonElement>("[data-export-fold]")?.click();
    await expect.poll(() => row("Chapter A")).toBeTruthy();
    row("Chapter A")?.querySelector("input")?.click();
    await expect.poll(() => page.querySelector("[data-export-count]")?.textContent).toBe("已选 2 章");
  });
  expect(shownFile(third.file)).toEqual(expectedFile("Readable Export Novel", third.artifact));
  expect(shownFile(third.file).text)
    .toBe(`# Volume A\n\n## Chapter A\n\n${INDENT}${CHAPTER_A}\n\n# Volume B\n\n## Chapter C\n\n${INDENT}${CHAPTER_C}\n`);
});
