import { page } from "vitest/browser";
import { getChapter } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { beginInlineChapterCreation, beginInlineVolumeCreation, selectTreeChapter }
  from "../support/inline-chapter-creation.ts";
import { afterEach, expect, it } from "vitest";

import { applyTrustedInput, updateAuthorEditSubmissionHold, updateClientSessionCookie }
  from "../support/browser-command-client.ts";
import {
  appRoot,
  applicationWindow,
  chapterButton,
  destroyApplicationFrame,
  nextFrameLoad,
  openApplicationFrame,
  openEmptyProject,
  openProjectWithChapters,
  reloadProject,
  waitSaved,
} from "../support/exact-dist-frame.ts";
import { manuscriptBody, manuscriptIsEditable, MANUSCRIPT_EDITOR_SELECTOR }
  from "../support/manuscript-surface.ts";
import { withoutNumber } from "../support/chapter-name.ts";

let applicationFrame: HTMLIFrameElement | undefined;

afterEach(async () => {
  if (applicationFrame !== undefined) await destroyApplicationFrame(applicationFrame);
  applicationFrame = undefined;
  await updateAuthorEditSubmissionHold({ action: "release" });
  await updateClientSessionCookie({ action: "clear" });
  document.body.replaceChildren();
});

function chapterTitles(root: Element | null | undefined): string[] {
  return [...(root?.querySelectorAll('nav[aria-label="稿件目录"]:not([aria-busy]) [data-chapter-title]') ?? [])]
    .map((node) => withoutNumber(node.textContent?.trim()) ?? "");
}

/**
 * Waits until the new Chapter `title` is open with a focused caret, types `text` at once, and waits for its save. The
 * text proves that the caret is in the new Chapter.
 */
async function typeIntoNew(frame: HTMLIFrameElement, title: string, text: string): Promise<void> {
  const root = appRoot(frame);
  const realm = applicationWindow(frame);
  await expect.poll(() => {
    const editor = root.querySelector<HTMLElement>(MANUSCRIPT_EDITOR_SELECTOR);
    const selection = realm.getSelection();
    return {
      state: root.getAttribute("data-boot-state"),
      heading: withoutNumber(root.querySelector("h2")?.textContent),
      marked: withoutNumber(root.querySelector('nav[aria-label="稿件目录"] button[aria-current="true"]')?.textContent),
      body: editor === null ? undefined : manuscriptBody(editor),
      editable: editor !== null && manuscriptIsEditable(editor),
      caret: editor !== null && realm.document.activeElement === editor && selection?.isCollapsed === true
        && editor.contains(selection.anchorNode),
    };
  }, { timeout: 15_000 }).toEqual({ state: "project-ready", heading: title, marked: title, body: "", editable: true,
    caret: true });
  const revision = await waitSaved(root);
  await applyTrustedInput({ operation: "insert_text", text });
  await waitSaved(root, revision);
  expect(manuscriptBody(root.querySelector(MANUSCRIPT_EDITOR_SELECTOR)!)).toBe(text);
}

/** Submits the open Create Chapter form with `name`, and waits for the tree `titles`. */
async function create(frame: HTMLIFrameElement, name: string, titles: string[]): Promise<void> {
  const documentRoot = frame.contentDocument!;
  await expect.poll(() => documentRoot.querySelector("form[data-create-chapter] input")?.tagName).toBe("INPUT");
  const input = documentRoot.querySelector<HTMLInputElement>("form[data-create-chapter] input")!;
  input.value = name;
  input.form!.requestSubmit();
  await expect.poll(() => chapterTitles(appRoot(frame))).toEqual(titles);
  await expect.poll(() => documentRoot.querySelector("form[data-create-chapter]")).toBeNull();
}

/** Loads the Project again, and returns the shown Chapter with its text and the stored text of each Chapter. */
async function afterNewLoad(frame: HTMLIFrameElement): Promise<{ shown: string[]; stored: Record<string, string> }> {
  const root = appRoot(frame);
  const projectId = root.querySelector("[data-project-id]")!.getAttribute("data-project-id")!;
  const chapters = [...root.querySelectorAll('nav[aria-label="稿件目录"] button[data-chapter-id]')]
    .map((button) => [withoutNumber(button.textContent), button.getAttribute("data-chapter-id")!] as const);
  const reloaded = await reloadProject(frame, projectId);
  const realm = applicationWindow(frame);
  const stored: Record<string, string> = {};
  for (const [title, chapterId] of chapters) {
    const read = await getChapter({ baseUrl: realm.location.origin, fetchImpl: realm.fetch.bind(realm), projectId,
      chapterId });
    stored[title] = read.chapter.current_revision.blocks.map((block) => block.text).join("\n");
  }
  return { shown: [withoutNumber(reloaded.querySelector("h2")?.textContent) ?? "",
    manuscriptBody(reloaded.querySelector(MANUSCRIPT_EDITOR_SELECTOR)!)], stored };
}

it("the author creates Chapters from the Volume row of an empty Project and from each Chapter row menu, and each opens", async () => {
  await page.viewport(1487, 1058);
  const frame = document.createElement("iframe");
  frame.style.cssText = "width:1487px;height:1058px;border:0";
  applicationFrame = frame;
  frame.title = "StoryOS exact-dist Create Chapter";
  const loaded = nextFrameLoad(frame);
  frame.src = "/";
  document.body.append(frame);
  await loaded;
  await expect.poll(() =>
    frame.contentDocument?.querySelector('#app input[name="title"]')?.tagName
  ).toBe("INPUT");
  const readyRoot = frame.contentDocument?.querySelector("#app");
  expect({
    alert: readyRoot?.querySelector('[role="alert"]') !== null,
    bootState: readyRoot?.getAttribute("data-boot-state") ?? null,
    heading: readyRoot?.querySelector("h1")?.textContent ?? null,
    editor: readyRoot?.querySelector(MANUSCRIPT_EDITOR_SELECTOR) !== null,
  }).toEqual({
    alert: false,
    bootState: "protected-ready",
    heading: "StoryOS",
    editor: false,
  });
  await openEmptyProject(frame, "Empty Novel");

  await beginInlineVolumeCreation(frame.contentDocument);
  const volumeTitle = frame.contentDocument?.querySelector<HTMLInputElement>(
    '#app form[data-create-volume] input[name="volume-title"]',
  );
  const volumeForm = volumeTitle?.form;
  if (volumeTitle === null || volumeTitle === undefined
    || volumeForm === null || volumeForm === undefined) {
    throw new Error("the Create Volume form is missing");
  }
  volumeTitle.value = "Volume A";
  volumeForm.requestSubmit();
  await expect.poll(() => frame.contentDocument?.querySelectorAll("li[data-volume-id]").length).toBe(1);
  await beginInlineChapterCreation(frame.contentDocument,
    frame.contentDocument!.querySelector("li[data-volume-id]")!.getAttribute("data-volume-id")!);
  await expect.poll(() =>
    frame.contentDocument?.querySelector('#app form[data-create-chapter] input[name="chapter-title"]')
      ?.tagName
  ).toBe("INPUT");

  const documentRoot = frame.contentDocument!;
  const root = appRoot(frame);
  // The Volume row of a Project with no Chapter.
  await create(frame, "Chapter A", ["Chapter A"]);
  await typeIntoNew(frame, "Chapter A", "Alpha.");

  const open = async (index: number, pointer = false) => {
    const row = documentRoot.querySelectorAll<HTMLElement>("li[data-chapter-id]")[index]!;
    const trigger = row.querySelector<HTMLButtonElement>("[data-chapter-menu]")!;
    // A press closes the menu that is open.
    trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    if (pointer) row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 180, clientY: 240 }));
    else trigger.click();
    await expect.poll(() => documentRoot.querySelector("[data-tree-item-menu]")?.tagName).toBe("DIV");
    const menu = documentRoot.querySelector<HTMLElement>("[data-tree-item-menu]")!;
    const rect = trigger.getBoundingClientRect();
    await expect.poll(() => [menu.getBoundingClientRect().left, menu.getBoundingClientRect().top])
      .toEqual(pointer ? [180, 240] : [rect.left, rect.bottom + 4]);
    expect([menu.getBoundingClientRect().width, documentRoot.defaultView!.getComputedStyle(menu).fontSize])
      .toEqual([172, "13px"]);
    return [...menu.querySelectorAll<HTMLButtonElement>("button[data-chapter-placement]")]
      .map((button) => `${button.dataset.chapterPlacement}:${button.textContent}`);
  };
  // The menu of each Chapter row has both actions (#1991): the only, the last, and the first Chapter.
  const bothActions = ["before:在上方创建章", "after:在下方创建章"];
  expect(await open(0, true)).toEqual(bothActions);
  await page.screenshot({ element: frame, path: "../../../../target/issue-254/chapter-pointer-menu.png" });
  documentRoot.querySelector<HTMLButtonElement>('[data-chapter-placement="after"]')!.click();
  await create(frame, "Chapter B", ["Chapter A", "Chapter B"]);
  await typeIntoNew(frame, "Chapter B", "Bravo.");
  expect(await open(1)).toEqual(bothActions);
  await page.screenshot({ element: frame, path: "../../../../target/issue-254/chapter-overflow-menu.png" });
  documentRoot.querySelector<HTMLButtonElement>('[data-chapter-placement="before"]')!.click();
  await expect.poll(() => documentRoot.querySelector(".inline-chapter-creation")?.tagName).toBe("LI");
  const inline = documentRoot.querySelector(".inline-chapter-creation")!;
  expect(withoutNumber(inline.previousElementSibling?.querySelector("[data-chapter-title]")?.textContent)).toBe("Chapter A");
  expect(withoutNumber(inline.nextElementSibling?.querySelector("[data-chapter-title]")?.textContent)).toBe("Chapter B");
  await page.screenshot({ element: frame, path: "../../../../target/issue-254/chapter-inline-title.png" });
  await create(frame, "Chapter C", ["Chapter A", "Chapter C", "Chapter B"]);
  await typeIntoNew(frame, "Chapter C", "Charlie.");
  expect(await open(0)).toEqual(bothActions);
  expect(await open(2)).toEqual(bothActions);
  documentRoot.querySelector<HTMLButtonElement>('[data-chapter-placement="after"]')!.click();
  await expect.poll(() => documentRoot.querySelector("form[data-create-chapter] input")?.tagName).toBe("INPUT");
  documentRoot.querySelector<HTMLInputElement>('form[data-create-chapter] input')!
    .dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Escape" }));
  await expect.poll(() => documentRoot.querySelector("form[data-create-chapter]")).toBeNull();
  expect(chapterTitles(root)).toEqual(["Chapter A", "Chapter C", "Chapter B"]);

  expect(root.textContent).not.toContain("模型");
  expect(root.textContent).not.toContain("Agent");
  // After a new load, the last new Chapter is current, and each Chapter has the text typed into it.
  expect(await afterNewLoad(frame)).toEqual({ shown: ["Chapter C", "Charlie."],
    stored: { "Chapter A": "Alpha.", "Chapter C": "Charlie.", "Chapter B": "Bravo." } });
  await page.screenshot({ element: frame, path: "../../../../target/issue-254/chapter-relative-reloaded.png" });
});

it("the author creates Chapters from the top menu and the Volume row of a ready Project, and each opens", async () => {
  const frame = await openApplicationFrame("StoryOS exact-dist Create Chapter in a ready Project");
  applicationFrame = frame;
  await openProjectWithChapters(frame, "Ready Novel", ["Chapter A"]);
  const documentRoot = frame.contentDocument!;
  await beginInlineVolumeCreation(documentRoot);
  const volumeTitle = documentRoot.querySelector<HTMLInputElement>('form[data-create-volume] input[name="volume-title"]')!;
  volumeTitle.value = "Volume B";
  volumeTitle.form!.requestSubmit();
  await expect.poll(() => documentRoot.querySelectorAll("li[data-volume-id]").length).toBe(2);
  // The top menu of the tree appends to the last Volume.
  await beginInlineChapterCreation(documentRoot);
  expect(documentRoot.querySelector("form[data-create-chapter]")?.closest("li[data-volume-id]")
    ?.querySelector("[data-volume-title]")?.textContent).toBe("Volume B");
  await create(frame, "Chapter D", ["Chapter A", "Chapter D"]);
  await typeIntoNew(frame, "Chapter D", "Delta.");
  // The Volume row of a ready Project.
  await beginInlineChapterCreation(documentRoot, documentRoot.querySelector("li[data-volume-id]")!
    .getAttribute("data-volume-id")!);
  await create(frame, "Chapter E", ["Chapter A", "Chapter E", "Chapter D"]);
  await typeIntoNew(frame, "Chapter E", "Echo.");
  const chapterItems = [...appRoot(frame).querySelectorAll('nav[aria-label="稿件目录"] > ul > li > ul > li')];
  expect(chapterItems.map((item) => item.getAttribute("data-chapter-order"))).toEqual(["1", "2", "1"]);
  expect(await afterNewLoad(frame)).toEqual({ shown: ["Chapter E", "Echo."],
    stored: { "Chapter A": "", "Chapter E": "Echo.", "Chapter D": "Delta." } });
});

// A Chapter that the author creates during a switch in the contents is the newest selection of that switch, as a later
// click is (ADR 0168). It takes letters before its Editor Session (#2676), and the save puts them on the first paragraph
// that the Server gave the Chapter. The other order, a creation after the end of a switch, is in the tests above.
it("a Chapter created during a Chapter switch takes letters at once, and opens at the end of that switch", async () => {
  const frame = await openApplicationFrame("StoryOS exact-dist Create Chapter during a switch");
  applicationFrame = frame;
  await openProjectWithChapters(frame, "Switch Novel", ["Chapter A", "Chapter B"]);
  const root = appRoot(frame);
  const realm = applicationWindow(frame);
  await updateAuthorEditSubmissionHold({ action: "hold_set_current_chapter" });
  await selectTreeChapter(root, chapterButton(root, "Chapter B")!.getAttribute("data-chapter-id")!,
    { arrival: "in-progress" });
  await expect.poll(() => realm.document.documentElement.dataset.storyosHeldRequests, { timeout: 15_000 }).toBe("1");
  await beginInlineChapterCreation(frame.contentDocument);
  const input = root.querySelector<HTMLInputElement>("form[data-create-chapter] input")!;
  input.value = "Chapter C";
  input.form!.requestSubmit();
  // The creation answered while the Set Current Chapter of the switch waits. The tree shows the new Chapter at once.
  await expect.poll(() => root.querySelector("form[data-create-chapter]")).toBeNull();
  await expect.poll(() => chapterTitles(root)).toEqual(["Chapter A", "Chapter B", "Chapter C"]);
  const shown = () => ({ heading: withoutNumber(root.querySelector("h2")?.textContent),
    body: manuscriptBody(root.querySelector(MANUSCRIPT_EDITOR_SELECTOR)!) });
  await expect.poll(shown).toEqual({ heading: "Chapter C", body: "" });
  // The page made the first Block of the Server itself: its identity, its kind, no text, and no setting of its first line.
  const editor = root.querySelector(MANUSCRIPT_EDITOR_SELECTOR)!;
  const { chapter: created } = await getChapter({ baseUrl: realm.location.origin, fetchImpl: realm.fetch.bind(realm),
    projectId: root.querySelector("[data-project-id]")!.getAttribute("data-project-id")!,
    chapterId: chapterButton(root, "Chapter C")!.getAttribute("data-chapter-id")! });
  const { blocks } = created.current_revision;
  expect([editor.getAttribute("data-manuscript-block-ids"), editor.getAttribute("data-manuscript-block-kinds"),
    ...[...editor.querySelectorAll("p")].map((paragraph) => [paragraph.textContent, paragraph.getAttribute("data-first-line")])])
    .toEqual([blocks.map((block) => block.manuscript_block_id).join(" "), blocks.map((block) => block.block_kind).join(" "),
      ...blocks.map((block) => [block.text, block.first_line ?? null])]);
  await applyTrustedInput({ operation: "insert_text", text: "Char" });
  await expect.poll(shown).toEqual({ heading: "Chapter C", body: "Char" });
  expect(realm.document.documentElement.dataset.storyosHeldRequests).toBe("1");
  await updateAuthorEditSubmissionHold({ action: "release" });
  await expect.poll(() => root.querySelector("[data-arrival-no-open-suggestion]")
    ?.getAttribute("data-arrival-no-open-suggestion"), { timeout: 15_000 }).toBe("");
  const revision = await waitSaved(root);
  await applyTrustedInput({ operation: "insert_text", text: "lie." });
  await expect.poll(shown).toEqual({ heading: "Chapter C", body: "Charlie." });
  await waitSaved(root, revision);
  expect(await afterNewLoad(frame)).toEqual({ shown: ["Chapter C", "Charlie."],
    stored: { "Chapter A": "", "Chapter B": "", "Chapter C": "Charlie." } });
});
