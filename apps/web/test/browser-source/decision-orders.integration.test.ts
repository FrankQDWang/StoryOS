import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { CHAPTER_B, CHAPTER_C, PROPOSAL, READ_B, RETURN_C, SWITCH, VOLUME, seedRun, suggestBlockEdit } from "./chapter-arrival-harness.ts";
import { answer, cards, click, decide, element, FIRST_PART, keyOf, lostAnswer, ONE, open, OTHER_PART, page,
  PROPOSAL_READ, R2, READY, RECOVERY, reroute, ROUTES, sends, SESSION, suggest, takesInput, TWO,
  useDecisionPage, type Workspace, type Server, type Control }
  from "./decision-page.ts";
import { CHAPTER, jsonResponse } from "./scenario.ts";

// Issue 2562: orders of a decision, a Chapter switch, and a removal of the tree. `decision-reads-proposal` has row 3.

useDecisionPage();

const WAITS = "请等这次操作完成。";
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
it.each(["", ", also after input"])("takes the candidate away in a new part of Chapter A at the answer of its 撤回%s", async (input) => {
  const workspace = await open({ ...ONE, ...RECOVERY });
  await decide(workspace, "withdraw");
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => workspace.shown().title).toBe("Chapter B");
  // The fake settles at the request. The Server has the state from before until its answer.
  suggestBlockEdit(workspace.server, { ...ONE, ...RECOVERY });
  await userEvent.click(workspace.button(CHAPTER));
  await expect.poll(() => [workspace.shown().title, cards()]).toEqual(["Chapter A", [FIRST_PART.operation_id]]);
  if (input !== "") {
    // The save reads the Journal, the list, and the Proposal again, and the call still waits.
    await takesInput(workspace);
    expect([cards(), [...document.querySelectorAll(".block-proposal button:not(:disabled)")].map((button) => button.textContent)])
      .toEqual([[FIRST_PART.operation_id], ["复制"]]);
  }
  Reflect.deleteProperty(workspace.server.lists, CHAPTER);
  reroute(workspace.server, PROPOSAL_READ, async (before) => {
    const read = await (await before()).json() as { proposal: object };
    return jsonResponse({ ...read, proposal: { ...read.proposal, closure: "withdrawn" } });
  });
  await answer(workspace, "withdraw");
  await expect.poll(cards).toEqual([]);
  await takesInput(workspace);
});

// Row 2.
it.each(["the contents", "a search result"])("row 2: a click in %s during 拒绝 says that the operation runs", async (place) => {
  const workspace = await open(ONE);
  if (place === "a search result") {
    await click("[data-search-toggle]");
    await userEvent.keyboard("Beta");
    await expect.poll(() => element("[data-search-match]")).not.toBeNull();
  }
  await decide(workspace, "reject");
  if (place === "the contents") await userEvent.click(workspace.button(CHAPTER_B));
  else await click('[data-search-query="Beta"] [data-search-match]');
  await expect.poll(() => alert(workspace)).toBe(`无法切换章节：${WAITS}`);
  // The decision runs, so nothing needs the author.
  expect(workspace.saveState()).toBe("saved");
  await answer(workspace, "reject");
  await takesInput(workspace);
  expect(sends(workspace, SWITCH)).toBe(0);
});
it.each(["accept", "withdraw"] as const)("row 2: the page has no 需要处理 after the answer of %s with a click on another Chapter before it", async (control) => {
  const workspace = await open(control === "withdraw" ? { ...ONE, ...RECOVERY } : ONE);
  await decide(workspace, control);
  await userEvent.click(workspace.button(CHAPTER_B));
  // The switch does not wait for the answer of a 撤回.
  if (control === "accept") await expect.poll(() => alert(workspace)).toBe(`无法切换章节：${WAITS}`);
  else await expect.poll(() => workspace.shown().title).toBe("Chapter B");
  await answer(workspace, control);
  if (control === "accept") await expect.poll(() => workspace.shown().body).toBe("First new.\nSecond\nThird");
  await takesInput(workspace, control === "accept" ? 2 : 0);
});
it.each(["accept", "type"])("row 2: the other candidate takes %s after that", async (act) => {
  const workspace = await open(TWO);
  await decide(workspace, "reject");
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => alert(workspace)).toBe(`无法切换章节：${WAITS}`);
  await answer(workspace, "reject");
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
const ACTS = [["a removal of a Chapter", "无法删除章节"], ["a removal of a volume", "无法删除卷"],
  ["a return to a candidate", "无法切换章节"]] as const;
const doAct = (act: typeof ACTS[number][0]) => act === "a return to a candidate" ? click("[data-proposal-return]")
  : remove(act === "a removal of a volume" ? "volume" : "chapter");
it.each(ACTS)("row 2: %s during 拒绝 says that the operation runs", async (act, refusal) => {
  const workspace = await open(ONE, act === "a return to a candidate" ? withReturn : undefined);
  await decide(workspace, "reject");
  await doAct(act);
  await expect.poll(() => alert(workspace)).toBe(`${refusal}：${WAITS}`);
  await answer(workspace, "reject");
  await takesInput(workspace);
});
