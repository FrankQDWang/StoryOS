import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import "../support/short-poll.ts";
import { CHAPTER_B, CHAPTER_C, P, READ_C, JUMP, SWITCH, UNDO, openWorkspace, searchMatch, suggestFromRun, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { SECOND, click } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { BLOCK, CHAPTER, jsonResponse } from "./scenario.ts";
import { createsD, heldUndo, shortLimits, undo } from "./undo-decision-page.ts";

// The page stops the input of an editor for a command or an open, and gives it back to the same editor.
useArrivalWorkspace();
type Page = Awaited<ReturnType<typeof openWorkspace>>;
const PROJECT_READ = `GET ${P}`;
const REFUSED = { kind: "refused", reason: "invalid_chapter_join" };
const held = (page: Page, name: string) => expect.poll(() => page.server.isHeld(name), { timeout: 5_000 }).toBe(true);
/** Clicks in the text, and goes to the place after "Ba". */
const inMiddle = async (page: Page) => {
  await userEvent.click(page.editor().querySelector("p")!);
  getSelection()!.collapse(page.editor().querySelector("p")!.firstChild, 2);
  await frames(3);
};
/** Clicks the row of a change in `chapterId`, which is not in the first paragraph, and holds `request`. */
const jumpsTo = async (chapterId: string, request: string, prepare: (server: Page["server"]) => void) => {
  const page = await openWorkspace((server) => {
    server.acceptEdits = true;
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, body: "Base\nSecond",
      blocks: [[BLOCK, "Base"], [SECOND, "Second"]].map(([id, text]) => ({ manuscript_block_id: id!, text: text! })) };
    suggestFromRun(server, chapterId, chapterId === CHAPTER ? SECOND : BLOCK);
    prepare(server);
  });
  page.server.hold(request);
  await click(JUMP);
  await held(page, request);
  await inMiddle(page);
  return page;
};
/** The jump in the open Chapter, whose command gets `effect`. */
const jumpsHere = async (effect: object) => {
  const page = await jumpsTo(CHAPTER, PROJECT_READ, (server) => { server.effect = effect; });
  page.server.hold(SWITCH);
  page.server.release(PROJECT_READ);
  await held(page, SWITCH);
  return [page, SWITCH] as const;
};
/** Clicks a search result in Chapter B, and holds `request`. */
const searches = async (request: string, prepare: (server: Page["server"]) => void) => {
  const page = await openWorkspace((server) => {
    Object.assign(server, { acceptEdits: true, search: [searchMatch(CHAPTER_B, BLOCK, 0, 2)] });
    prepare(server);
  });
  shortLimits();
  await click("[data-search-toggle]");
  await userEvent.keyboard("江上");
  await expect.poll(() => { page.pause(); return document.querySelector("[data-search-match]"); }).not.toBeNull();
  page.server.hold(request);
  await click("[data-search-match]");
  await held(page, request);
  await inMiddle(page);
  return [page, request] as const;
};
const REST = { title: "Chapter A", body: "Bxase" };
const TWO = { ...REST, body: "Bxase\nSecond" };

/** Each gives the page with the caret in a stopped editor, and the held request that ends the stop. */
it.each<[string, { title: string; body: string }, () => Promise<readonly [Page, string]>]>([
  ["a jump in the open Chapter", TWO, () => jumpsHere({ kind: "no_effect", reason: "chapter_already_current" })],
  ["a refused jump in the open Chapter", TWO, () => jumpsHere(REFUSED)],
  ["a failed jump to another Chapter", TWO, async () => [await jumpsTo(CHAPTER_C, READ_C, (server) => { server.refuse.add(READ_C); }), READ_C]],
  ["a refused search result in another Chapter", REST, () => searches(SWITCH, (server) => { server.effect = REFUSED; })],
  ["a search result in another Chapter whose command gets no answer", REST, () => searches(PROJECT_READ, (server) => { server.unreachableSwitch = 2; })],
  ["a refused ⌘Z of a new Chapter", { title: "Chapter D", body: "x" }, async () => {
    const page = await openWorkspace((server) => { Object.assign(server, { acceptEdits: true, undoEdits: true, deleteChapter: true }); });
    await createsD(page);
    page.server.undoEdits = false;
    page.server.routes.set(UNDO, () => jsonResponse({ schema_id: "storyos.problem.v1", code: "forbidden", message: "No." }, 403));
    page.server.hold(UNDO);
    await undo();
    await heldUndo(page);
    return [page, UNDO];
  }],
])("goes on at the caret after %s", async (_name, { title, body }, stops) => {
  const [page, request] = await stops();
  page.server.release(request);
  await expect.poll(page.ready).toMatchObject({ title, editable: true });
  await frames(5);
  await userEvent.keyboard("{ArrowLeft}xy{Backspace}");
  await expect.poll(() => [page.shown().body, page.saveState()]).toEqual([body, "saved"]);
  expect([page.ready().title, document.activeElement === page.editor()]).toEqual([title, true]);
});
