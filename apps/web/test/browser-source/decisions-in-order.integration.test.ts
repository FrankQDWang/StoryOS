import { afterEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { DECISION_RETRY_LIMIT_MS, DECISION_SEND_LIMIT_MS } from "../../src/decision-request-limit.ts";
import { AUTHOR_EDITS, CHAPTER_B, CHAPTER_C, openProposals, P, PROPOSAL, UNDO } from "./chapter-arrival-harness.ts";
import { acceptanceAnswer, rejectionAnswer } from "./decision-answer-fixture.ts";
import { cards, click, type Control, element, FIRST_PART, keyOf, ONE, open, OTHER_PART, P2, page, PROPOSAL_READ, READY, RECOVERY, reroute, ROUTES, ROUTES_2,
  sends, sentences, type Server, SESSION, suggestOther, takesInput, THIRD_PART, TWO, useDecisionPage, type Workspace } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { BLOCK, CHAPTER, jsonResponse } from "./scenario.ts";

// Issue 2712: a decision is an entry of the queue of the page. More than one waits, in the order of the presses, also
// between commands of the tree (ADR 0164).

useDecisionPage();
afterEach(() => { vi.restoreAllMocks(); });

const THREE = { ...TWO, operations: [FIRST_PART, OTHER_PART, THIRD_PART] };
const PARTS = [FIRST_PART, OTHER_PART, THIRD_PART].map((part) => part.operation_id);
const REJECTIONS_2 = ROUTES_2.reject;
const READ_A = `GET ${P}/chapters/${CHAPTER}`;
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
const undo = () => userEvent.keyboard("{Meta>}z{/Meta}");
/** The next Rejection does not apply. */
const refuses = ({ server }: Workspace) => {
  let first = true;
  reroute(server, ROUTES.reject, async (before, init) => {
    if (!first) return before(init);
    first = false;
    return jsonResponse(await rejectionAnswer(String(init?.body), keyOf(init), SESSION, PROPOSAL, { kind: "refused", reason: "wrong_admission" }));
  });
};
/** Another Proposal, with the third paragraph. */
const withOther = (server: Server) => { suggestOther(server); };
/** Makes each limit of a request 500 ms. */
const shortLimits = () => {
  const timeout = window.setTimeout.bind(window);
  vi.spyOn(window, "setTimeout").mockImplementation(((run: () => void, ms?: number) => timeout(run,
    ms === DECISION_SEND_LIMIT_MS || ms === DECISION_RETRY_LIMIT_MS ? 500 : ms)) as typeof window.setTimeout);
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
      ...READY, sent: [`${first} 1`] });
    workspace.server.release(ROUTES[first]);
    await expect.poll(() => shows(workspace)).toEqual({ body: text(first, second), cards: [], sentences: [], ...READY });
    await expect.poll(() => [sent, workspace.server.texts[CHAPTER]!.body]).toEqual([[`${first} 1`, `${second} 2`], text(first, second)]);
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
  await expect.poll(() => [sent, workspace.server.texts[CHAPTER]!.body]).toEqual([["accept 3", "reject 1", "accept 2"], body]);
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

it("keeps the sentence of a decision at a press on another card during the open of the Project", async () => {
  const workspace = await open(ONE, withOther);
  workspace.server.hold(ROUTES.reject);
  await press("reject", PARTS[0]!);
  await held(workspace, ROUTES.reject);
  workspace.server.editElsewhere(CHAPTER);
  workspace.server.hold(READ_A);
  workspace.server.release(ROUTES.reject);
  await held(workspace, READ_A);
  await press("reject", PARTS[2]!);
  workspace.server.release(READ_A);
  await expect.poll(() => sends(workspace, REJECTIONS_2), { timeout: 5_000 }).toBe(1);
  await expect.poll(() => shows(workspace)).toMatchObject({ cards: [PARTS[0]], sentences: ["正文已变化，拒绝结果请检查。"], ...READY });
});

it("shows the sentence of a refused 接受 while the 接受 of another part of the Proposal runs", async () => {
  const workspace = await open(TWO);
  let first = true;
  reroute(workspace.server, ROUTES.accept, async (before, init) => {
    if (!first) return before(init);
    first = false;
    return jsonResponse(await acceptanceAnswer(String(init?.body), keyOf(init), SESSION, PROPOSAL, { kind: "refused", reason: "not_eligible" }));
  });
  workspace.server.holdAnswer(ROUTES.accept);
  await press("accept", PARTS[0]!);
  await held(workspace, ROUTES.accept);
  await press("accept", PARTS[1]!);
  workspace.server.release(ROUTES.accept);
  workspace.server.holdAnswer(ROUTES.accept);
  await held(workspace, ROUTES.accept);
  await expect.poll(() => [seen(), sentences()]).toEqual([{ body: "Base\nSecond new.\nThird", cards: [PARTS[0]] }, ["此次接受已被拒绝，候选文字仍保留。"]]);
  workspace.server.release(ROUTES.accept);
  await expect.poll(() => shows(workspace)).toMatchObject({ body: "Base\nSecond new.\nThird", cards: [PARTS[0]], ...READY });
});

it("goes on with the next decision when the read of one before it is refused", async () => {
  const workspace = await open(TWO, withOther);
  // The new editor part has no read of the Proposal.
  workspace.server.noSessionState = true;
  workspace.server.holdAnswer(ROUTES.accept);
  await press("accept", PARTS[0]!);
  await press("reject", PARTS[2]!);
  await press("accept", PARTS[1]!);
  await held(workspace, ROUTES.accept);
  reroute(workspace.server, `GET ${P}/proposals/${P2}`, () => jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "Not found." }, 404));
  workspace.server.release(ROUTES.accept);
  await expect.poll(() => shows(workspace), { timeout: 5_000 }).toEqual({ body: "First new.\nSecond new.\nThird", cards: [PARTS[2]], sentences: [NOT_SENT], ...READY });
  expect(sends(workspace, REJECTIONS_2)).toBe(0);
});

it.each([["拒绝", "refused", REFUSED], ["接受", "applied", "接受结果已记录。请刷新查看当前正文。"]])(
  "does the command of the tree behind %s when the open of the Project has no answer", async (decision, _end, sentence) => {
    const workspace = await open(ONE);
    if (decision === "拒绝") refuses(workspace);
    workspace.server.noSessionState = true;
    shortLimits();
    workspace.server.hold(READ_A);
    await press(decision === "拒绝" ? "reject" : "accept", PARTS[0]!);
    await rename("New");
    await expect.poll(() => [sends(workspace, RENAME), sentences()], { timeout: 5_000 }).toEqual([1, [sentence]]);
    expect(workspace.server.isHeld(READ_A)).toBe(true);
  });

it.each([["behind", [REJECTIONS_2, ROUTES.withdraw]], ["before", [ROUTES.withdraw, REJECTIONS_2]]] as const)(
  "does 撤回 %s 拒绝 of another Proposal in the order of the presses", async (place, order) => {
    const workspace = await open({ ...ONE, ...RECOVERY }, withOther);
    workspace.server.holdAnswer(order[0]);
    const presses = [() => press("reject", PARTS[2]!), () => press("withdraw", PARTS[0]!)];
    for (const each of place === "behind" ? presses : presses.reverse()) await each();
    await held(workspace, order[0]);
    expect([seen(), sends(workspace, order[1])]).toEqual([{ body: "Base\nSecond\nThird", cards: [] }, 0]);
    workspace.server.release(order[0]);
    await expect.poll(() => sends(workspace, order[1])).toBe(1);
    await takesInput(workspace);
    expect([cards(), sentences(), workspace.server.requests.filter((name) => order.some((each) => each === name))]).toEqual([[], [], [...order]]);
  });

it("shows the sentence in Chapter B when 撤回 of Chapter A before it gets no answer", async () => {
  const workspace = await open({ ...ONE, ...RECOVERY }, (server) => { suggestOther(server, BLOCK, CHAPTER_B); });
  shortLimits();
  workspace.server.silent = (name) => name === ROUTES.withdraw || name === PROPOSAL_READ;
  await press("withdraw", PARTS[0]!);
  await expect.poll(() => sends(workspace, ROUTES.withdraw)).toBe(1);
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => workspace.shown().title).toBe("Chapter B");
  await press("reject", PARTS[2]!);
  expect(cards()).toEqual([]);
  await expect.poll(() => [workspace.shown().title, cards(), sentences().join()], { timeout: 5_000 })
    .toEqual(["Chapter B", [PARTS[2]], expect.stringContaining(NOT_SENT)]);
  expect(sends(workspace, REJECTIONS_2)).toBe(0);
});

it("sends no decision from after the delete of its Chapter, and ⌘Z after it does not take the delete back", async () => {
  const workspace = await open(TWO, (server) => { Object.assign(server, { deleteChapter: true, undoEdits: true }); });
  const removal = `DELETE ${P}/chapters/${CHAPTER}`;
  for (const name of [ROUTES.accept, removal]) workspace.server.hold(name);
  // The Chapter shows until the answer of the first decision.
  await press("accept", PARTS[0]!);
  await held(workspace, ROUTES.accept);
  await click(`[data-chapter-menu="${CHAPTER}"]`);
  await click('[data-menu-row="delete"]');
  await click("[data-confirm-delete-chapter]");
  await press("reject", PARTS[1]!);
  await undo();
  workspace.server.release(ROUTES.accept);
  await held(workspace, removal);
  workspace.server.release(removal);
  await expect.poll(() => [workspace.shown().title, page(workspace)], { timeout: 5_000 }).toEqual(["Chapter B", READY]);
  await frames(5);
  expect([workspace.button(CHAPTER), sends(workspace, ROUTES.reject), sends(workspace, UNDO)]).toEqual([null, 0, 0]);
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
  // Its sentence shows too.
  await expect.poll(sentences).toEqual([REFUSED]);
  workspace.server.refuse.delete(list);
  globalThis.dispatchEvent(new Event("online"));
  await expect.poll(() => shows(workspace)).toEqual({ body: "First new.\nSecond\nThird", cards: [PARTS[1]], sentences: [REFUSED], ...READY });
});

it("ends each decision that waits when the Server gives no answer, and the command of the tree behind them goes", async () => {
  const workspace = await open(ONE, withOther);
  shortLimits();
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

it("reads the Proposal in the new editor part after a decision, and sends nothing for another text", async () => {
  const workspace = await open(TWO);
  workspace.server.noSessionState = true;
  workspace.server.holdAnswer(ROUTES.accept);
  await press("accept", PARTS[1]!);
  await press("accept", PARTS[0]!);
  await held(workspace, ROUTES.accept);
  // A Run changes the candidate, and the list of the new part has no answer when the decision has its turn.
  (await workspace.server.candidateEdit!(PARTS[0]!, [{ kind: "replace_selection", from: 0, to: 0, text: "Later ",
    manuscript_block_id: BLOCK, offset: 0, new_manuscript_block_id: "", left_manuscript_block_id: "", right_manuscript_block_id: "" }])).revise();
  workspace.server.hold(openProposals(CHAPTER));
  const reads = sends(workspace, PROPOSAL_READ);
  workspace.server.release(ROUTES.accept);
  await expect.poll(() => sends(workspace, PROPOSAL_READ)).toBe(reads + 1);
  expect(workspace.server.isHeld(openProposals(CHAPTER))).toBe(true);
  workspace.server.release(openProposals(CHAPTER));
  await expect.poll(sentences, { timeout: 5_000 }).toEqual(["候选文字已变化。请检查当前版本。"]);
  await expect.poll(() => element(`.block-proposal[data-proposal-operation-id="${PARTS[0]}"] .block-proposal-text`)?.textContent)
    .toBe("Later First new.");
  expect(sends(workspace, ROUTES.accept)).toBe(1);
});

it.each(["accept", "reject", "absent target"] as const)("sends one command for two clicks in one task: %s", async (control) => {
  const workspace = await open(control === "absent target" ? { ...TWO, operations: [FIRST_PART,
    { ...OTHER_PART, manuscript_block_id: "018f0000-0000-7001-8000-000000256104" }] } : ONE);
  const kind = control === "accept" ? "accept" : "reject";
  const at = control === "absent target" ? `button[data-proposal-reject]:not(.block-proposal *)` : button(kind, PARTS[0]!);
  await expect.poll(() => element(at)).not.toBeNull();
  const target = element(at)!;
  target.click();
  target.click();
  await expect.poll(() => sends(workspace, ROUTES[kind])).toBe(1);
  await takesInput(workspace);
  await frames(5);
  expect([sends(workspace, ROUTES[kind]), sentences()]).toEqual([1, []]);
});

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
