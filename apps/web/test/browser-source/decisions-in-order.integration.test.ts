import { afterEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { DECISION_RETRY_LIMIT_MS, DECISION_SEND_LIMIT_MS } from "../../src/decision-request-limit.ts";
import { AUTHOR_EDITS, CHAPTER_B, CHAPTER_C, openProposals, P, PROPOSAL, UNDO } from "./chapter-arrival-harness.ts";
import { rejectionAnswer } from "./decision-answer-fixture.ts";
import { cards, click, type Control, element, FIRST_PART, keyOf, ONE, open, OTHER_PART, page, PROPOSAL_READ, READY, reroute, ROUTES,
  sends, sentences, type Server, SESSION, suggestOther, takesInput, THIRD_PART, TWO, useDecisionPage, type Workspace } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { CHAPTER, jsonResponse } from "./scenario.ts";

// Issue 2712: a decision is an entry of the queue of the page. More than one waits, in the order of the presses, also
// between commands of the tree (ADR 0164).

useDecisionPage();
afterEach(() => { vi.restoreAllMocks(); });

const THREE = { ...TWO, operations: [FIRST_PART, OTHER_PART, THIRD_PART] };
const PARTS = [FIRST_PART, OTHER_PART, THIRD_PART].map((part) => part.operation_id);
const P2 = "018f0000-0000-7001-8000-000000259701";
const REJECTIONS_2 = `POST ${P}/proposals/${P2}/rejections`;
const RENAME = `PATCH ${P}/chapters/${CHAPTER_B}`;
const DELETE = `DELETE ${P}/chapters/${CHAPTER_C}`;
const NOT_SENT = "本次请求未能执行。";
const REFUSED = "此次拒绝未生效，请检查当前候选文字。";
const button = (control: Control, part: string) =>
  `.block-proposal[data-proposal-operation-id="${part}"] [data-proposal-${control}]`;
const press = (control: Control, part: string) => click(button(control, part));
/** The commands on candidates and on the tree in the order of the requests, with the part of each decision. */
function commands({ server }: Workspace) {
  const list: string[] = [];
  for (const control of ["accept", "reject"] as const) {
    reroute(server, ROUTES[control], (before, init) => {
      const { selected_operation_ids: ids, selected_pending_operation_ids: pending } = Object.values(
        JSON.parse(String(init?.body)) as Record<string, { selected_operation_ids?: string[]; selected_pending_operation_ids?: string[] }>)
        .find((value) => typeof value === "object")!;
      list.push(`${control} ${(ids ?? pending)!.map((id) => PARTS.indexOf(id) + 1).join()}`);
      return before(init);
    });
  }
  return list;
}
const shows = (workspace: Workspace) => ({ body: workspace.shown().body, cards: cards(), sentences: sentences(), ...page(workspace) });
/** The text that the page shows, with no saved text under an accepted one, and the cards. */
const seen = () => ({ body: [...document.querySelectorAll<HTMLElement>("[data-manuscript-editor] > p")]
  .map((item) => item.innerText.trim()).filter((item) => item !== "").join("\n"), cards: cards() });
const held = (workspace: Workspace, name: string) => expect.poll(() => workspace.server.isHeld(name)).toBe(true);
const rename = async (title: string) => {
  await click(`[data-chapter-menu="${CHAPTER_B}"]`);
  await click('[data-menu-row="rename"]');
  await userEvent.keyboard(`${title}{Enter}`);
};
/** The next Rejection does not apply. */
const refuses = ({ server }: Workspace) => {
  let first = true;
  reroute(server, ROUTES.reject, async (before, init) => {
    if (!first) return before(init);
    first = false;
    return jsonResponse(await rejectionAnswer(String(init?.body), keyOf(init), SESSION, PROPOSAL, { kind: "refused", reason: "wrong_admission" }));
  });
};
/** Another Proposal, with the third paragraph, that the author can reject. */
const withOther = (server: Server) => {
  suggestOther(server);
  server.routes.set(REJECTIONS_2, async (init) => {
    // The Server refuses an earlier Revision.
    if (!String(init?.body).includes(server.derived[0]![1])) {
      return jsonResponse(await rejectionAnswer(String(init?.body), keyOf(init), SESSION, P2, { kind: "refused", reason: "stale_proposal_revision" }));
    }
    server.derived.splice(0);
    return jsonResponse(await rejectionAnswer(String(init?.body), keyOf(init), SESSION, P2));
  });
};
const text = (first: Control, second: Control) =>
  `${first === "accept" ? "First new." : "Base"}\n${second === "accept" ? "Second new." : "Second"}\nThird`;

it.each([["accept", "accept"], ["accept", "reject"], ["reject", "accept"], ["reject", "reject"]] as const)(
  "does %s and then %s of one Proposal in the order of the presses", async (first, second) => {
    const workspace = await open(TWO);
    const sent = commands(workspace);
    workspace.server.holdAnswer(ROUTES[first]);
    await press(first, PARTS[0]!);
    await held(workspace, ROUTES[first]);
    await press(second, PARTS[1]!);
    // The page shows both results, and one request is out.
    expect({ ...seen(), ...page(workspace), sent: [...sent] }).toEqual({ body: text(first, second), cards: [],
      editable: false, save: "saved", sent: [`${first} 1`] });
    workspace.server.release(ROUTES[first]);
    await expect.poll(() => shows(workspace)).toEqual({ body: text(first, second), cards: [], sentences: [], ...READY });
    expect([sent, workspace.server.texts[CHAPTER]!.body]).toEqual([[`${first} 1`, `${second} 2`], text(first, second)]);
    await takesInput(workspace);
  });

it("does three decisions in the order of the presses, before the first answer", async () => {
  const workspace = await open(THREE);
  const sent = commands(workspace);
  workspace.server.holdAnswer(ROUTES.accept);
  await press("accept", PARTS[2]!);
  await press("reject", PARTS[0]!);
  await press("accept", PARTS[1]!);
  const body = "Base\nSecond new.\nThird new.";
  expect(seen()).toEqual({ body, cards: [] });
  await held(workspace, ROUTES.accept);
  workspace.server.release(ROUTES.accept);
  await expect.poll(() => shows(workspace)).toEqual({ body, cards: [], sentences: [], ...READY });
  expect([sent, workspace.server.texts[CHAPTER]!.body]).toEqual([["accept 3", "reject 1", "accept 2"], body]);
});

it("decides on two Proposals, and the save of a letter in the second one comes before both", async () => {
  const workspace = await open(ONE, withOther);
  workspace.server.hold(AUTHOR_EDITS);
  await userEvent.click(element(`.block-proposal[data-proposal-id="${P2}"] .block-proposal-text`)!);
  await userEvent.keyboard("Q");
  workspace.server.holdAnswer(ROUTES.accept);
  await press("accept", PARTS[0]!);
  await press("reject", PARTS[2]!);
  await held(workspace, AUTHOR_EDITS);
  workspace.server.release(AUTHOR_EDITS);
  await held(workspace, ROUTES.accept);
  expect([cards(), sends(workspace, REJECTIONS_2)]).toEqual([[], 0]);
  workspace.server.release(ROUTES.accept);
  await expect.poll(() => shows(workspace)).toEqual({ body: "First new.\nSecond\nThird", cards: [], sentences: [], ...READY });
  expect(sends(workspace, REJECTIONS_2)).toBe(1);
});

it.each(["accept", "reject"] as const)("gives the first card back when the Server refuses it, and %s of the second one applies", async (second) => {
  const workspace = await open(TWO);
  refuses(workspace);
  workspace.server.holdAnswer(ROUTES.reject);
  await press("reject", PARTS[0]!);
  await press(second, PARTS[1]!);
  await held(workspace, ROUTES.reject);
  workspace.server.release(ROUTES.reject);
  // The open of the Project after the second one keeps the sentence of the first one.
  await expect.poll(() => shows(workspace)).toEqual({ body: text("reject", second), cards: [PARTS[0]], sentences: [REFUSED], ...READY });
  await press("accept", PARTS[0]!);
  await expect.poll(() => shows(workspace)).toEqual({ body: text("accept", second), cards: [], sentences: [], ...READY });
});

it("keeps the sentence of a decision on an earlier text over the open of the Project and the next decision", async () => {
  const workspace = await open(TWO);
  workspace.server.hold(ROUTES.reject);
  await press("reject", PARTS[0]!);
  await held(workspace, ROUTES.reject);
  // Another tab changes the last paragraph.
  workspace.server.editElsewhere(CHAPTER);
  await press("accept", PARTS[1]!);
  workspace.server.release(ROUTES.reject);
  await expect.poll(() => shows(workspace), { timeout: 5_000 }).toMatchObject({ cards: [PARTS[0]], sentences: ["正文已变化，拒绝结果请检查。"], ...READY });
  expect(workspace.server.texts[CHAPTER]!.body).toContain("Second new.");
});

it("gives the card of a refused decision back before the reads of the new editor part", async () => {
  const workspace = await open(TWO);
  refuses(workspace);
  const list = openProposals(CHAPTER);
  workspace.server.refuse.add(list);
  workspace.server.holdAnswer(ROUTES.accept);
  await press("accept", PARTS[0]!);
  await press("reject", PARTS[1]!);
  await held(workspace, ROUTES.accept);
  workspace.server.release(ROUTES.accept);
  await expect.poll(() => [sends(workspace, ROUTES.reject), seen()]).toEqual([1, { body: "First new.\nSecond\nThird", cards: [PARTS[1]] }]);
  workspace.server.refuse.delete(list);
  globalThis.dispatchEvent(new Event("online"));
  await expect.poll(() => shows(workspace)).toEqual({ body: "First new.\nSecond\nThird", cards: [PARTS[1]], sentences: [REFUSED], ...READY });
});

it("ends each decision that waits when the Server gives no answer, and the command of the tree behind them goes", async () => {
  const workspace = await open(ONE, withOther);
  const timeout = window.setTimeout.bind(window);
  vi.spyOn(window, "setTimeout").mockImplementation(((run: () => void, ms?: number) => timeout(run,
    ms === DECISION_SEND_LIMIT_MS || ms === DECISION_RETRY_LIMIT_MS ? 500 : ms)) as typeof window.setTimeout);
  workspace.server.silent = (name) => name.includes("proposals");
  await press("accept", PARTS[0]!);
  await press("reject", PARTS[2]!);
  await rename("New");
  await expect.poll(() => [cards(), sentences()], { timeout: 7_000 }).toEqual([[PARTS[0], PARTS[2]], [NOT_SENT, NOT_SENT]]);
  await expect.poll(() => sends(workspace, RENAME)).toBe(1);
  expect(sends(workspace, REJECTIONS_2)).toBe(0);
  workspace.server.silent = undefined;
  await expect.poll(() => page(workspace), { timeout: 5_000 }).toEqual(READY);
  await press("reject", PARTS[2]!);
  await expect.poll(() => [cards(), sentences(), sends(workspace, REJECTIONS_2)]).toEqual([[PARTS[0]], [NOT_SENT], 1]);
});

it("does a decision between two commands of the tree at its place", async () => {
  const workspace = await open(ONE);
  workspace.server.hold(RENAME);
  await rename("One");
  await press("accept", PARTS[0]!);
  await rename("Two");
  await held(workspace, RENAME);
  expect([seen(), sends(workspace, ROUTES.accept)]).toEqual([{ body: "First new.\nSecond\nThird", cards: [] }, 0]);
  workspace.server.release(RENAME);
  await expect.poll(() => shows(workspace)).toEqual({ body: "First new.\nSecond\nThird", cards: [], sentences: [], ...READY });
  await expect.poll(() => workspace.server.requests.filter((name) => [RENAME, ROUTES.accept].includes(name)))
    .toEqual([RENAME, ROUTES.accept, RENAME]);
});

it("does a delete of a Chapter after a decision, and a decision after that delete", async () => {
  const workspace = await open(TWO, (server) => { server.deleteChapter = true; });
  workspace.server.holdAnswer(ROUTES.reject);
  await press("reject", PARTS[0]!);
  await held(workspace, ROUTES.reject);
  await click(`[data-chapter-menu="${CHAPTER_C}"]`);
  await click('[data-menu-row="delete"]');
  await click("[data-confirm-delete-chapter]");
  await press("accept", PARTS[1]!);
  expect([workspace.button(CHAPTER_C), sends(workspace, DELETE), workspace.shown().alert]).toEqual([null, 0, undefined]);
  workspace.server.release(ROUTES.reject);
  await expect.poll(() => shows(workspace)).toEqual({ body: "Base\nSecond new.\nThird", cards: [], sentences: [], ...READY });
  expect(workspace.server.requests.filter((name) => [DELETE, ...Object.values(ROUTES)].includes(name)))
    .toEqual([ROUTES.reject, DELETE, ROUTES.accept]);
  expect(workspace.shown().alert).toBeUndefined();
});

const undo = () => userEvent.keyboard("{Meta>}z{/Meta}");
it("ends ⌘Z with the sentence of the last decision that did not apply, and keeps the one before", async () => {
  const workspace = await open(TWO, (server) => { server.undoEdits = true; });
  refuses(workspace);
  workspace.server.holdAnswer(ROUTES.accept);
  await press("accept", PARTS[0]!);
  await press("reject", PARTS[1]!);
  await undo();
  await held(workspace, ROUTES.accept);
  workspace.server.release(ROUTES.accept);
  await expect.poll(() => shows(workspace)).toEqual({ body: "First new.\nSecond\nThird", cards: [PARTS[1]], sentences: [REFUSED], ...READY });
  await frames(5);
  expect(sends(workspace, UNDO)).toBe(0);
});
it("takes the last decision back with ⌘Z when the one before it did not apply", async () => {
  const workspace = await open(TWO, (server) => { server.undoEdits = true; });
  refuses(workspace);
  workspace.server.holdAnswer(ROUTES.reject);
  await press("reject", PARTS[0]!);
  await press("accept", PARTS[1]!);
  await undo();
  await held(workspace, ROUTES.reject);
  workspace.server.release(ROUTES.reject);
  await expect.poll(() => [shows(workspace), sends(workspace, UNDO)], { timeout: 5_000 }).toEqual([{ body: "Base\nSecond\nThird",
    cards: [PARTS[0], PARTS[1]], sentences: [REFUSED], ...READY }, 1]);
});
it.each([[1, "First new.\nSecond\nThird", [PARTS[1]]], [2, "Base\nSecond\nThird", [PARTS[0], PARTS[1]]]] as const)(
  "takes the latest of two decisions back first with %i presses of ⌘Z before the first answer", async (presses, body, back) => {
    const workspace = await open(TWO, (server) => { server.undoEdits = true; });
    workspace.server.holdAnswer(ROUTES.accept);
    await press("accept", PARTS[0]!);
    await press("accept", PARTS[1]!);
    for (let count = 0; count < presses; count += 1) await undo();
    await held(workspace, ROUTES.accept);
    workspace.server.release(ROUTES.accept);
    await expect.poll(() => shows(workspace), { timeout: 5_000 }).toEqual({ body, cards: [...back], sentences: [], ...READY });
    expect(workspace.server.texts[CHAPTER]!.body).toBe(body);
  });

it("loses a decision that waits at a reload, and its card has its buttons again", async () => {
  const workspace = await open(TWO);
  workspace.server.hold(ROUTES.accept);
  await press("accept", PARTS[0]!);
  await press("accept", PARTS[1]!);
  await held(workspace, ROUTES.accept);
  await workspace.reload();
  await expect.poll(() => shows(workspace)).toEqual({ body: "Base\nSecond\nThird", cards: [PARTS[0], PARTS[1]], sentences: [], ...READY });
  expect(sends(workspace, ROUTES.accept)).toBe(1);
  await press("accept", PARTS[1]!);
  await expect.poll(() => workspace.shown().body).toBe("Base\nSecond new.\nThird");
});

it("takes a press on the other card in the new editor part before its reads", async () => {
  const workspace = await open(TWO);
  await expect.poll(() => cards().length).toBe(2);
  const list = openProposals(CHAPTER);
  workspace.server.hold(list);
  workspace.server.hold(PROPOSAL_READ);
  workspace.server.holdAnswer(ROUTES.accept);
  await press("accept", PARTS[0]!);
  await held(workspace, ROUTES.accept);
  workspace.server.release(ROUTES.accept);
  await held(workspace, list);
  await expect.poll(() => shows(workspace)).toEqual({ body: "First new.\nSecond\nThird", cards: [PARTS[1]], sentences: [], ...READY });
  await press("accept", PARTS[1]!);
  expect(seen()).toEqual({ body: "First new.\nSecond new.\nThird", cards: [] });
  workspace.server.release(list);
  await held(workspace, PROPOSAL_READ);
  workspace.server.release(PROPOSAL_READ);
  await expect.poll(() => shows(workspace)).toEqual({ body: "First new.\nSecond new.\nThird", cards: [], sentences: [], ...READY });
});
