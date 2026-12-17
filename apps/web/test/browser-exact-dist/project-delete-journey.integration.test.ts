import { afterEach, expect, it } from "vitest";

import { updateClientSessionCookie } from "../support/browser-command-client.ts";
import {
  appRoot,
  applicationWindow,
  closeApplicationFrame,
  destroyApplicationFrame,
  nextFrameLoad,
  openApplicationFrame,
  openProjectWithChapters,
} from "../support/exact-dist-frame.ts";
import { beginTreeAction } from "../support/inline-chapter-creation.ts";

// #2225: the author deletes a Project from the home page of one tab while another tab has it open (ADR 0120).

const tabs: HTMLIFrameElement[] = [];

afterEach(async () => {
  for (const tab of tabs.splice(0)) await destroyApplicationFrame(tab);
  await closeApplicationFrame();
  await updateClientSessionCookie({ action: "clear" });
  document.body.replaceChildren();
});

it("the author deletes an open Project from the home page, and the other tab shows that it is deleted", async () => {
  const workspace = await openApplicationFrame("StoryOS exact-dist Project to delete");
  tabs.push(workspace);
  const projectId = await openProjectWithChapters(workspace, "Delete Source", ["Chapter A"]);
  const journals = async () => (await applicationWindow(workspace).indexedDB.databases())
    .filter(({ name }) => name?.endsWith(`:${projectId}`) === true).length;
  const openJournals = await journals();

  const home = await openApplicationFrame("StoryOS exact-dist home page that deletes");
  const root = appRoot(home);
  const row = `div[data-project-id="${projectId}"]`;
  await expect.poll(() => root.querySelector(row)).not.toBeNull();
  await beginTreeAction(root, row, "[data-delete-project]");
  root.querySelector<HTMLButtonElement>(`${row} [data-delete-project]`)!.click();
  // The question is a card in the body of the page.
  const page = home.contentDocument!;
  await expect.poll(() => ["h2", ".workspace-card-content p"]
    .map((part) => page.querySelector(`[data-project-delete-confirm] ${part}`)?.textContent))
    .toEqual(["永久删除《Delete Source》？", "正文、对话、记忆和导出都会删除，无法恢复。"]);
  page.querySelector<HTMLButtonElement>("[data-project-delete-permanently]")!.click();
  await expect.poll(() => ({
    listed: root.querySelector(`[data-project-id="${projectId}"]`) !== null,
    dialog: page.querySelector("[data-project-delete-confirm]") !== null,
  })).toEqual({ listed: false, dialog: false });

  const other = appRoot(workspace);
  await expect.poll(() => ({
    state: other.getAttribute("data-boot-state"),
    heading: other.querySelector("[data-project-deleted] h1")?.textContent,
    link: other.querySelector("[data-project-deleted] a")?.getAttribute("href"),
  })).toEqual({ state: "project-deleted", heading: "此项目已删除", link: "/" });
  await expect.poll(journals).toBe(0);

  const reopened = nextFrameLoad(home);
  home.src = `/projects/${projectId}`;
  await reopened;
  await expect.poll(() => appRoot(home).getAttribute("data-boot-state")).toBe("project-blocked");
  expect({ openJournals, journals: await journals() }).toEqual({ openJournals: 1, journals: 0 });
});
