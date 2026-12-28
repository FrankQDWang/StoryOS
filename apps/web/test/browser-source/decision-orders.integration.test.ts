import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { applyTrustedInput } from "../support/browser-command-client.ts";
import { CHAPTER_B, CHAPTER_C, PROPOSAL, READ_B, RETURN_C, SWITCH, VOLUME, seedRun, suggestBlockEdit } from "./chapter-arrival-harness.ts";
import { answer, cards, click, decide, element, FIRST_PART, keyOf, lostAnswer, ONE, open, OTHER_PART, page,
  PROPOSAL_READ, R2, READY, RECOVERY, reroute, ROUTES, sends, SESSION, suggest, takesInput, TWO,
  useDecisionPage, type Workspace, type Server, type Control }
  from "./decision-page.ts";
import { frames } from "./frames.ts";
import { CHAPTER, jsonResponse } from "./scenario.ts";

// Issue 2562: orders of a decision, a Chapter switch, and a removal of the tree. `decision-reads-proposal` has row 3.

useDecisionPage();

const alert = (workspace: Workspace) => workspace.shown().alert;
/** Asks to remove Chapter C or the volume, and answers the question. */
async function remove(kind: "chapter" | "volume") {
  const id = kind === "chapter" ? CHAPTER_C : VOLUME;
  await click(`[data-${kind === "chapter" ? "chapter-menu" : "create-chapter-menu"}="${id}"]`);
  await click(`[data-delete-${kind}="${id}"]`);
  await click(`[data-confirm-delete-${kind}="${id}"]`);
}

// Row 1, and a decision that waits for its answer after a change of the editor part.
it.each(["reject", "accept", "withdraw"] as const)("row 1: a card has no button of %s during the switch of a search result", async (control) => {
  const workspace = await open(control === "withdraw" ? { ...ONE, ...RECOVERY } : ONE);
  await click("[data-search-toggle]");
  await userEvent.keyboard("Beta");
  workspace.server.hold(READ_B);
  // A result of an earlier part of the word takes no click.
  await click('[data-search-query="Beta"] [data-search-match]');
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  await expect.poll(() => element(`[data-proposal-${control}]`)).toBeNull();
  workspace.server.release(READ_B);
  await expect.poll(() => workspace.shown().title).toBe("Chapter B");
  await takesInput(workspace, 0);
  expect(sends(workspace, ROUTES[control])).toBe(0);
});
it.each(["", ", also after input"])("keeps the candidate away in a new part of Chapter A before the answer of its 撤回%s", async (input) => {
  const workspace = await open({ ...ONE, ...RECOVERY });
  await decide(workspace, "withdraw");
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => workspace.shown().title).toBe("Chapter B");
  // The fake settles at the request. The Server has the state from before until its answer.
  suggestBlockEdit(workspace.server, { ...ONE, ...RECOVERY });
  await userEvent.click(workspace.button(CHAPTER));
  await expect.poll(() => [workspace.shown().title, cards()]).toEqual(["Chapter A", []]);
  // The letter waits for the end of the 撤回.
  if (input !== "") {
    await applyTrustedInput({ operation: "click_block_end", block: 2 });
    await userEvent.keyboard("w");
    await expect.poll(() => workspace.shown().body).toMatch(/w$/);
  }
  expect(cards()).toEqual([]);
  Reflect.deleteProperty(workspace.server.lists, CHAPTER);
  reroute(workspace.server, PROPOSAL_READ, async (before) => {
    const read = await (await before()).json() as { proposal: object };
    return jsonResponse({ ...read, proposal: { ...read.proposal, closure: "withdrawn" } });
  });
  await answer(workspace, "withdraw");
  await takesInput(workspace, input === "" ? 2 : 1);
  expect([cards(), workspace.server.texts[CHAPTER]!.body.endsWith("w")]).toEqual([[], true]);
});

// Row 2.
it.each(["the contents", "a search result"])("row 2: a click in %s during 拒绝 opens the Chapter after it", async (place) => {
  const workspace = await open(ONE);
  if (place === "a search result") {
    await click("[data-search-toggle]");
    await userEvent.keyboard("Beta");
    await expect.poll(() => element("[data-search-match]")).not.toBeNull();
  }
  await decide(workspace, "reject");
  if (place === "the contents") await userEvent.click(workspace.button(CHAPTER_B));
  else await click('[data-search-query="Beta"] [data-search-match]');
  // The decision runs, so nothing needs the author.
  expect([alert(workspace), workspace.saveState(), sends(workspace, SWITCH)]).toEqual([undefined, "saved", 0]);
  await answer(workspace, "reject");
  await expect.poll(() => workspace.shown().title).toBe("Chapter B");
});
it.each(["accept", "withdraw"] as const)("row 2: the page has no 需要处理 after the answer of %s with a click on another Chapter before it", async (control) => {
  const workspace = await open(control === "withdraw" ? { ...ONE, ...RECOVERY } : ONE);
  await decide(workspace, control);
  await userEvent.click(workspace.button(CHAPTER_B));
  // The switch does not wait for the answer of a 撤回.
  if (control === "withdraw") await expect.poll(() => workspace.shown().title).toBe("Chapter B");
  await answer(workspace, control);
  await expect.poll(() => workspace.shown().title).toBe("Chapter B");
  await takesInput(workspace, 0);
});
it.each(["accept", "type"])("row 2: the other candidate takes %s after that", async (act) => {
  const workspace = await open(TWO);
  await decide(workspace, "reject");
  await userEvent.click(workspace.button(CHAPTER_B));
  await answer(workspace, "reject");
  await expect.poll(() => workspace.shown().title).toBe("Chapter B");
  await userEvent.click(workspace.button(CHAPTER));
  await expect.poll(() => [cards(), page(workspace)]).toEqual([[OTHER_PART.operation_id], READY]);
  if (act === "accept") {
    await click("[data-proposal-accept]");
    await expect.poll(() => [cards(), workspace.shown().body]).toEqual([[], "Base\nSecond new.\nThird"]);
  } else {
    await userEvent.click(element(".block-proposal-text")!);
    await userEvent.keyboard("Q");
    await expect.poll(() => element(".block-proposal-text")!.textContent).toContain("Q");
  }
});
/** The candidate comes from a Run whose result has a return to Chapter C. */
const withReturn = (server: Server) => {
  seedRun(server, CHAPTER_C, [RETURN_C]);
  const run = "018f0000-0000-7001-8000-000000000472";
  for (const [key, value] of Object.entries({ ...sessionStorage })) {
    sessionStorage.setItem(key, String(value).replaceAll(server.run!.run_id, run));
  }
  server.run = { ...server.run!, run_id: run };
};
it("row 2: a return to a candidate during 拒绝 opens its Chapter after it", async () => {
  const workspace = await open(ONE, withReturn);
  await decide(workspace, "reject");
  await click("[data-proposal-return]");
  await frames(10);
  expect([alert(workspace), sends(workspace, SWITCH)]).toEqual([undefined, 0]);
  await answer(workspace, "reject");
  await expect.poll(() => [workspace.ready().title, workspace.shown().editable, sends(workspace, SWITCH)]).toEqual(["Chapter C", true, 1]);
});
