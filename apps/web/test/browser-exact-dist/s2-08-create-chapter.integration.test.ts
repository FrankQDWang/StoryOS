import { page } from "vitest/browser";
import { beginInlineChapterCreation, beginInlineVolumeCreation } from "../support/inline-chapter-creation.ts";
import { afterEach, expect, it } from "vitest";

import { applyTrustedInput, updateClientSessionCookie } from "../support/browser-command-client.ts";
import {
  appRoot,
  applicationWindow,
  destroyApplicationFrame,
  makeCurrent,
  nextFrameLoad,
  openEmptyProject,
  reloadProject,
  waitSaved,
} from "../support/exact-dist-frame.ts";
import { manuscriptBody, manuscriptIsEditable, MANUSCRIPT_EDITOR_SELECTOR }
  from "../support/manuscript-surface.ts";

let applicationFrame: HTMLIFrameElement | undefined;

afterEach(async () => {
  if (applicationFrame !== undefined) await destroyApplicationFrame(applicationFrame);
  applicationFrame = undefined;
  await updateClientSessionCookie({ action: "clear" });
  document.body.replaceChildren();
});

function chapterTitles(root: Element | null | undefined): string[] {
  return [...(root?.querySelectorAll('nav[aria-label="稿件目录"] [data-chapter-title]') ?? [])]
    .map((node) => node.textContent?.trim() ?? "");
}

it("the author creates Chapters from each entry of the tree, and each new Chapter opens for the author", async () => {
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
    message: readyRoot?.querySelector("p")?.textContent ?? null,
    editor: readyRoot?.querySelector(MANUSCRIPT_EDITOR_SELECTOR) !== null,
  }).toEqual({
    alert: false,
    bootState: "protected-ready",
    heading: "StoryOS",
    message: "本地写作已就绪。",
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
  await beginInlineVolumeCreation(frame.contentDocument);
  const nextVolumeTitle = frame.contentDocument!.querySelector<HTMLInputElement>('form[data-create-volume] input[name="volume-title"]')!;
  nextVolumeTitle.value = "Volume B"; nextVolumeTitle.form!.requestSubmit();
  await expect.poll(() => frame.contentDocument?.querySelectorAll("li[data-volume-id]").length).toBe(2);
  await beginInlineChapterCreation(frame.contentDocument,
    frame.contentDocument!.querySelector("li[data-volume-id]")!.getAttribute("data-volume-id")!);
  await expect.poll(() =>
    frame.contentDocument?.querySelector('#app form[data-create-chapter] input[name="chapter-title"]')
      ?.tagName
  ).toBe("INPUT");

  const documentRoot = frame.contentDocument!;
  const root = appRoot(frame);
  const realm = applicationWindow(frame);
  // Each entry opens the new Chapter with a focused caret at its start, and the text typed at once goes into it.
  const typeIntoNew = async (title: string, text: string) => {
    await expect.poll(() => {
      const editor = root.querySelector<HTMLElement>(MANUSCRIPT_EDITOR_SELECTOR);
      const selection = realm.getSelection();
      return {
        state: root.getAttribute("data-boot-state"),
        heading: root.querySelector("h2")?.textContent,
        marked: root.querySelector('nav[aria-label="稿件目录"] button[aria-current="true"]')?.textContent,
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
  };
  const create = async (name: string, titles: string[]) => {
    await expect.poll(() => documentRoot.querySelector("form[data-create-chapter] input")?.tagName).toBe("INPUT");
    const input = documentRoot.querySelector<HTMLInputElement>('form[data-create-chapter] input')!;
    input.value = name;
    input.form!.requestSubmit();
    await expect.poll(() => chapterTitles(root)).toEqual(titles);
    await expect.poll(() => documentRoot.querySelector("form[data-create-chapter]")).toBeNull();
  };
  // The Volume row of a Project with no Chapter.
  await create("Chapter A", ["Chapter A"]);
  await typeIntoNew("Chapter A", "Alpha.");

  const open = async (index: number, pointer = false) => {
    const row = documentRoot.querySelectorAll<HTMLElement>("li[data-chapter-id]")[index]!;
    const trigger = row.querySelector<HTMLButtonElement>("[data-chapter-menu]")!;
    trigger.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    if (pointer) row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 180, clientY: 240 }));
    else trigger.click();
    await expect.poll(() => documentRoot.querySelector(".chapter-creation-menu")?.tagName).toBe("DIV");
    const menu = documentRoot.querySelector<HTMLElement>(".chapter-creation-menu")!;
    const rect = trigger.getBoundingClientRect();
    await expect.poll(() => [menu.getBoundingClientRect().left, menu.getBoundingClientRect().top])
      .toEqual(pointer ? [180, 240] : [rect.left, rect.bottom + 4]);
    expect(documentRoot.defaultView!.getComputedStyle(menu).fontSize).toBe("12px");
    return [...menu.querySelectorAll<HTMLButtonElement>("button[data-chapter-placement]")].map((button) => button.dataset.chapterPlacement);
  };
  // The menu of each Chapter row has both actions: the only Chapter, the last Chapter, and the first Chapter (#1991).
  expect(await open(0, true)).toEqual(["before", "after"]);
  await page.screenshot({ element: frame, path: "../../../../target/issue-254/chapter-pointer-menu.png" });
  documentRoot.querySelector<HTMLButtonElement>('[data-chapter-placement="after"]')!.click();
  await create("Chapter B", ["Chapter A", "Chapter B"]);
  await typeIntoNew("Chapter B", "Bravo.");
  expect(await open(1)).toEqual(["before", "after"]);
  await page.screenshot({ element: frame, path: "../../../../target/issue-254/chapter-overflow-menu.png" });
  documentRoot.querySelector<HTMLButtonElement>('[data-chapter-placement="before"]')!.click();
  await expect.poll(() => documentRoot.querySelector(".inline-chapter-creation")?.tagName).toBe("LI");
  const inline = documentRoot.querySelector(".inline-chapter-creation")!;
  expect(inline.previousElementSibling?.querySelector("[data-chapter-title]")?.textContent).toBe("Chapter A");
  expect(inline.nextElementSibling?.querySelector("[data-chapter-title]")?.textContent).toBe("Chapter B");
  await page.screenshot({ element: frame, path: "../../../../target/issue-254/chapter-inline-title.png" });
  await create("Chapter C", ["Chapter A", "Chapter C", "Chapter B"]);
  await typeIntoNew("Chapter C", "Charlie.");
  expect(await open(0)).toEqual(["before", "after"]);
  expect(await open(2)).toEqual(["before", "after"]);
  documentRoot.querySelector<HTMLButtonElement>('[data-chapter-placement="after"]')!.click();
  await expect.poll(() => documentRoot.querySelector("form[data-create-chapter] input")?.tagName).toBe("INPUT");
  documentRoot.querySelector<HTMLInputElement>('form[data-create-chapter] input')!
    .dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Escape" }));
  await expect.poll(() => documentRoot.querySelector("form[data-create-chapter]")).toBeNull();
  expect(chapterTitles(root)).toEqual(["Chapter A", "Chapter C", "Chapter B"]);

  // The top menu of the tree appends to the last Volume.
  await beginInlineChapterCreation(documentRoot);
  expect(documentRoot.querySelector("form[data-create-chapter]")?.closest("li[data-volume-id]")?.querySelector("[data-volume-title]")?.textContent).toBe("Volume B");
  await create("Chapter D", ["Chapter A", "Chapter C", "Chapter B", "Chapter D"]);
  await typeIntoNew("Chapter D", "Delta.");
  // The Volume row of a ready Project.
  const volumeA = documentRoot.querySelector("li[data-volume-id]")!;
  await beginInlineChapterCreation(documentRoot, volumeA.getAttribute("data-volume-id")!);
  await create("Chapter E", ["Chapter A", "Chapter C", "Chapter B", "Chapter E", "Chapter D"]);
  await typeIntoNew("Chapter E", "Echo.");

  const chapterItems = [...root.querySelectorAll('nav[aria-label="稿件目录"] > ul > li > ul > li')];
  expect(chapterItems.map((item) => item.getAttribute("data-chapter-order"))).toEqual(["1", "2", "3", "4", "1"]);
  expect(root.textContent).not.toContain("模型");
  expect(root.textContent).not.toContain("Agent");
  const projectId = root.querySelector("[data-project-id]")!.getAttribute("data-project-id")!;
  const ids = new Map([...root.querySelectorAll('nav[aria-label="稿件目录"] button[data-chapter-id]')]
    .map((button) => [button.textContent ?? "", button.getAttribute("data-chapter-id")!]));
  // After a new load, the last new Chapter is current, and each Chapter has the text typed into it.
  const reloaded = await reloadProject(frame, projectId);
  await expect.poll(() => chapterTitles(reloaded))
    .toEqual(["Chapter A", "Chapter C", "Chapter B", "Chapter E", "Chapter D"]);
  const bodies: Record<string, string> = {};
  bodies[reloaded.querySelector("h2")!.textContent!] = manuscriptBody(reloaded.querySelector(MANUSCRIPT_EDITOR_SELECTOR)!);
  for (const title of ["Chapter A", "Chapter C", "Chapter B", "Chapter D"]) {
    await makeCurrent(frame, ids.get(title)!, title);
    bodies[title] = manuscriptBody(appRoot(frame).querySelector(MANUSCRIPT_EDITOR_SELECTOR)!);
  }
  expect(bodies).toEqual({ "Chapter E": "Echo.", "Chapter A": "Alpha.", "Chapter C": "Charlie.", "Chapter B": "Bravo.",
    "Chapter D": "Delta." });
  await page.screenshot({ element: frame, path: "../../../../target/issue-254/chapter-relative-reloaded.png" });
});
