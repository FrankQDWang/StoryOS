import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import challengeFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-project-command-challenge.json";
import createFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-agent-run.json";
import listFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-project-conversations.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import sourcesFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-research-sources.json";
import treeFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-manuscript-tree.json";
import type { CreateAgentRunRequest } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { addDraftReferences } from "../../src/selection-reference-draft.ts";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { openPanelHost } from "./assistant-panel-harness.ts";
import { runWatchFake } from "./run-watch-fake.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, REVISION, jsonResponse } from "./scenario.ts";

// The requests of one send of the writing assistant (#2059).
const scope = { owner_user_id: OWNER, project_id: PROJECT };
const P = `/api/v1/projects/${PROJECT}`;
const ASSISTANCE = `GET ${P}/assistance`;
const SKILLS = `GET ${P}/skills`;
const TREE = `GET ${P}/manuscript/tree`;
const CHALLENGE = `POST ${P}/anti-forgery-challenges`;
const CREATE = `POST ${P}/agent-runs`;
const RUN = `GET ${P}/agent-runs/${createFixture.effect.run_id}`;
const ACTIVITY = `GET ${P}/activity`;
const MESSAGE = "Help with this passage.";
const UNAVAILABLE = "写作助手当前不可用。你仍可以直接写作。";

const assistance = (availability: string) => jsonResponse({ ...assistanceFixture, project_scope: scope,
  assistance: { ...assistanceFixture.assistance, availability } });
// As the Server answers: the Project and the correlation ID of the request.
const admission = (init: RequestInit | undefined) => jsonResponse({ ...createFixture, project_scope: scope,
  correlation_id: (JSON.parse(String(init?.body)) as CreateAgentRunRequest).create_agent_run_input.correlation_id,
  project: { ...createFixture.project, project_id: PROJECT,
    open: { kind: "current_chapter", current_chapter_id: CHAPTER } } }, 202);
const problem = (code: string, status: number) => jsonResponse({ schema_id: "storyos.problem.v1", code,
  message: "The request was refused." }, status);

let cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const step of cleanup.reverse()) await step();
  cleanup = [];
});

/** After an answer, the panel takes its steps in microtasks, and one later task comes after the last of them. */
const drained = () => act(() => new Promise<void>((resolve) => {
  const channel = new MessageChannel();
  channel.port1.onmessage = () => {
    channel.port1.close();
    resolve();
  };
  channel.port2.postMessage(undefined);
}));

/**
 * Opens the panel with one selection reference on a fake Server, and forgets the requests of the open. `answers`
 * replaces the answer of a later request, and the fake holds the answer of each later request of `held` until `release`.
 */
async function openPanel({ answers = {}, held = [] }: {
  answers?: Record<string, (init: RequestInit | undefined, url: URL) => Response | undefined>;
  held?: string[] } = {}) {
  const requests: string[] = [];
  const unexpected: string[] = [];
  // The held requests of each route, in the order of the requests.
  const releases = new Map<string, Array<() => void>>();
  // The routes whose answer the panel read.
  const read = new Set<string>();
  const timers: Array<{ callback: () => void; timeout: number; cleared: boolean }> = [];
  let opened = false;
  const watch = runWatchFake();
  const routes: Record<string, (init: RequestInit | undefined, url: URL) => Response> = {
    [ASSISTANCE]: () => assistance("available"),
    [SKILLS]: () => jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] }),
    [TREE]: () => jsonResponse({ ...treeFixture, project_scope: scope,
      snapshot: { ...treeFixture.snapshot, project_scope: scope } }),
    [CHALLENGE]: () => jsonResponse(challengeFixture),
    [CREATE]: admission,
    // The admitted Run of the fake stays queued.
    [RUN]: () => jsonResponse({ ...agentRunFixture, project_scope: scope, run_id: createFixture.effect.run_id }),
    [`${RUN}/watch`]: (init) => watch.answer(init),
  };
  // After the open, the panel reads the assistance and the Skills only when the test gives an answer for it.
  const served = (route: string) => answers[route] !== undefined && opened ? answers[route]
    : opened && (route === ASSISTANCE || route === SKILLS) ? undefined : routes[route];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const route = `${init?.method ?? "GET"} ${url.pathname}`;
    requests.push(route);
    const answer = served(route);
    if (answer === undefined) {
      unexpected.push(route);
      throw new TypeError(`unexpected request ${route}`);
    }
    if (opened && held.includes(route)) {
      await new Promise<void>((resolve) => { releases.set(route, [...releases.get(route) ?? [], resolve]); });
    }
    // An answer refuses a request whose query is not the exact target of the test.
    const response = answer(init, url);
    if (response === undefined) {
      unexpected.push(`${route}${url.search}`);
      throw new TypeError(`unexpected request ${route}${url.search}`);
    }
    const text = response.text.bind(response);
    response.text = async () => {
      const body = await text();
      read.add(route);
      return body;
    };
    return response;
  };
  const panelHost = openPanelHost();
  const { host } = panelHost;
  cleanup.push(async () => {
    await panelHost.close();
    expect({ unexpected, open: watch.open }).toEqual({ unexpected: [], open: 0 });
  });
  addDraftReferences(scope, [{ moved: false,
    reference: { kind: "chapter_text", chapter_id: CHAPTER, base_authoritative_revision_id: REVISION,
      coordinate_profile: "storyos.editor.utf16-code-unit.v1",
      start: { manuscript_block_id: BLOCK, offset: 0 }, end: { manuscript_block_id: BLOCK, offset: 4 } },
    label: { chapter: "第 1 章 渡口", part: { kind: "paragraphs", first: 1, last: 1 } } }]);
  const element = createElement(WritingAssistantPanel, {
      collapsed: false,
      context: { scope, chapterId: CHAPTER, canSubmit: true, baseUrl: location.origin, fetchImpl, cryptoImpl: crypto },
      challengeTimers: {
        setTimeoutImpl: (callback, timeout) => timers.push({ callback, timeout, cleared: false }) - 1,
        clearTimeoutImpl: (timer) => { if (typeof timer === "number" && timers[timer]) timers[timer].cleared = true; },
      },
    });
  await act(async () => { panelHost.root.render(element); });
  const shown = () => host.querySelector("[data-writing-assistant]")!;
  await expect.poll(() => [shown().getAttribute("data-assistant-availability"), requests.includes(SKILLS)])
    .toEqual(["available", true]);
  requests.length = 0;
  read.clear();
  opened = true;
  return {
    requests, timers, watch,
    send: async () => {
      await userEvent.type(host.querySelector("textarea")!, MESSAGE);
      await userEvent.click(host.querySelector("button.send-button")!);
    },
    isHeld: (route: string, count = 1) => (releases.get(route)?.length ?? 0) >= count,
    /** Presses `刷新` when the panel shows it. */
    refresh: async () => {
      await expect.poll(() => host.querySelector("[data-assistant-inspect]")).not.toBeNull();
      await act(async () => { host.querySelector<HTMLButtonElement>("[data-assistant-inspect]")!.click(); });
    },
    /** Gives the answer of the first held request of `route`, or of the last. A later request is held again. */
    release: async (route: string, which: "first" | "last" = "first") => {
      const queue = releases.get(route)!;
      const resolve = which === "first" ? queue.shift()! : queue.pop()!;
      await act(async () => { resolve(); });
    },
    /** Waits until the panel read the answer of `route` and took each step that follows it. */
    handled: async (route: string) => {
      await expect.poll(() => read.has(route)).toBe(true);
      await drained();
    },
    /** The Snapshot of the stored request record. */
    recorded: () => (JSON.parse(sessionStorage.getItem(`prose_request:${OWNER}:${PROJECT}`) ?? "{}") as {
      snapshotId?: string }).snapshotId,
    /** Ends the panel and mounts it again on the same storage, as when the author opens the Project again. */
    remount: async () => {
      await panelHost.reload();
      await act(async () => { panelHost.root.render(element); });
    },
    view: () => ({
      availability: shown().getAttribute("data-assistant-availability"),
      dispatch: shown().getAttribute("data-assistant-dispatch"),
      text: host.querySelector("textarea")!.value,
      references: host.querySelectorAll("[data-selection-reference-label]").length,
      exchange: host.querySelector("[data-assistant-current-run]") !== null,
      status: host.querySelector("[role=status]")?.textContent ?? null,
    }),
  };
}

it("sends the tree read and the Challenge request, then the command, then the Run read and the Run Watch, and no "
  + "assistance read", async () => {
    const panel = await openPanel();
    await panel.send();
    await expect.poll(() => panel.view().dispatch).toBe("queued");
    await expect.poll(() => panel.requests.length).toBe(5);

    expect({ pair: panel.requests.slice(0, 2).sort(), rest: panel.requests.slice(2) })
      .toEqual({ pair: [TREE, CHALLENGE].sort(), rest: [CREATE, RUN, `${RUN}/watch`] });
  });

// ADR 0112: a Run read after the send that gets no answer gives P1, and the panel reads again after 1 s. The
// status 401 gives P2, and the panel sends no more request for the Run.
it.each([
  ["no answer, waits 1 s, and then reads the Run again", () => { throw new TypeError("Failed to fetch"); }, 1_000,
    [CREATE, RUN, RUN], "无法确认请求结果，请稍后检查。"],
  ["the status 401, shows P2 and sends no more request for the Run", () => problem("authentication_required", 401),
    60_000, [CREATE, RUN], "登录状态已过期，请刷新页面。"],
] as const)("after a Run read after the send that gets %s", async (_, answer, later, requests, status) => {
  const panel = await openPanel({ answers: { [RUN]: answer }, held: [CREATE] });
  await panel.send();
  await expect.poll(() => panel.isHeld(CREATE)).toBe(true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  cleanup.push(async () => { vi.useRealTimers(); });

  await panel.release(CREATE);
  await drained();
  const shown = [...panel.requests];
  await act(async () => { vi.advanceTimersByTime(999); });
  await drained();
  const early = [...panel.requests];
  await act(async () => { vi.advanceTimersByTime(later - 999); });
  await drained();

  expect({ shown: shown.slice(2), early: early.slice(2), later: panel.requests.slice(2), status: panel.view().status })
    .toEqual({ shown: [CREATE, RUN], early: [CREATE, RUN], later: requests, status });
});

const WATCH = `${RUN}/watch`;
const SOURCES = `${RUN}/research-sources`;
const P1 = "无法确认请求结果，请稍后检查。";
const P2 = "登录状态已过期，请刷新页面。";
const stream = (body: string) => () => new Response(body, { headers: { "content-type": "text/event-stream" } });
/** The Activity of the admitted Run of the stored request. */
const found = () => stream(`data: ${JSON.stringify({ event_kind: "agent_run_created", project_scope: scope,
  correlation_id: (JSON.parse(sessionStorage.getItem(`prose_request:${OWNER}:${PROJECT}`)!) as { correlationId: string })
    .correlationId, payload: { run_id: createFixture.effect.run_id } })}\n\n`)();
type Panel = Awaited<ReturnType<typeof openPanel>>;
/** Presses `刷新`, and waits until `value` of the panel is `expected`. */
const refreshed = (value: (panel: Panel) => unknown, expected: unknown) => async (panel: Panel) => {
  await panel.refresh();
  await expect.poll(() => value(panel)).toBe(expected);
};
/** The answers and holds of each step, the steps before the admission, and the steps after it. */
const STEPS: Record<string, { answers?: Record<string, () => Response>; held?: string[];
  before?: (panel: Panel) => Promise<void>; after?: (panel: Panel) => Promise<unknown> }> = {
  idle: {},
  search: { answers: { [ACTIVITY]: stream("") }, held: [ACTIVITY],
    before: refreshed((panel) => panel.isHeld(ACTIVITY), true), after: (panel) => panel.release(ACTIVITY) },
  read: { answers: { [ACTIVITY]: found }, held: [RUN], before: refreshed((panel) => panel.isHeld(RUN), true),
    after: (panel) => panel.release(RUN) },
  open: { answers: { [ACTIVITY]: found }, before: refreshed((panel) => panel.watch.open, 1) },
  watch: { answers: { [ACTIVITY]: found }, before: async (panel) => {
    await refreshed(() => panel.watch.open, 1)(panel);
    await act(async () => { panel.watch.last.send({ ...agentRunFixture, project_scope: scope,
      run_id: createFixture.effect.run_id }); });
    await expect.poll(() => panel.watch.last.read).toBe(true);
  } },
  settled: { answers: { [ACTIVITY]: found, [RUN]: () => jsonResponse({ ...agentRunFixture, project_scope: scope,
    run_id: createFixture.effect.run_id, status: "completed" }), [SOURCES]: () => problem("resource_unavailable", 404) },
  before: refreshed((panel) => panel.requests.includes(SOURCES), true) },
  wait: { answers: { [ACTIVITY]: () => problem("project_store_unavailable", 503) },
    before: refreshed((panel) => panel.view().status, P1) },
  stop: { answers: { [ACTIVITY]: () => problem("authentication_required", 401) },
    before: refreshed((panel) => panel.view().status, P2) },
};

// The decision after review round 3: the send starts the follow, and its admission is a request for a read in the step
// of the follow. An admission starts no second read and no second Run Watch for a Run that the follow has. A send with
// no answer shows P1 only while the panel has no answer of its Run.
it.each([
  ["idle", false, [CREATE, RUN, WATCH], null, 1],
  ["search", false, [CREATE, ACTIVITY, RUN, WATCH], null, 1],
  ["read", false, [CREATE, ACTIVITY, RUN, WATCH], null, 1],
  ["open", false, [CREATE, ACTIVITY, RUN, WATCH], null, 1],
  ["watch", false, [CREATE, ACTIVITY, RUN, WATCH], null, 1],
  ["settled", false, [CREATE, ACTIVITY, RUN, SOURCES], null, 0],
  ["settled", true, [CREATE, ACTIVITY, RUN, SOURCES], null, 0],
  ["wait", false, [CREATE, ACTIVITY, RUN, WATCH], null, 1],
  ["stop", false, [CREATE, ACTIVITY], P2, 0],
] as const)("step × admission: %s, the acknowledgement lost: %s", async (step, lost, requests, status, open) => {
  const { answers = {}, held = [], before, after } = STEPS[step]!;
  const panel = await openPanel({ held: [CREATE, ...held], answers: { ...answers,
    ...lost ? { [CREATE]: () => { throw new TypeError("Failed to fetch"); } } : {} } });
  await panel.send();
  await expect.poll(() => panel.isHeld(CREATE)).toBe(true);
  await before?.(panel);

  await panel.release(CREATE);
  await drained();
  await after?.(panel);
  await expect.poll(() => panel.requests.slice(2)).toEqual(requests);
  await drained();

  expect({ requests: panel.requests.slice(2), open: panel.watch.open, status: panel.view().status })
    .toEqual({ requests, open, status });
});

it("opens the tree read and the Challenge request at the same time", async () => {
  const panel = await openPanel({ held: [TREE, CHALLENGE] });
  await panel.send();

  await expect.poll(() => [panel.isHeld(TREE), panel.isHeld(CHALLENGE)]).toEqual([true, true]);
  await panel.release(CHALLENGE);
  await panel.release(TREE);
  await expect.poll(() => panel.view().dispatch).toBe("queued");
});

it("sends the command only after the tree answer, with the Snapshot of that tree in the request record", async () => {
  const panel = await openPanel({ held: [TREE] });
  await panel.send();
  await panel.handled(CHALLENGE);
  const held = { requests: [...panel.requests].sort(), recorded: panel.recorded(), view: panel.view() };
  await panel.release(TREE);
  await expect.poll(() => panel.view().dispatch).toBe("queued");

  expect({ held, sent: panel.requests.filter((route) => route === CREATE).length, recorded: panel.recorded() }).toEqual({
    held: { requests: [TREE, CHALLENGE].sort(), recorded: undefined, view: { availability: "available",
      dispatch: "sending", text: MESSAGE, references: 1, exchange: false, status: null } },
    sent: 1,
    recorded: treeFixture.snapshot.snapshot_id,
  });
});

const FAILED = { availability: "available", dispatch: "idle", text: MESSAGE, references: 1, exchange: false,
  status: "无法提交请求，请稍后再试。" };

it("ends the send when the tree read fails before the Challenge answer, and sends no command after that answer",
  async () => {
    const panel = await openPanel({ answers: { [TREE]: () => problem("project_store_unavailable", 503) },
      held: [CHALLENGE] });
    await panel.send();
    await expect.poll(panel.view).toEqual(FAILED);
    const held = panel.isHeld(CHALLENGE);
    await panel.release(CHALLENGE);
    await panel.handled(CHALLENGE);

    expect({ held, requests: [...panel.requests].sort(), view: panel.view() })
      .toEqual({ held: true, requests: [TREE, CHALLENGE].sort(), view: FAILED });
  });

it("ends the send and its Challenge rate-limit wait when the tree read fails during that wait", async () => {
  const panel = await openPanel({ held: [TREE], answers: { [TREE]: () => problem("project_store_unavailable", 503),
    [CHALLENGE]: () => new Response(JSON.stringify({ schema_id: "storyos.problem.v1", code: "challenge_rate_limited",
      message: "The command challenge rate limit is exceeded." }),
    { status: 429, headers: { "content-type": "application/json", "retry-after": "38" } }) } });
  await panel.send();
  await expect.poll(() => panel.timers.map((timer) => timer.timeout)).toEqual([38_000]);
  await panel.release(TREE);
  await expect.poll(panel.view).toEqual(FAILED);
  // The timer callback of a cleared wait does nothing.
  panel.timers[0]!.callback();
  await drained();

  expect({ cleared: panel.timers.map((timer) => timer.cleared), requests: [...panel.requests].sort() })
    .toEqual({ cleared: [true], requests: [TREE, CHALLENGE].sort() });
});

it.each([
  ["gives an assistance that is not available", () => assistance("unavailable")],
  // The deployment offers no destination (ADR 0048).
  ["fails", () => problem("resource_unavailable", 404)],
])("reads the assistance one time and shows it as unavailable after the refusal `assistance_unavailable` when the read"
  + " %s", async (_case, read) => {
  const panel = await openPanel({ answers: { [CREATE]: () => problem("assistance_unavailable", 422),
    [ASSISTANCE]: read }, held: [ASSISTANCE] });
  await panel.send();
  await expect.poll(() => panel.isHeld(ASSISTANCE)).toBe(true);
  await drained();
  // The send ends with the read, so the next send has the current state.
  const reading = panel.view();
  await panel.release(ASSISTANCE);
  await expect.poll(() => panel.view().dispatch).toBe("idle");

  expect({ reading, pair: panel.requests.slice(0, 2).sort(), rest: panel.requests.slice(2), view: panel.view() }).toEqual({
    reading: { availability: "available", dispatch: "sending", text: MESSAGE, references: 1, exchange: false,
      status: UNAVAILABLE },
    pair: [TREE, CHALLENGE].sort(),
    rest: [CREATE, ASSISTANCE],
    view: { availability: "unavailable", dispatch: "idle", text: MESSAGE, references: 1, exchange: false,
      status: UNAVAILABLE },
  });
});

// #2155: the late refusal of a send of an ended panel goes to the panel that the author opened again for the Project.
/**
 * The first send is admitted and completes. The command of the second send is held, and the panel ends and mounts
 * again on the same storage, as when the author opens the Project again. `refusal` answers the second command.
 */
async function openedAgain(refusal: () => Response, { answers = {}, held = [] }: {
  answers?: Record<string, (init: RequestInit | undefined, url: URL) => Response | undefined>; held?: string[] } = {}) {
  let creates = 0;
  const panel: Panel = await openPanel({ held: [CREATE, ...held], answers: {
    [CREATE]: (init) => (creates += 1) > 1 ? refusal() : admission(init),
    [RUN]: () => jsonResponse({ ...agentRunFixture, project_scope: scope, run_id: createFixture.effect.run_id,
      status: "completed" }),
    // Only the search of the record of the second send.
    [ACTIVITY]: (_, url) => url.search === `?snapshot_id=${panel.recorded()}&protocol_release=storyos.public.release.1`
      ? stream("")() : undefined,
    [`${RUN}/research-sources`]: () => jsonResponse({ ...sourcesFixture, project_scope: scope,
      run_id: createFixture.effect.run_id, snapshots: [], gaps: [], unknown_calls: [] }),
    [ASSISTANCE]: () => assistance("available"),
    [SKILLS]: () => jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] }), ...answers } });
  await panel.send();
  await expect.poll(() => panel.isHeld(CREATE)).toBe(true);
  await panel.release(CREATE);
  await expect.poll(() => panel.view().dispatch).toBe("completed");
  await userEvent.type(document.querySelector("textarea")!, "Again.");
  await userEvent.click(document.querySelector("button.send-button")!);
  await expect.poll(() => panel.isHeld(CREATE)).toBe(true);
  await panel.remount();
  await expect.poll(() => panel.view().status).toBe("请求结果仍待确认。你可以再点“刷新”，或开始新对话。");
  return panel;
}
const lastMessage = () => [...document.querySelectorAll(".assistant-author-message")].at(-1)?.textContent;
const sendEnabled = () => !document.querySelector<HTMLButtonElement>("button.send-button")!.disabled;

it("shows the earlier exchange and the refusal sentence when a refusal comes after the panel of the Project opened "
  + "again, and the author can send", async () => {
  const panel = await openedAgain(() => problem("conversation_busy", 422));
  const reopened = { ...panel.view(), message: lastMessage() };
  const asked = panel.requests.length;
  await panel.release(CREATE);
  await expect.poll(() => panel.view().dispatch).toBe("completed");
  // The panel that opened again reads the assistance after the refusal, as the panel of the send does.
  await expect.poll(() => panel.requests.slice(asked)).toEqual([ASSISTANCE]);
  const refused = { ...panel.view(), message: lastMessage() };
  await userEvent.type(document.querySelector("textarea")!, "Next.");

  expect({ reopened, refused, enabled: sendEnabled() }).toEqual({
    reopened: { availability: "available", dispatch: "uncertain", text: "", references: 0, exchange: true,
      status: "请求结果仍待确认。你可以再点“刷新”，或开始新对话。", message: "Again." },
    refused: { availability: "available", dispatch: "completed", text: "", references: 0, exchange: true,
      status: "本次请求未被接收。请检查当前章节和写作助手状态。", message: MESSAGE },
    enabled: true,
  });
});

// The first assistance read of the panel that opened again is held. The refusal reads the assistance again, and that
// read is held too. The answer of a read shows only when no later read is open and no later read gave an answer. A
// failed read gives no answer, apart from a failed read after an `assistance_unavailable` refusal (#2155).
it.each([
  ["(a) the first read answers first, then the read of a command refusal answers unavailable", "conversation_busy",
    "first", "unavailable", "unavailable", "本次请求未被接收。请检查当前章节和写作助手状态。", false],
  ["(b) the first read answers first, then the read of a command refusal fails", "conversation_busy", "first",
    "fails", "available", "本次请求未被接收。请检查当前章节和写作助手状态。", true],
  ["(c) the first read answers first, then the read of an `assistance_unavailable` refusal fails",
    "assistance_unavailable", "first", "fails", "unavailable", "写作助手当前不可用。你仍可以直接写作。", false],
  ["(d) the read of a command refusal answers unavailable first, then the first read", "conversation_busy", "last",
    "unavailable", "unavailable", "本次请求未被接收。请检查当前章节和写作助手状态。", false],
] as const)("shows the assistance by the order of the reads when %s", async (_, code, order, reread, availability,
  status, enabled) => {
  // The answer of each read, by the order of the start.
  const answers = { first: assistance("available"),
    last: reread === "fails" ? problem("unavailable", 503) : assistance("unavailable") };
  let given: "first" | "last" = order;
  const panel = await openedAgain(() => problem(code, 422),
    { held: [ASSISTANCE], answers: { [ASSISTANCE]: () => answers[given] } });
  await expect.poll(() => panel.isHeld(ASSISTANCE)).toBe(true);
  await panel.release(CREATE);
  await expect.poll(() => panel.isHeld(ASSISTANCE, 2)).toBe(true);
  await userEvent.type(document.querySelector("textarea")!, "Next.");
  const before = { availability: panel.view().availability, enabled: sendEnabled() };

  await panel.release(ASSISTANCE, order);
  await drained();
  // While the read that started later is open, the page keeps its state.
  const between = { availability: panel.view().availability, enabled: sendEnabled() };
  given = order === "first" ? "last" : "first";
  await panel.release(ASSISTANCE, "first");
  await drained();

  expect({ between, availability: panel.view().availability, status: panel.view().status, enabled: sendEnabled() })
    .toEqual({ between: order === "first" ? before : { availability: "unavailable", enabled: false }, availability,
      status, enabled });
});

// #2177: a send whose command does not arrive. `刷新` finds no Run, and the author leaves the record with `新对话`. The
// composer still holds the message and its reference, because only an admission clears them, and the author sends it
// again. Each send has one command.
it("lets the author leave a send whose command got no answer after `刷新` found no Run, and send a new message",
  async () => {
    const commands: unknown[] = [];
    const panel: Panel = await openPanel({ answers: {
      [CREATE]: (init) => {
        commands.push((JSON.parse(String(init?.body)) as CreateAgentRunRequest).create_agent_run_input.conversation);
        if (commands.length === 1) throw new TypeError("Failed to fetch");
        return admission(init);
      },
      [ACTIVITY]: (_, url) => url.search === `?snapshot_id=${panel.recorded()}&protocol_release=storyos.public.release.1`
        ? stream("")() : undefined,
      [`GET ${P}/conversations`]: () => jsonResponse({ ...listFixture, project_scope: scope }) } });
    const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!;
    const exits = () => ({ newConversation: !button("[data-assistant-new-conversation]").disabled,
      history: !button("[data-assistant-conversation-history]").disabled, send: sendEnabled() });
    await panel.send();
    await expect.poll(() => panel.view().status).toBe("无法确认请求结果，请稍后检查。");
    const processing = () => document.querySelector("[data-assistant-run-status]") !== null;
    const lost = { ...panel.view(), message: lastMessage(), exits: exits(), processing: processing() };
    await panel.refresh();
    await expect.poll(() => panel.view().status).toBe("请求结果仍待确认。你可以再点“刷新”，或开始新对话。");
    // The panel says nothing about whether the message of a record with open exits went (#2177).
    const notFound = { ...panel.view(), message: lastMessage(), exits: exits(), processing: processing() };
    // The list of `历史对话` lets the author select a Conversation.
    await userEvent.click(button("[data-assistant-conversation-history]"));
    await expect.poll(() => document.querySelector("[data-assistant-conversation-entry]")).not.toBeNull();
    const listed = !button("[data-assistant-conversation-entry]").disabled;
    await userEvent.click(button("[data-assistant-conversation-history]"));
    await userEvent.click(button("[data-assistant-new-conversation]"));
    const left = { ...panel.view(), message: lastMessage(), send: sendEnabled() };
    await userEvent.click(button("button.send-button"));
    await expect.poll(() => panel.view().dispatch).toBe("queued");

    expect({ lost, notFound, listed, left, commands, sent: panel.requests.filter((route) => route === CREATE
      || route === ACTIVITY), message: lastMessage() }).toEqual({
      lost: { availability: "available", dispatch: "uncertain", text: MESSAGE, references: 1, exchange: true,
        status: "无法确认请求结果，请稍后检查。", message: MESSAGE,
        exits: { newConversation: false, history: false, send: false }, processing: true },
      notFound: { availability: "available", dispatch: "uncertain", text: MESSAGE, references: 1, exchange: true,
        status: "请求结果仍待确认。你可以再点“刷新”，或开始新对话。", message: MESSAGE,
        exits: { newConversation: true, history: true, send: false }, processing: false },
      listed: true,
      left: { availability: "available", dispatch: "idle", text: MESSAGE, references: 1, exchange: false, status: null,
        message: undefined, send: true },
      commands: [{ kind: "new" }, { kind: "new" }], sent: [CREATE, ACTIVITY, CREATE], message: MESSAGE });
  });

// #2177: after a reload, the panel searches again for the record of the send with no answer. The composer has the
// reference of the message from the browser storage, and no text.
it("searches again after a reload for a send whose command got no answer, and keeps only its reference in the "
  + "composer", async () => {
  const panel: Panel = await openPanel({ answers: {
    [CREATE]: () => { throw new TypeError("Failed to fetch"); },
    [ACTIVITY]: (_, url) => url.search === `?snapshot_id=${panel.recorded()}&protocol_release=storyos.public.release.1`
      ? stream("")() : undefined,
    [ASSISTANCE]: () => assistance("available"),
    [SKILLS]: () => jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] }) } });
  await panel.send();
  await expect.poll(() => panel.view().status).toBe("无法确认请求结果，请稍后检查。");
  const asked = panel.requests.length;
  await panel.remount();
  await expect.poll(() => panel.view().status).toBe("请求结果仍待确认。你可以再点“刷新”，或开始新对话。");

  expect({ view: { ...panel.view(), message: lastMessage() }, searched: panel.requests.slice(asked)
    .filter((route) => route === ACTIVITY) }).toEqual({
    view: { availability: "available", dispatch: "uncertain", text: "", references: 1, exchange: true,
      status: "请求结果仍待确认。你可以再点“刷新”，或开始新对话。", message: MESSAGE },
    searched: [ACTIVITY] });
});
