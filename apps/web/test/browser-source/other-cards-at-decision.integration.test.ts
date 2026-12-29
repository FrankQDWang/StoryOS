import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import "../support/short-poll.ts";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { CHAPTER_B, P, PROPOSAL, UNDO, openProposals, openWorkspace } from "./chapter-arrival-harness.ts";
import { rejectionAnswer } from "./decision-answer-fixture.ts";
import { FIRST_PART, ONE, OTHER_PART, PROPOSAL_READ, RECOVERY, ROUTES, SECOND, SESSION, THIRD, TWO, click, count, element, keyOf, lostAnswer, suggest,
  useDecisionPage, type Inspect, type Server, type Workspace } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { BLOCK, CHAPTER, jsonResponse } from "./scenario.ts";

// Issue 2604: a decision on one card leaves each other card of the Chapter as it was at the click. Its buttons take the next
// decision, which waits in the queue (#2712). At an Author Undo they wait.
useDecisionPage();

const P2 = "018f0000-0000-7001-8000-000000260401";
const LIST = openProposals(CHAPTER);
const OTHER = `[data-proposal-operation-id="${OTHER_PART.operation_id}"]`;
const READY = [["接受", false], ["拒绝", false]];
const WAITING = [["接受", true], ["拒绝", true]];
const PARTS = { ...TWO, bundle_policy: "none" };
const REMOVAL = { ...OTHER_PART, operation_kind: "removal", candidate_text: "", explanation: "Too long." };
const P2_READ = `GET ${P}/proposals/${P2}`;
const NOTE = "正文已变化。接受会用候选文字替换目标的当前文字。";

/** Another open Proposal of the Chapter, with a candidate for the third paragraph and `fields`. */
function otherProposal(fields: object = {}, baseText = "Third") {
  return (server: Server) => {
    const revision = "018f0000-0000-7001-8000-000000260402";
    const listed = [P2, revision] as const;
    server.derived.push(listed);
    const read = server.routes.get(PROPOSAL_READ)!;
    server.routes.set(P2_READ, async () => {
      const answer = await (await read(undefined) as Response).json() as { proposal: Inspect };
      return jsonResponse({ ...answer, proposal: { ...answer.proposal, proposal_id: P2, closure: "open", revision_id: revision,
        ...fields, operations: [{ ...OTHER_PART, manuscript_block_id: THIRD, base_text: baseText }] } });
    });
    const ended = () => { server.derived.splice(server.derived.indexOf(listed), 1); };
    server.routes.set(`POST ${P}/proposals/${P2}/rejections`, async (init) => {
      ended();
      return jsonResponse(await rejectionAnswer(String(init?.body), keyOf(init), SESSION, P2));
    });
  };
}
/** The base of a Proposal from before the last change of its paragraph. */
const EARLIER = { base_authoritative_revision_id: "018f0000-0000-7001-8000-000000260403" };
const CARDS = {
  "another part": [PARTS, () => {}],
  "a removal": [{ ...PARTS, operations: [FIRST_PART, REMOVAL] }, () => {}],
  "another Proposal": [ONE, otherProposal()],
  "a Proposal with the note": [ONE, otherProposal(EARLIER, "Third before")],
  "a Proposal with a recovery conflict": [ONE, otherProposal(RECOVERY)],
} as const;
const buttons = (selector = OTHER) => [...document.querySelectorAll<HTMLButtonElement>(`${selector} .proposal-actions button`)]
  .map((button) => [button.textContent, button.disabled]);
/** What the card shows, and its place below its paragraph. `waits` is the state of its buttons of a decision. */
const card = () => {
  const [shown, paragraph] = [element(OTHER), element(OTHER)?.previousElementSibling];
  const [box, above] = [shown?.getBoundingClientRect(), paragraph?.getBoundingClientRect()];
  return { height: box?.height, below: box === undefined || above === undefined ? undefined : box.top - above.bottom,
    note: shown?.querySelector("[data-proposal-earlier-base]")?.textContent, buttons: buttons().map(([text]) => text),
    waits: [...new Set(buttons().filter(([text]) => text !== "复制").map(([, disabled]) => disabled))] };
};
type Shown = ReturnType<typeof card>;
/** Each kind of frame with no state of the buttons, and each state of the buttons. */
const kinds = (seen: Shown[]) => ({ cards: [...new Set(seen.map(({ waits: _waits, ...rest }) => JSON.stringify(rest)))],
  waits: [...new Set(seen.map(({ waits }) => JSON.stringify(waits)))].sort() });
async function start(kind: keyof typeof CARDS, first: object = {}) {
  const [fields, prepare] = CARDS[kind];
  const workspace = await openWorkspace((server) => {
    Object.assign(server, { acceptEdits: true, undoEdits: true });
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, body: "Base\nSecond\nThird", blocks: [[BLOCK, "Base"],
      [SECOND, "Second"], [THIRD, "Third"]].map(([id, text]) => ({ manuscript_block_id: id!, text: text! })) };
    suggest(server, { ...fields, ...first });
    prepare(server);
  });
  await expect.poll(() => card().waits).toEqual([false]);
  return workspace;
}
/** Each kind of frame until the call of the result. */
function eachFrame<Seen>(seen: () => Seen) {
  const found = new Set<string>();
  let watches = true;
  const watch = () => {
    if (!watches) return;
    found.add(JSON.stringify(seen()));
    requestAnimationFrame(watch);
  };
  watch();
  return () => {
    watches = false;
    return [...found].map((frame) => JSON.parse(frame) as Seen);
  };
}
const held = (workspace: Workspace, name: string) => expect.poll(() => workspace.server.isHeld(name)).toBe(true);
/** Accepts the first card. The page then has the answer, and the reads after it wait. */
async function acceptedBeforeReads(workspace: Workspace) {
  workspace.server.hold(LIST);
  await click("[data-proposal-accept]");
  await held(workspace, LIST);
  await expect.poll(() => workspace.shown().body).toBe("First new.\nSecond\nThird");
}

it.each([
  ["another part", "accept"], ["another part", "reject"], ["a removal", "accept"], ["a removal", "reject"],
  ["another Proposal", "accept"], ["another Proposal", "reject"], ["a Proposal with the note", "accept"],
  ["a Proposal with the note", "reject"], ["a Proposal with a recovery conflict", "accept"],
  ["a Proposal with a recovery conflict", "reject"],
] as const)("keeps %s as it was at the click in each frame of a decision: %s", async (kind, decision) => {
  const workspace = await start(kind);
  const { server } = workspace;
  const read = kind.includes("Proposal") ? P2_READ : PROPOSAL_READ;
  const before = card();
  const shown = eachFrame(card);
  server.hold(ROUTES[decision]);
  server.hold(LIST);
  await click(`[data-proposal-${decision}]`);
  await held(workspace, ROUTES[decision]);
  await frames(3);
  server.hold(read);
  server.release(ROUTES[decision]);
  await held(workspace, LIST);
  await frames(3);
  server.release(LIST);
  await held(workspace, read);
  await frames(3);
  server.release(read);
  await expect.poll(() => card().waits).toEqual([false]);
  await frames(3);
  const { waits: _waits, ...same } = before;
  expect(kinds(shown())).toEqual({ cards: [JSON.stringify(same)], waits: ["[false]"] });
  expect([before.note ?? null, before.buttons]).toEqual([kind === "a Proposal with the note" ? NOTE : null,
    kind === "a Proposal with a recovery conflict" ? ["拒绝", "撤回", "复制"] : ["接受", "拒绝"]]);
  // The card takes its own decision now.
  await userEvent.click(element(`${OTHER} [data-proposal-reject]`)!);
  await expect.poll(() => [element(OTHER), server.lists[CHAPTER], server.derived.length]).toEqual([null, undefined, 0]);
});

it("keeps the text that the author wrote in the other candidate", async () => {
  const workspace = await start("another part");
  await userEvent.click(element(`${OTHER} .block-proposal-text`)!);
  await userEvent.keyboard("{End}!");
  await expect.poll(() => [element(OTHER)!.textContent.includes("Second new.!"), workspace.saveState(), buttons()])
    .toEqual([true, "saved", READY]);
  await acceptedBeforeReads(workspace);
  expect([element(OTHER)!.textContent.includes("Second new.!"), buttons()]).toEqual([true, READY]);
});

it("takes the card away at the read when another tab decided on it", async () => {
  const workspace = await start("another Proposal");
  await acceptedBeforeReads(workspace);
  expect(buttons()).toEqual(READY);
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
])("keeps the card with its buttons at a failed read of the list after 接受, and reads again at %s", async (_name, act) => {
  const workspace = await start("another Proposal");
  workspace.server.refuse.add(LIST);
  await click("[data-proposal-accept]");
  await expect.poll(() => [workspace.shown().body, workspace.shown().editable]).toEqual(["First new.\nSecond\nThird", true]);
  await frames(5);
  expect(buttons()).toEqual(READY);
  // The paragraph of the card takes no input, as before the decision.
  await applyTrustedInput({ operation: "click_block_end", block: 2 });
  await userEvent.keyboard("y");
  expect(workspace.shown().body).toBe("First new.\nSecond\nThird");
  workspace.server.refuse.delete(LIST);
  const reads = count(workspace.server.answered, P2_READ);
  await act(workspace);
  await expect.poll(() => [count(workspace.server.answered, P2_READ) > reads, buttons()]).toEqual([true, READY]);
});

it("keeps the focus at a press on a button that waits for ⌘Z", async () => {
  const workspace = await start("another Proposal");
  await applyTrustedInput({ operation: "click_block_end", block: 1 });
  await userEvent.keyboard("x");
  workspace.server.hold(UNDO);
  await expect.poll(() => workspace.saveState()).toBe("saved");
  await click("[data-proposal-accept]");
  await expect.poll(() => [workspace.shown().body, workspace.shown().editable]).toEqual(["First new.\nSecondx\nThird", true]);
  await applyTrustedInput({ operation: "click_block_end", block: 1 });
  await userEvent.keyboard("{Meta>}z{/Meta}");
  const back = `[data-proposal-id="${PROPOSAL}"]`;
  await expect.poll(() => [buttons(back), buttons()]).toEqual([WAITING, READY]);
  const focus = document.activeElement;
  for (const control of ["accept", "reject"]) {
    await applyTrustedInput({ operation: "pointer_down", selector: `${back} button[data-proposal-${control}]` });
    await applyTrustedInput({ operation: "pointer_up" });
  }
  expect([document.activeElement === focus, focus?.tagName === "BUTTON", buttons(back)]).toEqual([true, false, WAITING]);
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

it("keeps the other card with its buttons at a failed read of the list after a Rejection", async () => {
  const workspace = await start("another Proposal");
  workspace.server.refuse.add(LIST);
  const before = card();
  const shown = eachFrame(card);
  await click("[data-proposal-reject]");
  await expect.poll(() => element(`[data-proposal-id="${PROPOSAL}"]`)).toBeNull();
  await expect.poll(() => count(workspace.server.answered, ROUTES.reject)).toBe(1);
  await expect.poll(() => buttons()).toEqual(READY);
  await frames(5);
  const { waits: _waits, ...same } = before;
  expect(kinds(shown()).cards).toEqual([JSON.stringify(same)]);
  await applyTrustedInput({ operation: "click_block_end", block: 2 });
  await userEvent.keyboard("y");
  expect([workspace.shown().body, element(`[data-proposal-id="${PROPOSAL}"]`)]).toEqual(["Base\nSecond\nThird", null]);
  workspace.server.refuse.delete(LIST);
  globalThis.dispatchEvent(new Event("online"));
  await expect.poll(() => buttons()).toEqual(READY);
});

it("keeps the cards with their buttons when 接受 has no answer and the list read fails", async () => {
  const workspace = await start("another Proposal");
  workspace.server.refuse.add(LIST);
  workspace.server.routes.set(ROUTES.accept, lostAnswer);
  await click("[data-proposal-accept]");
  await expect.poll(() => element(`[data-proposal-id="${PROPOSAL}"]`)).not.toBeNull();
  await expect.poll(() => [workspace.footer(), workspace.shown().editable, workspace.saveState()]).toEqual(["", true, "saved"]);
  await frames(5);
  expect([element(OTHER)?.textContent?.startsWith("Second new."), buttons()]).toEqual([true, READY]);
  expect(document.body.textContent).toContain("本次请求未能执行。");
});

it("keeps the other card with its buttons at a failed read of the list after a Withdrawal", async () => {
  const workspace = await start("another Proposal", RECOVERY);
  workspace.server.refuse.add(LIST);
  const before = card();
  const shown = eachFrame(card);
  await click("[data-proposal-withdraw]");
  await expect.poll(() => element(`[data-proposal-id="${PROPOSAL}"]`)).toBeNull();
  await expect.poll(() => workspace.server.answered.filter((name) => name === ROUTES.withdraw).length).toBe(1);
  await expect.poll(() => card().waits).toEqual([false]);
  await frames(10);
  const { waits: _waits, ...same } = before;
  expect([kinds(shown()).cards, card().waits]).toEqual([[JSON.stringify(same)], [false]]);
  workspace.server.refuse.delete(LIST);
  globalThis.dispatchEvent(new Event("online"));
  await expect.poll(() => card().waits).toEqual([false]);
});

it("shows no sentence of a candidate that is not available beside a kept card", async () => {
  const workspace = await start("another Proposal");
  await acceptedBeforeReads(workspace);
  const read = workspace.server.routes.get(P2_READ)!;
  workspace.server.routes.set(P2_READ, () => { throw new TypeError("Failed to fetch"); });
  workspace.server.release(LIST);
  await expect.poll(() => workspace.server.requests.at(-1)).toBe(P2_READ);
  await frames(5);
  expect([buttons(), element("[data-proposal-unavailable]")]).toEqual([READY, null]);
  workspace.server.routes.set(P2_READ, read);
  globalThis.dispatchEvent(new Event("online"));
  await expect.poll(() => buttons()).toEqual(READY);
});

/** The other card from the press of ⌘Z to the end of the reads. It `waits` for an Undo whose text the page does not know. */
async function atUndo(workspace: Workspace, waits: boolean, held_: () => Promise<unknown>) {
  const before = card();
  const shown = eachFrame(card);
  workspace.server.hold(UNDO);
  await userEvent.keyboard("{Meta>}z{/Meta}");
  await held(workspace, UNDO);
  await frames(3);
  expect(card().waits).toEqual([waits]);
  await held_();
  const { waits: _waits, ...same } = before;
  return () => { expect(kinds(shown())).toEqual({ cards: [JSON.stringify(same)], waits: waits ? ["[false]", "[true]"] : ["[false]"] }); };
}

it("keeps the other card at the Author Undo of an Acceptance until the end of the reads", async () => {
  const workspace = await start("another Proposal");
  await click("[data-proposal-accept]");
  await expect.poll(() => [workspace.shown().body, buttons()]).toEqual(["First new.\nSecond\nThird", READY]);
  await frames(5);
  const read = `GET ${P}/proposals/018f0000-0000-7001-8000-000000257801`;
  const same = await atUndo(workspace, false, async () => {
    // The list has the two Proposals, and the read of the one that came back is open.
    workspace.server.hold(PROPOSAL_READ);
    workspace.server.hold(read);
    workspace.server.release(UNDO);
    await expect.poll(() => workspace.server.isHeld(read) || workspace.server.isHeld(PROPOSAL_READ)).toBe(true);
    await frames(5);
    expect([workspace.shown().body, buttons()]).toEqual(["Base\nSecond\nThird", READY]);
    workspace.server.release(read);
    workspace.server.release(PROPOSAL_READ);
  });
  await expect.poll(() => buttons("[data-proposal-operation-id]")).toEqual([...READY, ...READY]);
  await frames(3);
  same();
});

it.each(["an Acceptance from before the load", "a save from before the load"])("keeps the other card at the Author Undo of %s", async (act) => {
  const workspace = await start("another Proposal");
  if (act.startsWith("an Acceptance")) {
    await click("[data-proposal-accept]");
    await expect.poll(() => [workspace.shown().body, buttons()]).toEqual(["First new.\nSecond\nThird", READY]);
  } else {
    await applyTrustedInput({ operation: "click_block_end", block: 1 });
    await userEvent.keyboard("x");
    await expect.poll(() => [workspace.shown().body, workspace.saveState()]).toEqual(["Base\nSecondx\nThird", "saved"]);
  }
  await workspace.reload();
  await expect.poll(() => buttons()).toEqual(READY);
  await frames(5);
  const same = await atUndo(workspace, true, async () => {
    workspace.server.hold(LIST);
    workspace.server.release(UNDO);
    await held(workspace, LIST);
    await frames(5);
    expect(card().waits).toEqual([false]);
    workspace.server.release(LIST);
  });
  await expect.poll(() => [workspace.shown().body, card().waits]).toEqual(["Base\nSecond\nThird", [false]]);
  await frames(3);
  same();
});

it("does not bring a card back that a read ended, when a later read of the list fails", async () => {
  const workspace = await start("another Proposal");
  const { server } = workspace;
  const read = server.routes.get(P2_READ)!;
  server.routes.set(P2_READ, async () => {
    const answer = await (await read(undefined) as Response).json() as { proposal: Inspect };
    return jsonResponse({ ...answer, proposal: { ...answer.proposal, closure: "closed", operations:
      answer.proposal.operations.map((item) => ({ ...item, resolution: "rejected", reservation_state: "resolved" })) } });
  });
  server.hold(LIST);
  await click("[data-proposal-reject]");
  await expect.poll(() => element(OTHER)).toBeNull();
  const back = eachFrame(() => element(OTHER) !== null);
  await held(workspace, LIST);
  server.refuse.add(LIST);
  server.release(LIST);
  await expect.poll(() => server.answered.includes(LIST)).toBe(true);
  await frames(10);
  expect(back()).toEqual([false]);
});

it.each(["another tab saved before 接受", "the network lost the answer of an applied 接受"])("keeps the other card when the Chapter opens at a later Revision: %s", async (cause) => {
  const workspace = await start("another Proposal");
  const applied = !cause.startsWith("another tab");
  const accept = workspace.server.routes.get(ROUTES.accept)!;
  if (applied) {
    workspace.server.routes.set(ROUTES.accept, async (init) => {
      workspace.server.routes.set(ROUTES.accept, accept);
      await accept(init);
      return lostAnswer();
    });
  }
  const before = card();
  const shown = eachFrame(card);
  workspace.server.hold(ROUTES.accept);
  await click("[data-proposal-accept]");
  await held(workspace, ROUTES.accept);
  if (!applied) {
    const { blocks } = workspace.server.texts[CHAPTER]!;
    workspace.server.editElsewhere(CHAPTER);
    const later = workspace.server.texts[CHAPTER]!;
    later.blocks = blocks!.map((block) => block.manuscript_block_id === SECOND ? { ...block, text: "Second~" } : block);
    later.body = "Base\nSecond~\nThird";
  }
  workspace.server.hold(P2_READ);
  workspace.server.release(ROUTES.accept);
  await expect.poll(() => workspace.shown().body).toBe(applied ? "First new.\nSecond\nThird" : "Base\nSecond~\nThird");
  await held(workspace, P2_READ);
  await frames(5);
  workspace.server.release(P2_READ);
  await expect.poll(() => card().waits).toEqual([false]);
  const { waits: _waits, height: _height, note: _note, ...same } = before;
  expect(shown().map(({ below, buttons: all }) => ({ below, buttons: all }))).toEqual(shown().map(() => same));
});

it("shows no card of an earlier visit when the author comes back to the Chapter", async () => {
  const workspace = await start("another Proposal");
  await acceptedBeforeReads(workspace);
  // No read gives the candidates in the time of the visit, and none at the return.
  workspace.server.refuse.add(openProposals(CHAPTER_B));
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => workspace.shown().title).toBe("Chapter B");
  // Another tab decides on the other card.
  workspace.server.derived.length = 0;
  workspace.server.refuse.add(LIST);
  workspace.server.release(LIST);
  const back = eachFrame(() => element(OTHER) !== null);
  await userEvent.click(workspace.button(CHAPTER));
  await expect.poll(() => workspace.shown().title).toBe("Chapter A");
  await frames(10);
  expect(back()).toEqual([false]);
});
