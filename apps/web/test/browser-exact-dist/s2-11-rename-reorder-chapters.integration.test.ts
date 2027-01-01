import { beginInlineChapterCreation, beginTreeAction } from "../support/inline-chapter-creation.ts";
import { afterEach, expect, it } from "vitest";
import { page as browser } from "vitest/browser";

import { applyTrustedInput, updateClientSessionCookie } from "../support/browser-command-client.ts";
import { manuscriptBody, MANUSCRIPT_EDITOR_SELECTOR } from "../support/manuscript-surface.ts";
import {
  closeApplicationFrame,
  destroyApplicationFrame,
  openApplicationFrame,
  submitChapterForm,
  openEmptyProject,
  submitVolumeForm,
} from "../support/exact-dist-frame.ts";
import { withoutNumber } from "../support/chapter-name.ts";

const chapterTitlesOf = (root: Element) => [...root.querySelectorAll("[data-chapter-title]")].map((node) => withoutNumber(node.textContent?.trim()) ?? "");
function chapterTitles(root: Element | null | undefined): string[] {
  const tree = root?.querySelector('nav[aria-label="稿件目录"]:not([aria-busy])');
  return tree == null ? [] : chapterTitlesOf(tree);
}

async function openNamedProject(root: Element, title: string): Promise<void> {
  await expect.poll(() =>
    [...root.querySelectorAll<HTMLButtonElement>('button[data-open="current_chapter"]')]
      .some((button) => button.textContent === title)
  ).toBe(true);
  const openButton = [...root.querySelectorAll<HTMLButtonElement>('button[data-open="current_chapter"]')]
    .find((button) => button.textContent === title);
  openButton?.click();
  await expect.poll(() => root.getAttribute("data-boot-state")).toBe("project-ready");
}

/** Drags the Chapter `title` onto `to`, at `part` of its height. */
async function drags(page: Document, title: string, to: () => Element, part: number): Promise<void> {
  const chapter = [...page.querySelectorAll<HTMLElement>("[data-chapter-title]")].find((item) => withoutNumber(item.textContent) === title)!;
  const shown = chapter.textContent;
  await applyTrustedInput({ operation: "pointer_down", selector: `[data-chapter-title][data-chapter-id="${chapter.dataset.chapterId}"]` });
  const box = to().getBoundingClientRect();
  await applyTrustedInput({ operation: "pointer_move", selector: 'nav[aria-label="稿件目录"]', x: box.left + 100, y: box.top + box.height * part });
  // The card keeps the number from before the drag.
  expect(page.querySelector(".chapter-drag-card")?.textContent).toBe(shown);
  await applyTrustedInput({ operation: "pointer_up" });
}

afterEach(async () => {
  await closeApplicationFrame();
  await updateClientSessionCookie({ action: "clear" });
  document.body.replaceChildren();
});

it("the author renames and reorders Chapters from the canonical tree and they survive reopen", async () => {
  const created = await openApplicationFrame("StoryOS exact-dist create for chapter update");
  await openEmptyProject(created, "Chapter Update Novel");
  const createdRoot = created.contentDocument;
  if (createdRoot === null || createdRoot === undefined) {
    throw new Error("the empty Project document is missing");
  }
  await submitVolumeForm(created, "Volume A");
  await beginInlineChapterCreation(createdRoot);
  await expect.poll(() =>
    createdRoot.querySelector('#app form[data-create-chapter] input[name="chapter-title"]')
      ?.tagName
  ).toBe("INPUT");
  await submitChapterForm(created, "Chapter A");
  await expect.poll(() => {
    const root = createdRoot.querySelector("#app");
    return root?.getAttribute("data-boot-state") === "project-ready"
      && chapterTitles(root).join("\n") === "Chapter A";
  }).toBe(true);
  await submitChapterForm(created, "Chapter B");
  await expect.poll(() => chapterTitles(createdRoot.querySelector("#app"))).toEqual([
    "Chapter A",
    "Chapter B",
  ]);

  await beginTreeAction(createdRoot, "li[data-chapter-id]", "[data-begin-rename-chapter]");
  createdRoot.querySelector<HTMLButtonElement>("[data-begin-rename-chapter]")?.click();
  await expect.poll(() => createdRoot.querySelector('input[name="chapter-title"]')?.tagName).toBe("INPUT");
  const renameInput = createdRoot.querySelector<HTMLInputElement>(
    '#app form[data-rename-chapter] input[name="chapter-title"]',
  );
  const renameForm = renameInput?.form;
  if (renameInput === null || renameInput === undefined
    || renameForm === null || renameForm === undefined) {
    throw new Error("the Chapter rename form is missing");
  }
  renameInput.value = "Chapter C";
  renameForm.requestSubmit();
  await expect.poll(() => chapterTitles(createdRoot.querySelector("#app"))).toEqual([
    "Chapter C",
    "Chapter B",
  ]);
  await destroyApplicationFrame(created);

  const reopened = await openApplicationFrame("StoryOS exact-dist renamed Chapter library");
  const libraryRoot = reopened.contentDocument?.querySelector("#app");
  if (libraryRoot === null || libraryRoot === undefined) {
    throw new Error("the protected-ready library is missing");
  }
  await openNamedProject(libraryRoot, "Chapter Update Novel");
  await expect.poll(() => chapterTitles(libraryRoot)).toEqual(["Chapter C", "Chapter B"]);
  // The last new Chapter is the Current Chapter (#1991).
  expect(withoutNumber(libraryRoot.querySelector("h2")?.textContent)).toBe("Chapter B");
  const libraryEditor = libraryRoot.querySelector(MANUSCRIPT_EDITOR_SELECTOR);
  expect(libraryEditor === null ? undefined : manuscriptBody(libraryEditor)).toBe("");
  expect(libraryRoot.textContent).not.toContain("模型");
  expect(libraryRoot.textContent).not.toContain("Agent");

  // The pointer needs the two Chapters in view.
  await browser.viewport(1200, 800);
  reopened.style.cssText = "width:1200px;height:800px;border:0";
  await drags(reopened.contentDocument!, "Chapter C", () => libraryRoot.querySelector('li[data-chapter-order="2"]')!, 0.8);
  await expect.poll(() => chapterTitles(libraryRoot)).toEqual(["Chapter B", "Chapter C"]);
  await destroyApplicationFrame(reopened);

  const ordered = await openApplicationFrame("StoryOS exact-dist reordered Chapter library");
  const orderedRoot = ordered.contentDocument?.querySelector("#app");
  if (orderedRoot === null || orderedRoot === undefined) {
    throw new Error("the reopened library is missing");
  }
  await openNamedProject(orderedRoot, "Chapter Update Novel");
  await expect.poll(() => chapterTitles(orderedRoot)).toEqual(["Chapter B", "Chapter C"]);
  const first = orderedRoot.querySelector('nav[aria-label="稿件目录"] li[data-chapter-order="1"]');
  const second = orderedRoot.querySelector('nav[aria-label="稿件目录"] li[data-chapter-order="2"]');
  expect(first?.querySelector("[data-chapter-title]")?.textContent).toBe("第1章 Chapter B");
  expect(second?.querySelector("[data-chapter-title]")?.textContent).toBe("第2章 Chapter C");
  expect(orderedRoot.querySelector("h2")?.textContent).toBe("第1章 Chapter B");
});

it("the author drags a Chapter into another Volume and changes the title above the text, and the two survive a reload", async () => {
  // The pointer needs the two Volumes in view.
  await browser.viewport(1200, 800);
  const created = await openApplicationFrame("StoryOS exact-dist create for a Chapter drag");
  created.style.cssText = "width:1200px;height:800px;border:0";
  await openEmptyProject(created, "Chapter Drag Novel");
  const page = created.contentDocument!;
  await submitVolumeForm(created, "Volume A");
  for (const title of ["Chapter A", "Chapter B", "Chapter C"]) {
    await submitChapterForm(created, title);
    await expect.poll(() => chapterTitles(page.querySelector("#app")).at(-1)).toBe(title);
  }
  await submitVolumeForm(created, "Volume B");
  /** The titles of the Chapters of each Volume, when no command waits. */
  const outline = (root: ParentNode) => [...root.querySelectorAll('nav[aria-label="稿件目录"]:not([aria-busy]) li[data-volume-id]')]
    .map((volume) => chapterTitlesOf(volume));
  await expect.poll(() => outline(page)).toEqual([["Chapter A", "Chapter B", "Chapter C"], []]);
  const volumeB = () => page.querySelectorAll("li[data-volume-id]")[1]!;
  await drags(page, "Chapter A", () => volumeB().querySelector(".volume-row")!, 0.5);
  await drags(page, "Chapter C", () => volumeB().querySelector("li[data-chapter-id]")!, 0.2);
  await expect.poll(() => outline(page)).toEqual([["Chapter B"], ["Chapter C", "Chapter A"]]);
  expect(withoutNumber(page.querySelector(".editor-panel h2")?.textContent)).toBe("Chapter C");

  page.querySelector<HTMLButtonElement>(".editor-panel h2 button")!.click();
  await expect.poll(() => page.activeElement?.matches('textarea[name="chapter-title"]')).toBe(true);
  await applyTrustedInput({ operation: "insert_text", text: " 渡口" });
  await applyTrustedInput({ operation: "enter" });
  const after = [["Chapter B"], ["Chapter C 渡口", "Chapter A"]];
  await expect.poll(() => outline(page)).toEqual(after);
  await destroyApplicationFrame(created);

  const reopened = await openApplicationFrame("StoryOS exact-dist dragged Chapter library");
  const root = reopened.contentDocument!.querySelector("#app")!;
  await openNamedProject(root, "Chapter Drag Novel");
  await expect.poll(() => outline(root)).toEqual(after);
  expect(withoutNumber(root.querySelector(".editor-panel h2")?.textContent)).toBe("Chapter C 渡口");
});
