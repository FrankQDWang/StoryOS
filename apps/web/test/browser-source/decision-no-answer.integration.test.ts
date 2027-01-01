import { afterEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { DECISION_RETRY_LIMIT_MS, DECISION_SEND_LIMIT_MS } from "../../src/decision-request-limit.ts";
import { SLOW_SAVE_MS } from "../../src/save-state-line.tsx";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { AUTHOR_EDITS, CHAPTER_B, P, openProposals, refusedSave } from "./chapter-arrival-harness.ts";
import { CONDITION, type Control, FIRST_PART, type Inspect, ONE, OTHER_PART, PROPOSAL_READ, READY, RECOVERY, ROUTES, THIRD, TWO, type Workspace, answer, cards, click, count,
  decide, element, keyOf, lostAnswer, open, page, reroute, sends, sentences, takesInput, useDecisionPage } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { CHAPTER, jsonResponse } from "./scenario.ts";
import { REMOVE, deletesC } from "./undo-decision-page.ts";

// Issue 2712: the page keeps no record of a decision. Each state of a card from the press to the result, for each decision
// (ADR 0123, ADR 0164).

useDecisionPage();
const READ_A = `GET ${P}/chapters/${CHAPTER}`;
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
/**
 * Makes the limits short. `started` has the limits of the requests that the page starts from now on, and `open` the
 * ones of the requests that did not end.
 */
function shortLimits() {
  const started: number[] = [];
  const open = new Set<unknown>();
  const [timeout, clear] = [window.setTimeout.bind(window), window.clearTimeout.bind(window)];
  vi.spyOn(window, "setTimeout").mockImplementation(((run: () => void, ms?: number) => {
    const short = SHORT.get(ms ?? 0);
    const timer = timeout(run, short ?? ms);
    if (short !== undefined && ms !== SLOW_SAVE_MS) {
      started.push(ms!);
      open.add(timer);
    }
    return timer;
  }) as typeof window.setTimeout);
  // A request clears its limit at its end, also after the limit ended it.
  vi.spyOn(window, "clearTimeout").mockImplementation((timer) => {
    open.delete(timer);
    clear(timer);
  });
  return { started, open };
}
afterEach(() => {
  vi.restoreAllMocks();
  SHORT.set(DECISION_SEND_LIMIT_MS, 400);
});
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
    const { started: limits, open: openRequests } = shortLimits();
    await click(`[data-proposal-${control}]`);
    await expect.poll(() => cards()).toEqual([]);
    await expect.poll(() => shows(workspace), AFTER_LIMITS).toEqual(notApplied(control, "本次请求未能执行。"));
    // The read of the Proposal has no answer too, so no third request goes, and the Project does not open again. The reads of
    // the display after it have the limit too.
    expect([sends(workspace, ROUTES[control]), limits.slice(0, 3), sends(workspace, `GET ${P}`)])
      .toEqual([2, [DECISION_SEND_LIMIT_MS, DECISION_RETRY_LIMIT_MS, DECISION_SEND_LIMIT_MS], 1]);
    server.silent = undefined;
    await takesInput(workspace);
    await click(`[data-proposal-${control}]`);
    await expect.poll(() => shows(workspace)).toEqual(result(control, "Thirdw"));
    await expect.poll(() => keys.length).toBe(1);
    // The result shows at the press. A decision that is open at the end of the test starts its next request in the next
    // test.
    await expect.poll(() => openRequests.size).toBe(0);
  });

// The number of the requests that get no answer.
it.each(CONTROLS.flatMap((control) => [[control, 1], [control, 2]] as const))(
  "finds the result of %s that the Server applied and whose answer is lost %i times, with no press", async (control, lost) => {
    const workspace = await start(control);
    const keys = lose(workspace, control, (request) => request <= lost, true);
    await click(`[data-proposal-${control}]`);
    await expect.poll(() => shows(workspace)).toEqual(result(control));
    await expect.poll(() => [keys.length, new Set(keys).size]).toEqual([lost + 1, 1]);
    await takesInput(workspace);
  });

it.each(CONTROLS)("shows the state of the Server with no sentence when each answer of an applied %s is lost", async (control) => {
  const workspace = await start(control);
  const keys = lose(workspace, control, () => true, true);
  await click(`[data-proposal-${control}]`);
  await expect.poll(() => shows(workspace)).toEqual(result(control));
  await expect.poll(() => [keys.length, new Set(keys).size]).toEqual([3, 1]);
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

const LIST = openProposals(CHAPTER);
/** Each request of the decision, of its Proposal, and of the list fails with `answer`. The result ends that. */
function outage(workspace: Workspace, control: Control, answer: () => Response, received: boolean) {
  const { routes } = workspace.server;
  const [names, keys] = [[LIST, PROPOSAL_READ, ROUTES[control]], [] as string[]];
  const before = new Map(names.map((name) => [name, routes.get(name)]));
  for (const name of names) {
    routes.set(name, async (init) => {
      if (name === ROUTES[control]) keys.push(keyOf(init));
      if (name === ROUTES[control] && received) await before.get(name)!(init);
      return answer();
    });
  }
  return { keys, end: () => { for (const [name, route] of before) if (route === undefined) routes.delete(name); else routes.set(name, route); } };
}
const badGateway = () => new Response("Bad gateway", { status: 502 });
const AFTER_WAIT = { timeout: 12_000 };

it.each(CONTROLS.flatMap((control) => [[control, "the network drops", lostAnswer], [control, "the Server gives 502", badGateway]] as const))(
  "keeps the candidate of %s with its buttons and its sentence while %s, and reads the list again by itself",
  async (control, _name, answer) => {
    const workspace = await start(control);
    const { keys, end } = outage(workspace, control, answer, false);
    const waits = notApplied(control, "本次请求未能执行。");
    const ready = () => ({ ...shows(workspace), button: element(`[data-proposal-${control}]:not(:disabled)`) !== null });
    for (const sent of [2, 4]) {
      await click(`[data-proposal-${control}]`);
      await expect.poll(() => keys.length).toBe(sent);
      await expect.poll(ready).toEqual({ ...waits, button: true });
      await frames(5);
      expect(ready()).toEqual({ ...waits, button: true });
    }
    end();
    const lists = sends(workspace, LIST);
    await expect.poll(() => sends(workspace, LIST), AFTER_WAIT).toBeGreaterThan(lists);
    await expect.poll(ready).toEqual({ ...waits, button: true });
    await click(`[data-proposal-${control}]`);
    await expect.poll(() => shows(workspace)).toEqual(result(control));
    expect([keys.length, new Set(keys).size]).toEqual([4, 1]);
  });

it.each(CONTROLS.flatMap((control) => [[control, "no input"], [control, "a letter"]] as const))(
  "shows the result of %s that the Server applied when the network comes back, with no press, after %s", async (control, typed) => {
    const workspace = await start(control, (server) => { server.sessionBases = true; });
    const { keys, end } = outage(workspace, control, lostAnswer, true);
    workspace.server.refuse.add(AUTHOR_EDITS);
    await click(`[data-proposal-${control}]`);
    await expect.poll(() => shows(workspace)).toEqual(notApplied(control, "本次请求未能执行。"));
    // The paragraph of the card takes no input, and a letter in another one stays.
    await applyTrustedInput({ operation: "click_block_end", block: 0 });
    await userEvent.keyboard("y");
    if (typed === "a letter") {
      await applyTrustedInput({ operation: "click_block_end", block: 2 });
      await userEvent.keyboard("z");
    }
    const third = typed === "a letter" ? "Thirdz" : "Third";
    await expect.poll(() => workspace.shown().body).toBe(`Base\nSecond\n${third}`);
    workspace.server.refuse.delete(AUTHOR_EDITS);
    end();
    await expect.poll(() => shows(workspace), AFTER_WAIT).toEqual(result(control, third));
    expect(keys.length).toBe(2);
    await takesInput(workspace, 0);
  });

it.each(CONTROLS)("gives the candidate of %s back after an answer that is not of the Server, and the next press ends it", async (control) => {
  const workspace = await start(control);
  let sent = 0;
  reroute(workspace.server, ROUTES[control], (before, init) => (sent += 1) === 1 ? jsonResponse({}) : before(init));
  await click(`[data-proposal-${control}]`);
  await expect.poll(() => shows(workspace)).toEqual(notApplied(control, "本次请求未能执行。"));
  await takesInput(workspace);
  await click(`[data-proposal-${control}]`);
  await expect.poll(() => shows(workspace)).toEqual(result(control, "Thirdw"));
});

const NOT_APPLIED = [422, "command_not_applied"] as const;
const BINDING = [409, "idempotency_binding_conflict"] as const;
it.each<[Control, number, string, string]>([
  ["accept", ...NOT_APPLIED, "上次接受请求已被拒绝，候选文字仍保留。"],
  ["accept", 409, "acceptance_session_ineligible", "上次接受因编辑会话失效而被拒绝，候选文字仍保留。请重新点击接受。"],
  ["reject", ...NOT_APPLIED, "此次拒绝未生效，请检查当前候选文字。"], ["reject", ...BINDING, "此次拒绝未生效，请检查当前候选文字。"],
  ["withdraw", ...NOT_APPLIED, "撤回未生效，请检查当前候选文字。"], ["withdraw", ...BINDING, "撤回未生效，请检查当前候选文字。"],
])("gives the candidate of %s back with its sentence after the refusal %i %s, and the next press has a new key",
  async (control, status, code, sentence) => {
    const workspace = await start(control);
    const keys: string[] = [];
    // The Proposal has the refusal of the Editor Session of its latest Acceptance.
    reroute(workspace.server, PROPOSAL_READ, async (before, init) => {
      const read = await (await before(init)).json() as { proposal: Inspect };
      return jsonResponse(code !== "acceptance_session_ineligible" || keys.length === 0 ? read : { ...read, proposal: { ...read.proposal,
        latest_acceptance_refusal: { kind: "present", reason: "stale_writer" } } });
    });
    reroute(workspace.server, ROUTES[control], (before, init) => {
      keys.push(keyOf(init));
      return keys.length > 1 ? before(init) : jsonResponse({ schema_id: "storyos.problem.v1", code, message: "No." }, status);
    });
    await click(`[data-proposal-${control}]`);
    await expect.poll(() => shows(workspace)).toEqual(notApplied(control, sentence));
    await click(`[data-proposal-${control}]`);
    await expect.poll(() => shows(workspace)).toEqual(result(control));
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

it.each([...CONTROLS.map((control) => [control, ""] as const), ["accept", ", with a letter in another paragraph"] as const])(
  "shows 保存中 while %s waits a long time for its answer%s", async (control, letter) => {
  const workspace = await start(control);
  shortLimits();
  SHORT.delete(DECISION_SEND_LIMIT_MS);
  const line = () => element("[data-save-state]")?.textContent;
  await decide(workspace, control);
  if (letter !== "") {
    await applyTrustedInput({ operation: "click_block_end", block: 2 });
    await userEvent.keyboard("w");
  }
  await expect.poll(line).toBe("保存中");
  await answer(workspace, control);
  await expect.poll(line).toBe("");
  await expect.poll(() => shows(workspace)).toEqual(result(control, letter === "" ? undefined : "Thirdw"));
});

it.each(["no result", "a refusal", "a later text"])("changes nothing of the Chapter where the author went before a 撤回 ends with %s", async (end) => {
  const workspace = await start("withdraw");
  const { server } = workspace;
  let go = () => {};
  const held = new Promise<void>((resolve) => { go = resolve; });
  let sent = 0;
  reroute(server, ROUTES.withdraw, async (before, init) => {
    sent += 1;
    await held;
    if (end === "a later text") return before(init);
    return end === "a refusal" ? jsonResponse({ schema_id: "storyos.problem.v1", code: "command_not_applied", message: "No." }, 422) : lostAnswer();
  });
  await click("[data-proposal-withdraw]");
  await expect.poll(() => sent).toBe(1);
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => [workspace.ready().title, "arriving" in workspace.ready(), workspace.shown().editable])
    .toEqual(["Chapter B", false, true]);
  const editor = document.querySelector(".ProseMirror");
  server.hold(AUTHOR_EDITS);
  await applyTrustedInput({ operation: "click_block_end", block: 0 });
  await userEvent.keyboard("w");
  const { body } = workspace.shown();
  expect(body).toMatch(/w$/);
  const opens = () => [`GET ${P}`, READ_A].map((name) => count(server.requests, name));
  const before = opens();
  if (end === "a later text") server.editElsewhere(CHAPTER);
  go();
  await expect.poll(() => sent).toBe(end === "no result" ? 3 : 1);
  await expect.poll(() => server.isHeld(AUTHOR_EDITS)).toBe(true);
  await frames(20);
  expect([document.querySelector(".ProseMirror") === editor, workspace.shown().body, sentences(), opens()])
    .toEqual([true, body, [], before]);
  server.release(AUTHOR_EDITS);
  await expect.poll(workspace.saveState).toBe("saved");
  await userEvent.click(workspace.button(CHAPTER));
  await expect.poll(() => shows(workspace)).toEqual(notApplied("withdraw", undefined, end === "a later text" ? "Third~" : "Third"));
});

/** Clicks 撤回, and holds its request before the Server reads it. */
const withdraws = async ({ server }: Workspace) => {
  server.hold(ROUTES.withdraw);
  await click("[data-proposal-withdraw]");
  await expect.poll(() => server.isHeld(ROUTES.withdraw)).toBe(true);
};

it("keeps the editor of the Chapter when the author comes back to it before a 撤回 ends with a later text", async () => {
  const workspace = await start("withdraw", (server) => { server.sessionBases = true; });
  const { server } = workspace;
  await withdraws(workspace);
  for (const [chapter, title] of [[CHAPTER_B, "Chapter B"], [CHAPTER, "Chapter A"]] as const) {
    await userEvent.click(workspace.button(chapter));
    await expect.poll(() => [workspace.ready().title, "arriving" in workspace.ready(), workspace.shown().editable]).toEqual([title, false, true]);
  }
  const editor = document.querySelector(".ProseMirror");
  const reads = count(server.requests, READ_A);
  server.editElsewhere(CHAPTER);
  await answer(workspace, "withdraw");
  await expect.poll(() => document.querySelector("[aria-busy]")).toBeNull();
  await frames(20);
  expect([document.querySelector(".ProseMirror") === editor, count(server.requests, READ_A)]).toEqual([true, reads]);
});

it("shows the later text of another browser after a delete that waits behind a 撤回 that did not apply", async () => {
  const workspace = await start("withdraw", (server) => { Object.assign(server, { sessionBases: true, deleteChapter: true, undoEdits: true }); });
  const { server } = workspace;
  await withdraws(workspace);
  await deletesC();
  const blocks = server.texts[CHAPTER]!.blocks!.map((block) =>
    block.manuscript_block_id === THIRD ? { ...block, text: "Third elsewhere" } : block);
  server.editElsewhere(CHAPTER);
  server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks, body: "Base\nSecond\nThird elsewhere" };
  await answer(workspace, "withdraw");
  await expect.poll(() => shows(workspace)).toEqual(notApplied("withdraw", "正文已变化，撤回未完成。", "Third elsewhere"));
  expect(sends(workspace, REMOVE)).toBe(1);
});

it("opens the Project after a 撤回 when the Server refused the save before it, and saves the letter", async () => {
  const workspace = await start("withdraw");
  const { server } = workspace;
  server.saveAnswer = refusedSave;
  server.hold(AUTHOR_EDITS);
  await applyTrustedInput({ operation: "click_block_end", block: 2 });
  await userEvent.keyboard("w");
  await click("[data-proposal-withdraw]");
  await expect.poll(() => server.isHeld(AUTHOR_EDITS)).toBe(true);
  server.holdAnswer(ROUTES.withdraw);
  server.release(AUTHOR_EDITS);
  await expect.poll(() => server.isHeld(ROUTES.withdraw)).toBe(true);
  expect(workspace.saveState()).toBe("needs_attention");
  server.saveAnswer = undefined;
  await answer(workspace, "withdraw");
  await expect.poll(() => [server.texts[CHAPTER]!.body, workspace.saveState(), workspace.shown().editable, cards()])
    .toEqual(["Base\nSecond\nThirdw", "saved", true, []]);
});

it("sends a 撤回 of the whole Proposal with its key from another card of it", async () => {
  const workspace = await open({ ...TWO, bundle_policy: "none", ...RECOVERY });
  const keys = lose(workspace, "withdraw", (request) => request <= 3, false);
  for (const card of [FIRST_PART, OTHER_PART]) {
    await click(`[data-proposal-operation-id="${card.operation_id}"] [data-proposal-withdraw]`);
    await expect.poll(() => keys.length).toBe(card === FIRST_PART ? 3 : 4);
  }
  await expect.poll(cards).toEqual([]);
  expect(new Set(keys).size).toBe(1);
});

it("shows 已复制候选文字。 for a card with no other sentence", async () => {
  const workspace = await open({ ...ONE, source_condition: { kind: "proposal_conflict", proposal_conflict_ref: CONDITION },
    condition_refs: [CONDITION] });
  vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await click("[data-proposal-copy]");
  await expect.poll(sentences).toEqual(["已复制候选文字。"]);
  expect(workspace.server.unexpected).toEqual([]);
});
