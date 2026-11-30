import { afterEach, expect, it } from "vitest";

import { applyTrustedInput, updateClientSessionCookie } from "../support/browser-command-client.ts";
import {
  appRoot,
  applicationWindow,
  closeApplicationFrame,
  openApplicationFrame,
  reloadProject,
  waitSaved,
} from "../support/exact-dist-frame.ts";
import { manuscriptBody, manuscriptIsEditable, MANUSCRIPT_EDITOR_SELECTOR } from "../support/manuscript-surface.ts";

afterEach(async () => {
  await closeApplicationFrame();
  await updateClientSessionCookie({ action: "clear" });
  document.body.replaceChildren();
});

function treeTitles(root: Element, selector: string): string[] {
  return [...root.querySelectorAll(`nav[aria-label="稿件目录"] ${selector}`)]
    .map((node) => node.textContent?.trim() ?? "");
}

// ADR 0108, section 3: a new Project opens on its first Chapter with the caret in it.
it("a new Project opens on its first Chapter, and the text that the author types at once is stored", async () => {
  const frame = await openApplicationFrame("StoryOS exact-dist new Project");
  await expect.poll(() =>
    frame.contentDocument?.querySelector('#app input[name="title"]')?.tagName
  ).toBe("INPUT");
  const title = frame.contentDocument!.querySelector<HTMLInputElement>('#app input[name="title"]')!;
  title.value = "First Chapter Novel";
  title.form!.requestSubmit();
  const root = appRoot(frame);
  const realm = applicationWindow(frame);
  await expect.poll(() => {
    const editor = root.querySelector<HTMLElement>(MANUSCRIPT_EDITOR_SELECTOR);
    const selection = realm.getSelection();
    return {
      state: root.getAttribute("data-boot-state"),
      heading: root.querySelector("h2")?.textContent,
      volumes: treeTitles(root, "[data-volume-title]"),
      chapters: treeTitles(root, "[data-chapter-title]"),
      editable: editor !== null && manuscriptIsEditable(editor),
      caret: editor !== null && realm.document.activeElement === editor && selection?.isCollapsed === true
        && editor.contains(selection.anchorNode),
    };
  }, { timeout: 10_000 }).toEqual({ state: "project-ready", heading: "第一章", volumes: ["第一卷"],
    chapters: ["第一章"], editable: true, caret: true });
  const revision = await waitSaved(root);

  await applyTrustedInput({ operation: "insert_text", text: "雨落在渡口。" });
  await waitSaved(root, revision);
  const projectId = root.querySelector("[data-project-id]")!.getAttribute("data-project-id")!;
  const reloaded = await reloadProject(frame, projectId);
  expect({
    heading: reloaded.querySelector("h2")?.textContent,
    body: manuscriptBody(reloaded.querySelector(MANUSCRIPT_EDITOR_SELECTOR)!),
  }).toEqual({ heading: "第一章", body: "雨落在渡口。" });
});
