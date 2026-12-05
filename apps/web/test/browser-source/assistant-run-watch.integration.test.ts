import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import type { GetAgentRunResponse } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { openPanelHost, seedProseRequest } from "./assistant-panel-harness.ts";
import { runWatchFake } from "./run-watch-fake.ts";
import { CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";

// ADR 0112 section 6: the panel keeps one Run Watch for a Run that works, and reads the Run only in the recovery.
const id = (suffix: string) => `018f0000-0000-7001-8000-000000208${suffix}`;
const RUN = id("101");
const scope = { owner_user_id: OWNER, project_id: PROJECT };
const P = `/api/v1/projects/${PROJECT}`;
const RUN_READ = `GET ${P}/agent-runs/${RUN}`;
const WATCH = `${RUN_READ}/watch`;
const PROPOSAL = id("121");
const PROPOSAL_READ = `GET ${P}/proposals/${PROPOSAL}`;
const P1 = "无法确认请求结果，请稍后检查。";
const P2 = "登录状态已过期，请刷新页面。";
const P3 = "请求结果暂不可读取，请稍后检查。";

const runRead = (status: GetAgentRunResponse["status"], fields: Partial<GetAgentRunResponse> = {}) =>
  ({ ...agentRunFixture, project_scope: scope, run_id: RUN, status, decision: { kind: "absent" }, ...fields });
const ANSWER = "Keep the second sentence.";
const WORKING = runRead("claimed");
const DONE = runRead("completed", { decision: { kind: "advisory", decision_id: id("111"), selected: true, text: ANSWER,
  continuation: { kind: "absent" } } } as Partial<GetAgentRunResponse>);
const plan = (status: string) => [{ text: "读第一章", status: "completed" }, { text: "改写第三章", status }];
// A Run that works, with a search line, a plan, and the text that the model writes.
const PREVIEW = runRead("claimed", { decision: { kind: "tool_request", decision_id: id("112"),
  calls: [{ kind: "search", query: "tide tables", outcome: "settled" }] }, plan: plan("in_progress"),
run_preview: { answer_text: "I revise **the** passage", change_texts: ["Guard the narr"] } } as Partial<GetAgentRunResponse>);
// The first result line of `PREVIEW`.
const SEARCHED = "已联网搜索：tide tables";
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

// The problems of the Server (crates/storyos-server/src/lib.rs): `authentication_required` (401),
// `resource_unavailable` (404), and `project_store_unavailable` (503).
const problem = (status: number, code: string) => () =>
  jsonResponse({ schema_id: "storyos.problem.v1", code, message: "Not available." }, status);
const FAILURES = [
  ["no answer", () => { throw new TypeError("Failed to fetch"); }],
  // The Server gives the status 429 only for a Command Challenge. A proxy can give it for a read, with no problem body.
  ["the status 429", () => new Response(null, { status: 429 })],
  ["the status 503", problem(503, "project_store_unavailable")],
] as const;

type Answer = (init: RequestInit | undefined) => Response | Promise<Response>;
const ok = (body: object): Answer => () => jsonResponse(body);
/** An answer that never comes. */
const NEVER: Answer = () => new Promise<Response>(() => {});

/** Runs the next task. A message is a task also when the test fakes `setTimeout`. */
const nextTask = () => new Promise((resolve) => {
  const channel = new MessageChannel();
  channel.port1.onmessage = resolve;
  channel.port2.postMessage(undefined);
});
/** Runs tasks until `done` gives true. Fails after 100 tasks. */
const until = async (done: () => boolean) => {
  for (let turn = 0; !done(); turn += 1) {
    if (turn === 100) throw new Error("The state did not come");
    await nextTask();
  }
};
/** Makes the browser storage refuse each record, as a full storage does (#1696). */
const refuseStorage = () => vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
  throw new DOMException("full", "QuotaExceededError");
});
const settle = async () => {
  for (let turn = 0; turn < 20; turn += 1) await act(async () => { await nextTask(); });
};
const advance = async (ms: number) => {
  await act(async () => { vi.advanceTimersByTime(ms); });
  await settle();
};

interface Server {
  fetchImpl: typeof fetch;
  watch: ReturnType<typeof runWatchFake>;
  requests: string[];
  unexpected: string[];
  /** The number of the served requests `name`. */
  count(name: string): number;
}

/**
 * A fake Server of the Run `RUN`. It serves the assistance, the Skills, and the research sources, and it answers each
 * Run read, each open of the Run Watch, and each Proposal read with the next answer of its queue. It records and throws
 * on each other request.
 */
function fakeServer(queues: Partial<Record<string, Answer[]>>): Server {
  const watch = runWatchFake();
  const requests: string[] = [];
  const unexpected: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const name = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    if (name === `GET ${P}/assistance`) return jsonResponse({ ...assistanceFixture, project_scope: scope });
    if (name === `GET ${P}/skills`) return jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] });
    // The panel reads the research sources of a settled Run. These tests are not about them.
    if (name === `${RUN_READ}/research-sources`) return problem(404, "resource_unavailable")();
    const answer = queues[name]?.shift();
    if (answer === undefined) {
      unexpected.push(name);
      throw new Error(`unexpected request: ${name}`);
    }
    requests.push(name);
    return await answer(init);
  };
  const server: Server = { fetchImpl, watch, requests, unexpected,
    count: (name) => requests.filter((request) => request === name).length };
  servers.push(server);
  return server;
}
/** The answer of an open that the fake Run Watch holds. */
const held = (server: () => Server): Answer => (init) => server().watch.answer(init);
/** An answer that waits for `release`. */
function waiting(answer: Answer) {
  let release = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  return { answer: (async (init) => { await gate; return answer(init); }) as Answer, release: () => release() };
}

const servers: Server[] = [];
const panels: ReturnType<typeof openPanelHost>[] = [];
beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); });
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
 * the address.
 */
async function mount(server: Server, requested?: string) {
  seedProseRequest({ scope, message: "Help.", chapterId: CHAPTER, correlationId: id("131"), idempotencyKey: id("132"),
    snapshotId: id("133"), runId: RUN, conversationId: agentRunFixture.conversation_id });
  const panel = openPanelHost();
  panels.push(panel);
  await act(async () => {
    panel.root.render(createElement(WritingAssistantPanel, { collapsed: false, context: { scope, chapterId: CHAPTER,
      canSubmit: true, baseUrl: location.origin, fetchImpl: server.fetchImpl, cryptoImpl: crypto },
    requestedConversationId: requested }));
  });
  await settle();
  return {
    panel,
    close: async () => {
      panels.splice(panels.indexOf(panel), 1);
      await panel.close();
    },
    state: () => ({
      working: panel.host.querySelector("[data-assistant-run-status]") !== null,
      result: panel.host.querySelector("[data-assistant-current-run] .assistant-result")?.textContent ?? null,
      status: [...panel.host.querySelectorAll("[role=status]")].map((line) => line.textContent),
    }),
    check: async () => {
      await act(async () => { panel.host.querySelector<HTMLButtonElement>("[data-assistant-inspect]")!.click(); });
      await settle();
    },
  };
}
const send = async (server: Server, run: object) => {
  await act(async () => { server.watch.last.send(run); });
  await settle();
};
const end = async (server: Server) => {
  await act(async () => { server.watch.last.end(); });
  await settle();
};

it("keeps one Run Watch that sends no event, and sends no Run read while 30 seconds pass", async () => {
  const server: Server = fakeServer({ [RUN_READ]: [ok(WORKING)], [WATCH]: [held(() => server)] });
  const { close } = await mount(server);

  await advance(30_000);
  const during = { requests: [...server.requests], open: server.watch.open };
  await close();

  expect({ during, closed: server.watch.watches.map((watch) => watch.closed), unexpected: server.unexpected }).toEqual({
    during: { requests: [RUN_READ, WATCH], open: 1 }, closed: [true], unexpected: [] });
});

it.each([
  ["a Run that works", PREVIEW, "I revise the passage"],
  ["a Run that works no more", SETTLED, RESULT],
])("shows the same panel for an event and for the answer of a Run read with the body of %s", async (_, body, text) => {
  const byEvent: Server = fakeServer({ [RUN_READ]: [ok(WORKING)], [WATCH]: [held(() => byEvent)] });
  const first = await mount(byEvent);
  await send(byEvent, body);
  const fromEvent = first.panel.host.innerHTML;
  const shows = first.panel.host.textContent?.includes(text);
  await first.close();
  const byRead: Server = fakeServer({ [RUN_READ]: [ok(WORKING), ok(body)], [WATCH]: [held(() => byRead)] });
  const second = await mount(byRead);

  await second.check();

  expect({ fromRead: second.panel.host.innerHTML, shows,
    unexpected: [...byEvent.unexpected, ...byRead.unexpected] }).toEqual({ fromRead: fromEvent, shows: true,
    unexpected: [] });
});

// The recovery after a Run Watch that gave an event starts at once.
it.each([
  ["works, reads the Run one time and opens the Run Watch again", WORKING, [RUN_READ, WATCH, RUN_READ, WATCH],
    { working: true, result: null, status: [] }],
  ["works no more, reads the Run one time and opens no Run Watch", DONE, [RUN_READ, WATCH, RUN_READ],
    { working: false, result: ANSWER, status: [] }],
] as const)("when the Run Watch ends and the Run %s", async (_, answer, requests, shown) => {
  const server: Server = fakeServer({ [RUN_READ]: [ok(WORKING), ok(answer)],
    [WATCH]: [held(() => server), held(() => server)] });
  const { state } = await mount(server);
  await send(server, WORKING);

  await end(server);
  const recovered = [...server.requests];
  // A settled Run gets no request in the next 60 s.
  if (!shown.working) await advance(60_000);

  expect({ recovered, requests: server.requests, state: state(), unexpected: server.unexpected }).toEqual({
    recovered: requests, requests, state: shown, unexpected: [] });
});

it.each([
  ["after an event", false],
  ["after a part of the response with no event, which starts the 40 seconds again", true],
] as const)("closes a Run Watch that gives no byte for 40 seconds %s, and starts the recovery", async (_, part) => {
  const server: Server = fakeServer({ [RUN_READ]: [ok(WORKING), ok(WORKING)],
    [WATCH]: [held(() => server), held(() => server)] });
  await mount(server);
  await send(server, WORKING);
  if (part) {
    await advance(39_999);
    await act(async () => { server.watch.last.comment(); });
    await settle();
  }

  await advance(39_999);
  const before = { requests: server.requests.length, closed: server.watch.last.closed };
  await advance(1);

  expect({ before, closed: server.watch.watches.map((watch) => watch.closed), requests: server.requests,
    unexpected: server.unexpected }).toEqual({ before: { requests: 2, closed: false }, closed: [true, false],
    requests: [RUN_READ, WATCH, RUN_READ, WATCH], unexpected: [] });
});

// The Server sends the first event at once after the open (ADR 0112 section 5).
it.each([
  ["ends before its first event", (server: Server) => end(server)],
  ["gives no byte for 40 seconds after the open", () => advance(40_000)],
] as const)("treats a Run Watch that %s as an open with no answer: P1, and the recovery after 1 s", async (_, lose) => {
  const server: Server = fakeServer({ [RUN_READ]: [ok(WORKING), ok(WORKING)],
    [WATCH]: [held(() => server), held(() => server)] });
  const { state } = await mount(server);

  await lose(server);
  const lost = { requests: server.requests.length, status: state().status };
  await advance(999);
  const early = server.requests.length;
  await advance(1);

  expect({ lost, early, requests: server.requests, unexpected: server.unexpected }).toEqual({
    lost: { requests: 2, status: [P1] }, early: 2, requests: [RUN_READ, WATCH, RUN_READ, WATCH], unexpected: [] });
});

// The panel closes the Run Watch only when the Run works no more, at its unmount, and at `pagehide`: a select of
// another Conversation cannot occur while the Run works.
it("refuses another Conversation from the controls and from the address while the Run works, and keeps the Run Watch",
  async () => {
    const server: Server = fakeServer({ [RUN_READ]: [ok(WORKING)], [WATCH]: [held(() => server)] });
    const { panel, state } = await mount(server, id("141"));
    const control = (name: string) => panel.host.querySelector<HTMLButtonElement>(`[${name}]`)!.disabled;

    expect({ controls: [control("data-assistant-new-conversation"), control("data-assistant-conversation-history")],
      status: state().status, requests: server.requests, open: server.watch.open, unexpected: server.unexpected })
      .toEqual({ controls: [true, true], status: ["找不到这段对话。"], requests: [RUN_READ, WATCH], open: 1,
        unexpected: [] });
  });

describe.each(FAILURES)("after %s", (_, failure) => {
  it.each(["the Run read", "the open"] as const)(
    "of %s, waits 1, 2, 4, 8, and 8 s, shows P1 during the waits, and an event sets the wait back to 1 s",
    async (place) => {
      const name = place === "the Run read" ? RUN_READ : WATCH;
      const server: Server = fakeServer(place === "the Run read"
        ? { [RUN_READ]: [ok(WORKING), ...Array(5).fill(failure), ok(WORKING), failure, ok(WORKING)],
          [WATCH]: [held(() => server), held(() => server), held(() => server)] }
        : { [RUN_READ]: Array(9).fill(ok(WORKING)),
          [WATCH]: [held(() => server), ...Array(5).fill(failure), held(() => server), failure, held(() => server)] });
      const { state } = await mount(server);
      await send(server, WORKING);
      await end(server);
      /** For each wait: the requests of `name` 1 ms before its end and at its end, and the sentences during it. */
      const measure = async (waits: number[]) => {
        const steps = [];
        for (const ms of waits) {
          const before = server.count(name);
          await advance(ms - 1);
          const early = { requests: server.count(name) - before, status: state().status };
          await advance(1);
          steps.push({ early, at: server.count(name) - before });
        }
        return steps;
      };

      const waits = await measure([1_000, 2_000, 4_000, 8_000, 8_000]);
      const recovered = state();
      await send(server, WORKING);
      await end(server);
      const reset = await measure([1_000]);

      const step = { early: { requests: 0, status: [P1] }, at: 1 };
      expect({ waits, recovered, reset, open: server.watch.open, unexpected: server.unexpected }).toEqual({
        waits: Array(5).fill(step), recovered: { working: true, result: null, status: [] }, reset: [step], open: 1,
        unexpected: [] });
    });
});

const STOPS = [
  // ADR 0112 section 6: the page gets a new Client Session Binding only with a document request.
  ["the status 401 gives the sentence of ADR 0112 section 6", problem(401, "authentication_required"), P2],
  ["the status 404 gives the sentence of a failed check", problem(404, "resource_unavailable"), P3],
  // The Server gives no status 300. A proxy can give it, and the panel tries again only after no answer, 429, and 5xx.
  ["the status 300 gives the sentence of a failed check", () => new Response(null, { status: 300 }), P3],
] as const;
describe.each(STOPS)("%s", (_, failure, sentence) => {
  it.each(["the Run read", "the open"] as const)(
    "for %s, and the panel sends no more request for the Run, also for `刷新`", async (place) => {
      const server: Server = fakeServer(place === "the Run read"
        ? { [RUN_READ]: [ok(WORKING), failure], [WATCH]: [held(() => server)] }
        : { [RUN_READ]: [ok(WORKING), ok(WORKING)], [WATCH]: [held(() => server), failure] });
      const { state, check } = await mount(server);
      await send(server, WORKING);

      await end(server);
      await advance(60_000);
      await check();

      expect({ requests: server.requests, state: state(), unexpected: server.unexpected }).toEqual({
        requests: place === "the Run read" ? [RUN_READ, WATCH, RUN_READ] : [RUN_READ, WATCH, RUN_READ, WATCH],
        state: { working: true, result: null, status: [sentence] }, unexpected: [] });
    });
});

it("closes the Run Watch at once when the answer of `刷新` shows the Run settled, before the panel shows it",
  async () => {
    const check = waiting(ok(DONE));
    const server: Server = fakeServer({ [RUN_READ]: [ok(WORKING), check.answer], [WATCH]: [held(() => server)] });
    const { state, check: press } = await mount(server);
    await press();

    // The panel shows a change only after `act`, so the close comes from the answer and not from the shown Run.
    await act(async () => {
      check.release();
      await until(() => server.watch.last.closed);
    });
    await settle();

    expect({ requests: server.requests, state: state(), unexpected: server.unexpected }).toEqual({
      requests: [RUN_READ, WATCH, RUN_READ], state: { working: false, result: ANSWER, status: [] }, unexpected: [] });
  });

it("opens the Run Watch of the recovery after its read and the Proposal read of its answer, and then keeps the Run "
  + "settled", async () => {
  const source = waiting(ok({ ...proposalFixture, project_scope: scope, proposal: { ...proposalFixture.proposal,
    proposal_id: PROPOSAL, source: { kind: "agent_run_decision", run_id: RUN, decision_id: id("113") } } }));
  const server: Server = fakeServer({ [RUN_READ]: [ok(WORKING), ok(REVISED)],
    [WATCH]: [held(() => server), held(() => server)], [PROPOSAL_READ]: [source.answer] });
  const { state } = await mount(server);
  await send(server, WORKING);
  await end(server);
  const reading = [RUN_READ, WATCH, PROPOSAL_READ].map(server.count);

  await act(async () => { source.release(); });
  await settle();
  await send(server, DONE);

  expect({ reading, requests: [RUN_READ, WATCH, PROPOSAL_READ].map(server.count), state: state(),
    unexpected: server.unexpected }).toEqual({ reading: [2, 1, 1], requests: [2, 2, 1],
    state: { working: false, result: ANSWER, status: [] }, unexpected: [] });
});

// The answer of a read of `刷新` that started before an event shows an older state of the Run.
it.each([
  ["the end of the Run", ok(WORKING), DONE, { working: false, result: ANSWER, status: [] }],
  ["a newer Run Preview", ok(runRead("claimed", { run_preview: { answer_text: "Older text" } } as
    Partial<GetAgentRunResponse>)), runRead("claimed", { run_preview: { answer_text: "Newer, longer text" } } as
    Partial<GetAgentRunResponse>), { working: true, result: "Newer, longer text", status: [] }],
] as const)("keeps %s of an event when the answer of `刷新` that started before the event comes later",
  async (_, answer, event, shown) => {
    const check = waiting(answer);
    const server: Server = fakeServer({ [RUN_READ]: [ok(WORKING), check.answer], [WATCH]: [held(() => server)] });
    const { state, check: press } = await mount(server);
    await press();

    await send(server, event);
    await act(async () => { check.release(); });
    await settle();

    expect({ requests: server.requests, state: state(), open: server.watch.open, unexpected: server.unexpected })
      .toEqual({ requests: [RUN_READ, WATCH, RUN_READ], state: shown, open: shown.working ? 1 : 0, unexpected: [] });
  });

it.each([
  ["after a Run Watch that gave an event, and opens no Run Watch when it finds the Run settled", ok(DONE),
    async (server: Server) => { await send(server, WORKING); await end(server); }, [],
    { working: false, result: ANSWER, status: [] }],
  ["after P1, and its answer clears P1", ok(PREVIEW), async (server: Server) => { await end(server); await advance(1_000); },
    [P1], { working: true, result: SEARCHED, status: [] }],
] as const)("sends one Run read for `刷新` during the read of the recovery %s, also when the browser storage refuses "
  + "the record", async (_, answer, lose, before, shown) => {
  const recovery = waiting(answer);
  const server: Server = fakeServer({ [RUN_READ]: [ok(WORKING), recovery.answer],
    [WATCH]: [held(() => server), held(() => server)] });
  const { state, check } = await mount(server);
  await lose(server);
  const refusal = refuseStorage();
  await check();
  const reading = { requests: [...server.requests], status: state().status };

  await act(async () => { recovery.release(); });
  await settle();

  expect({ reading, refused: refusal.mock.calls.length > 0, requests: server.requests, state: state(),
    open: server.watch.open, unexpected: server.unexpected }).toEqual({
    reading: { requests: [RUN_READ, WATCH, RUN_READ], status: before }, refused: true,
    requests: shown.working ? [RUN_READ, WATCH, RUN_READ, WATCH] : [RUN_READ, WATCH, RUN_READ], state: shown,
    open: shown.working ? 1 : 0, unexpected: [] });
});

it("stops the follow when the read of `刷新` gets the status 401, and shows only the sentence of the stop",
  async () => {
    const server: Server = fakeServer({ [RUN_READ]: [ok(WORKING), problem(401, "authentication_required")],
      [WATCH]: [held(() => server)] });
    const { state, check } = await mount(server);

    await check();
    const closed = server.watch.last.closed;
    await advance(60_000);
    await check();

    expect({ requests: server.requests, state: state(), closed, unexpected: server.unexpected }).toEqual({
      requests: [RUN_READ, WATCH, RUN_READ], state: { working: true, result: null, status: [P2] }, closed: true,
      unexpected: [] });
  });

it("takes the answer of the open read of `刷新` for the recovery when the Run Watch ends during that read", async () => {
  const check = waiting(ok(WORKING));
  const server: Server = fakeServer({ [RUN_READ]: [ok(WORKING), check.answer],
    [WATCH]: [held(() => server), held(() => server)] });
  const { check: press } = await mount(server);
  await send(server, WORKING);
  await press();

  await end(server);
  await act(async () => { check.release(); });
  await settle();

  expect({ requests: server.requests, open: server.watch.open, unexpected: server.unexpected }).toEqual({
    requests: [RUN_READ, WATCH, RUN_READ, WATCH], open: 1, unexpected: [] });
});

it("treats a read of the recovery that gives another Run as a read with no answer: P1, and the read again after 1 s",
  async () => {
    const server: Server = fakeServer({ [RUN_READ]: [ok(WORKING), ok({ ...DONE, run_id: id("102") }), ok(WORKING)],
      [WATCH]: [held(() => server), held(() => server)] });
    const { state } = await mount(server);
    await send(server, WORKING);

    await end(server);
    const lost = { requests: [...server.requests], state: state() };
    await advance(1_000);

    expect({ lost, requests: server.requests, state: state(), unexpected: server.unexpected }).toEqual({
      lost: { requests: [RUN_READ, WATCH, RUN_READ], state: { working: true, result: null, status: [P1] } },
      requests: [RUN_READ, WATCH, RUN_READ, RUN_READ, WATCH], state: { working: true, result: null, status: [] },
      unexpected: [] });
  });

// A Proposal read clears no failure sentence: only a later answer of the Run that the panel applies clears it.
// A Proposal read clears no failure sentence: only a later answer of the Run that the panel applies clears it.
it.each([
  ["P2 after the stop", [problem(401, "authentication_required")], (server: Server) => end(server), [P2]],
  ["P1 in the wait of the recovery", [problem(503, "project_store_unavailable")], (server: Server) => end(server), [P1]],
  ["P1 while the read of the recovery is open", [problem(503, "project_store_unavailable"), NEVER],
    async (server: Server) => { await end(server); await advance(1_000); }, [P1]],
  ["no sentence while the Run Watch is open", [], (server: Server) => send(server, WORKING), []],
  ["no sentence after the Run settled", [], (server: Server) => send(server, DONE), []],
] as const)("keeps %s when the Proposal read of an earlier event ends after it", async (_, reads, step, sentence) => {
  const source = waiting(ok({ ...proposalFixture, project_scope: scope, proposal: { ...proposalFixture.proposal,
    proposal_id: PROPOSAL, source: { kind: "agent_run_decision", run_id: RUN, decision_id: id("113") } } }));
  const server: Server = fakeServer({ [RUN_READ]: [ok(WORKING), ...reads], [WATCH]: [held(() => server)],
    [PROPOSAL_READ]: [source.answer] });
  const { state } = await mount(server);
  await send(server, REVISED);
  await step(server);
  const before = state();

  await act(async () => { source.release(); });
  await settle();

  expect({ before: before.status, state: state(), requests: server.requests, unexpected: server.unexpected }).toEqual({
    before: sentence, state: { ...before, status: sentence },
    requests: [RUN_READ, WATCH, PROPOSAL_READ, ...reads.map(() => RUN_READ)], unexpected: [] });
});

it("shows P1 when the read of `刷新` gets no answer while the Run Watch is open, keeps the Run Watch, and the next "
  + "event clears P1", async () => {
  const server: Server = fakeServer({ [RUN_READ]: [ok(WORKING), problem(503, "project_store_unavailable")],
    [WATCH]: [held(() => server)] });
  const { state, check } = await mount(server);
  await check();
  const failed = { status: state().status, open: server.watch.open };

  await send(server, PREVIEW);

  expect({ failed, state: state(), requests: server.requests, unexpected: server.unexpected }).toEqual({
    failed: { status: [P1], open: 1 }, state: { working: true, result: SEARCHED, status: [] },
    requests: [RUN_READ, WATCH, RUN_READ], unexpected: [] });
});

it("takes the answer of `刷新` in the wait of the recovery, also when the browser storage refuses the record, and "
  + "reads the Run again after the wait", async () => {
  const server: Server = fakeServer({ [RUN_READ]: [ok(WORKING), ok(PREVIEW), ok(WORKING)],
    [WATCH]: [held(() => server), held(() => server)] });
  const { state, check } = await mount(server);
  await end(server);
  const refusal = refuseStorage();

  await check();
  const checked = { state: state(), requests: [...server.requests] };
  await advance(1_000);

  expect({ checked, refused: refusal.mock.calls.length > 0, requests: server.requests, open: server.watch.open,
    unexpected: server.unexpected }).toEqual({
    checked: { state: { working: true, result: SEARCHED, status: [] }, requests: [RUN_READ, WATCH, RUN_READ] },
    refused: true, requests: [RUN_READ, WATCH, RUN_READ, RUN_READ, WATCH], open: 1, unexpected: [] });
});

// A read of `刷新` can start while an open waits for its answer. When the open fails with the status 401, the answer of
// that read comes after the stop.
it.each([
  ["a Run that works changes nothing", ok(WORKING), false, { working: true, result: null, status: [P2] }],
  ["the settled Run shows it", ok(DONE), true, { working: false, result: ANSWER, status: [] }],
  ["no answer keeps the sentence of the stop", problem(503, "project_store_unavailable"), false,
    { working: true, result: null, status: [P2] }],
] as const)("after a stop, the answer of a read of `刷新` that started before it with %s, also when the browser storage "
  + "refuses the record", async (_, answer, saves, shown) => {
  const check = waiting(answer);
  const open = waiting(problem(401, "authentication_required"));
  const server: Server = fakeServer({ [RUN_READ]: [ok(WORKING), ok(WORKING), check.answer],
    [WATCH]: [held(() => server), open.answer] });
  const { state, check: press } = await mount(server);
  await send(server, WORKING);
  await end(server);
  await press();
  await act(async () => { open.release(); });
  await settle();
  const stopped = state();
  const refusal = refuseStorage();

  await act(async () => { check.release(); });
  await settle();
  await advance(60_000);

  expect({ stopped, state: state(), refused: refusal.mock.calls.length > 0 || !saves,
    requests: server.requests, unexpected: server.unexpected }).toEqual({
    stopped: { working: true, result: null, status: [P2] }, state: shown, refused: true,
    requests: [RUN_READ, WATCH, RUN_READ, WATCH, RUN_READ], unexpected: [] });
});

// After a stop, the panel sends no request in the next 60 s. After P1, it waits 1 s for the recovery.
it.each([
  ...STOPS.map(([name, failure, sentence]) => [name, failure, sentence, 60_000] as const),
  ["the status 503 gives P1", problem(503, "project_store_unavailable"), P1, 999],
] as const)("for the Run read at the mount, %s, also after the refusal of the Conversation of the address, and the "
  + "panel opens no Run Watch", async (_, failure, sentence, wait) => {
  const server: Server = fakeServer({ [RUN_READ]: [failure] });
  const { state } = await mount(server, id("141"));

  await advance(wait);

  expect({ requests: server.requests, status: state().status, unexpected: server.unexpected }).toEqual({
    requests: [RUN_READ], status: [sentence], unexpected: [] });
});

it.each([
  ["of another Run changes nothing", { ...DONE, run_id: id("102") }, { working: true, result: null, status: [] }],
  ["that shows the Run settled closes the Run Watch", DONE, { working: false, result: ANSWER, status: [] }],
] as const)("an event %s", async (_, event, shown) => {
  const server: Server = fakeServer({ [RUN_READ]: [ok(WORKING)], [WATCH]: [held(() => server)] });
  const { state } = await mount(server);

  await send(server, event);

  expect({ state: state(), closed: server.watch.last.closed, unexpected: server.unexpected }).toEqual({
    state: shown, closed: !shown.working, unexpected: [] });
});

it("closes the Run Watch at `pagehide`, sends nothing while the page is hidden, and does the recovery at `pageshow`",
  async () => {
    const server: Server = fakeServer({ [RUN_READ]: [ok(WORKING), ok(WORKING)],
      [WATCH]: [held(() => server), held(() => server)] });
    await mount(server);
    await send(server, WORKING);

    await act(async () => { globalThis.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })); });
    await advance(60_000);
    const hidden = { requests: server.requests.length, closed: server.watch.last.closed };
    await act(async () => { globalThis.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })); });
    await settle();

    expect({ hidden, requests: server.requests, open: server.watch.open, unexpected: server.unexpected }).toEqual({
      hidden: { requests: 2, closed: true }, requests: [RUN_READ, WATCH, RUN_READ, WATCH], open: 1, unexpected: [] });
  });
