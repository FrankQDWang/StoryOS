import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import cancelFixture from "../../../../generated/golden-wire/storyos-public-release-1/cancel-agent-run.json";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import type { GetAgentRunResponse } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { pacedTextMoves } from "../../src/paced-text.ts";
import { PAGE_TIMERS, WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { openPanelHost, seedProseRequest } from "./assistant-panel-harness.ts";
import { runWatchFake } from "./run-watch-fake.ts";
import { CHAPTER, OWNER, PROJECT, jsonResponse, noConversations } from "./scenario.ts";

// ADR 0112: one follow of the request record sends each Run read and opens each Run Watch, one step at a
// time. The panel sends no Run read on a timer.
const id = (suffix: string) => `018f0000-0000-7001-8000-000000208${suffix}`;
const RUN = id("101");
const CORRELATION = id("131");
const scope = { owner_user_id: OWNER, project_id: PROJECT };
const P = `/api/v1/projects/${PROJECT}`;
const RUN_READ = `GET ${P}/agent-runs/${RUN}`;
const WATCH = `${RUN_READ}/watch`;
const CANCEL = `POST ${P}/agent-runs/${RUN}/cancel`;
const STEER = `POST ${P}/agent-runs/${RUN}/steering-inputs`;
const PROPOSAL = id("121");
const PROPOSAL_READ = `GET ${P}/proposals/${PROPOSAL}`;
// One letter for each request in a request list.
const LETTERS: Record<string, string> = { [RUN_READ]: "R", [WATCH]: "W",
  [CANCEL]: "X", [STEER]: "S", [PROPOSAL_READ]: "Q" };
const P1 = "无法确认请求结果，请稍后检查。";
const P2 = "登录状态已过期，请重新加载页面。";
const P3 = "请求结果暂不可读取，请重新加载页面。";
/** The sentence of a run control whose Run read failed. */
const CONTROL_FAILED = "操作已确认，任务状态暂不可读取。请稍后检查。";

const offline = (): Response => { throw new TypeError("Failed to fetch"); };
const runRead = (status: GetAgentRunResponse["status"], fields: Partial<GetAgentRunResponse> = {}) =>
  ({ ...agentRunFixture, project_scope: scope, run_id: RUN, status, decision: { kind: "absent" }, ...fields });
const ANSWER = "Keep the second sentence.";
const WORKING = runRead("claimed");
const DONE = runRead("completed", { decision: { kind: "advisory", decision_id: id("111"), selected: true, text: ANSWER,
  continuation: { kind: "absent" } } } as Partial<GetAgentRunResponse>);
// A settled answer of another Run. Had the panel applied it, the panel would show the Run settled.
const FOREIGN = { ...DONE, run_id: id("102") };
const plan = (status: string) => [{ text: "读第一章", status: "completed" }, { text: "改写第三章", status }];
// A Run that works, with the line of a failed search, a plan, and the text that the model writes.
const PREVIEW = runRead("claimed", { decision: { kind: "tool_request", decision_id: id("112"),
  calls: [{ kind: "search", query: "tide tables", outcome: "failed" }] }, plan: plan("in_progress"),
run_preview: { answer_text: "I revise **the** passage", change_texts: ["Guard the narr"] } } as Partial<GetAgentRunResponse>);
// The first result line of `PREVIEW`.
const SEARCHED = "有一次联网检索没有完成。";
// A settled Run with a plan and a result list.
const RESULT = "The settled result.";
const SETTLED = { ...DONE, plan: plan("completed"), results: [{ kind: "answer", decision_id: id("111"), text: RESULT }] };
// A Run that works, with a change that revised the Proposal `PROPOSAL`. The panel reads the Proposal for its source.
const REVISED = runRead("claimed", { decision: { kind: "prose_change", decision_id: id("113"), selected: true,
  text: "Kept the voice.", producer_input: "[]", continuation: { kind: "absent" }, authoritative: false,
  opened_proposal: { kind: "absent" }, locations: [{ chapter_id: CHAPTER, manuscript_block_id: id("114"),
    base_authoritative_revision_id: id("115"), candidate_text: "Revised.", explanation: "Keep the voice.", current: null,
    outcome: { kind: "revised", proposal_id: PROPOSAL, operation_id: id("116"), revision_id: id("117"),
      validation_receipt_id: id("118"), prior_revision_id: id("119") } }] } } as Partial<GetAgentRunResponse>);
const SOURCE = { ...proposalFixture, project_scope: scope, proposal: { ...proposalFixture.proposal, proposal_id: PROPOSAL,
  source: { kind: "agent_run_decision", run_id: RUN, decision_id: id("113") } } };

// The problems of the Server (crates/storyos-server/src/lib.rs): `authentication_required` (401),
// `resource_unavailable` (404), and `project_store_unavailable` (503).
const problem = (status: number, code: string) => () =>
  jsonResponse({ schema_id: "storyos.problem.v1", code, message: "Not available." }, status);
const FAILURES = [
  ["no answer", () => { throw new TypeError("Failed to fetch"); }],
  // A proxy can give the status 429 for a read, with no problem body.
  ["the status 429", () => new Response(null, { status: 429 })],
  ["the status 503", problem(503, "project_store_unavailable")],
] as const;

type Answer = (init: RequestInit | undefined) => Response | Promise<Response>;
const ok = (body: object): Answer => () => jsonResponse(body);
/** An answer that never comes. */
const NEVER: Answer = () => new Promise<Response>(() => {});
/** An answer that comes when the test gives it. `used` is true when the page read the body of the response. */
function gate() {
  let give: (answer: Answer) => void = () => {};
  const given = new Promise<Answer>((resolve) => { give = resolve; });
  let response: Response | undefined;
  const answer: Answer = async (init) => (response = await (await given)(init));
  return { answer, give: (next: Answer) => give(next), used: () => response?.bodyUsed === true };
}

/** Runs the next task. A message is a task also when the test fakes `setTimeout`. */
const nextTask = () => new Promise((resolve) => {
  const channel = new MessageChannel();
  channel.port1.onmessage = resolve;
  channel.port2.postMessage(undefined);
});
const task = () => act(async () => { await nextTask(); });
/**
 * Runs tasks until `done` gives true, for up to 4 s of real time. A task does not move the fake time. The browser reads the
 * body of a response in its own steps, so a wait can take each number of tasks.
 */
const runs = async (done: () => boolean) => {
  for (const end = performance.now() + 4_000; !done() && performance.now() < end;) await task();
};
/** As `runs`, and fails when the state did not come. */
const until = async (done: () => boolean) => {
  await runs(done);
  if (!done()) throw new Error("The state did not come");
};
/**
 * Runs tasks until `done` gives true, and then one task more. The steps of the page after the read of a body are
 * microtasks, and they end before the next task.
 */
const after = async (done: () => boolean) => {
  await until(done);
  await task();
};
/**
 * The timers of the panel that wait: set by the timers of the page, and not cleared or run. A timer of another part,
 * such as the hover name of a symbol button under the pointer of the page, is not one of them.
 */
const followTimers = new Set<unknown>();
/** True when the follow waits: its timer of the wait is the only timer of the page timers. */
const inWait = () => followTimers.size === 1;
/** Makes the browser storage refuse each record, as a full storage does (#1696). */
const refuseStorage = () => vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
  throw new DOMException("full", "QuotaExceededError");
});
const advance = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });

interface Server {
  fetchImpl: typeof fetch;
  watch: ReturnType<typeof runWatchFake>;
  requests: string[];
  unexpected: string[];
  /** The answers that the fake gives next, by request. */
  queues: Partial<Record<string, Answer[]>>;
  /** The served requests, one letter for each. */
  letters(): string;
  /** The number of the served requests `name`. */
  count(name: string): number;
}

/**
 * A fake Server of the Run `RUN`. It serves the assistance, the Skills, the research sources,
 * and the cancel of the Run. It answers each Run read, open of the Run Watch, and Proposal read with the
 * next answer of its queue. After its queue, a Run read gets no answer, and an open gets a Run
 * Watch that the test holds. It records each served request, and it records and throws on each other request.
 */
function fakeServer(queues: Partial<Record<string, Answer[]>>): Server {
  const watch = runWatchFake();
  const requests: string[] = [];
  const unexpected: string[] = [];
  const after: Record<string, Answer> = { [RUN_READ]: NEVER, [STEER]: offline, [WATCH]: (init) => watch.answer(init),
    [CANCEL]: ok({ ...cancelFixture, project_scope: scope,
      receipt: { ...cancelFixture.receipt, project_scope: scope }, effect: { ...cancelFixture.effect, run_id: RUN } }) };
  // As a native fetch, it refuses a call with a `this`.
  const fetchImpl: typeof fetch = async function (this: unknown, input, init) {
    if (this !== undefined) throw new TypeError("Illegal invocation");
    const name = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    if (name === `GET ${P}/assistance`) return jsonResponse({ ...assistanceFixture, project_scope: scope });
    if (name === `GET ${P}/conversations`) return jsonResponse(noConversations(scope));
    if (name === `GET ${P}/skills`) return jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] });
    const answer = queues[name]?.shift() ?? after[name];
    if (answer === undefined) {
      unexpected.push(name);
      throw new Error(`unexpected request: ${name}`);
    }
    requests.push(name);
    return await answer(init);
  };
  const server: Server = { fetchImpl, watch, requests, unexpected, queues,
    letters: () => requests.map((request) => LETTERS[request]).join(""),
    count: (name) => requests.filter((request) => request === name).length };
  servers.push(server);
  return server;
}
/** The answer of an open that the fake Run Watch holds. */
const held = (server: () => Server): Answer => (init) => server().watch.answer(init);

/** The stored run control of the Project. */
/** The stored steering input or 停止 that waits for its answer. */
const storedControl = () => ["run_control", "run_stops"].map((name) => sessionStorage.getItem(`${name}:${OWNER}:${PROJECT}`))
  .find((value) => value !== null) ?? null;
const servers: Server[] = [];
const panels: ReturnType<typeof openPanelHost>[] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  followTimers.clear();
  const { setTimeoutImpl: set, clearTimeoutImpl: clear } = PAGE_TIMERS;
  vi.spyOn(PAGE_TIMERS, "setTimeoutImpl").mockImplementation((callback, timeout) => {
    const timer = set(() => {
      followTimers.delete(timer);
      callback();
    }, timeout);
    followTimers.add(timer);
    return timer;
  });
  vi.spyOn(PAGE_TIMERS, "clearTimeoutImpl").mockImplementation((timer) => {
    followTimers.delete(timer);
    clear(timer);
  });
});
afterEach(async () => {
  for (const panel of panels.splice(0)) await panel.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
  // Each Run Watch that a test opened is closed or ended.
  const used = servers.splice(0);
  expect(used.map((server) => server.watch.open)).toEqual(used.map(() => 0));
});

/**
 * Mounts the panel on a stored request of `RUN`, and gives the state of the panel. `requested` is the Conversation of
 * the address. `run` is false for a record of an earlier release with no Run and no request.
 */
async function mount(server: Server, { requested, run = true }: { requested?: string; run?: boolean } = {}) {
  seedProseRequest({ scope, message: "Help.", chapterId: CHAPTER, correlationId: CORRELATION, idempotencyKey: id("132"),
    ...run ? { runId: RUN, conversationId: agentRunFixture.conversation_id } : {} });
  const panel = openPanelHost();
  panels.push(panel);
  return await render(server, panel, requested);
}
/** Renders the panel on `panel`, on the record that the browser storage has now. */
async function render(server: Server, panel: ReturnType<typeof openPanelHost>, requested?: string) {
  await act(async () => {
    panel.root.render(createElement(WritingAssistantPanel, { collapsed: false, context: { scope, chapterId: CHAPTER,
      canSubmit: true, baseUrl: location.origin, fetchImpl: server.fetchImpl, cryptoImpl: crypto },
    requestedConversationId: requested }));
  });
  const line = () => panel.host.querySelector("[data-assistant-run-status] .work-text")?.textContent ?? null;
  const state = () => ({
    working: panel.host.querySelector("[data-assistant-run-status]") !== null,
    result: panel.host.querySelector("[data-assistant-current-run] .assistant-result")?.textContent ?? null,
    status: [...panel.host.querySelectorAll("[role=status]")].map((line) => line.textContent),
  });
  const click = (selector: string) => act(async () => { panel.host.querySelector<HTMLButtonElement>(selector)!.click(); });
  return {
    panel,
    line,
    state,
    /** The shown Run: `stopping` after 停止, its first result line, `working` for a request with no result, or `none`. */
    shown: () => line() === "正在停止…" ? "stopping" : state().result ?? (state().working ? "working" : "none"),
    close: async () => {
      panels.splice(panels.indexOf(panel), 1);
      await panel.close();
    },
    /** Unmounts the panel and renders it again on the same storage, as a reload of the page does. */
    reload: async () => {
      await panel.reload();
      return await render(server, panel, requested);
    },
    cancel: () => click("[data-cancel-agent-run]"),
  };
}
/** Sends `run` on the newest Run Watch, and waits until the page took it. */
const send = async (server: Server, run: object) => {
  await act(async () => { server.watch.last.send(run); });
  await after(() => server.watch.last.read);
};
const end = (server: Server) => act(async () => { server.watch.last.end(); });
const page = (event: "pagehide" | "pageshow") =>
  act(async () => { globalThis.dispatchEvent(new PageTransitionEvent(event, { persisted: true })); });

it("keeps one Run Watch that sends no event, and sends no Run read while 30 seconds pass", async () => {
  const server = fakeServer({ [RUN_READ]: [ok(WORKING)] });
  const { close } = await mount(server);
  await until(() => server.watch.open === 1);

  await advance(30_000);
  const during = { requests: server.letters(), open: server.watch.open };
  await close();

  expect({ during, closed: server.watch.watches.map((watch) => watch.closed), unexpected: server.unexpected }).toEqual({
    during: { requests: "RW", open: 1 }, closed: [true], unexpected: [] });
});

it.each([
  ["a Run that works", PREVIEW, SEARCHED],
  ["a Run that works no more", SETTLED, RESULT],
])("shows the same panel for an event and for the answer of a Run read with the body of %s", async (_, body, text) => {
  const byEvent = fakeServer({ [RUN_READ]: [ok(WORKING)] });
  const first = await mount(byEvent);
  await until(() => byEvent.watch.open === 1);
  await send(byEvent, body);
  await until(() => first.panel.host.textContent?.includes(text) === true);
  // The text of the event grows at the pace of the page, and a text at the load shows at once.
  await act(async () => { await vi.waitUntil(() => !pacedTextMoves(), { timeout: 5_000, interval: 16 }); });
  // React gives each mount other identities for `useId`, and the time of the live line can be one second later.
  const shown = (panel: { host: HTMLElement }) => panel.host.innerHTML.replace(/_r_\w+_/gu, "_r_")
    .replace(/(data-work-time[^>]*>)[^<]*/gu, "$1");
  const fromEvent = shown(first.panel);
  await first.close();
  const byRead = fakeServer({ [RUN_READ]: [ok(body)] });
  const second = await mount(byRead);

  await until(() => second.panel.host.textContent?.includes(text) === true);

  expect({ fromRead: shown(second.panel), unexpected: [...byEvent.unexpected, ...byRead.unexpected] })
    .toEqual({ fromRead: fromEvent, unexpected: [] });
});

// The recovery after a Run Watch that gave an event starts at once.
it.each([
  ["works, reads the Run one time and opens the Run Watch again", WORKING, "RWRW",
    { working: true, result: null, status: [] }],
  ["works no more, reads the Run one time and opens no Run Watch", DONE, "RWR",
    { working: false, result: ANSWER, status: [] }],
] as const)("when the Run Watch ends and the Run %s", async (_, answer, requests, shown) => {
  const server = fakeServer({ [RUN_READ]: [ok(WORKING), ok(answer)] });
  const { state } = await mount(server);
  await until(() => server.watch.open === 1);
  await send(server, WORKING);

  await end(server);
  await until(() => server.letters() === requests && state().working === shown.working);
  // A settled Run gets no request in the next 60 s.
  if (!shown.working) await advance(60_000);

  expect({ requests: server.letters(), state: state(), unexpected: server.unexpected }).toEqual({
    requests, state: shown, unexpected: [] });
});

it.each([
  ["after an event", false],
  ["after a part of the response with no event, which starts the 40 seconds again", true],
] as const)("closes a Run Watch that gives no byte for 40 seconds %s, and starts the recovery", async (_, part) => {
  const server = fakeServer({ [RUN_READ]: [ok(WORKING), ok(WORKING)] });
  await mount(server);
  await until(() => server.watch.open === 1);
  await send(server, WORKING);
  if (part) {
    await advance(39_999);
    await act(async () => { server.watch.last.comment(); });
    await after(() => server.watch.last.read);
  }

  await advance(39_999);
  const before = { requests: server.letters(), closed: server.watch.last.closed };
  await advance(1);
  await until(() => server.letters() === "RWRW");

  expect({ before, closed: server.watch.watches.map((watch) => watch.closed), unexpected: server.unexpected })
    .toEqual({ before: { requests: "RW", closed: false }, closed: [true, false], unexpected: [] });
});

// The Server sends the first event at once after the open (ADR 0112).
it("treats a Run Watch that gives no byte for 40 seconds after the open as an open with no answer: P1, and the "
  + "recovery after 1 s", async () => {
  const server = fakeServer({ [RUN_READ]: [ok(WORKING), ok(WORKING)] });
  const { state } = await mount(server);
  await until(() => server.watch.open === 1);

  await advance(40_000);
  await until(() => state().status.includes(P1) && inWait());
  const lost = server.letters();
  await advance(999);
  const early = server.letters();
  await advance(1);
  await until(() => server.letters() === "RWRW");

  expect({ lost, early, closed: server.watch.watches[0]!.closed, unexpected: server.unexpected }).toEqual({
    lost: "RW", early: "RW", closed: true, unexpected: [] });
});

// The panel closes the Run Watch only when the Run works no more, at its unmount, and at `pagehide`: a select of
// another Conversation cannot occur while the Run works.
it("refuses another Conversation from the controls and from the address while the Run works, and keeps the Run Watch",
  async () => {
    const server = fakeServer({ [RUN_READ]: [ok(WORKING)] });
    const { panel, state } = await mount(server, { requested: id("141") });
    await until(() => server.watch.open === 1 && state().status.length > 0);
    const control = (name: string) => panel.host.querySelector<HTMLButtonElement>(`[${name}]`)!.disabled;

    expect({ controls: [control("data-assistant-new-conversation"), control("data-assistant-conversation-history")],
      status: state().status, requests: server.letters(), open: server.watch.open, unexpected: server.unexpected })
      .toEqual({ controls: [true, true], status: ["找不到这段对话。"], requests: "RW", open: 1, unexpected: [] });
  });

it.each([
  ["the status 503 gives P1", problem(503, "project_store_unavailable"), P1],
  ["the status 401 gives P2", problem(401, "authentication_required"), P2],
] as const)("for the Run read at the mount, %s, also after the refusal of the Conversation of the address",
  async (_, failure, sentence) => {
    const server = fakeServer({ [RUN_READ]: [failure] });
    const { state } = await mount(server, { requested: id("141") });

    await until(() => state().status.join() === sentence);

    expect({ requests: server.letters(), unexpected: server.unexpected }).toEqual({ requests: "R", unexpected: [] });
  });

describe.each(FAILURES)("after %s", (_, failure) => {
  it.each(["the Run read", "the open"] as const)(
    "of %s, waits 1, 2, 4, 8, and 8 s, shows P1 during the waits, and an event sets the wait back to 1 s",
    async (place) => {
      const name = place === "the Run read" ? RUN_READ : WATCH;
      const server: Server = fakeServer(place === "the Run read"
        ? { [RUN_READ]: [ok(WORKING), ...Array(5).fill(failure), ok(WORKING), failure, ok(WORKING)] }
        : { [RUN_READ]: Array(9).fill(ok(WORKING)),
          [WATCH]: [held(() => server), ...Array(5).fill(failure), held(() => server), failure, held(() => server)] });
      const { state } = await mount(server);
      await until(() => server.watch.open === 1);
      await send(server, WORKING);
      await end(server);
      /** For each wait: the requests of `name` 1 ms before its end and at its end, and the sentences during it. */
      const measure = async (waits: number[]) => {
        const steps = [];
        for (const ms of waits) {
          await until(inWait);
          const before = server.count(name);
          await advance(ms - 1);
          const early = { requests: server.count(name) - before, status: state().status };
          await advance(1);
          steps.push({ early, at: server.count(name) - before });
        }
        return steps;
      };

      const waits = await measure([1_000, 2_000, 4_000, 8_000, 8_000]);
      await until(() => server.watch.open === 1 && state().status.length === 0);
      const recovered = state();
      await send(server, WORKING);
      await end(server);
      const reset = await measure([1_000]);
      await until(() => server.watch.open === 1);

      const step = { early: { requests: 0, status: [P1] }, at: 1 };
      expect({ waits, recovered, reset, unexpected: server.unexpected }).toEqual({
        waits: Array(5).fill(step), recovered: { working: true, result: null, status: [] }, reset: [step],
        unexpected: [] });
    });
});

// A Proposal read is not a Run answer: no step of the follow waits for it.
it.each([
  ["passes", ok(SOURCE), []],
  ["fails", problem(503, "project_store_unavailable"), [P1]],
] as const)("opens the Run Watch after a read with no wait for the Proposal read of its answer, which %s in the open",
  async (_, answer, status) => {
    const source = gate();
    const server = fakeServer({ [RUN_READ]: [ok(WORKING), ok(REVISED)], [PROPOSAL_READ]: [source.answer] });
    const { state } = await mount(server);
    await until(() => server.watch.open === 1);
    await send(server, WORKING);
    await end(server);
    await until(() => server.watch.open === 1);
    const reading = server.letters();

    source.give(answer);
    await after(source.used);

    expect({ reading, status: state().status, open: server.watch.open, unexpected: server.unexpected }).toEqual({
      reading: "RWRQW", status, open: 1, unexpected: [] });
  });

// Point 5 of the decision after the first full check: an applied answer removes P1, a sentence of the follow.
it("removes P1 of a failed Proposal read at the next event, whose Proposal read passes", async () => {
  const server = fakeServer({ [RUN_READ]: [ok(WORKING)],
    [PROPOSAL_READ]: [problem(503, "project_store_unavailable"), ok(SOURCE)] });
  const { state } = await mount(server);
  await until(() => server.watch.open === 1);
  await send(server, REVISED);
  await until(() => state().status.includes(P1));

  await send(server, REVISED);
  await until(() => server.letters() === "RWQQ");

  expect({ status: state().status, open: server.watch.open, unexpected: server.unexpected })
    .toEqual({ status: [], open: 1, unexpected: [] });
});

// The Proposal read of an earlier answer changes the panel only while that answer is the last applied answer, and it
// changes no failure sentence.
describe.each([["passes", ok(SOURCE)], ["fails", problem(503, "project_store_unavailable")]] as const)(
  "when the Proposal read of an earlier event %s after it", (_, answer) => {
    it.each([
      ["P2 after the stop", [problem(401, "authentication_required")], P2],
      ["P1 in the wait", [problem(503, "project_store_unavailable")], P1],
      ["P1 while the read after the wait is open", [problem(503, "project_store_unavailable")], P1],
      ["no sentence while the Run Watch is open", [], WORKING],
      ["no sentence after the Run settled", [], DONE],
    ] as const)("keeps %s", async (name, reads, step) => {
      const source = gate();
      const server = fakeServer({ [RUN_READ]: [ok(WORKING), ...reads], [PROPOSAL_READ]: [source.answer] });
      const { state } = await mount(server);
      await until(() => server.watch.open === 1);
      await send(server, REVISED);
      if (typeof step === "object") await send(server, step);
      else {
        await end(server);
        await until(() => state().status.includes(step) && (step === P2 || inWait()));
        if (name.includes("open")) await advance(1_000);
      }
      const before = { state: state(), requests: server.letters() };

      source.give(answer);
      await after(source.used);

      expect({ before, state: state(), requests: server.letters(), unexpected: server.unexpected }).toEqual({
        before, state: before.state, requests: before.requests, unexpected: [] });
    });
  });

// A failure is the last outcome of the follow, so the Proposal read of an earlier event changes no status after it.
it.each([["passes", ok(SOURCE)], ["fails", problem(503, "project_store_unavailable")]] as const)(
  "keeps the sentence of a failed run control when the Proposal read of an earlier event %s after it",
  async (_, proposal) => {
  const source = gate();
  const server = fakeServer({ [RUN_READ]: [ok(WORKING), problem(401, "authentication_required")],
    [PROPOSAL_READ]: [source.answer] });
  const { state, cancel } = await mount(server);
  await until(() => server.watch.open === 1);
  await send(server, REVISED);
  await cancel();
  await until(() => server.letters() === "RWQXR" && state().status.length > 0);
  const failed = state().status;

  source.give(proposal);
  await after(source.used);

  expect({ failed, status: state().status, unexpected: server.unexpected })
    .toEqual({ failed: [CONTROL_FAILED], status: [CONTROL_FAILED], unexpected: [] });
  });

it("gives the message back and sends no request for a record of an earlier release with no Run", async () => {
  const server = fakeServer({});
  const { panel, state } = await mount(server, { run: false });
  await until(() => panel.host.querySelector("[data-writing-assistant]")?.getAttribute("data-assistant-availability")
    === "available");

  expect({ section: panel.host.querySelector("[data-assistant-current-run]"), status: state().status,
    text: panel.host.querySelector("textarea")!.value, requests: server.letters(), unexpected: server.unexpected })
    .toEqual({ section: null, status: [], text: "Help.", requests: "", unexpected: [] });
});

it("shows the answer of the read of the recovery also when the browser storage refuses the record", async () => {
  const read = gate();
  const server = fakeServer({ [RUN_READ]: [ok(WORKING), read.answer] });
  const { shown } = await mount(server);
  await until(() => server.watch.open === 1);
  await send(server, WORKING);
  await end(server);
  await until(() => server.letters() === "RWR");
  const refusal = refuseStorage();

  read.give(ok(PREVIEW));
  await until(() => shown() === SEARCHED && server.watch.open === 1);

  expect({ refused: refusal.mock.calls.length > 0, requests: server.letters(), unexpected: server.unexpected })
    .toEqual({ refused: true, requests: "RWRW", unexpected: [] });
});

type Row = "read" | "open" | "watch" | "wait" | "stop" | "settled";
type Arrival = "works" | "settled" | "foreign" | "conversation" | "no answer" | "401" | "404" | "300" | "end"
  | "control" | "page" | "late" | "close" | "hidden control" | "hidden cancel" | "lost control";
// The settled Run of the request in another Conversation.
const MOVED = { ...DONE, conversation_id: id("1ff") };
const ANSWERS: Partial<Record<Arrival, Answer>> = { works: ok(PREVIEW), settled: ok(DONE), foreign: ok(FOREIGN),
  conversation: ok(MOVED),
  "no answer": problem(503, "project_store_unavailable"), 401: problem(401, "authentication_required"),
  404: problem(404, "resource_unavailable"), 300: () => new Response(null, { status: 300 }) };
const EVENTS: Partial<Record<Arrival, object>> = { works: PREVIEW, settled: DONE, foreign: FOREIGN,
  conversation: MOVED };
/**
 * Brings a panel to the step `row` of its follow. `held` holds the Run read of the row `read` and the open of the row
 * `open`, until the test gives the answer.
 */
async function reach(row: Row) {
  const held = gate();
  const server = fakeServer({
    [RUN_READ]: row === "read" ? [ok(WORKING), held.answer] : [ok(row === "settled" ? DONE : WORKING)],
    [WATCH]: row === "open" ? [held.answer] : row === "stop" ? [problem(404, "resource_unavailable")] : [],
  });
  const panel = await mount(server);
  const { state, shown } = panel;
  await until(() => server.letters() === (row === "settled" ? "R" : "RW"));
  if (row === "read" || row === "watch") await send(server, WORKING);
  if (row === "read" || row === "wait") await end(server);
  await until({ read: () => server.letters() === "RWR",
    open: () => true, watch: () => true,
    wait: () => state().status.includes(P1) && inWait(), stop: () => state().status.includes(P3),
    settled: () => shown() === ANSWER }[row]);
  return { server, panel, held };
}

/** Gives the arrival `arrival` to the step `row`. */
async function arrive(row: Row, arrival: Arrival, { server, panel, held }: Awaited<ReturnType<typeof reach>>) {
  if (arrival.startsWith("hidden")) {
    // Between `pagehide` and `pageshow`, the follow keeps the request for the read at `pageshow`. For `hidden cancel`,
    // that read finds the Run settled.
    await page("pagehide");
    await panel.cancel();
    await after(() => server.letters() === "RWX");
    if (arrival === "hidden cancel") server.queues[RUN_READ]!.push(ok(DONE));
    await page("pageshow");
  } else if (arrival === "lost control") {
    // The Server applied the cancel, its response is lost, and then the Run Watch gives an event. The next copy waits.
    server.queues[CANCEL] = [offline];
    await panel.cancel();
    await after(() => server.letters() === "RWX");
    await send(server, PREVIEW);
  } else if (arrival === "close") {
    await panel.close();
    // The close ended the open request, and its answer changes nothing.
    if (row === "read") held.give(ok(DONE));
    if (row === "open") held.give(ANSWERS[401]!);
    if (row === "read" || row === "open") await after(held.used);
  } else if (arrival === "control") {
    await panel.cancel();
    // The run control ended the open read, and the answer of that read changes nothing.
    if (row === "read") {
      await until(() => server.count(RUN_READ) === 3);
      held.give(ok(DONE));
      await after(held.used);
    }
  }
  else if (arrival === "page") {
    await page("pagehide");
    await advance(60_000);
    await page("pageshow");
  } else if (arrival === "late") {
    // A step ends, and then the answer of its request comes.
    await page("pagehide");
    await page("pageshow");
    held.give(row === "open" ? ANSWERS[401]! : ok(DONE));
    await after(held.used);
  } else if (row === "read" || (row === "open" && EVENTS[arrival] === undefined
    && arrival !== "end")) held.give(ANSWERS[arrival]!);
  else {
    if (row === "open") {
      held.give((init) => server.watch.answer(init));
      await until(() => server.watch.open === 1);
    }
    if (arrival === "end") await end(server);
    else if (arrival === "no answer") await act(async () => { server.watch.last.fail(); });
    else {
      await send(server, EVENTS[arrival]!);
      // An event of another Run or Conversation is no event: the open row then ends with no event, and the watch row
      // gets an event.
      if (arrival === "foreign" && row === "open") await end(server);
      if ((arrival === "foreign" || arrival === "conversation") && row === "watch") await send(server, PREVIEW);
    }
  }
}

it("ends the tries of a 停止 with no answer when the Run Watch tells the end of the Run", async () => {
  const server = fakeServer({ [RUN_READ]: [ok(WORKING)], [CANCEL]: [offline] });
  const { state, shown, cancel } = await mount(server);
  await until(() => server.watch.open === 1);
  await cancel();
  await after(() => server.letters() === "RWX");
  await send(server, DONE);
  await until(() => shown() === ANSWER);
  await advance(60_000);

  expect({ status: state().status, requests: server.letters(), stored: storedControl(),
    timers: followTimers.size, unexpected: server.unexpected }).toEqual({ status: [], requests: "RWX", stored: null,
    timers: 0, unexpected: [] });
});

it("sends a 停止 with no answer again until its answer, with one key", async () => {
  const keys: (string | null)[] = [];
  const lost: Answer = (init) => {
    keys.push(new Headers(init?.headers).get("idempotency-key"));
    return offline();
  };
  const server = fakeServer({ [RUN_READ]: [ok(WORKING), ok(runRead("cancelled"))], [CANCEL]: [lost, lost] });
  const { panel, state, line, cancel } = await mount(server);
  await until(() => server.watch.open === 1);
  await cancel();
  await after(() => server.letters() === "RWX");
  const pressed = { stop: panel.host.querySelector("[data-cancel-agent-run]"), status: state().status, line: line() };
  await advance(250);
  await after(() => server.letters() === "RWXX");
  await advance(500);
  await until(() => server.letters() === "RWXXXR" && !state().working);

  expect({ pressed, sameKey: keys[0] === keys[1], stored: storedControl(), unexpected: server.unexpected })
    .toEqual({ pressed: { stop: null, status: [], line: "正在停止…" }, sameKey: true, stored: null, unexpected: [] });
});

it("tells after 30 seconds that a steering input has no answer, and 停止 keeps its text and cancels the Run", async () => {
  const server = fakeServer({ [RUN_READ]: [ok(WORKING), ok(runRead("cancelled"))] });
  const { panel, state, cancel } = await mount(server);
  await until(() => server.watch.open === 1);
  const field = () => panel.host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field(), "Shorter.");
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { panel.host.querySelector<HTMLButtonElement>("button.send-button")!.click(); });
  await until(() => server.letters() === "RWS");
  await advance(29_000);
  const early = state().status;
  await advance(1_000);
  await until(() => state().status.length > 0);
  const line = panel.host.querySelector("[role=status]")!;
  const late = { status: state().status, muted: line.className, shimmer: line.querySelector(".work-text") };
  await cancel();
  await until(() => server.letters().endsWith("XR") && !state().working);
  const sent = server.letters();
  await advance(60_000);

  expect({ early, late, text: field().value, stored: storedControl(), again: server.letters() === sent,
    unexpected: server.unexpected }).toEqual({ early: [], late: { status: ["暂时连不上，连上后会自动发出。"],
    muted: "work-live", shimmer: null }, text: "Shorter.", stored: null, again: true, unexpected: [] });
});

it("cancels the Run of a steering input with no answer at a 停止 before the first read of the Run after a reload", async () => {
  const server = fakeServer({ [RUN_READ]: [ok(WORKING), () => new Promise(() => {}), ok(runRead("cancelled"))] });
  const first = await mount(server);
  await until(() => server.watch.open === 1);
  const field = (panel: typeof first.panel) => panel.host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field(first.panel), "Shorter.");
    field(first.panel).dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { first.panel.host.querySelector<HTMLButtonElement>("button.send-button")!.click(); });
  await until(() => server.letters() === "RWS");
  const reload = await first.reload();
  await until(() => server.letters() === "RWSRS");
  await reload.cancel();
  await until(() => server.letters() === "RWSRSXR" && !reload.state().working);

  expect({ text: field(reload.panel).value, stored: storedControl(), unexpected: server.unexpected })
    .toEqual({ text: "Shorter.", stored: null, unexpected: [] });
});

// #2226: a reload of the page is the way back from each state that reads no more. A step of the follow stopped on 404
// `resource_unavailable` (P3). The panel of the reload reads the Run of the stored record.
const STOP_404 = problem(404, "resource_unavailable");
it.each([
  ["the Run read stopped on 404", () => ({ [RUN_READ]: [STOP_404, ok(PREVIEW)] }), "R"],
  ["the open of the Run Watch stopped on 404",
    () => ({ [RUN_READ]: [ok(WORKING), ok(PREVIEW)], [WATCH]: [STOP_404] }), "RW"],
] as const)("reads the Run at a reload of the page after %s, and opens the Run Watch",
  async (_, queues, stopped) => {
    const server = fakeServer(queues());
    const first = await mount(server);
    await until(() => first.state().status.includes(P3));
    await advance(60_000);
    const atStop = { requests: server.letters(), status: first.state().status.join(" ") };
    const reload = await first.reload();
    await until(() => server.watch.open === 1);

    expect({ atStop, requests: server.letters().slice(stopped.length), status: reload.state().status.join(" "),
      shown: reload.shown(), unexpected: server.unexpected }).toEqual({ atStop: { requests: stopped, status: P3 },
      requests: "RW", status: "", shown: SEARCHED, unexpected: [] });
  });

// Each step of the follow and each arrival that can come in it: the requests, the status line, the shown Run, and the
// open Run Watches. The pull request body gives the reason for each other step and arrival. A `foreign` answer is of
// another Run. `control` is the cancel of the Run, and a run control waits for its Run read with `正在停止…`.
it.each([
  ["read", "works", "RWRW", "", SEARCHED, 1],
  ["read", "settled", "RWR", "", ANSWER, 0],
  ["read", "foreign", "RWR", P1, "working", 0],
  ["read", "conversation", "RWR", P1, "working", 0],
  ["read", "no answer", "RWR", P1, "working", 0],
  ["read", "401", "RWR", P2, "working", 0],
  ["read", "404", "RWR", P3, "working", 0],
  ["read", "300", "RWR", P3, "working", 0],
  ["read", "control", "RWRXR", "", "stopping", 0],
  ["read", "page", "RWRR", "", "working", 0],
  ["read", "late", "RWRR", "", "working", 0],
  ["open", "works", "RW", "", SEARCHED, 1],
  ["open", "settled", "RW", "", ANSWER, 0],
  ["open", "foreign", "RW", P1, "working", 0],
  ["open", "no answer", "RW", P1, "working", 0],
  ["open", "401", "RW", P2, "working", 0],
  ["open", "404", "RW", P3, "working", 0],
  ["open", "300", "RW", P3, "working", 0],
  ["open", "end", "RW", P1, "working", 0],
  ["open", "control", "RWXR", "", "stopping", 0],
  ["open", "page", "RWR", "", "working", 0],
  ["open", "late", "RWR", "", "working", 0],
  ["watch", "works", "RW", "", SEARCHED, 1],
  ["watch", "settled", "RW", "", ANSWER, 0],
  ["watch", "foreign", "RW", "", SEARCHED, 1],
  ["watch", "conversation", "RW", "", SEARCHED, 1],
  ["watch", "no answer", "RWR", "", "working", 0],
  ["watch", "end", "RWR", "", "working", 0],
  ["watch", "control", "RWXR", "", "stopping", 0],
  ["watch", "page", "RWR", "", "working", 0],
  ["watch", "hidden control", "RWXR", "", "stopping", 0],
  ["watch", "hidden cancel", "RWXR", "", ANSWER, 0],
  ["watch", "lost control", "RWX", "", "stopping", 1],
  ["wait", "control", "RWXR", P1, "stopping", 0],
  ["wait", "page", "RWR", P1, "working", 0],
  ["stop", "control", "RWX", P3, "stopping", 0],
  ["stop", "page", "RW", P3, "working", 0],
  ["settled", "page", "R", "", ANSWER, 0],
  // The close of the panel in each step: the follow sends no request after it, and no Run Watch stays open.
  ["read", "close", "RWR", "", "none", 0],
  ["open", "close", "RW", "", "none", 0],
  ["watch", "close", "RW", "", "none", 0],
  ["wait", "close", "RW", "", "none", 0],
  ["stop", "close", "RW", "", "none", 0],
  ["settled", "close", "R", "", "none", 0],
] as const)("step × arrival: %s, %s", async (row, arrival, requests, status, shown, open) => {
  const at = await reach(row);

  await arrive(row, arrival, at);
  const observe = () => [at.server.letters(), at.panel.state().status.join(" "), at.panel.shown(), at.server.watch.open];
  const expected = [requests, status, shown, open];
  await runs(() => JSON.stringify(observe()) === JSON.stringify(expected));

  expect({ state: observe(), unexpected: at.server.unexpected }).toEqual({ state: expected, unexpected: [] });
});
