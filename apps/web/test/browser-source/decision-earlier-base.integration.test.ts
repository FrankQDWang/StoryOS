import { afterAll, beforeAll, expect, it } from "vitest";
import { page as browserPage, userEvent } from "vitest/browser";

import { releaseEditorSession } from "../../src/editor-session-lock.ts";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import type { AcceptProposalRequest } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { CHAPTER_B, P, SWITCH } from "./chapter-arrival-harness.ts";
import { FIRST_PART, ONE, PROPOSAL_READ, READY, RECOVERY, ROUTES, THIRD, TWO, buttons, cards, click, keyOf, lostAnswer, open, page, reroute,
  sends, useDecisionPage, type Control, type Workspace } from "./decision-page.ts";
import { CHAPTER, jsonResponse } from "./scenario.ts";

// Issue 2562, row 13: a load finds a decision with no known result, and another tab saved a later Revision. The page
// opens at the base of its Editor Session, and only the retry of the decision settles it.

useDecisionPage();
// The end of the later text is in the view, so a click reaches it.
const { innerWidth: width, innerHeight: height } = window;
beforeAll(async () => { await browserPage.viewport(1_200, 860); });
afterAll(async () => { await browserPage.viewport(width, height); });
const CONTROLS = ["accept", "reject", "withdraw"] as const;
const RETRY = { accept: "重试接受", reject: "重试拒绝", withdraw: "重试撤回" };
const PROJECT_READ = `GET ${P}`;
const pause = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** The author decided, and the answer did not arrive. `received`: the Server applied the decision. */
async function lost(control: Control, received: boolean, fields: object = ONE) {
  const workspace = await open(control === "withdraw" ? { ...fields, ...RECOVERY } : fields,
    (server) => { server.sessionBases = true; });
  const { server } = workspace;
  let body = "";
  let loses = true;
  reroute(server, ROUTES[control], async (before, init) => {
    if (!loses) return before(init);
    body = String(init?.body);
    if (received) await before(init);
    return lostAnswer();
  });
  await click(`[data-proposal-${control}]`);
  await expect.poll(() => buttons(RETRY[control], "status line").length).toBe(1);
  return { workspace, body: () => body, find: () => { loses = false; } };
}
/** Another tab saves `text` in the last paragraph. */
function elsewhere({ server }: Workspace, text = "Third elsewhere") {
  const blocks = server.texts[CHAPTER]!.blocks!.map((block) => block.manuscript_block_id === THIRD ? { ...block, text } : block);
  server.editElsewhere(CHAPTER);
  server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks, body: blocks.map((block) => block.text).join("\n") };
}
const retry = (control: Control) => userEvent.click(buttons(RETRY[control], "status line")[0]!);
/** The page with the open decision: the text of the base of its Session, and the retry. */
const waits = (workspace: Workspace, control: Control) => ({ title: workspace.shown().title, body: workspace.shown().body,
  editable: workspace.shown().editable, retry: buttons(RETRY[control], "status line").length });
const waiting = (control: Control, first = "Base") => ({ title: "Chapter A", body: `${first}\nSecond\nThird`,
  editable: control === "withdraw", retry: 1 });
const CONFLICT = "候选文字的恢复材料冲突，正文保持不变。";
/** The one sentence of a decision that did not apply, for the candidate that comes back. */
const NOT_APPLIED = { accept: "正文已变化，候选文字尚未接受。", reject: "正文已变化，拒绝结果请检查。",
  withdraw: `${CONFLICT}正文已变化，撤回未完成。` };
const sentences = () => [...document.querySelectorAll("[data-proposal-decision]")].map((status) => status.textContent);
/** The page as after an ordinary load: the later text, and the candidate with its sentence when the decision did not apply. */
const opened = (workspace: Workspace) => ({ title: workspace.shown().title, body: workspace.shown().body, cards: cards(),
  sentences: sentences(), ...page(workspace) });
const after = (control: Control, applied: boolean) => ({ title: "Chapter A",
  body: `${applied && control === "accept" ? "First new." : "Base"}\nSecond\nThird elsewhere`,
  cards: applied ? [] : [FIRST_PART.operation_id], sentences: applied ? [] : [NOT_APPLIED[control]], ...READY });
const type = async (block: number) => {
  await applyTrustedInput({ operation: "click_block_end", block });
  await userEvent.keyboard("w");
};

const PLACES = CONTROLS.flatMap((control) => [[control, "did not get", false], [control, "applied", true]] as const);

it.each(PLACES)("opens the page again when the retry settles %s that the Server %s", async (control, _place, received) => {
  const { workspace, find } = await lost(control, received);
  elsewhere(workspace);
  find();
  // An applied Acceptance moved the base of its Session.
  const shown = waiting(control, received && control === "accept" ? "First new." : "Base");
  await workspace.reload();
  await expect.poll(() => waits(workspace, control)).toEqual(shown);
  // Also at each later load.
  await workspace.reload();
  await expect.poll(() => waits(workspace, control)).toEqual(shown);
  if (control !== "withdraw") {
    await userEvent.click(workspace.button(CHAPTER_B));
    await expect.poll(() => workspace.shown().alert).toBe("无法切换章节：请先重试未确认的操作。");
  }
  await retry(control);
  await expect.poll(() => opened(workspace)).toEqual(after(control, received));
  // A letter in the paragraph that the other tab changed keeps the text of that tab.
  await type(2);
  const text = `${after(control, received).body}w`;
  await expect.poll(() => workspace.server.texts[CHAPTER]!.body, { timeout: 5_000 }).toBe(text);
  await expect.poll(() => [workspace.shown().body, page(workspace)]).toEqual([text, READY]);
  if (!received) {
    // The candidate takes the decision again.
    await click(`[data-proposal-${control}]`);
    await expect.poll(() => cards()).toEqual([]);
    await expect.poll(() => page(workspace)).toEqual(READY);
    expect(workspace.shown().body.split("\n")[0]).toBe(control === "accept" ? "First new." : "Base");
  }
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => [workspace.shown().title, page(workspace)]).toEqual(["Chapter B", READY]);
});

it.each(PLACES)("keeps the author in the Chapter after the retry of %s that the Server %s when another tab set Chapter B current",
  async (control, _place, received) => {
    const { workspace, find } = await lost(control, received);
    elsewhere(workspace);
    workspace.server.moveTo(CHAPTER_B);
    find();
    await workspace.reload();
    await expect.poll(() => waits(workspace, control).retry).toBe(1);
    expect([workspace.shown().title, sends(workspace, SWITCH)]).toEqual(["Chapter A", 0]);
    await retry(control);
    await expect.poll(() => opened(workspace)).toEqual(after(control, received));
    // The retry is the later action of the author, so its Chapter is the Current Chapter again (ADR 0107).
    expect(sends(workspace, SWITCH)).toBe(1);
    // Each later switch expects the true Current Chapter.
    for (const [chapter, title] of [[CHAPTER_B, "Chapter B"], [CHAPTER, "Chapter A"]] as const) {
      await userEvent.click(workspace.button(chapter));
      await expect.poll(() => [workspace.shown().title, workspace.shown().alert, page(workspace)])
        .toEqual([title, undefined, READY]);
    }
  });

it.each(CONTROLS)("keeps the author in the Chapter after the retry of %s when another tab only set Chapter B current", async (control) => {
  const { workspace, find } = await lost(control, false);
  workspace.server.moveTo(CHAPTER_B);
  find();
  await workspace.reload();
  await expect.poll(() => waits(workspace, control).retry).toBe(1);
  await retry(control);
  await expect.poll(() => [workspace.shown().title, workspace.shown().body, cards(), page(workspace), sends(workspace, SWITCH)])
    .toEqual(["Chapter A", `${control === "accept" ? "First new." : "Base"}\nSecond\nThird`, [], READY, 1]);
});

it.each(["accept", "reject"] as const)("gives the sentence of %s on a later text also in a page that stayed open", async (control) => {
  const workspace = await open(ONE, (server) => { server.sessionBases = true; });
  elsewhere(workspace);
  await click(`[data-proposal-${control}]`);
  await expect.poll(() => opened(workspace)).toEqual(after(control, false));
});

it.each(CONTROLS)("shows the retry of %s in a new tab after the author closed the tab", async (control) => {
  const { workspace, find } = await lost(control, false);
  elsewhere(workspace);
  find();
  for (const id of workspace.server.sessionIds()) releaseEditorSession(id);
  sessionStorage.clear();
  await workspace.reload();
  await expect.poll(() => waits(workspace, control)).toEqual(waiting(control));
  expect(workspace.server.sessionIds().length).toBe(1);
});

it.each(CONTROLS)("opens the Chapter of %s when another tab set Chapter B current, and sends no command", async (control) => {
  const { workspace, find } = await lost(control, false);
  elsewhere(workspace);
  workspace.server.moveTo(CHAPTER_B);
  find();
  await workspace.reload();
  await expect.poll(() => waits(workspace, control)).toEqual(waiting(control));
  expect(sends(workspace, SWITCH)).toBe(0);
});

// Another tab accepted the same candidate, so the page has an open Acceptance of an applied Operation that it does not
// show. It opens again one time, and not again and again.
it.each([["one part", ONE], ["one of two parts", TWO]] as const)("opens again at most one time when another tab accepted %s", async (_name, fields) => {
  const { workspace, body, find } = await lost("accept", false, fields);
  const { server } = workspace;
  find();
  await server.routes.get(ROUTES.accept)!({ headers: { "idempotency-key": "018f0000-0000-7001-8000-000000256209" },
    body: body().replace(server.sessionIds()[0]!, "018f0000-0000-7001-8000-000000256208") });
  const from = server.requests.length;
  await workspace.reload();
  await expect.poll(() => waits(workspace, "accept")).toEqual(waiting("accept"));
  await pause(1_500);
  expect(server.requests.slice(from).filter((name) => name === PROJECT_READ).length).toBeLessThanOrEqual(2);
  expect(waits(workspace, "accept")).toEqual(waiting("accept"));
  await retry("accept");
  await expect.poll(() => [workspace.shown().body, page(workspace)]).toEqual(["First new.\nSecond\nThird", READY]);
});

// The Server refused the Challenge of the first Acceptance and recorded the refusal, so the load settles the decision
// with no retry.
it("opens the later text when the load finds the recorded refusal of the Acceptance", async () => {
  const { workspace, body } = await lost("accept", false);
  elsewhere(workspace);
  const { server } = workspace;
  const read = server.routes.get(PROPOSAL_READ)!;
  server.routes.set(PROPOSAL_READ, async (init) => {
    const answer = await (await read(init) as Response).json() as { proposal: object };
    return jsonResponse({ ...answer, proposal: { ...answer.proposal, latest_acceptance_refusal: { kind: "present",
      refusal_id: "018f0000-0000-7001-8000-000000256210",
      correlation_id: (JSON.parse(body()) as AcceptProposalRequest).accept_proposal_input.correlation_id,
      reason: "invalid_challenge", boundary: "challenge", command_schema: "storyos.command.accept-proposal.request.v1",
      refusal_profile_revision: "storyos.acceptance-refusal.fixed-fields.v1",
      client_contract_revision: "storyos.public.release-1.v1", security_policy_revision: "storyos.security-policy.release-1.v1",
      limit_profile_revision: "storyos.foundation.absolute.v1",
      challenge_rate_policy_revision: "storyos.project-command-challenge-rate.fixed-window.v1",
      recorded_at: "2026-12-09T08:00:00.000Z" } } });
  });
  await workspace.reload();
  await expect.poll(() => [workspace.shown().title, workspace.shown().body, cards(), buttons(RETRY.accept, "status line").length,
    page(workspace)]).toEqual(["Chapter A", "Base\nSecond\nThird elsewhere", [FIRST_PART.operation_id], 0, READY]);
});

it.each(CONTROLS)("ends %s whose Challenge ended, and the page takes input", async (control) => {
  const { workspace, find } = await lost(control, false);
  elsewhere(workspace);
  find();
  await workspace.reload();
  await expect.poll(() => waits(workspace, control)).toEqual(waiting(control));
  let refuses = true;
  const keys: string[] = [];
  reroute(workspace.server, ROUTES[control], (before, init) => {
    keys.push(keyOf(init));
    if (!refuses) return before(init);
    refuses = false;
    return jsonResponse({ schema_id: "storyos.problem.v1", code: "challenge_invalid", message: "No." }, 422);
  });
  await retry(control);
  if (control === "withdraw") {
    // A Withdrawal keeps its record, with a new key, so the author sends it again.
    await expect.poll(() => keys.length).toBe(1);
    await expect.poll(() => waits(workspace, control)).toEqual(waiting(control));
    await retry(control);
    await expect.poll(() => new Set(keys).size).toBe(2);
  }
  await expect.poll(() => [workspace.shown().body, page(workspace), cards()])
    .toEqual(["Base\nSecond\nThird elsewhere", READY, [FIRST_PART.operation_id]]);
});

it.each([false, true])("keeps the text beside an open Withdrawal, and the retry saves it: applied %s", async (received) => {
  const { workspace, find } = await lost("withdraw", received);
  elsewhere(workspace);
  await workspace.reload();
  await expect.poll(() => waits(workspace, "withdraw")).toEqual(waiting("withdraw"));
  await applyTrustedInput({ operation: "click_block_end", block: 1 });
  await userEvent.keyboard("w");
  await expect.poll(workspace.saveState, { timeout: 5_000 }).toBe("needs_attention");
  await workspace.reload();
  await expect.poll(() => [workspace.shown().body, buttons(RETRY.withdraw, "status line").length])
    .toEqual(["Base\nSecondw\nThird", 1]);
  find();
  await retry("withdraw");
  const text = "Base\nSecondw\nThird elsewhere";
  await expect.poll(() => [workspace.server.texts[CHAPTER]!.body, workspace.shown().body, page(workspace)],
    { timeout: 5_000 }).toEqual([text, text, READY]);
});
