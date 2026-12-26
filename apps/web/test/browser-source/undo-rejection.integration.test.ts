import { expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { CHAPTER_B, PROPOSAL, UNDO, openProposals } from "./chapter-arrival-harness.ts";
import { rejectionAnswer } from "./decision-answer-fixture.ts";
import { FIRST_PART, ONE, OTHER_PART, PROPOSAL_READ, RECOVERY, ROUTES, SESSION, TWO, cards, click, keyOf, lostAnswer, reroute, useDecisionPage,
  type Workspace } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { CHAPTER, jsonResponse } from "./scenario.ts";
import { NEW, OLD, P2, PART, READY, TWO_PARTS, WAITING, accepted, body, buttons, count, eachFrame, end, frameOfUndo, fromRun, heldUndo,
  listOther, proposals, redo, serverText, start, undo } from "./undo-decision-page.ts";

// Issue 2563: ⌘Z after 拒绝 shows the card again at the press, and the Server follows.
useDecisionPage();

const INDEPENDENT = { ...TWO, bundle_policy: "independent" };
/** An action from before the load, which only the Server can take back. `earlier.back` is true after its Undo. */
const withEarlier = () => {
  const earlier = { back: false };
  return { earlier, prepare: (server: Workspace["server"]) => { server.act("plain", () => { earlier.back = true; }); } };
};
async function rejected(workspace: Workspace, left: readonly string[] = []) {
  await click("[data-proposal-reject]");
  await expect.poll(() => [cards(), workspace.saveState(), workspace.shown().editable]).toEqual([left, "saved", true]);
}
async function typed(workspace: Workspace, block: number, key: string, text: string) {
  await end(block);
  await userEvent.keyboard(key);
  await expect.poll(() => [serverText(workspace), workspace.saveState()]).toEqual([text, "saved"]);
}
const candidate = () => document.querySelector(".block-proposal-text")?.textContent;
const rests = (workspace: Workspace) => [body(workspace), serverText(workspace), workspace.saveState(), workspace.footer(),
  workspace.shown().alert];
const RESTS = (text: string) => [text, text, "saved", "", undefined];
const openChapter = async (workspace: Workspace, chapterId: string, title: string) => {
  await userEvent.click(workspace.button(chapterId));
  await expect.poll(() => [workspace.ready().title, "arriving" in workspace.ready(), workspace.shown().editable])
    .toEqual([title, false, true]);
};
/** Clicks 拒绝 and waits until its request, or with `answer` its answer, is held. */
async function heldReject(workspace: Workspace, answer = true) {
  workspace.server[answer ? "holdAnswer" : "hold"](ROUTES.reject);
  await click("[data-proposal-reject]");
  await expect.poll(() => workspace.server.isHeld(ROUTES.reject)).toBe(true);
}

it.each([["an earlier action", true], ["no action at the load", false]] as const)(
  "shows the card in the frame of ⌘Z after 拒绝 with %s, and the next decisions work", async (_name, has) => {
  const { earlier, prepare } = withEarlier();
  const workspace = await start(ONE, has ? prepare : undefined);
  const place = () => {
    const { top, height } = document.querySelector(".block-proposal")!.getBoundingClientRect();
    return [top, height];
  };
  const before = place();
  await rejected(workspace);
  workspace.server.holdAnswer(UNDO);
  expect(await frameOfUndo(() => [body(workspace), cards(), buttons(), workspace.footer()])).toEqual([OLD, PART, WAITING, ""]);
  await heldUndo(workspace);
  const shown = eachFrame(() => [cards(), place(), document.querySelector("[data-proposal-decision]")?.textContent ?? null]);
  workspace.server.release(UNDO);
  await expect.poll(buttons).toEqual(READY);
  expect(shown()).toEqual([[PART, before, null]]);
  expect([rests(workspace), workspace.shown().editable, count(workspace, UNDO)]).toEqual([RESTS(OLD), true, 1]);
  // 拒绝 of the card is a new act, and its ⌘Z gives the card back too. Then 接受 applies.
  await rejected(workspace);
  await undo();
  await expect.poll(() => [cards(), buttons()]).toEqual([PART, READY]);
  await redo();
  expect(cards()).toEqual(PART);
  await accepted(workspace);
  expect(earlier.back).toBe(false);
});

it("takes the 拒绝 and the letters around it back in the order of the author", async () => {
  const workspace = await start();
  await typed(workspace, 2, "p", `${OLD}p`);
  await rejected(workspace);
  await typed(workspace, 2, "q", `${OLD}pq`);
  await undo();
  await expect.poll(() => [cards(), ...rests(workspace)]).toEqual([[], ...RESTS(`${OLD}p`)]);
  await undo();
  await expect.poll(() => [cards(), buttons(), ...rests(workspace)]).toEqual([PART, READY, ...RESTS(`${OLD}p`)]);
  await undo();
  await expect.poll(() => [cards(), ...rests(workspace)]).toEqual([PART, ...RESTS(OLD)]);
  // ⇧⌘Z does the letter again, and no decision.
  await redo();
  await expect.poll(() => [cards(), ...rests(workspace)]).toEqual([PART, ...RESTS(`${OLD}p`)]);
  expect(count(workspace, UNDO)).toBe(1);
});

it("takes the 拒绝 back before the letter in its candidate", async () => {
  const workspace = await start();
  await userEvent.click(document.querySelector(".block-proposal-text")!);
  await userEvent.keyboard("{End}y");
  await expect.poll(() => [candidate(), workspace.saveState()]).toEqual(["First new.y", "saved"]);
  await expect.poll(buttons).toEqual(READY);
  await rejected(workspace);
  expect(await frameOfUndo(candidate)).toBe("First new.y");
  await expect.poll(() => [candidate(), buttons()]).toEqual(["First new.y", READY]);
  await undo();
  await expect.poll(() => [candidate(), buttons(), workspace.saveState()]).toEqual(["First new.", READY, "saved"]);
  await redo();
  await expect.poll(() => [candidate(), workspace.saveState()]).toEqual(["First new.y", "saved"]);
});

it("gives one part back for each 拒绝, the last one first", async () => {
  const workspace = await start(INDEPENDENT);
  await rejected(workspace, [OTHER_PART.operation_id]);
  await rejected(workspace);
  expect(await frameOfUndo(cards)).toEqual([OTHER_PART.operation_id]);
  await expect.poll(buttons).toEqual(READY);
  expect(await frameOfUndo(cards)).toEqual(TWO_PARTS);
  await expect.poll(() => [cards(), buttons(), ...rests(workspace)]).toEqual([TWO_PARTS, [...READY, ...READY], ...RESTS(OLD)]);
});

it("gives each card of a Proposal that is decided as one back with one press", async () => {
  const workspace = await start({ ...TWO, bundle_policy: "atomic" });
  const before = [cards(), buttons()];
  await rejected(workspace);
  expect(await frameOfUndo(cards)).toEqual(TWO_PARTS);
  await expect.poll(() => [cards(), buttons()]).toEqual(before);
  expect(count(workspace, UNDO)).toBe(1);
});

it.each(["接受 then 拒绝", "拒绝 then 接受"])("takes %s of two parts back, each at its press", async (order) => {
  const workspace = await start(INDEPENDENT);
  const acceptsFirst = order.startsWith("接受");
  const text = acceptsFirst ? NEW : "Base\nSecond new.\nThird";
  if (acceptsFirst) {
    await click("[data-proposal-accept]");
    await expect.poll(() => [cards(), body(workspace), workspace.saveState(), workspace.shown().editable])
      .toEqual([[OTHER_PART.operation_id], NEW, "saved", true]);
    await rejected(workspace);
    expect(await frameOfUndo(() => [body(workspace), cards()])).toEqual([NEW, [OTHER_PART.operation_id]]);
  } else {
    await rejected(workspace, [OTHER_PART.operation_id]);
    await accepted(workspace, text);
    expect(await frameOfUndo(() => [body(workspace), cards()])).toEqual([OLD, [OTHER_PART.operation_id]]);
  }
  await expect.poll(() => [buttons(), workspace.saveState()]).toEqual([READY, "saved"]);
  expect(await frameOfUndo(() => [body(workspace), cards()])).toEqual([OLD, TWO_PARTS]);
  await expect.poll(() => [buttons(), ...rests(workspace)]).toEqual([[...READY, ...READY], ...RESTS(OLD)]);
  expect(proposals()).toEqual([PROPOSAL, PROPOSAL]);
});

it.each([["in this page", false], ["after a reload", true]] as const)(
  "goes on to the act before with the same press when the card cannot come back, %s", async (_name, reloads) => {
  const { earlier, prepare } = withEarlier();
  const workspace = await start(ONE, prepare);
  await rejected(workspace);
  if (reloads) {
    await workspace.reload();
    await expect.poll(() => workspace.shown().editable).toBe(true);
    await end(0);
  }
  workspace.server.reserved = true;
  await undo();
  await expect.poll(() => earlier.back).toBe(true);
  await expect.poll(() => [cards(), ...rests(workspace)]).toEqual([[], ...RESTS(OLD)]);
  expect(count(workspace, UNDO)).toBe(2);
});

it("takes the letter before the 拒绝 back with the same press when the card cannot come back", async () => {
  const workspace = await start();
  await typed(workspace, 2, "p", `${OLD}p`);
  await rejected(workspace);
  workspace.server.reserved = true;
  await undo();
  await expect.poll(() => [cards(), ...rests(workspace)]).toEqual([[], ...RESTS(OLD)]);
  expect(count(workspace, UNDO)).toBe(1);
});

it("passes the letter in a candidate that stays rejected with the same press", async () => {
  const { earlier, prepare } = withEarlier();
  const workspace = await start(ONE, prepare);
  await userEvent.click(document.querySelector(".block-proposal-text")!);
  await userEvent.keyboard("{End}y");
  await expect.poll(() => [candidate(), workspace.saveState(), buttons()]).toEqual(["First new.y", "saved", READY]);
  await rejected(workspace);
  workspace.server.reserved = true;
  await undo();
  await expect.poll(() => earlier.back).toBe(true);
  await expect.poll(() => [cards(), ...rests(workspace)]).toEqual([[], ...RESTS(OLD)]);
  expect(count(workspace, UNDO)).toBe(3);
});

it.each([["gives the card back", false], ["goes on to the act before when the card cannot come back", true]] as const)(
  "%s, and stays in its Chapter, while another tab has another Chapter open", async (_name, reserved) => {
  const { earlier, prepare } = withEarlier();
  const workspace = await start(ONE, (server) => { server.sessionBases = true; prepare(server); });
  await rejected(workspace);
  workspace.server.reserved = reserved;
  workspace.server.moveTo(CHAPTER_B);
  await undo();
  await expect.poll(() => [cards(), buttons(), earlier.back]).toEqual(reserved ? [[], [], true] : [PART, READY, false]);
  await expect.poll(() => [...rests(workspace), workspace.shown().editable]).toEqual([...RESTS(OLD), true]);
  await frames(5);
  expect(workspace.ready().title).toBe("Chapter A");
});

/** A letter in the first candidate. */
async function typedInCandidate(workspace: Workspace) {
  await userEvent.click(document.querySelector(".block-proposal-text")!);
  await userEvent.keyboard("{End}y");
  await expect.poll(() => [candidate(), workspace.saveState(), workspace.shown().editable]).toEqual(["First new.y", "saved", true]);
  await expect.poll(() => buttons().every(([, disabled]) => !disabled)).toBe(true);
}

// The acts below a 拒绝 whose card cannot come back, and the page after each next press.
const T = `${OLD}p`;
it.each([
  ["a letter in the text", ONE, async (workspace: Workspace) => { await typed(workspace, 2, "p", T); }, [[OLD, [], false], [OLD, [], true]]],
  ["a letter in the candidate", ONE, typedInCandidate, [[OLD, [], true]]],
  ["a decision", INDEPENDENT, async (workspace: Workspace) => {
    await click("[data-proposal-accept]");
    await expect.poll(() => [cards(), workspace.saveState(), workspace.shown().editable]).toEqual([[OTHER_PART.operation_id], "saved", true]);
  }, [[OLD, PART, false], [OLD, PART, true]]],
  ["a letter in the text, then one in the candidate", ONE, async (workspace: Workspace) => {
    await typed(workspace, 2, "p", T);
    await typedInCandidate(workspace);
  }, [[OLD, [], false], [OLD, [], true]]],
  ["a letter in the candidate, then one in the text", ONE, async (workspace: Workspace) => {
    await typedInCandidate(workspace);
    await typed(workspace, 2, "p", T);
  }, [[OLD, [], false], [OLD, [], true]]],
].flatMap(([name, fields, acts, presses]) => [false, true].map((reloads) => ({ name, fields, acts, presses, reloads }) as {
  name: string; fields: object; acts: (workspace: Workspace) => Promise<void>; presses: unknown[][]; reloads: boolean })))(
  "goes on below a card that cannot come back: $name, after a reload: $reloads", async ({ fields, acts, presses, reloads }) => {
  const { earlier, prepare } = withEarlier();
  const workspace = await start(fields, prepare);
  await acts(workspace);
  await rejected(workspace);
  if (reloads) {
    await workspace.reload();
    await expect.poll(() => workspace.shown().editable).toBe(true);
    await end(2);
  }
  workspace.server.reserved = true;
  for (const [text, shown, back] of presses) {
    await undo();
    await expect.poll(() => [body(workspace), serverText(workspace), cards(), earlier.back, workspace.saveState(),
      workspace.shown().alert]).toEqual([text, text, shown, back, "saved", undefined]);
    await expect.poll(() => workspace.shown().editable).toBe(true);
  }
});

it("does each press of ⌘Z ⌘Z when the first one goes on below a card that cannot come back", async () => {
  const { earlier, prepare } = withEarlier();
  const later = withEarlier();
  const workspace = await start(ONE, (server) => { prepare(server); later.prepare(server); });
  await rejected(workspace);
  workspace.server.reserved = true;
  workspace.server.holdAnswer(UNDO);
  await undo();
  await heldUndo(workspace);
  await undo();
  workspace.server.release(UNDO);
  await expect.poll(() => [later.earlier.back, earlier.back]).toEqual([true, true]);
  await expect.poll(() => [...rests(workspace), workspace.shown().editable]).toEqual([...RESTS(OLD), true]);
  expect(count(workspace, UNDO)).toBe(3);
});

it("saves each letter of ⌘Z ⌘Z ⌘Z in its order when the presses waited for the Undo of a 拒绝", async () => {
  const workspace = await start();
  await typed(workspace, 1, "p", "Base\nSecondp\nThird");
  await typed(workspace, 2, "q", "Base\nSecondp\nThirdq");
  await rejected(workspace);
  workspace.server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
  await undo();
  await undo();
  workspace.server.release(UNDO);
  await expect.poll(() => [cards(), ...rests(workspace)]).toEqual([PART, ...RESTS(OLD)]);
});

it("keeps the frontier of the first answer for the press that goes on, with a second press and no record", async () => {
  const { earlier, prepare } = withEarlier();
  const workspace = await start(ONE, prepare);
  await rejected(workspace);
  await workspace.reload();
  await expect.poll(() => workspace.shown().editable).toBe(true);
  await end(0);
  workspace.server.reserved = true;
  workspace.server.holdAnswer(UNDO);
  await undo();
  await heldUndo(workspace);
  await undo();
  let other = false;
  workspace.server.act("plain", () => { other = true; });
  workspace.server.release(UNDO);
  await expect.poll(() => workspace.shown().alert).toBe("这次没有撤销，请稍后再试。");
  await frames(5);
  expect([other, earlier.back, workspace.shown().editable, count(workspace, UNDO)]).toEqual([false, false, true, 1]);
});

it("keeps the decision of another tab above a letter in a candidate with no card, and takes the step before the letter", async () => {
  const workspace = await start();
  await typed(workspace, 2, "p", T);
  await typedInCandidate(workspace);
  await rejected(workspace);
  workspace.server.reserved = true;
  workspace.server.holdAnswer(UNDO);
  await undo();
  await heldUndo(workspace);
  let other = false;
  workspace.server.act("plain", () => { other = true; });
  workspace.server.release(UNDO);
  await expect.poll(() => workspace.shown().alert).toBe("这次没有撤销，请稍后再试。");
  await undo();
  await expect.poll(() => [body(workspace), serverText(workspace), workspace.saveState(), other]).toEqual([OLD, OLD, "saved", false]);
});

it("takes no decision of another tab back when it goes on after a card that cannot come back", async () => {
  const { earlier, prepare } = withEarlier();
  const workspace = await start(ONE, prepare);
  await rejected(workspace);
  workspace.server.reserved = true;
  workspace.server.holdAnswer(UNDO);
  await undo();
  await heldUndo(workspace);
  let other = false;
  workspace.server.act("plain", () => { other = true; });
  workspace.server.release(UNDO);
  await expect.poll(() => workspace.shown().alert).toBe("这次没有撤销，请稍后再试。");
  expect([other, earlier.back, workspace.shown().editable]).toEqual([false, false, true]);
  // The next press is a new one.
  await undo();
  await expect.poll(() => [other, earlier.back]).toEqual([true, false]);
});

it("keeps the new card of the paragraph, and goes on to the act before", async () => {
  const { earlier, prepare } = withEarlier();
  const workspace = await start(ONE, prepare);
  await heldReject(workspace);
  workspace.server.reserved = true;
  workspace.server.release(ROUTES.reject);
  listOther(workspace.server, { ...FIRST_PART, operation_id: OTHER_PART.operation_id, candidate_text: "Other." });
  await expect.poll(() => [proposals(), buttons()]).toEqual([[P2], READY]);
  const shown = eachFrame(proposals);
  await undo();
  await expect.poll(() => earlier.back).toBe(true);
  await expect.poll(() => [buttons(), ...rests(workspace)]).toEqual([READY, ...RESTS(OLD)]);
  expect(shown()).toEqual([[P2]]);
});

it("does ⌘Z ⌘Z during 拒绝 after its result", async () => {
  const workspace = await start();
  await typed(workspace, 2, "p", `${OLD}p`);
  await heldReject(workspace);
  await undo();
  await undo();
  await frames(3);
  expect([body(workspace), cards(), count(workspace, UNDO)]).toEqual([`${OLD}p`, [], 0]);
  workspace.server.release(ROUTES.reject);
  await expect.poll(() => [cards(), buttons(), ...rests(workspace)]).toEqual([PART, READY, ...RESTS(OLD)]);
  expect(count(workspace, UNDO)).toBe(1);
});

it("ends the press when the Server does not apply the 拒绝", async () => {
  const workspace = await start(ONE, (server) => {
    reroute(server, ROUTES.reject, async (_before, init) => jsonResponse(await rejectionAnswer(String(init?.body), keyOf(init),
      SESSION, PROPOSAL, { kind: "refused", reason: "operation_not_pending" })));
  });
  await typed(workspace, 2, "p", `${OLD}p`);
  await heldReject(workspace);
  await undo();
  workspace.server.release(ROUTES.reject);
  await expect.poll(() => [buttons(), workspace.shown().editable]).toEqual([READY, true]);
  await frames(5);
  expect([body(workspace), count(workspace, UNDO)]).toEqual([`${OLD}p`, 0]);
});

it("ends the press when 拒绝 has no known result, and ⌘Z after 重试拒绝 gives the card back", async () => {
  const workspace = await start();
  let lost = true;
  reroute(workspace.server, ROUTES.reject, (before, init) => lost ? lostAnswer() : before(init));
  await heldReject(workspace, false);
  await undo();
  workspace.server.release(ROUTES.reject);
  const retry = () => [...document.querySelectorAll("button")].find((button) => button.textContent === "重试拒绝");
  await expect.poll(retry).toBeDefined();
  expect(count(workspace, UNDO)).toBe(0);
  lost = false;
  await userEvent.click(retry()!);
  await expect.poll(() => [cards(), workspace.saveState(), workspace.shown().editable]).toEqual([[], "saved", true]);
  workspace.server.hold(UNDO);
  expect(await frameOfUndo(() => [cards(), buttons()])).toEqual([PART, WAITING]);
  await heldUndo(workspace);
  workspace.server.release(UNDO);
  await expect.poll(() => [cards(), buttons()]).toEqual([PART, READY]);
});

it("gives a card with 撤回 back with no 接受 after 重试拒绝", async () => {
  const workspace = await start({ ...ONE, ...RECOVERY });
  const before = [["拒绝", false], ["撤回", false], ["复制", false]];
  await expect.poll(buttons).toEqual(before);
  let lost = true;
  reroute(workspace.server, ROUTES.reject, (answer, init) => lost ? lostAnswer() : answer(init));
  await click("[data-proposal-reject]");
  const retry = () => [...document.querySelectorAll("button")].find((button) => button.textContent === "重试拒绝");
  await expect.poll(retry).toBeDefined();
  lost = false;
  await userEvent.click(retry()!);
  await expect.poll(() => [cards(), workspace.saveState(), workspace.shown().editable]).toEqual([[], "saved", true]);
  workspace.server.hold(UNDO);
  expect(await frameOfUndo(buttons)).toEqual([["拒绝", true], ["撤回", true], ["复制", false]]);
  await heldUndo(workspace);
  workspace.server.release(UNDO);
  await expect.poll(buttons).toEqual(before);
});

it("takes the card away again when the undo changes nothing", async () => {
  const workspace = await start();
  await rejected(workspace);
  workspace.server.hold(UNDO);
  expect(await frameOfUndo(cards)).toEqual(PART);
  await heldUndo(workspace);
  workspace.server.act("barrier");
  workspace.server.release(UNDO);
  await expect.poll(() => [cards(), workspace.shown().alert, workspace.shown().editable, workspace.saveState()])
    .toEqual([[], "这次没有撤销，请稍后再试。", true, "saved"]);
});

it("stops and takes the card away when the page does not know the answer of the undo", async () => {
  const workspace = await start();
  await rejected(workspace);
  workspace.server.hold(UNDO);
  workspace.server.undoEdits = false;
  workspace.server.routes.set(UNDO, () => jsonResponse({ status: "ok" }));
  expect(await frameOfUndo(cards)).toEqual(PART);
  await heldUndo(workspace);
  workspace.server.release(UNDO);
  await expect.poll(() => [cards(), workspace.saveState(), workspace.shown().editable]).toEqual([[], "needs_attention", false]);
});

it.each<[string, () => Promise<unknown>, string]>([
  ["a letter in its paragraph", async () => { await end(1); await userEvent.keyboard("k"); }, "Base\nSecondk\nThird"],
  ["the removal of its paragraph", async () => {
    await end(1);
    await userEvent.keyboard("{Shift>}{ArrowUp}{/Shift}{Backspace}");
  }, "Base\nThird"],
])("takes %s back before the 拒绝", async (_name, act, text) => {
  const workspace = await start({ candidate_text: OTHER_PART.candidate_text, operations: [OTHER_PART] });
  await rejected(workspace);
  await act();
  await expect.poll(() => rests(workspace)).toEqual(RESTS(text));
  await undo();
  await expect.poll(() => [cards(), ...rests(workspace)]).toEqual([[], ...RESTS(OLD)]);
  await undo();
  await expect.poll(() => [cards(), buttons(), ...rests(workspace)]).toEqual([[OTHER_PART.operation_id], READY, ...RESTS(OLD)]);
});

it("does a 拒绝 of the card that ⌘Z gave back again after a reload with no answer", async () => {
  const workspace = await start();
  await rejected(workspace);
  await undo();
  await expect.poll(buttons).toEqual(READY);
  let lost = true;
  reroute(workspace.server, ROUTES.reject, (before, init) => lost ? lostAnswer() : before(init));
  await click("[data-proposal-reject]");
  const retry = () => [...document.querySelectorAll("button")].find((button) => button.textContent === "重试拒绝");
  await expect.poll(retry).toBeDefined();
  await workspace.reload();
  lost = false;
  await expect.poll(retry).toBeDefined();
  await userEvent.click(retry()!);
  await expect.poll(() => [cards(), workspace.saveState(), workspace.shown().editable]).toEqual([[], "saved", true]);
  await undo();
  await expect.poll(() => [cards(), buttons()]).toEqual([PART, READY]);
});

it("waits for the Server after a reload", async () => {
  const workspace = await start();
  await typed(workspace, 2, "p", `${OLD}p`);
  await rejected(workspace);
  await workspace.reload();
  await expect.poll(() => workspace.shown().editable).toBe(true);
  await end(0);
  workspace.server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
  expect([cards(), workspace.footer()]).toEqual([[], "正在撤销…"]);
  workspace.server.release(UNDO);
  await expect.poll(() => [cards(), buttons(), ...rests(workspace)]).toEqual([PART, READY, ...RESTS(`${OLD}p`)]);
});

it.each([["the list", openProposals(CHAPTER)], ["the Proposal", PROPOSAL_READ]] as const)(
  "keeps the card of one part after a failed read of %s, until a read gives it", async (_name, read) => {
  const workspace = await start(INDEPENDENT);
  await rejected(workspace, [OTHER_PART.operation_id]);
  await expect.poll(buttons).toEqual(READY);
  workspace.server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
  workspace.server.refuse.add(read);
  const before = count(workspace, read);
  const shown = eachFrame(() => [cards(), document.querySelector("[data-proposal-decision]")?.textContent ?? null]);
  workspace.server.release(UNDO);
  await expect.poll(() => count(workspace, read)).toBeGreaterThan(before);
  await expect.poll(() => [workspace.saveState(), workspace.shown().editable]).toEqual(["saved", true]);
  await frames(5);
  expect(shown()).toEqual([[TWO_PARTS, null]]);
  workspace.server.refuse.delete(read);
  await end(2);
  await userEvent.keyboard("s");
  await expect.poll(() => [cards(), buttons(), ...rests(workspace)]).toEqual([TWO_PARTS, [...READY, ...READY], ...RESTS(`${OLD}s`)]);
});

it("keeps the card when a read from before ⌘Z answers after a failed read of the list", async () => {
  const workspace = await start(INDEPENDENT, fromRun);
  await heldReject(workspace);
  // The read after the 拒绝 has the rejected part, and its answer comes late.
  workspace.server.holdAnswer(PROPOSAL_READ);
  workspace.server.release(ROUTES.reject);
  await expect.poll(() => workspace.server.isHeld(PROPOSAL_READ)).toBe(true);
  await expect.poll(() => [cards(), workspace.saveState()]).toEqual([[OTHER_PART.operation_id], "saved"]);
  workspace.server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
  workspace.server.refuse.add(openProposals(CHAPTER));
  const shown = eachFrame(cards);
  workspace.server.release(UNDO);
  await expect.poll(() => workspace.server.answered.includes(UNDO)).toBe(true);
  await frames(3);
  workspace.server.release(PROPOSAL_READ);
  await expect.poll(() => [workspace.saveState(), workspace.shown().editable]).toEqual(["saved", true]);
  await frames(10);
  expect(shown()).toEqual([TWO_PARTS]);
});

it("scrolls to no card after ⌘Z of 接受", async () => {
  const workspace = await start();
  await accepted(workspace);
  const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
  await undo();
  await expect.poll(buttons).toEqual(READY);
  const scrolled = scroll.mock.contexts.filter((element) => (element as Element).matches(".block-proposal"));
  scroll.mockRestore();
  expect(scrolled).toEqual([]);
});

it("brings a card outside the view into the view", async () => {
  const workspace = await start(ONE, (server) => {
    const blocks = [...server.texts[CHAPTER]!.blocks!, ...Array.from({ length: 60 }, (_, at) =>
      ({ manuscript_block_id: `018f0000-0000-7001-8000-0000002563${String(at + 10)}`, text: `Line ${at}` }))];
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks, body: blocks.map(({ text }) => text).join("\n") };
  });
  await rejected(workspace);
  await end(62);
  await undo();
  await expect.poll(() => cards()).toEqual(PART);
  await expect.poll(() => {
    const { top, bottom } = document.querySelector(".block-proposal")!.getBoundingClientRect();
    return [top > -1, bottom <= innerHeight];
  }).toEqual([true, true]);
});

it("names the Chapter of the 拒绝 in another Chapter, and shows its card at the press there", async () => {
  const workspace = await start();
  await rejected(workspace);
  await openChapter(workspace, CHAPTER_B, "Chapter B");
  await undo();
  await expect.poll(() => workspace.shown().alert).toContain("Chapter A");
  await openChapter(workspace, CHAPTER, "Chapter A");
  expect(await frameOfUndo(cards)).toEqual(PART);
  await expect.poll(buttons).toEqual(READY);
});
