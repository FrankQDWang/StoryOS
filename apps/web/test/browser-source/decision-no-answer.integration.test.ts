import { afterEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { DECISION_RETRY_LIMIT_MS, DECISION_SEND_LIMIT_MS } from "../../src/decision-request-limit.ts";
import { SLOW_SAVE_MS } from "../../src/save-state-line.tsx";
import { CHAPTER_B, P } from "./chapter-arrival-harness.ts";
import { type Control, FIRST_PART, ONE, PROPOSAL_READ, READY, RECOVERY, ROUTES, THIRD, type Workspace, answer, cards, click, count,
  decide, element, keyOf, lostAnswer, open, page, reroute, sends, sentences, takesInput, useDecisionPage } from "./decision-page.ts";
import { CHAPTER, jsonResponse } from "./scenario.ts";

// Issue 2712: the page keeps no record of a decision. Each state of a card from the press to the result, for each decision
// (ADR 0123, ADR 0164 rule 5).

useDecisionPage();
const CONTROLS = ["accept", "reject", "withdraw"] as const;
const CONFLICT = "候选文字的恢复材料冲突，正文保持不变。";
/** The candidate with the sentence `text`. The condition of the Withdrawal comes first. */
const candidate = (control: Control, text: string | undefined) => ({ cards: [FIRST_PART.operation_id],
  sentences: control === "withdraw" ? [`${CONFLICT}${text ?? ""}`] : text === undefined ? [] : [text], ...READY });
/** The page after the decision applied. */
const result = (control: Control, third = "Third") => ({ body: `${control === "accept" ? "First new." : "Base"}\nSecond\n${third}`,
  cards: [], sentences: [], ...READY });
const shows = (workspace: Workspace) => ({ body: workspace.shown().body, cards: cards(), sentences: sentences(), ...page(workspace) });
const notApplied = (control: Control, text: string | undefined, third = "Third") =>
  ({ body: `Base\nSecond\n${third}`, ...candidate(control, text) });
const start = (control: Control, prepare?: Parameters<typeof open>[1]) =>
  open(control === "withdraw" ? { ...ONE, ...RECOVERY } : ONE, prepare);

/** The limits in the tests. Each other timer of the page keeps its time. */
const SHORT = new Map([[DECISION_SEND_LIMIT_MS, 400], [DECISION_RETRY_LIMIT_MS, 900], [SLOW_SAVE_MS, 200]]);
const AFTER_LIMITS = { timeout: 7_000 };
/** Makes the limits short, and gives the limits of the requests that the page starts from now on. */
function shortLimits() {
  const started: number[] = [];
  const timeout = window.setTimeout.bind(window);
  vi.spyOn(window, "setTimeout").mockImplementation(((run: () => void, ms?: number) => {
    const short = SHORT.get(ms ?? 0);
    if (short !== undefined && ms !== SLOW_SAVE_MS) started.push(ms!);
    return timeout(run, short ?? ms);
  }) as typeof window.setTimeout);
  return started;
}
afterEach(() => { vi.restoreAllMocks(); });
/** The keys of the requests of the decision. `loses` tells which ones get no answer, from 1, and `received` if the Server has them. */
function lose(workspace: Workspace, control: Control, loses: (request: number) => boolean, received: boolean) {
  const keys: string[] = [];
  reroute(workspace.server, ROUTES[control], async (before, init) => {
    keys.push(keyOf(init));
    if (!loses(keys.length)) return before(init);
    if (received) await before(init);
    return lostAnswer();
  });
  return keys;
}

it.each(CONTROLS)("gives the candidate of %s back after the limits when the Server gives no answer, and the next press ends it",
  async (control) => {
    const workspace = await start(control);
    const { server } = workspace;
    const keys = lose(workspace, control, () => false, true);
    server.silent = () => true;
    const limits = shortLimits();
    await click(`[data-proposal-${control}]`);
    await expect.poll(() => cards()).toEqual([]);
    await expect.poll(() => shows(workspace), AFTER_LIMITS).toEqual(notApplied(control, "本次请求未能执行。"));
    // The read of the Proposal has no answer too, so no third request goes, and the Project does not open again.
    expect([sends(workspace, ROUTES[control]), limits, sends(workspace, `GET ${P}`)])
      .toEqual([2, [DECISION_SEND_LIMIT_MS, DECISION_RETRY_LIMIT_MS, DECISION_SEND_LIMIT_MS], 1]);
    server.silent = undefined;
    await takesInput(workspace);
    await click(`[data-proposal-${control}]`);
    await expect.poll(() => shows(workspace)).toEqual(result(control, "Thirdw"));
    expect(keys.length).toBe(1);
  });

// The number of the requests that get no answer.
it.each(CONTROLS.flatMap((control) => [[control, 1], [control, 2]] as const))(
  "finds the result of %s that the Server applied and whose answer is lost %i times, with no press", async (control, lost) => {
    const workspace = await start(control);
    const keys = lose(workspace, control, (request) => request <= lost, true);
    await click(`[data-proposal-${control}]`);
    await expect.poll(() => shows(workspace)).toEqual(result(control));
    expect([keys.length, new Set(keys).size]).toEqual([lost + 1, 1]);
    await takesInput(workspace);
  });

it.each(CONTROLS)("shows the state of the Server with no sentence when each answer of an applied %s is lost", async (control) => {
  const workspace = await start(control);
  const keys = lose(workspace, control, () => true, true);
  await click(`[data-proposal-${control}]`);
  await expect.poll(() => shows(workspace)).toEqual(result(control));
  expect([keys.length, new Set(keys).size]).toEqual([3, 1]);
  await takesInput(workspace);
});

it.each(CONTROLS)("sends %s that the Server did not get again with its key at the next press", async (control) => {
  const workspace = await start(control);
  const keys = lose(workspace, control, (request) => request <= 3, false);
  await click(`[data-proposal-${control}]`);
  await expect.poll(() => shows(workspace)).toEqual(notApplied(control, "本次请求未能执行。"));
  await click(`[data-proposal-${control}]`);
  await expect.poll(() => shows(workspace)).toEqual(result(control));
  expect([keys.length, new Set(keys).size]).toEqual([4, 1]);
});

it.each(CONTROLS.flatMap((control) => [[control, false], [control, true]] as const))(
  "shows what the Server has after a load during %s, applied %s, and sends nothing", async (control, received) => {
    const workspace = await start(control);
    let answers = 0;
    reroute(workspace.server, ROUTES[control], async (before, init) => {
      if (received) await before(init);
      answers += 1;
      return new Promise<Response>(() => {});
    });
    await click(`[data-proposal-${control}]`);
    await expect.poll(() => answers).toBe(1);
    await workspace.reload();
    await expect.poll(() => shows(workspace)).toEqual(received ? result(control) : notApplied(control, undefined));
    await takesInput(workspace);
    expect(sends(workspace, ROUTES[control])).toBe(1);
  });

it.each(CONTROLS)("ends %s when its answer starts and does not end", async (control) => {
  const workspace = await start(control);
  let request = 0;
  reroute(workspace.server, ROUTES[control], (before, init) => (request += 1) === 1 ? new Response(new ReadableStream({
    start(body) { body.enqueue(new TextEncoder().encode("{")); } }), { headers: { "content-type": "application/json" } })
    : before(init));
  shortLimits();
  await click(`[data-proposal-${control}]`);
  await expect.poll(() => shows(workspace), AFTER_LIMITS).toEqual(result(control));
});

const REFUSED = { accept: "上次接受请求已被拒绝，候选文字仍保留。", reject: "此次拒绝未生效，请检查当前候选文字。",
  withdraw: "撤回未生效，请检查当前候选文字。" };
it.each(CONTROLS.flatMap((control) => (["command_not_applied", "acceptance_session_ineligible"] as const)
  .map((code) => [control, code] as const)))(
  "gives the candidate of %s back with its sentence after the refusal %s, and the next press has a new key", async (control, code) => {
    const workspace = await start(control);
    const keys: string[] = [];
    reroute(workspace.server, ROUTES[control], (before, init) => {
      keys.push(keyOf(init));
      return keys.at(-1) !== keys[0] ? before(init)
        : jsonResponse({ schema_id: "storyos.problem.v1", code, message: "No." }, code === "command_not_applied" ? 422 : 409);
    });
    await click(`[data-proposal-${control}]`);
    await expect.poll(() => shows(workspace)).toEqual(notApplied(control, REFUSED[control]));
    await takesInput(workspace);
    await click(`[data-proposal-${control}]`);
    await expect.poll(() => shows(workspace)).toEqual(result(control, "Thirdw"));
    expect([keys.length, new Set(keys).size]).toEqual([2, 2]);
  });

it.each(CONTROLS)("gives the candidate of %s back with its sentence on a later text of another browser", async (control) => {
  const workspace = await start(control, (server) => { server.sessionBases = true; });
  const { server } = workspace;
  const blocks = server.texts[CHAPTER]!.blocks!.map((block) =>
    block.manuscript_block_id === THIRD ? { ...block, text: "Third elsewhere" } : block);
  server.editElsewhere(CHAPTER);
  server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks, body: "Base\nSecond\nThird elsewhere" };
  await click(`[data-proposal-${control}]`);
  await expect.poll(() => shows(workspace)).toEqual(notApplied(control, { accept: "正文已变化，候选文字尚未接受。",
    reject: "正文已变化，拒绝结果请检查。", withdraw: "正文已变化，撤回未完成。" }[control], "Third elsewhere"));
});

it.each(CONTROLS)("shows 保存中 while %s waits a long time for its answer", async (control) => {
  const workspace = await start(control);
  shortLimits();
  SHORT.delete(DECISION_SEND_LIMIT_MS);
  const line = () => element("[data-save-state]")?.textContent;
  await decide(workspace, control);
  await expect.poll(line).toBe("保存中");
  await answer(workspace, control);
  await expect.poll(line).toBe("");
  await expect.poll(() => shows(workspace)).toEqual(result(control));
  SHORT.set(DECISION_SEND_LIMIT_MS, 400);
});

it("shows no sentence of a 撤回 in the Chapter where the author went before its end", async () => {
  const workspace = await start("withdraw");
  const keys = lose(workspace, "withdraw", () => true, false);
  workspace.server.holdAnswer(PROPOSAL_READ);
  await click("[data-proposal-withdraw]");
  await expect.poll(() => keys.length).toBe(2);
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => workspace.shown().title).toBe("Chapter B");
  workspace.server.release(PROPOSAL_READ);
  await expect.poll(() => keys.length).toBe(3);
  await takesInput(workspace, 0);
  expect([workspace.shown().title, sentences(), count(workspace.server.requests, ROUTES.withdraw)]).toEqual(["Chapter B", [], 3]);
});
