import { afterEach, expect, it } from "vitest";

import { getChapter } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { requestResult } from "../../src/indexed-db-request.ts";
import { applyTrustedInput, updateClientSessionCookie } from "../support/browser-command-client.ts";
import {
  focusManuscriptEnd,
  manuscriptBody,
  manuscriptEditor,
} from "../support/manuscript-surface.ts";
import {
  appRoot,
  applicationWindow,
  closeApplicationFrame,
  openApplicationFrame,
  openFirstChapterForm,
  reloadProject,
  submitChapterForm,
  openEmptyProject,
  submitVolumeForm,
  waitSaved,
} from "../support/exact-dist-frame.ts";

const SETTLED = "Settled prose";
const FULL = "Settled prose more";

afterEach(async () => {
  await closeApplicationFrame();
  await updateClientSessionCookie({ action: "clear" });
  document.body.replaceChildren();
});

/** The count of the unsaved texts of the Project in the browser. */
async function unsavedTextCount(realm: Window, projectId: string): Promise<number> {
  const name = (await realm.indexedDB.databases()).map((database) => database.name)
    .find((value) => value?.startsWith("storyos-local-edit-journal:") === true && value.endsWith(`:${projectId}`));
  if (name === undefined) throw new Error("the Local Edit Journal of the Project is missing");
  const database = await requestResult(realm.indexedDB.open(name));
  try {
    return await requestResult(database.transaction("metadata").objectStore("metadata")
      .count(IDBKeyRange.bound("unsaved_text:", "unsaved_text:\uffff")));
  } finally {
    database.close();
  }
}

it("recovers Local Edit Journal text after reload without a second Author Edit", async () => {
  const frame = await openApplicationFrame("StoryOS exact-dist Local Edit Journal recovery");
  await openEmptyProject(frame, "Journal Recovery Novel");
  await submitVolumeForm(frame, "Volume A");
  await openFirstChapterForm(frame);
  await submitChapterForm(frame, "Chapter A");
  await expect.poll(() =>
    frame.contentDocument?.querySelector("#app")?.getAttribute("data-boot-state")
  ).toBe("project-ready");

  let root = appRoot(frame);
  const realm = applicationWindow(frame);
  let editor = manuscriptEditor(root, realm);
  editor.focus();
  focusManuscriptEnd(editor, realm);
  await applyTrustedInput({ operation: "insert_text", text: SETTLED });
  await expect.poll(() => manuscriptBody(editor), { timeout: 10_000 }).toBe(SETTLED);
  await waitSaved(root, undefined, { timeout: 15_000 });

  const projectId = root.querySelector("[data-project-id]")?.getAttribute("data-project-id");
  const chapterId = root.querySelector<HTMLButtonElement>(
    'nav[aria-label="稿件目录"] button[data-chapter-id]',
  )?.getAttribute("data-chapter-id");
  if (projectId === null || projectId === undefined
    || chapterId === null || chapterId === undefined) {
    throw new Error("the Project or Chapter identity is missing");
  }

  root = await reloadProject(frame, projectId);
  editor = manuscriptEditor(root, applicationWindow(frame));
  expect(manuscriptBody(editor)).toBe(SETTLED);
  await waitSaved(root, undefined, { timeout: 15_000 });

  editor.focus();
  focusManuscriptEnd(editor, applicationWindow(frame));
  await applyTrustedInput({ operation: "insert_text", text: " more" });
  await expect.poll(() => manuscriptBody(editor), { timeout: 10_000 }).toBe(FULL);
  // The editor shows `saving` before the store has the text, so the reload waits for its row, or for the save (#1773).
  await expect.poll(async () => await unsavedTextCount(applicationWindow(frame), projectId) > 0
    || root.querySelector("[data-save-state]")?.getAttribute("data-save-state") === "saved", { timeout: 10_000 }).toBe(true);

  root = await reloadProject(frame, projectId);
  editor = manuscriptEditor(root, applicationWindow(frame));
  await expect.poll(() => manuscriptBody(editor), { timeout: 10_000 }).toBe(FULL);
  await waitSaved(root, undefined, { timeout: 15_000 });

  const afterReload = applicationWindow(frame);
  const firstRecovered = await getChapter({
    baseUrl: afterReload.location.origin,
    projectId,
    chapterId,
    fetchImpl: afterReload.fetch.bind(afterReload),
  });
  expect(firstRecovered.chapter.current_revision.body).toBe(FULL);

  root = await reloadProject(frame, projectId);
  editor = manuscriptEditor(root, applicationWindow(frame));
  expect(manuscriptBody(editor)).toBe(FULL);
  await waitSaved(root, undefined, { timeout: 15_000 });
  const afterRepeat = applicationWindow(frame);
  const repeated = await getChapter({
    baseUrl: afterRepeat.location.origin,
    projectId,
    chapterId,
    fetchImpl: afterRepeat.fetch.bind(afterRepeat),
  });
  expect(repeated.chapter.current_revision).toEqual(firstRecovered.chapter.current_revision);
});
