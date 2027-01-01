import { afterEach, expect, it } from "vitest";

import { applyTrustedInput, updateAuthorEditSubmissionHold, updateClientSessionCookie }
  from "../support/browser-command-client.ts";
import {
  appRoot,
  applicationWindow,
  chapterButton,
  closeApplicationFrame,
  makeCurrent,
  nextFrameLoad,
  openApplicationFrame,
  openEmptyProject,
  openProjectWithChapters,
  waitSaved,
} from "../support/exact-dist-frame.ts";
import { beginTreeAction, selectTreeChapter, nothingWaits } from "../support/inline-chapter-creation.ts";
import { focusManuscriptEnd, manuscriptBody, manuscriptEditor, manuscriptIsEditable, MANUSCRIPT_EDITOR_SELECTOR }
  from "../support/manuscript-surface.ts";
import { withoutNumber } from "../support/chapter-name.ts";

// #1992: the address of an open Project, the way back to the list, and the tab title.

afterEach(async () => {
  await updateAuthorEditSubmissionHold({ action: "release" });
  await closeApplicationFrame();
  await updateClientSessionCookie({ action: "clear" });
  document.body.replaceChildren();
});

/** The boot state, the address, the tab title, and the shown Chapter of the page in `frame`. */
function page(frame: HTMLIFrameElement) {
  const root = frame.contentDocument?.querySelector("#app");
  return {
    state: root?.getAttribute("data-boot-state"),
    path: frame.contentWindow?.location.pathname,
    tab: frame.contentDocument?.title,
    heading: withoutNumber(root?.querySelector("h2")?.textContent),
  };
}

/** Runs `step`, waits for the next page load of `frame`, and returns the page when it has `state`. */
async function afterLoad(frame: HTMLIFrameElement, step: () => void, state: string) {
  const loaded = nextFrameLoad(frame);
  step();
  await loaded;
  await expect.poll(() => page(frame).state, { timeout: 10_000 }).toBe(state);
  if (state === "project-ready") {
    await expect.poll(() => appRoot(frame).querySelector(MANUSCRIPT_EDITOR_SELECTOR) !== null).toBe(true);
  }
  return page(frame);
}

/** Opens the menu of the Project title in `frame`, and gives its row that `selector` names when the row shows. */
async function projectMenuRow(frame: HTMLIFrameElement, selector: string): Promise<HTMLElement> {
  const root = appRoot(frame);
  root.querySelector<HTMLButtonElement>(".project-heading [data-project-menu]")!.click();
  await expect.poll(() => root.querySelector(`[data-project-choices] ${selector}`), { timeout: 10_000 }).not.toBeNull();
  return root.querySelector<HTMLElement>(`[data-project-choices] ${selector}`)!;
}

/** Renames the Project of the workspace in `frame` to `title`, and waits for the new heading and the answer. */
async function renameProject(frame: HTMLIFrameElement, title: string): Promise<void> {
  const root = appRoot(frame);
  await beginTreeAction(root, ".project-heading", "[data-begin-rename-project]");
  root.querySelector<HTMLButtonElement>("[data-begin-rename-project]")!.click();
  await expect.poll(() => root.querySelector('input[name="rename-title"]')).not.toBeNull();
  const input = root.querySelector<HTMLInputElement>('input[name="rename-title"]')!;
  input.value = title;
  input.form!.requestSubmit();
  await expect.poll(() => root.querySelector(".project-heading h1")?.textContent, { timeout: 10_000 }).toBe(title);
  await nothingWaits(root);
}

it("opens a Project at its address, and a reload, the back and forward buttons, and the link go to the right page", {
  timeout: 90_000,
}, async () => {
  const frame = await openApplicationFrame("Project address");
  await expect.poll(() => page(frame).state, { timeout: 10_000 }).toBe("protected-ready");
  const home = { state: "protected-ready", path: "/", tab: "StoryOS", heading: undefined };
  expect(page(frame)).toEqual(home);

  // A Project that the home page creates opens at its address, and a reload keeps it.
  const titleInput = appRoot(frame).querySelector<HTMLInputElement>('input[name="title"]')!;
  titleInput.value = "Address Novel";
  titleInput.form!.requestSubmit();
  await expect.poll(() => page(frame).heading, { timeout: 15_000 }).toBe("章节名");
  const projectId = appRoot(frame).querySelector("[data-project-id]")?.getAttribute("data-project-id") ?? "";
  const project = { state: "project-ready", path: `/projects/${projectId}`, tab: "第1章 · Address Novel",
    heading: "章节名" };
  expect(page(frame)).toEqual(project);
  const realm = () => applicationWindow(frame);
  expect(await afterLoad(frame, () => { realm().location.reload(); }, "project-ready")).toEqual(project);
  expect(await afterLoad(frame, () => { realm().history.back(); }, "protected-ready")).toEqual(home);
  expect(await afterLoad(frame, () => { realm().history.forward(); }, "project-ready")).toEqual(project);

  // 全部项目 in the menu of the Project title goes to the list of Projects.
  const all = await projectMenuRow(frame, "[data-all-projects]");
  expect({ href: all.getAttribute("href"), text: all.textContent }).toEqual({ href: "/", text: "全部项目" });
  expect(await afterLoad(frame, () => { all.click(); }, "protected-ready")).toEqual(home);

  // A Project that the list opens is also at its address. The back button in the same page goes to the list, and the
  // forward button to the Project again.
  await expect.poll(() => appRoot(frame).querySelector(`button[data-project-id="${projectId}"]`)).not.toBeNull();
  appRoot(frame).querySelector<HTMLButtonElement>(`button[data-project-id="${projectId}"]`)!.click();
  await expect.poll(() => page(frame), { timeout: 15_000 }).toEqual(project);
  expect(await afterLoad(frame, () => { realm().history.back(); }, "protected-ready")).toEqual(home);
  expect(await afterLoad(frame, () => { realm().history.forward(); }, "project-ready")).toEqual(project);

  // The menu of the Project title of another Project opens this Project at its address, as the list does.
  await afterLoad(frame, () => { frame.src = "/"; }, "protected-ready");
  const otherInput = appRoot(frame).querySelector<HTMLInputElement>('input[name="title"]')!;
  otherInput.value = "Other Novel";
  otherInput.form!.requestSubmit();
  await expect.poll(() => page(frame).tab, { timeout: 15_000 }).toBe("第1章 · Other Novel");
  const row = await projectMenuRow(frame, `[data-project-choice="${projectId}"]`);
  expect({ href: row.getAttribute("href"), text: row.textContent })
    .toEqual({ href: `/projects/${projectId}`, text: "Address Novel" });
  expect(await afterLoad(frame, () => { row.click(); }, "project-ready")).toEqual(project);
});

it("has the letter of a Chapter that did not open yet after the back button and the way forward", {
  timeout: 90_000,
}, async () => {
  const frame = await openApplicationFrame("Back before the open");
  const projectId = await openProjectWithChapters(frame, "Stay Novel", ["Chapter A", "Chapter B"]);
  // The list opens the Project, so the Project and the list are entries of the same page.
  await afterLoad(frame, () => { frame.src = "/"; }, "protected-ready");
  await expect.poll(() => appRoot(frame).querySelector(`button[data-project-id="${projectId}"]`)).not.toBeNull();
  appRoot(frame).querySelector<HTMLButtonElement>(`button[data-project-id="${projectId}"]`)!.click();
  await expect.poll(() => page(frame).heading, { timeout: 15_000 }).toBe("Chapter A");
  const root = appRoot(frame);
  const win = applicationWindow(frame);
  const chapterB = chapterButton(root, "Chapter B")?.getAttribute("data-chapter-id") ?? "";

  // The Set Current Chapter command waits, so the letter in the Arriving Chapter is only in the store of the browser (ADR 0168).
  await updateAuthorEditSubmissionHold({ action: "hold_set_current_chapter" });
  await selectTreeChapter(root, chapterB, { arrival: "in-progress" });
  await expect.poll(() => win.document.documentElement.dataset.storyosHeldRequests, { timeout: 15_000 }).toBe("1");
  await expect.poll(() => ({ heading: page(frame).heading, editable: manuscriptIsEditable(manuscriptEditor(root, win)),
    arriving: root.querySelector("[data-arrival-no-open-suggestion]")?.getAttribute("data-arrival-no-open-suggestion") }),
  { timeout: 15_000 }).toEqual({ heading: "Chapter B", editable: true, arriving: "true" });
  focusManuscriptEnd(manuscriptEditor(root, win), win);
  await applyTrustedInput({ operation: "insert_text", text: "?" });
  await expect.poll(() => manuscriptBody(manuscriptEditor(root, win))).toBe("?");

  // The page has the letter in the store, so it does not stay for it.
  expect(await afterLoad(frame, () => { win.history.back(); }, "protected-ready"))
    .toEqual({ state: "protected-ready", path: "/", tab: "StoryOS", heading: undefined });
  await updateAuthorEditSubmissionHold({ action: "release" });
  await afterLoad(frame, () => { applicationWindow(frame).history.forward(); }, "project-ready");
  // The letter waits for the open of its Chapter, and then it is saved there.
  await selectTreeChapter(appRoot(frame), chapterB, { arrival: "in-progress" });
  await expect.poll(() => ({ heading: page(frame).heading, body: manuscriptBody(manuscriptEditor(appRoot(frame), applicationWindow(frame))) }),
    { timeout: 15_000 }).toEqual({ heading: "Chapter B", body: "?" });
  await waitSaved(appRoot(frame));
  expect(appRoot(frame).querySelector("[data-local-recovery-text]")).toBeNull();
});

it("shows the shown Chapter and the Project in the tab title, also after a switch and each rename", {
  timeout: 90_000,
}, async () => {
  const frame = await openApplicationFrame("Tab title");
  await openProjectWithChapters(frame, "Title Novel", ["Chapter A", "Chapter B"]);
  const root = appRoot(frame);
  expect(page(frame).tab).toBe("第1章 Chapter A · Title Novel");

  const chapterB = [...root.querySelectorAll('nav[aria-label="稿件目录"] button[data-chapter-id]')]
    .find((button) => withoutNumber(button.textContent) === "Chapter B")?.getAttribute("data-chapter-id") ?? "";
  await makeCurrent(frame, chapterB, "Chapter B");
  await expect.poll(() => page(frame).tab).toBe("第2章 Chapter B · Title Novel");

  // A rename of the shown Chapter changes the tab title, also when the heading of the editor keeps its title.
  await beginTreeAction(root, `li[data-chapter-id="${chapterB}"]`, "[data-begin-rename-chapter]");
  root.querySelector<HTMLButtonElement>(`li[data-chapter-id="${chapterB}"] [data-begin-rename-chapter]`)!.click();
  await expect.poll(() => root.querySelector('form[data-rename-chapter] input[name="chapter-title"]')).not.toBeNull();
  const chapterInput = root.querySelector<HTMLInputElement>('form[data-rename-chapter] input[name="chapter-title"]')!;
  chapterInput.value = "Chapter B2";
  chapterInput.form!.requestSubmit();
  await expect.poll(() => page(frame).tab, { timeout: 10_000 }).toBe("第2章 Chapter B2 · Title Novel");

  await renameProject(frame, "Title Novel 2");
  expect(page(frame).tab).toBe("第2章 Chapter B2 · Title Novel 2");
});

it("shows only the Project in the tab title of a Project with no Chapter, also after a rename", {
  timeout: 60_000,
}, async () => {
  const frame = await openApplicationFrame("Empty tab title");
  await openEmptyProject(frame, "Empty Novel");
  expect(page(frame).tab).toBe("Empty Novel");
  await renameProject(frame, "Empty Novel 2");
  expect(page(frame).tab).toBe("Empty Novel 2");
});
