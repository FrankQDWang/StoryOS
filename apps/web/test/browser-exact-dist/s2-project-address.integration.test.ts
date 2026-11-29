import { afterEach, expect, it } from "vitest";

import { updateClientSessionCookie } from "../support/browser-command-client.ts";
import {
  appRoot,
  applicationWindow,
  closeApplicationFrame,
  makeCurrent,
  nextFrameLoad,
  openApplicationFrame,
  openEmptyProject,
  openProjectWithChapters,
} from "../support/exact-dist-frame.ts";
import { beginTreeAction } from "../support/inline-chapter-creation.ts";
import { MANUSCRIPT_EDITOR_SELECTOR } from "../support/manuscript-surface.ts";

// ADR 0108, section 3 (#1992): the address of an open Project, the way back to the list, and the tab title.

afterEach(async () => {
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
    heading: root?.querySelector("h2")?.textContent,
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

/** Renames the Project of the workspace in `frame` to `title`, and waits for the new heading. */
async function renameProject(frame: HTMLIFrameElement, title: string): Promise<void> {
  const root = appRoot(frame);
  await beginTreeAction(root, ".project-heading", "[data-begin-rename-project]");
  root.querySelector<HTMLButtonElement>("[data-begin-rename-project]")!.click();
  await expect.poll(() => root.querySelector('input[name="rename-title"]')).not.toBeNull();
  const input = root.querySelector<HTMLInputElement>('input[name="rename-title"]')!;
  input.value = title;
  input.form!.requestSubmit();
  await expect.poll(() => root.querySelector(".project-heading h1")?.textContent, { timeout: 10_000 }).toBe(title);
}

it("opens a Project at its address, and the back button, the forward button, a reload, and the link go to the right "
  + "page", { timeout: 90_000 }, async () => {
  const frame = await openApplicationFrame("Project address");
  await expect.poll(() => page(frame).state, { timeout: 10_000 }).toBe("protected-ready");
  expect(page(frame)).toEqual({ state: "protected-ready", path: "/", tab: "StoryOS", heading: undefined });

  // A Project that the home page creates opens at its address.
  const titleInput = appRoot(frame).querySelector<HTMLInputElement>('input[name="title"]')!;
  titleInput.value = "Address Novel";
  titleInput.form!.requestSubmit();
  await expect.poll(() => page(frame).heading, { timeout: 15_000 }).toBe("第一章");
  const projectId = appRoot(frame).querySelector("[data-project-id]")?.getAttribute("data-project-id") ?? "";
  const project = { state: "project-ready", path: `/projects/${projectId}`, tab: "第一章 · Address Novel",
    heading: "第一章" };
  const home = { state: "protected-ready", path: "/", tab: "StoryOS", heading: undefined };
  expect(page(frame)).toEqual(project);

  const realm = () => applicationWindow(frame);
  expect(await afterLoad(frame, () => { realm().history.back(); }, "protected-ready")).toEqual(home);
  expect(await afterLoad(frame, () => { realm().history.forward(); }, "project-ready")).toEqual(project);
  expect(await afterLoad(frame, () => { realm().location.reload(); }, "project-ready")).toEqual(project);

  // The link next to the Project title goes to the list of Projects.
  const link = appRoot(frame).querySelector<HTMLAnchorElement>(".project-heading a[data-project-list-link]");
  expect({ href: link?.getAttribute("href"), label: link?.getAttribute("aria-label") })
    .toEqual({ href: "/", label: "项目列表" });
  expect(await afterLoad(frame, () => { link!.click(); }, "protected-ready")).toEqual(home);

  // A Project that the list opens is also at its address, and the back button goes to the list again.
  await expect.poll(() => appRoot(frame).querySelector(`button[data-project-id="${projectId}"]`)).not.toBeNull();
  appRoot(frame).querySelector<HTMLButtonElement>(`button[data-project-id="${projectId}"]`)!.click();
  await expect.poll(() => page(frame), { timeout: 15_000 }).toEqual(project);
  expect(await afterLoad(frame, () => { realm().history.back(); }, "protected-ready")).toEqual(home);
});

it("shows the shown Chapter and the Project in the tab title, also after a switch and each rename", {
  timeout: 90_000,
}, async () => {
  const frame = await openApplicationFrame("Tab title");
  await openProjectWithChapters(frame, "Title Novel", ["Chapter A", "Chapter B"]);
  const root = appRoot(frame);
  expect(page(frame).tab).toBe("Chapter A · Title Novel");

  const chapterB = [...root.querySelectorAll('nav[aria-label="稿件目录"] button[data-chapter-id]')]
    .find((button) => button.textContent === "Chapter B")?.getAttribute("data-chapter-id") ?? "";
  await makeCurrent(frame, chapterB, "Chapter B");
  await expect.poll(() => page(frame).tab).toBe("Chapter B · Title Novel");

  // A rename of the shown Chapter changes the tab title, also when the heading of the editor keeps its title.
  await beginTreeAction(root, `li[data-chapter-id="${chapterB}"]`, "[data-begin-rename-chapter]");
  root.querySelector<HTMLButtonElement>(`li[data-chapter-id="${chapterB}"] [data-begin-rename-chapter]`)!.click();
  await expect.poll(() => root.querySelector('form[data-rename-chapter] input[name="chapter-title"]')).not.toBeNull();
  const chapterInput = root.querySelector<HTMLInputElement>('form[data-rename-chapter] input[name="chapter-title"]')!;
  chapterInput.value = "Chapter B2";
  chapterInput.form!.requestSubmit();
  await expect.poll(() => page(frame).tab, { timeout: 10_000 }).toBe("Chapter B2 · Title Novel");

  await renameProject(frame, "Title Novel 2");
  expect(page(frame).tab).toBe("Chapter B2 · Title Novel 2");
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
