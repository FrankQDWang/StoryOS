import { afterEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { DECISION_RETRY_LIMIT_MS, DECISION_SEND_LIMIT_MS } from "../../src/decision-request-limit.ts";
import { AUTHOR_EDITS, CHALLENGE, CHAPTER_B, P } from "./chapter-arrival-harness.ts";
import { FIRST_PART, ONE, READY, RECOVERY, ROUTES, buttons, cards, click, count, lostAnswer, open, page, reroute, sends, takesInput,
  useDecisionPage, type Control, type Workspace } from "./decision-page.ts";

// Issue 2562, row 12: the Server gives no answer to a decision. The page ends each request after its limit.

useDecisionPage();
const CONTROLS = ["accept", "reject", "withdraw"] as const;
const RETRY = { accept: "重试接受", reject: "重试拒绝", withdraw: "重试撤回" };
/** The sentence of an Acceptance names the refresh only after a click on the card. */
const SENTENCE = { accept: /接受结果暂不可确认。请(刷新检查，或)?重试同一操作。/,
  reject: /拒绝结果尚未确认。请重试同一操作。/, withdraw: /撤回结果尚未确认。请重试同一操作。/ };
/** The sends of the command that the page makes by itself: a Withdrawal has no second one. */
const SENDS = { accept: 2, reject: 2, withdraw: 1 };

const PROJECT_READ = `GET ${P}`;
/** The limits in the tests. Each other timer of the page keeps its time. */
const SEND_MS = 400;
const RETRY_MS = 2_400;
const SHORT = new Map([[DECISION_SEND_LIMIT_MS, SEND_MS], [DECISION_RETRY_LIMIT_MS, RETRY_MS]]);
/** A wait for a state after limits: the longest sequence is a retry and one more send. The page has 4 s for its work. */
const AFTER_LIMITS = { timeout: RETRY_MS + SEND_MS + 4_000 };
const pause = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });
/** Makes the limits short, and gives the limits that the page starts from now on. */
function shortLimits() {
  const started: number[] = [];
  const timeout = window.setTimeout.bind(window);
  vi.spyOn(window, "setTimeout").mockImplementation(((run: () => void, ms?: number) => {
    const short = SHORT.get(ms ?? 0);
    if (short !== undefined) started.push(ms!);
    return timeout(run, short ?? ms);
  }) as typeof window.setTimeout);
  return started;
}
afterEach(() => { vi.restoreAllMocks(); });
const start = (control: Control) => open(control === "withdraw" ? { ...ONE, ...RECOVERY } : ONE);
/** The page after the limits: the candidate is back, and the author can press the retry. The state is as after a lost answer. */
const expected = (control: Control) => ({ cards: [FIRST_PART.operation_id], retries: control === "withdraw" ? [0, 1] : [1, 1],
  // A Withdrawal does not stop the input, as at a lost answer.
  sentence: true, editable: control === "withdraw", save: control === "withdraw" ? "saved" : "needs_attention" });
const shows = (workspace: Workspace, control: Control) => ({ cards: cards(),
  retries: [buttons(RETRY[control], "card").length, buttons(RETRY[control], "status line").length],
  sentence: SENTENCE[control].test(document.querySelector(".editor-panel")!.textContent),
  editable: workspace.shown().editable, save: workspace.saveState() });
const retry = (control: Control) => userEvent.click(buttons(RETRY[control], "status line")[0]!);

it.each(CONTROLS.flatMap((control) => (["the Challenge", "the command"] as const).map((place) => [control, place] as const)))(
  "shows the retry of %s when no request gets an answer from %s on", async (control, place) => {
    const workspace = await start(control);
    workspace.server.silent = (name) => place === "the Challenge" || name !== CHALLENGE;
    const started = shortLimits();
    await click(`[data-proposal-${control}]`);
    await expect.poll(() => cards()).toEqual([]);
    await expect.poll(() => shows(workspace, control), AFTER_LIMITS).toEqual(expected(control));
    // The sends of the page have the short limit: the Challenge, and each send of the command.
    const commands = place === "the Challenge" ? 0 : SENDS[control];
    expect([sends(workspace, ROUTES[control]), started]).toEqual([commands,
      Array.from({ length: commands + 1 }, () => DECISION_SEND_LIMIT_MS)]);
    workspace.server.silent = undefined;
    await retry(control);
    await takesInput(workspace);
    expect(workspace.shown().body.split("\n")[0]).toBe(control === "accept" ? "First new." : "Base");
  });

// The page does not open the Project again at the end of a limit. The answer of the retry does it, as the answer of an
// ordinary decision.
it.each(CONTROLS.flatMap((control) => [[control, "with an answer"], [control, "after a time with no answers"]] as const))(
  "gives the same page after %s %s", async (control, order) => {
    const workspace = await start(control);
    const { server } = workspace;
    if (order !== "with an answer") {
      server.silent = () => true;
      shortLimits();
    }
    const from = server.answered.length;
    await click(`[data-proposal-${control}]`);
    if (order !== "with an answer") {
      await expect.poll(() => shows(workspace, control), AFTER_LIMITS).toEqual(expected(control));
      server.silent = undefined;
      await retry(control);
    }
    // A Rejection does not open the Project again.
    await expect.poll(() => ({ page: page(workspace), cards: cards(), body: workspace.shown().body,
      sentences: [...document.querySelectorAll("[data-proposal-decision]")].map((status) => status.textContent),
      opens: count(server.answered.slice(from), PROJECT_READ) }))
      .toEqual({ page: READY, cards: [], body: `${control === "accept" ? "First new." : "Base"}\nSecond\nThird`,
        sentences: [], opens: control === "reject" ? 0 : 1 });
    await takesInput(workspace);
  });

it.each(CONTROLS)("settles %s that the Server applied before the limit with the stored answer", async (control) => {
  const bodies: string[] = [];
  const workspace = await start(control);
  const { server } = workspace;
  reroute(server, ROUTES[control], (before, init) => { bodies.push(String(init?.body)); return before(init); });
  shortLimits();
  server.holdAnswer(ROUTES[control]);
  await click(`[data-proposal-${control}]`);
  if (control === "withdraw") {
    await expect.poll(() => buttons(RETRY[control], "status line").length, AFTER_LIMITS).toBe(1);
    await retry(control);
  }
  // The page sends an Acceptance or a Rejection again by itself.
  await expect.poll(() => page(workspace), AFTER_LIMITS).toEqual(READY);
  // The late answer of the first send changes nothing.
  const { body } = workspace.shown();
  server.release(ROUTES[control]);
  await pause(300);
  expect([page(workspace), workspace.shown().body]).toEqual([READY, body]);
  await takesInput(workspace);
  expect([bodies.length, new Set(bodies).size]).toEqual([2, 1]);
});

it.each(CONTROLS)("gives the retry of %s more time than the sends of the page", async (control) => {
  const workspace = await start(control);
  const { server } = workspace;
  server.silent = (name) => name === ROUTES[control];
  const started = shortLimits();
  await click(`[data-proposal-${control}]`);
  await expect.poll(() => shows(workspace, control), AFTER_LIMITS).toEqual(expected(control));
  // The first retry ends at its own limit.
  const from = started.length;
  await retry(control);
  await pause(1_200);
  expect(shows(workspace, control).retries).toEqual([0, 0]);
  await expect.poll(() => shows(workspace, control), AFTER_LIMITS).toEqual(expected(control));
  expect(started.slice(from)).toEqual([DECISION_RETRY_LIMIT_MS,
    ...control === "withdraw" ? [] : [DECISION_SEND_LIMIT_MS]]);
  server.silent = undefined;
  // The second one gets its answer after the time of a send of the page.
  server.hold(ROUTES[control]);
  await retry(control);
  await pause(1_200);
  expect(shows(workspace, control).retries).toEqual([0, 0]);
  server.release(ROUTES[control]);
  await takesInput(workspace);
});

it.each(CONTROLS)("ends %s when its answer starts and does not end", async (control) => {
  const workspace = await start(control);
  let stops = true;
  reroute(workspace.server, ROUTES[control], (before, init) => stops ? new Response(new ReadableStream({
    start(body) { body.enqueue(new TextEncoder().encode("{")); } }),
  { headers: { "content-type": "application/json" } }) : before(init));
  shortLimits();
  await click(`[data-proposal-${control}]`);
  await expect.poll(() => shows(workspace, control), AFTER_LIMITS).toEqual(expected(control));
  expect(sends(workspace, ROUTES[control])).toBe(SENDS[control]);
  stops = false;
  await retry(control);
  await takesInput(workspace);
});

it.each(["accept", "reject"] as const)("does not open the Project again when %s has no answer and then no connection", async (control) => {
  const workspace = await start(control);
  const { server } = workspace;
  let sent = 0;
  reroute(server, ROUTES[control], () => { sent += 1; return sent === 1 ? new Promise(() => {}) : lostAnswer(); });
  shortLimits();
  // The reopen would wait for this read.
  server.silent = (name) => name === PROJECT_READ;
  await click(`[data-proposal-${control}]`);
  await expect.poll(() => sent, AFTER_LIMITS).toBe(2);
  await expect.poll(() => shows(workspace, control), AFTER_LIMITS).toEqual(expected(control));
  expect(sends(workspace, PROJECT_READ)).toBe(1);
});

it.each(["accept", "reject"] as const)("shows the retry of %s after a lost connection when the reopen gets no answer", async (control) => {
  const workspace = await start(control);
  const { server } = workspace;
  let loses = true;
  reroute(server, ROUTES[control], (before, init) => loses ? lostAnswer() : before(init));
  const started = shortLimits();
  server.silent = (name) => name === PROJECT_READ;
  await click(`[data-proposal-${control}]`);
  await expect.poll(() => sends(workspace, PROJECT_READ)).toBe(2);
  await expect.poll(() => shows(workspace, control), AFTER_LIMITS).toEqual(expected(control));
  // The limit of a send of the page also ends the reopen: the Challenge, the two sends, and the reopen.
  expect(started).toEqual(Array.from({ length: 4 }, () => DECISION_SEND_LIMIT_MS));
  // The open that ended changes nothing later, and the retry does its work.
  server.silent = undefined;
  loses = false;
  await retry(control);
  await takesInput(workspace);
});

it("shows the retry of a Withdrawal in Chapter B, where the author went before the limit", async () => {
  const workspace = await start("withdraw");
  shortLimits();
  workspace.server.silent = (name) => name === ROUTES.withdraw;
  await click("[data-proposal-withdraw]");
  await expect.poll(() => sends(workspace, ROUTES.withdraw)).toBe(1);
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => [workspace.shown().title, page(workspace)], AFTER_LIMITS).toEqual(["Chapter B",
    { editable: true, save: "saved", retries: 1 }]);
  workspace.server.silent = undefined;
  await retry("withdraw");
  await takesInput(workspace, 0);
  expect([workspace.shown().title, count(workspace.server.answered, AUTHOR_EDITS)]).toEqual(["Chapter B", 1]);
});
