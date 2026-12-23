import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { applyTrustedInput } from "../support/browser-command-client.ts";
import { CHAPTER_B } from "./chapter-arrival-harness.ts";
import { FIRST_PART, ONE, PROPOSAL_READ, READY, RECOVERY, ROUTES, buttons, cards, click, keyOf, lostAnswer, open, page, reroute,
  useDecisionPage, type Workspace } from "./decision-page.ts";
import { CHAPTER } from "./scenario.ts";

// Issue 2562: 重试撤回 shows for each open Withdrawal, also when the Server applied it, and in another Chapter.

useDecisionPage();
const WAITS = "撤回结果尚未确认。请重试同一操作。重试撤回";
const RECEIVED = [{ received: true, place: "applied" }, { received: false, place: "did not get" }];
const CONFLICT = "候选文字的恢复材料冲突，正文保持不变。";
/** Each sentence of a Proposal on the page. */
const sentences = () => [...document.querySelectorAll("[data-proposal-decision]")].map((status) => status.textContent);
const retries = () => ({ card: buttons("重试撤回", "card").length, line: buttons("重试撤回", "status line").length });
const WAITING = { sentences: [WAITS], retries: { card: 0, line: 1 }, page: { ...READY, retries: 1 } };
const SETTLED = { sentences: [], retries: { card: 0, line: 0 }, page: READY, cards: [] };
const shown = (workspace: Workspace) => ({ sentences: sentences(), retries: retries(), page: page(workspace) });

/** The author pressed 撤回, and the answer did not arrive. `received`: the Server applied it. */
async function lost(received: boolean) {
  const workspace = await open({ ...ONE, ...RECOVERY });
  const sent: string[] = [];
  let loses = true;
  reroute(workspace.server, ROUTES.withdraw, async (before, init) => {
    sent.push(`${keyOf(init)} ${String(init?.body)}`);
    if (!loses) return before(init);
    if (received) await before(init);
    return lostAnswer();
  });
  await click("[data-proposal-withdraw]");
  await expect.poll(() => shown(workspace)).toEqual(WAITING);
  return { workspace, sent, find: () => { loses = false; } };
}
const type = async (block: number) => {
  await applyTrustedInput({ operation: "click_block_end", block });
  await userEvent.keyboard("w");
};
const retry = () => userEvent.click(buttons("重试撤回", "status line")[0]!);

it.each(RECEIVED)(
  "settles a Withdrawal that the Server $place with the retry in its Chapter, and saves the text", async ({ received }) => {
    const { workspace, sent, find } = await lost(received);
    // Only the candidate of a Withdrawal that did not apply shows, and it has no second retry.
    expect(cards()).toEqual(received ? [] : [FIRST_PART.operation_id]);
    await type(2);
    await expect.poll(() => workspace.server.texts[CHAPTER]!.body).toBe("Base\nSecond\nThirdw");
    await expect.poll(() => shown(workspace)).toEqual(WAITING);
    find();
    await retry();
    if (received) {
      await expect.poll(() => ({ ...shown(workspace), cards: cards() })).toEqual(SETTLED);
      expect(workspace.shown().body).toBe("Base\nSecond\nThirdw");
    } else {
      // The save made a later Revision, so the Withdrawal has a conflict. The next click is a new Withdrawal.
      await expect.poll(() => [cards(), shown(workspace)]).toEqual([[FIRST_PART.operation_id],
        { sentences: [`${CONFLICT}正文已变化，撤回未完成。`], retries: { card: 0, line: 0 }, page: READY }]);
      await click("[data-proposal-withdraw]");
      await expect.poll(() => ({ ...shown(workspace), cards: cards() })).toEqual(SETTLED);
    }
    // The retry has the key and the body of the first send, so the Server gives its stored answer.
    expect(sent[1]).toBe(sent[0]);
  });

it.each(RECEIVED)(
  "shows the retry of a Withdrawal that the Server $place in another Chapter, which takes input", async ({ received }) => {
    const { workspace, sent, find } = await lost(received);
    // The retry and the input need no read of the Proposal.
    workspace.server.silent = (name) => name === PROPOSAL_READ;
    await userEvent.click(workspace.button(CHAPTER_B));
    await expect.poll(() => [workspace.shown().title, shown(workspace), cards()]).toEqual(["Chapter B", WAITING, []]);
    await type(0);
    await expect.poll(() => workspace.server.texts[CHAPTER_B]!.body).toBe("Betaw");
    await expect.poll(() => shown(workspace)).toEqual(WAITING);
    find();
    workspace.server.silent = undefined;
    await retry();
    await expect.poll(() => ({ ...shown(workspace), cards: cards() })).toEqual(SETTLED);
    expect([workspace.shown().title, workspace.shown().body, sent[1] === sent[0]]).toEqual(["Chapter B", "Betaw", true]);
    // The candidate does not come back in its own Chapter.
    await userEvent.click(workspace.button(CHAPTER));
    await expect.poll(() => [workspace.shown().title, page(workspace), cards(), sentences()])
      .toEqual(["Chapter A", READY, [], []]);
  });
