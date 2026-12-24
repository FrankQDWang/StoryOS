import { afterEach, expect, it } from "vitest";

import { getChapter, getProject } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { applyTrustedInput, updateAuthorEditSubmissionHold, updateClientSessionCookie }
  from "../support/browser-command-client.ts";
import { focusManuscriptEnd, manuscriptEditor } from "../support/manuscript-surface.ts";
import {
  appRoot,
  applicationWindow,
  chapterButton,
  closeApplicationFrame,
  openApplicationFrame,
  openProjectWithChapters,
  reloadProject,
  typeIntoCurrent,
  waitSaved,
} from "../support/exact-dist-frame.ts";

afterEach(async () => {
  await updateAuthorEditSubmissionHold({ action: "release" });
  await closeApplicationFrame();
  await updateClientSessionCookie({ action: "clear" });
  document.body.replaceChildren();
});

function savedRevision(frame: HTMLIFrameElement): string {
  return appRoot(frame).querySelector("[data-save-state]")?.getAttribute("data-authoritative-revision-id") ?? "";
}

/** Clicks at the start of the paragraph `block`, presses `key`, and waits for the new saved revision. */
async function press(frame: HTMLIFrameElement, block: number, key: "backspace" | "tab"): Promise<void> {
  const before = savedRevision(frame);
  await applyTrustedInput({ operation: "click_block_start", block, key });
  await waitSaved(appRoot(frame), before);
}

/** The default of the editor, and the first line of each paragraph: its own value and the indent that it shows. */
function shown(frame: HTMLIFrameElement) {
  const realm = applicationWindow(frame);
  const editor = manuscriptEditor(appRoot(frame), realm);
  return { default: editor.getAttribute("data-paragraph-first-line"),
    paragraphs: [...editor.querySelectorAll(":scope > p")].map((paragraph) => [paragraph.getAttribute("data-first-line"),
      realm.getComputedStyle(paragraph).textIndent === "0px" ? "flush" : "indented"]) };
}

/** The default of the Project and the first line of each stored Block, as the Server gives them. */
async function stored(frame: HTMLIFrameElement, projectId: string, chapterId: string) {
  const realm = applicationWindow(frame);
  const options = { baseUrl: realm.location.origin, projectId, fetchImpl: realm.fetch.bind(realm) };
  const [project, chapter] = await Promise.all([getProject(options), getChapter({ ...options, chapterId })]);
  return { default: project.paragraph_first_line,
    blocks: chapter.chapter.current_revision.blocks.map(({ text, first_line }) => [text, first_line ?? null]) };
}

// ADR 0126: Backspace and Tab at the start of a paragraph give it a first line of its own, and 撤销 takes it back. The
// default of the Project in the section 正文 changes each paragraph with no value of its own, and the Server stores the
// two.
it("keeps the first line of a paragraph after 撤销, a reload, and a change of the default of the Project", {
  timeout: 120_000,
}, async () => {
  const frame = await openApplicationFrame("Paragraph first line");
  const projectId = await openProjectWithChapters(frame, "Paragraph first line", ["Chapter A"]);
  const chapterId = chapterButton(appRoot(frame), "Chapter A")?.getAttribute("data-chapter-id") ?? "";
  focusManuscriptEnd(manuscriptEditor(appRoot(frame), applicationWindow(frame)), applicationWindow(frame));
  await typeIntoCurrent(frame, "一甲");
  for (const [index, text] of ["二乙", "三丙"].entries()) {
    await applyTrustedInput({ operation: "enter" });
    await typeIntoCurrent(frame, text, ["一甲", "二乙", "三丙"].slice(0, index + 2).join("\n"));
  }
  await press(frame, 0, "backspace");
  await press(frame, 1, "backspace");
  await press(frame, 1, "tab");
  const typed = shown(frame);

  // 撤销 of a first-line change: 正在撤销… at the key, and the earlier first line after the answer (ADR 0123).
  await press(frame, 2, "backspace");
  const flushed = shown(frame).paragraphs[2];
  // After a reload the page has no step of its own, so the key is Author Undo (#2577).
  await reloadProject(frame, projectId);
  focusManuscriptEnd(manuscriptEditor(appRoot(frame), applicationWindow(frame)), applicationWindow(frame));
  const before = savedRevision(frame);
  await updateAuthorEditSubmissionHold({ action: "hold_undo" });
  await applyTrustedInput({ operation: "undo_latest_author_action" });
  const line = () => appRoot(frame).querySelector("[data-save-state]")?.textContent;
  await expect.poll(line).toBe("正在撤销…");
  const undoing = shown(frame).paragraphs[2];
  await updateAuthorEditSubmissionHold({ action: "release" });
  await waitSaved(appRoot(frame), before);
  // The sentence of the undo goes after the saved text.
  await expect.poll(line).toBe("");
  const undone = { line: line(), paragraph: shown(frame).paragraphs[2] };

  await reloadProject(frame, projectId);
  const reloaded = shown(frame);
  // The settings card is a card of the workspace, outside the root of the page.
  const card = (selector: string) => frame.contentDocument?.querySelector<HTMLElement>(selector) ?? null;
  appRoot(frame).querySelector<HTMLElement>("[data-project-settings-link]")!.click();
  await expect.poll(() => card('[data-settings-item="body"]')).not.toBe(null);
  card('[data-settings-item="body"]')!.click();
  await expect.poll(() => card('button[data-first-line-choice="flush"]')).not.toBe(null);
  card('button[data-first-line-choice="flush"]')!.click();
  // The page draws the press in its next frame, before the answer of the Server (ADR 0123).
  await new Promise((resolve) => applicationWindow(frame).requestAnimationFrame(resolve));
  const clicked = shown(frame);
  await expect.poll(async () => (await stored(frame, projectId, chapterId)).default, { timeout: 10_000 })
    .toBe("flush");

  await reloadProject(frame, projectId);
  expect({ flushed, undoing, undone }).toEqual({ flushed: ["flush", "flush"], undoing: ["flush", "flush"],
    undone: { line: "", paragraph: [null, "indented"] } });
  expect({ typed, reloaded, clicked, again: shown(frame), stored: await stored(frame, projectId, chapterId) }).toEqual({
    typed: { default: "indented", paragraphs: [["flush", "flush"], ["indented", "indented"], [null, "indented"]] },
    reloaded: { default: "indented", paragraphs: [["flush", "flush"], ["indented", "indented"], [null, "indented"]] },
    clicked: { default: "flush", paragraphs: [["flush", "flush"], ["indented", "indented"], [null, "flush"]] },
    again: { default: "flush", paragraphs: [["flush", "flush"], ["indented", "indented"], [null, "flush"]] },
    stored: { default: "flush", blocks: [["一甲", "flush"], ["二乙", "indented"], ["三丙", null]] },
  });
});
