import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import type { RejectProposalOperationsRequest } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import "../support/short-poll.ts";
import { ACTIVITY, CHAPTER_B, P, PROPOSAL, READ_B, openProposals, openWorkspace, runEvent } from "./chapter-arrival-harness.ts";
import { rejectionAnswer } from "./decision-answer-fixture.ts";
import { cards, click, FIRST_PART, keyOf, ONE, open, OTHER_PART, RECOVERY, reroute, ROUTES, SESSION, TWO, useDecisionPage, type Workspace } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { CHAPTER, jsonResponse } from "./scenario.ts";
import { undo } from "./undo-decision-page.ts";

// ADR 0168: a Chapter that the author comes back to takes letters at once when the page knows that it has no open
// suggestion. The page knows it again after each act that can change the suggestions.
useDecisionPage();

const LIST = openProposals(CHAPTER);
const OPENING = "正在打开本章…";
const start = (fields: object = ONE, prepare: (server: Workspace["server"]) => void = () => {}) =>
  open(fields, (server) => { Object.assign(server, { undoEdits: true, sessionBases: true }); prepare(server); });
/** Each request of the page has its answer. */
const rests = async ({ server, saveState }: Workspace) => {
  await expect.poll(() => [saveState(), server.requests.length - server.answered.length]).toEqual(["saved", 0]);
  await frames(10);
  await expect.poll(() => [saveState(), server.requests.length - server.answered.length]).toEqual(["saved", 0]);
};
/** Clicks Chapter B and Chapter A again at once, clicks the text, and types three letters, before the read of B has its answer. */
async function comesBack(page: Workspace, block = 1) {
  page.server.hold(READ_B);
  page.button(CHAPTER_B).click();
  await expect.poll(() => page.server.isHeld(READ_B)).toBe(true);
  page.button(CHAPTER).click();
  await frames(3);
  const [footer, { editable }] = [page.footer(), page.shown()];
  await userEvent.click(page.editor().querySelectorAll("p")[block]!);
  await userEvent.keyboard("{End}xyz");
  await frames(5);
  const typed = page.shown().body;
  page.server.release(READ_B);
  await rests(page);
  return { footer, editable, typed, stored: page.server.texts[CHAPTER]!.body };
}
const taken = (body: string) => ({ footer: "", editable: true, typed: body, stored: body });
const lists = (page: Workspace) => page.server.requests.filter((name) => name === LIST).length;
const WITHDRAWN = { ...ONE, ...RECOVERY };

it.each<[string, object, string, string]>([
  ["拒绝", ONE, "reject", "Base"], ["接受", ONE, "accept", "First new."], ["撤回", WITHDRAWN, "withdraw", "Base"],
])("takes the letters at once after %s, with one read of the suggestions", async (_name, fields, control, first) => {
  const page = await start(fields);
  const before = lists(page);
  await click(`[data-proposal-${control}]`);
  await rests(page);
  const reads = lists(page) - before;

  expect({ reads, ...await comesBack(page) }).toEqual({ reads: 1, ...taken(`${first}\nSecondxyz\nThird`) });
});

it.each<[string, object, string]>([["拒绝", ONE, "reject"], ["接受", ONE, "accept"], ["撤回", WITHDRAWN, "withdraw"]])(
  "takes no letter after ⌘Z of %s, because its suggestion is open again", async (_name, fields, control) => {
    const page = await start(fields);
    await click(`[data-proposal-${control}]`);
    await rests(page);
    await undo();
    await rests(page);
    const before = cards();

    const body = "Base\nSecond\nThird";
    expect({ before, ...await comesBack(page), after: cards() }).toEqual({ before: [FIRST_PART.operation_id], footer: OPENING, editable: false, typed: body, stored: body, after: [FIRST_PART.operation_id] });
  });

it.each(["the list has no answer yet", "each read of the list fails"])("takes no letter after ⌘Z of 拒绝 while %s", async (state) => {
  const page = await start();
  await click("[data-proposal-reject]");
  await rests(page);
  if (state === "each read of the list fails") reroute(page.server, LIST, () => { throw new TypeError("Failed to fetch"); });
  else page.server.holdAnswer(LIST);
  const before = lists(page);
  await undo();
  await expect.poll(() => lists(page)).toBeGreaterThan(before);
  await frames(5);
  page.server.hold(READ_B);
  page.button(CHAPTER_B).click();
  await expect.poll(() => page.server.isHeld(READ_B)).toBe(true);
  page.button(CHAPTER).click();
  await frames(5);
  const { editable } = page.shown();
  await userEvent.click(page.editor().querySelectorAll("p")[0]!);
  await userEvent.keyboard("xyz");
  await frames(5);
  const typed = page.shown().body;
  for (const name of [LIST, READ_B]) if (page.server.isHeld(name)) page.server.release(name);

  expect({ editable, typed }).toEqual({ editable: false, typed: "Base\nSecond\nThird" });
});

it("takes no letter after a refused 拒绝 whose other change still waits, and reads the suggestions one time", async () => {
  const page = await start(TWO);
  reroute(page.server, ROUTES.reject, async (decided, init) => {
    // Another tab rejected the first change.
    const request = JSON.parse(String(init?.body)) as RejectProposalOperationsRequest;
    request.reject_proposal_operations_input.selected_pending_operation_ids = [FIRST_PART.operation_id];
    await decided({ body: JSON.stringify(request), headers: { "idempotency-key": crypto.randomUUID() } });
    return jsonResponse(await rejectionAnswer(String(init?.body), keyOf(init), SESSION, PROPOSAL, { kind: "refused", reason: "operation_not_pending" }));
  });
  const before = lists(page);
  await click("[data-proposal-reject]");
  await rests(page);
  const reads = lists(page) - before;

  expect({ reads, waits: cards(), ...await comesBack(page) }).toMatchObject({ reads: 1, waits: [OTHER_PART.operation_id], footer: OPENING, editable: false,
    stored: "Base\nSecond\nThird" });
});

it("takes the letters at once after a Run with no suggestion", async () => {
  const page = await openWorkspace((server) => {
    Object.assign(server, { acceptEdits: true, sessionBases: true });
    server.hold(ACTIVITY);
  });
  page.server.activity = [await runEvent()];
  page.server.release(ACTIVITY);
  await expect.poll(() => page.root.querySelector("[data-activity-processed-through]")?.getAttribute("data-activity-processed-through")).toBe("1");
  await rests(page);

  expect(await comesBack(page, 0)).toEqual(taken("Basexyz"));
});

it("reads the suggestions one time at a load, also when the first Activity read gives a Run from before it", async () => {
  // The base of the Editor Session of the tab is from before the Run.
  const page = await openWorkspace((server) => { server.sessionBases = true; });
  await rests(page);
  page.server.moveSnapshot();
  page.server.activity = [await runEvent()];
  page.server.hold(ACTIVITY);
  const before = lists(page);
  await page.reload();
  await expect.poll(() => [lists(page) - before, page.server.isHeld(ACTIVITY)]).toEqual([1, true]);
  page.server.release(ACTIVITY);
  await expect.poll(() => document.querySelector("[data-activity-processed-through]")?.getAttribute("data-activity-processed-through")).toBe("1");
  await rests(page);

  expect(lists(page) - before).toBe(1);
});

it.each(["the list", "the open"])("keeps the caret of a click in Chapter A before the page knows its suggestions, when %s answers first", async (first) => {
  const page = await start();
  page.server.holdAnswer(LIST);
  await click("[data-proposal-reject]");
  await expect.poll(() => page.server.isHeld(LIST)).toBe(true);
  page.server.hold(READ_B);
  page.button(CHAPTER_B).click();
  await expect.poll(() => page.server.isHeld(READ_B)).toBe(true);
  page.button(CHAPTER).click();
  await expect.poll(page.footer).toBe(OPENING);
  const second = page.editor().querySelectorAll("p")[1]!;
  await userEvent.click(second);
  const caret = () => {
    const { anchorNode, anchorOffset } = getSelection()!;
    return [anchorNode?.textContent, anchorOffset, page.editor().contains(document.activeElement)];
  };
  const clicked = caret();
  const [answers, later] = first === "the list" ? [LIST, READ_B] : [READ_B, LIST];
  page.server.release(answers);
  // The answer of the list permits the input before the open.
  await expect.poll(() => page.shown().editable).toBe(true);
  await frames(5);
  const now = caret();
  await userEvent.keyboard("x");
  page.server.release(later);
  await rests(page);

  const at = clicked[1] as number;
  expect({ now, body: page.shown().body }).toEqual({ now: clicked, body: `Base\n${"Second".slice(0, at)}x${"Second".slice(at)}\nThird` });
});
