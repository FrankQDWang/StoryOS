import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import "../support/short-poll.ts";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { P, PROPOSAL, UNDO, openProposals, openWorkspace } from "./chapter-arrival-harness.ts";
import { FIRST_PART, ONE, OTHER_PART, PROPOSAL_READ, ROUTES, SECOND, THIRD, TWO, click, element, suggest, useDecisionPage,
  type Inspect, type Server, type Workspace } from "./decision-page.ts";
import { BLOCK, CHAPTER, jsonResponse } from "./scenario.ts";

// Issue 2604: a decision on one card leaves each other card of the Chapter at its place, with its two buttons.
useDecisionPage();

const P2 = "018f0000-0000-7001-8000-000000260401";
const LIST = openProposals(CHAPTER);
const OTHER = `[data-proposal-operation-id="${OTHER_PART.operation_id}"]`;
const READY = [["接受", false], ["拒绝", false]];
const WAITING = [["接受", true], ["拒绝", true]];
const PARTS = { ...TWO, bundle_policy: "independent" };
const REMOVAL = { ...OTHER_PART, operation_kind: "removal", candidate_text: "", explanation: "Too long." };

/** Another open Proposal of the Chapter, with a candidate for the third paragraph. */
function otherProposal(server: Server) {
  const revision = "018f0000-0000-7001-8000-000000260402";
  server.derived.push([P2, revision]);
  const read = server.routes.get(PROPOSAL_READ)!;
  server.routes.set(`GET ${P}/proposals/${P2}`, async () => {
    const answer = await (await read(undefined) as Response).json() as { proposal: Inspect };
    return jsonResponse({ ...answer, proposal: { ...answer.proposal, proposal_id: P2, closure: "open",
      revision_id: revision, operations: [{ ...OTHER_PART, manuscript_block_id: THIRD, base_text: "Third" }] } });
  });
}
const CARDS = {
  "another part": [PARTS, () => {}],
  "a removal": [{ ...PARTS, operations: [FIRST_PART, REMOVAL] }, () => {}],
  "another Proposal": [ONE, otherProposal],
} as const;
const buttons = (selector = OTHER) => [...document.querySelectorAll<HTMLButtonElement>(`${selector} .proposal-actions button`)]
  .map((button) => [button.textContent, button.disabled]);
const card = () => {
  const box = element(OTHER)?.getBoundingClientRect();
  return { height: box?.height, buttons: buttons().map(([text]) => text) };
};
async function start(kind: keyof typeof CARDS) {
  const [fields, prepare] = CARDS[kind];
  const workspace = await openWorkspace((server) => {
    Object.assign(server, { acceptEdits: true, undoEdits: true });
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, body: "Base\nSecond\nThird", blocks: [[BLOCK, "Base"],
      [SECOND, "Second"], [THIRD, "Third"]].map(([id, text]) => ({ manuscript_block_id: id!, text: text! })) };
    suggest(server, fields);
    prepare(server);
  });
  await expect.poll(() => buttons()).toEqual(READY);
  return workspace;
}
/** Each kind of frame until the call of the result. */
function eachFrame(seen: () => unknown) {
  const kinds = new Set<string>();
  let watches = true;
  const watch = () => {
    if (!watches) return;
    kinds.add(JSON.stringify(seen()));
    requestAnimationFrame(watch);
  };
  watch();
  return () => {
    watches = false;
    return [...kinds].map((frame) => JSON.parse(frame) as unknown);
  };
}
const held = (workspace: Workspace, name: string) => expect.poll(() => workspace.server.isHeld(name)).toBe(true);
const frames = (count: number) => new Promise<void>((resolve) => {
  const next = (left: number) => { if (left === 0) resolve(); else requestAnimationFrame(() => { next(left - 1); }); };
  next(count);
});
/** Accepts the first card. The page then has the answer, and the reads after it wait. */
async function acceptedBeforeReads(workspace: Workspace) {
  workspace.server.hold(LIST);
  await click("[data-proposal-accept]");
  await held(workspace, LIST);
  await expect.poll(() => workspace.shown().body).toBe("First new.\nSecond\nThird");
}

it.each([
  ["another part", "accept"], ["another part", "reject"], ["a removal", "accept"], ["a removal", "reject"],
  ["another Proposal", "accept"], ["another Proposal", "reject"],
] as const)("keeps the card of %s with its buttons in each frame of a decision: %s", async (kind, decision) => {
  const workspace = await start(kind);
  const { server } = workspace;
  const before = card();
  const shown = eachFrame(card);
  server.hold(ROUTES[decision]);
  server.hold(LIST);
  await click(`[data-proposal-${decision}]`);
  await held(workspace, ROUTES[decision]);
  await frames(3);
  const during = buttons();
  server.release(ROUTES[decision]);
  await held(workspace, LIST);
  await frames(3);
  // After a Rejection the page can take the next decision at once: the text did not change.
  expect([during, buttons()]).toEqual([WAITING, decision === "accept" ? WAITING : READY]);
  server.release(LIST);
  await expect.poll(() => buttons()).toEqual(READY);
  await frames(3);
  // The decision did not change the text of this paragraph, so no note comes (#2565).
  expect(shown()).toEqual([before]);
  expect(before.buttons).toEqual(["接受", "拒绝"]);
  // The card takes its own decision now.
  await userEvent.click(element(`${OTHER} [data-proposal-reject]`)!);
  await expect.poll(() => element(OTHER)).toBeNull();
});

it("keeps the text that the author wrote in the other candidate", async () => {
  const workspace = await start("another part");
  await userEvent.click(element(`${OTHER} .block-proposal-content, ${OTHER} [data-proposal-content]`) ?? element(OTHER)!);
  await userEvent.keyboard("{End}!");
  await expect.poll(() => [element(OTHER)!.textContent.includes("Second new.!"), workspace.saveState(), buttons()])
    .toEqual([true, "saved", READY]);
  await acceptedBeforeReads(workspace);
  expect([element(OTHER)!.textContent.includes("Second new.!"), buttons()]).toEqual([true, WAITING]);
});

it("takes the card away at the read when another tab decided on it", async () => {
  const workspace = await start("another Proposal");
  await acceptedBeforeReads(workspace);
  expect(buttons()).toEqual(WAITING);
  workspace.server.derived.length = 0;
  workspace.server.release(LIST);
  await expect.poll(() => element(OTHER)).toBeNull();
});

it.each<[string, (workspace: Workspace) => Promise<unknown> | void]>([
  ["the return to the tab", () => { document.dispatchEvent(new Event("visibilitychange")); }],
  ["the return of the network", () => { globalThis.dispatchEvent(new Event("online")); }],
  ["the next save", async () => {
    await applyTrustedInput({ operation: "click_block_end", block: 0 });
    await userEvent.keyboard("x");
  }],
])("gives the buttons back at %s after a failed read of the list", async (_name, act) => {
  const workspace = await start("another Proposal");
  workspace.server.refuse.add(LIST);
  await click("[data-proposal-accept]");
  await expect.poll(() => [workspace.shown().body, workspace.shown().editable]).toEqual(["First new.\nSecond\nThird", true]);
  await frames(5);
  expect(buttons()).toEqual(WAITING);
  // The paragraph of the card takes no input, as before the decision.
  await applyTrustedInput({ operation: "click_block_end", block: 2 });
  await userEvent.keyboard("y");
  expect(workspace.shown().body).toBe("First new.\nSecond\nThird");
  workspace.server.refuse.delete(LIST);
  await act(workspace);
  await expect.poll(() => buttons()).toEqual(READY);
});

it("keeps the caret in the text at a press on a button that waits", async () => {
  const workspace = await start("another Proposal");
  workspace.server.refuse.add(LIST);
  await click("[data-proposal-accept]");
  await expect.poll(() => [workspace.shown().body, workspace.shown().editable]).toEqual(["First new.\nSecond\nThird", true]);
  await applyTrustedInput({ operation: "click_block_end", block: 1 });
  await frames(5);
  expect(buttons()).toEqual(WAITING);
  for (const control of ["accept", "reject"]) {
    await applyTrustedInput({ operation: "pointer_down", selector: `button[data-proposal-${control}]` });
    await applyTrustedInput({ operation: "pointer_up" });
  }
  await userEvent.keyboard("y");
  expect(workspace.shown().body).toBe("First new.\nSecondy\nThird");
});

it("shows the accepted card again beside the other one at ⌘Z before the reads", async () => {
  const workspace = await start("another part");
  await acceptedBeforeReads(workspace);
  workspace.server.hold(UNDO);
  await userEvent.keyboard("{Meta>}z{/Meta}");
  await expect.poll(() => [workspace.shown().body, buttons("[data-proposal-operation-id]").length])
    .toEqual(["Base\nSecond\nThird", 4]);
  await held(workspace, UNDO);
  workspace.server.release(UNDO);
  workspace.server.release(LIST);
  await expect.poll(() => buttons("[data-proposal-operation-id]")).toEqual([...READY, ...READY]);
  expect(element(`[data-proposal-id="${PROPOSAL}"]`)).not.toBeNull();
});
