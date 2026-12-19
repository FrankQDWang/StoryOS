import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import challengeFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-project-command-challenge.json";
import conversationFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-conversation.json";
import createFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-agent-run.json";
import listFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-project-conversations.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import sourcesFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-research-sources.json";
import treeFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-manuscript-tree.json";
import { digestCreateAgentRun, RELEASE_1_OPERATIONS }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { CreateAgentRunRequest, SkillCatalogEntry }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_1_PROTOCOL_PROFILE }
  from "../../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { addDraftReferences, clearDraftReferences, draftEntries, selectionReferencesKey }
  from "../../src/selection-reference-draft.ts";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { openPanelHost } from "./assistant-panel-harness.ts";
import { runWatchFake } from "./run-watch-fake.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, REVISION, jsonResponse } from "./scenario.ts";
import { authorCanSend } from "./send-control.ts";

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
async function openPanel({ answers = {}, held = [], skills = [] }: {
  answers?: Record<string, (init: RequestInit | undefined, url: URL) => Response | undefined>;
  held?: string[]; skills?: SkillCatalogEntry[] } = {}) {
  const requests: string[] = [];
  // Each request after the open: its method, its URL, its body, and its command headers.
  const sent: Array<{ method: string; url: string; body: unknown; headers: Record<string, string | null> }> = [];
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
    [SKILLS]: () => jsonResponse({ ...skillsFixture, project_scope: scope, skills }),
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
    const headers = new Headers(init?.headers);
    if (opened) sent.push({ method: init?.method ?? "GET", url: `${url.pathname}${url.search}`,
      body: init?.body === undefined ? null : JSON.parse(String(init.body)) as unknown,
      headers: { key: headers.get("idempotency-key"), antiForgery: headers.get("x-storyos-anti-forgery") } });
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
    requests, sent, timers, watch,
    send: async () => {
      await userEvent.type(host.querySelector("textarea")!, MESSAGE);
      await userEvent.click(host.querySelector("button.send-button")!);
    },
    /** Selects the Skill `SKILL` in the picker, then sends `MESSAGE` with it. */
    sendWithSkill: async () => {
      const field = host.querySelector("textarea")!;
      await userEvent.type(field, "$dia");
      await expect.poll(() => host.querySelector("[data-skill-picker]")).not.toBeNull();
      await userEvent.keyboard("{Enter}");
      await userEvent.type(field, MESSAGE);
      await userEvent.click(host.querySelector("button.send-button")!);
    },
    isHeld: (route: string, count = 1) => (releases.get(route)?.length ?? 0) >= count,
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
    60_000, [CREATE, RUN], "登录状态已过期，请重新加载页面。"],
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
const stream = (body: string) => () => new Response(body, { headers: { "content-type": "text/event-stream" } });
type Panel = Awaited<ReturnType<typeof openPanel>>;

// The decision after review round 3: the send starts the follow, and its admission is a request for a read in the step
// of the follow. An admission starts no second read and no second Run Watch.
it("reads the admitted Run one time and opens one Run Watch at the admission of a send", async () => {
  const panel = await openPanel({ held: [CREATE] });
  await panel.send();
  await expect.poll(() => panel.isHeld(CREATE)).toBe(true);

  await panel.release(CREATE);
  await drained();
  await expect.poll(() => panel.requests.slice(2)).toEqual([CREATE, RUN, WATCH]);
  await drained();

  expect({ requests: panel.requests.slice(2), open: panel.watch.open, status: panel.view().status })
    .toEqual({ requests: [CREATE, RUN, WATCH], open: 1, status: null });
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
    // The exchange shows at the click, before the record exists (ADR 0123).
    held: { requests: [TREE, CHALLENGE].sort(), recorded: undefined, view: { availability: "available",
      dispatch: "sending", text: "", references: 0, exchange: true, status: null } },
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
  const first = stored();
  await userEvent.type(document.querySelector("textarea")!, "Again.");
  await userEvent.click(document.querySelector("button.send-button")!);
  await expect.poll(() => panel.isHeld(CREATE)).toBe(true);
  await panel.remount();
  await expect.poll(() => panel.view().status).toBe("请求结果仍待确认。你可以重新加载页面，或开始新对话。");
  return { ...panel, first };
}
/** The stored request record of the Project. */
const stored = () => JSON.parse(sessionStorage.getItem(`prose_request:${OWNER}:${PROJECT}`) ?? "null") as unknown;
const lastMessage = () => [...document.querySelectorAll(".assistant-author-message")].at(-1)?.textContent;
// The send button shows only when the author can send.
const sendEnabled = () => authorCanSend();

it("shows the earlier exchange and the refusal sentence, and gives the message back, when a refusal comes after the "
  + "panel of the Project opened again, and the author can send", async () => {
  const panel = await openedAgain(() => problem("conversation_busy", 422));
  const reopened = { ...panel.view(), message: lastMessage() };
  await userEvent.type(document.querySelector("textarea")!, "Draft.");
  const asked = panel.requests.length;
  await panel.release(CREATE);
  await expect.poll(() => panel.view().dispatch).toBe("completed");
  // The panel that opened again reads the assistance after the refusal, as the panel of the send does.
  await expect.poll(() => panel.requests.slice(asked)).toEqual([ASSISTANCE]);
  const refused = { ...panel.view(), message: lastMessage() };
  await userEvent.type(document.querySelector("textarea")!, "Next.");

  // The late refusal stores the record of the earlier exchange again, as on `main` (`settleLate`, ADR 0123), and the
  // refused message goes back into the input before the draft, as in the panel of the send (#2408).
  expect({ reopened, refused, enabled: sendEnabled(), stored: stored() }).toEqual({ stored: panel.first,
    reopened: { availability: "available", dispatch: "uncertain", text: "", references: 0, exchange: true,
      status: "请求结果仍待确认。你可以重新加载页面，或开始新对话。", message: "Again." },
    refused: { availability: "available", dispatch: "completed", text: "Again.\nDraft.", references: 0, exchange: true,
      status: "本次请求未被接收。请检查当前章节和写作助手状态。", message: MESSAGE },
    enabled: true,
  });
});

// #2407 (ADR 0137): a late 409 `run_has_following_turn` of a send of an ended panel. The panel that opened again does
// what the panel of the send does: it reads the newest path of the Conversation, and the message goes back.
it("reads the newest path and gives the message back when a late 409 comes after the panel of the Project opened again",
  async () => {
    const conversationId = createFixture.effect.conversation_id;
    const later = "018f0000-0000-7001-8000-000000240e01";
    const LATER_RUN = `GET ${P}/agent-runs/${later}`;
    const decision = { kind: "advisory", decision_id: "018f0000-0000-7001-8000-000000240e02", selected: true,
      text: "Later answer.", continuation: { kind: "absent" } };
    const panel = await openedAgain(() => problem("run_has_following_turn", 409), { answers: {
      [`GET ${P}/conversations/${conversationId}`]: (_, url) => url.search !== "" ? undefined : jsonResponse({
        ...conversationFixture, project_scope: scope, conversation_id: conversationId, completeness: "complete",
        runs: [{ ...conversationFixture.runs[0], run_id: later, conversation_id: conversationId, chapter_id: CHAPTER,
          author_message: "Later.", status: "completed", steering_inputs: [], results: [], decision }] }),
      [LATER_RUN]: () => jsonResponse({ ...agentRunFixture, project_scope: scope, run_id: later,
        conversation_id: conversationId, status: "completed", results: [], steering_inputs: [], decision }),
      [`${LATER_RUN}/research-sources`]: () => jsonResponse({ ...sourcesFixture, project_scope: scope, run_id: later,
        snapshots: [], gaps: [], unknown_calls: [] }) } });
    // The give-back is not an edit of the author, so a stored steering input that waits for its resend stays. It is of
    // a Run that the panel does not show, so it does not apply here (#2408).
    const resend = JSON.stringify({ kind: "guidance", resend: true, scope,
      runId: "018f0000-0000-7001-8000-000000240e05", conversationId,
      idempotencyKey: "018f0000-0000-7001-8000-000000240e03", request: {
        command_schema: RELEASE_1_OPERATIONS.steerAgentRun.requestSchema, steer_agent_run_input: {
          conversation_id: conversationId, correlation_id: "018f0000-0000-7001-8000-000000240e04",
          author_message: { text: "Waiting guidance." } } } });
    sessionStorage.setItem(`run_control:${OWNER}:${PROJECT}`, resend);
    const asked = panel.requests.length;
    try {
      await panel.release(CREATE);
      await expect.poll(() => panel.view().text).toBe("Again.");
      await expect.poll(lastMessage).toBe("Later.");

      expect({ view: panel.view(), reads: panel.requests.slice(asked).sort(),
        resend: sessionStorage.getItem(`run_control:${OWNER}:${PROJECT}`) }).toEqual({
        view: { availability: "available", dispatch: "completed", text: "Again.", references: 0, exchange: true,
          status: "这段对话有了新的消息，已显示最新内容。你的消息已放回输入框。" },
        reads: [`GET ${P}/conversations/${conversationId}`, LATER_RUN, `${LATER_RUN}/research-sources`].sort(),
        resend });
    } finally {
      sessionStorage.removeItem(`run_control:${OWNER}:${PROJECT}`);
    }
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

// #2177: a send whose command does not arrive. The search of a reload of the page finds no Run, and the author leaves
// the record with `新对话`. The composer still holds the reference of the message, because only an admission clears
// it, and the author sends the message again. Each send has one command.
it("lets the author leave a send whose command got no answer after the search of a reload found no Run, and send a "
  + "new message",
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
      [ASSISTANCE]: () => assistance("available"),
      [SKILLS]: () => jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] }),
      [`GET ${P}/conversations`]: () => jsonResponse({ ...listFixture, project_scope: scope }) } });
    const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!;
    const exits = () => ({ newConversation: !button("[data-assistant-new-conversation]").disabled,
      history: !button("[data-assistant-conversation-history]").disabled, send: sendEnabled() });
    await panel.send();
    await expect.poll(() => panel.view().status).toBe("无法确认请求结果，请稍后检查。");
    const processing = () => document.querySelector("[data-assistant-run-status]") !== null;
    const lost = { ...panel.view(), message: lastMessage(), exits: exits(), processing: processing() };
    await panel.remount();
    await expect.poll(() => panel.view().status).toBe("请求结果仍待确认。你可以重新加载页面，或开始新对话。");
    // The panel says nothing about whether the message of a record with open exits went (#2177).
    const notFound = { ...panel.view(), message: lastMessage(), exits: exits(), processing: processing() };
    // The list of `历史对话` lets the author select a Conversation.
    await userEvent.click(button("[data-assistant-conversation-history]"));
    await expect.poll(() => document.querySelector("[data-assistant-conversation-entry]")).not.toBeNull();
    const listed = !button("[data-assistant-conversation-entry]").disabled;
    await userEvent.click(button("[data-assistant-conversation-history]"));
    await userEvent.click(button("[data-assistant-new-conversation]"));
    const left = { ...panel.view(), message: lastMessage(), send: sendEnabled() };
    await userEvent.type(document.querySelector("textarea")!, MESSAGE);
    await userEvent.click(button("button.send-button"));
    await expect.poll(() => panel.view().dispatch).toBe("queued");

    expect({ lost, notFound, listed, left, commands, sent: panel.requests.filter((route) => route === CREATE
      || route === ACTIVITY), message: lastMessage() }).toEqual({
      lost: { availability: "available", dispatch: "uncertain", text: MESSAGE, references: 1, exchange: true,
        status: "无法确认请求结果，请稍后检查。", message: MESSAGE,
        exits: { newConversation: false, history: false, send: false }, processing: true },
      notFound: { availability: "available", dispatch: "uncertain", text: "", references: 1, exchange: true,
        status: "请求结果仍待确认。你可以重新加载页面，或开始新对话。", message: MESSAGE,
        exits: { newConversation: true, history: true, send: false }, processing: false },
      listed: true,
      left: { availability: "available", dispatch: "idle", text: "", references: 1, exchange: false, status: null,
        message: undefined, send: false },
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
  await expect.poll(() => panel.view().status).toBe("请求结果仍待确认。你可以重新加载页面，或开始新对话。");

  expect({ view: { ...panel.view(), message: lastMessage() }, searched: panel.requests.slice(asked)
    .filter((route) => route === ACTIVITY) }).toEqual({
    view: { availability: "available", dispatch: "uncertain", text: "", references: 1, exchange: true,
      status: "请求结果仍待确认。你可以重新加载页面，或开始新对话。", message: MESSAGE },
    searched: [ACTIVITY] });
});

// ADR 0123: a send shows its exchange at the click, and a send with no admission gives the composer its message back.
const SKILL = skillsFixture.skills[0]!;
const REFERENCE_LABEL = "第 1 章 渡口（第 1 段）";
const SKILL_LABEL = SKILL.reference.name;
const SEND_FAILED = "无法提交请求，请稍后再试。";

/** The exchanges of the Conversation and the composer, as the author sees them. */
function seen() {
  const texts = (root: ParentNode, selector: string) => [...root.querySelectorAll(selector)]
    .map((node) => node.textContent);
  const current = document.querySelector("[data-assistant-current-run]");
  return {
    current: current === null ? null : { message: current.querySelector(".assistant-author-message")?.textContent,
      labels: texts(current, "[data-sent-reference-label], [data-sent-skill-label]"),
      processing: current.querySelector("[data-assistant-run-status]")?.textContent ?? null },
    history: texts(document, "[data-assistant-history-run] .assistant-author-message"),
    text: document.querySelector("textarea")!.value,
    chips: texts(document, ".composer-references .reference-label"),
    status: document.querySelector("[role=status]")?.textContent ?? null,
  };
}
/** The exchange of `MESSAGE` with its reference and its Skill, as it shows from the click. */
const SHOWN = { message: MESSAGE, labels: [REFERENCE_LABEL, SKILL_LABEL], processing: "正在处理…" };
/** The page before the click: no exchange, and the message with its chips in the composer. */
const BEFORE = { current: null, history: [], text: MESSAGE, chips: [REFERENCE_LABEL, SKILL.reference.name],
  status: null };

it("shows the message, its labels, and 正在处理… at the click while the tree read and the Challenge are held, and "
  + "keeps the composer empty to the admission", async () => {
  const panel = await openPanel({ skills: [SKILL], held: [TREE, CHALLENGE] });
  await panel.sendWithSkill();
  await expect.poll(() => [panel.isHeld(TREE), panel.isHeld(CHALLENGE)]).toEqual([true, true]);
  const clicked = { ...seen(), dispatch: panel.view().dispatch, recorded: panel.recorded() };
  await panel.release(TREE);
  await panel.release(CHALLENGE);
  await expect.poll(() => panel.view().dispatch).toBe("queued");

  expect({ clicked, admitted: seen() }).toEqual({
    clicked: { current: SHOWN, history: [], text: "", chips: [], status: null, dispatch: "sending",
      recorded: undefined },
    admitted: { current: SHOWN, history: [], text: "", chips: [], status: null },
  });
});

it("shows the earlier exchange above the new message at the click in a Conversation with an earlier exchange, and "
  + "shows it again as the current exchange when the send fails", async () => {
  let trees = 0;
  const panel = await openPanel({ held: [TREE], answers: {
    // The tree read of the second send fails, so that the two Runs of the fake do not have one identity.
    [TREE]: () => (trees += 1) === 1 ? jsonResponse({ ...treeFixture, project_scope: scope,
      snapshot: { ...treeFixture.snapshot, project_scope: scope } }) : problem("project_store_unavailable", 503),
    [RUN]: () => jsonResponse({ ...agentRunFixture, project_scope: scope, run_id: createFixture.effect.run_id,
      status: "completed" }),
    [`${RUN}/research-sources`]: () => jsonResponse({ ...sourcesFixture, project_scope: scope,
      run_id: createFixture.effect.run_id, snapshots: [], gaps: [], unknown_calls: [] }) } });
  await panel.send();
  await expect.poll(() => panel.isHeld(TREE)).toBe(true);
  await panel.release(TREE);
  await expect.poll(() => panel.view().dispatch).toBe("completed");
  const earlier = seen().current;
  await userEvent.type(document.querySelector("textarea")!, "Again.");
  await userEvent.click(document.querySelector("button.send-button")!);
  await expect.poll(() => panel.isHeld(TREE)).toBe(true);
  const clicked = seen();
  await panel.release(TREE);
  await expect.poll(() => seen().status).toBe(SEND_FAILED);

  expect({ clicked, failed: seen() }).toEqual({
    clicked: { current: { message: "Again.", labels: [], processing: "正在处理…" }, history: [MESSAGE], text: "",
      chips: [], status: null },
    failed: { current: earlier, history: [], text: "Again.", chips: [], status: SEND_FAILED },
  });
});

// The page before the click shows again, with the sentence of `main`. The message, its references, and its Skills
// go back into the composer. At the Skill refusal the Skills do not go back: the Server said that they are not
// available.
it.each([
  ["the tree read fails", TREE, { [TREE]: () => problem("project_store_unavailable", 503) }, SEND_FAILED, BEFORE],
  ["the Command Challenge fails", CHALLENGE, { [CHALLENGE]: () => problem("project_store_unavailable", 503) },
    SEND_FAILED, BEFORE],
  ["the Server refuses the command", CREATE, { [CREATE]: () => problem("conversation_busy", 422),
    [ASSISTANCE]: () => assistance("available") }, "本次请求未被接收。请检查当前章节和写作助手状态。", BEFORE],
  ["the Server refuses the Skill", CREATE, { [CREATE]: () => problem("skill_selection_unavailable", 422),
    [ASSISTANCE]: () => assistance("available"),
    [SKILLS]: () => jsonResponse({ ...skillsFixture, project_scope: scope, skills: [SKILL] }) },
  "所选技能现在不可用，消息没有发送。请重新选择技能，或直接发送。", { ...BEFORE, chips: [REFERENCE_LABEL] }],
] as const)("shows the page from before the click and gives the message back when %s", async (_, route, answers,
  status, after) => {
  const panel = await openPanel({ skills: [SKILL], held: [route], answers });
  await panel.sendWithSkill();
  await expect.poll(() => panel.isHeld(route)).toBe(true);
  const clicked = seen();
  await panel.release(route);
  await expect.poll(() => [seen().status, panel.view().dispatch]).toEqual([status, "idle"]);

  expect({ clicked, ended: seen() }).toEqual({
    clicked: { current: SHOWN, history: [], text: "", chips: [], status: null },
    ended: { ...after, status },
  });
});

it("puts the returned message before the text that the author typed during the send, with one line break",
  async () => {
    const panel = await openPanel({ skills: [SKILL], held: [TREE],
      answers: { [TREE]: () => problem("project_store_unavailable", 503) } });
    await panel.sendWithSkill();
    await expect.poll(() => panel.isHeld(TREE)).toBe(true);
    await userEvent.type(document.querySelector("textarea")!, " New\ttext ");
    await panel.release(TREE);
    await expect.poll(() => seen().status).toBe(SEND_FAILED);

    expect(seen()).toEqual({ ...BEFORE, text: `${MESSAGE}\n New\ttext `, status: SEND_FAILED });
  });

it("keeps the exchange and gives the message back when the command gets no answer, and sends no second command",
  async () => {
    const panel = await openPanel({ skills: [SKILL], held: [CREATE],
      answers: { [CREATE]: () => { throw new TypeError("Failed to fetch"); } } });
    await panel.sendWithSkill();
    await expect.poll(() => panel.isHeld(CREATE)).toBe(true);
    const clicked = seen();
    await panel.release(CREATE);
    await expect.poll(() => seen().status).toBe("无法确认请求结果，请稍后检查。");
    await drained();
    // The result is not confirmed, so the composer refuses a send, as on `main`.
    await userEvent.type(document.querySelector("textarea")!, "{Enter}");
    await drained();

    expect({ clicked, ended: seen(), enabled: sendEnabled(), dispatch: panel.view().dispatch,
      commands: panel.requests.filter((request) => request === CREATE).length }).toEqual({
      clicked: { current: SHOWN, history: [], text: "", chips: [], status: null },
      ended: { current: SHOWN, history: [], text: MESSAGE, chips: [REFERENCE_LABEL, SKILL.reference.name],
        status: "无法确认请求结果，请稍后检查。" },
      enabled: false, dispatch: "uncertain", commands: 1,
    });
  });

// Rule 7 of ADR 0123: the record and the draft are as before the click, so a reload shows the page of `main`.
it("shows the page from before the click after a reload between the click and the store of the record", async () => {
  // The draft cache of the page can hold the reference of an earlier test, and then `openPanel` writes no draft into
  // the browser storage. The draft is empty first, so the stored draft has the reference.
  clearDraftReferences(scope, draftEntries(scope).map((entry) => entry.key));
  const panel = await openPanel({ skills: [SKILL], held: [TREE], answers: { [ASSISTANCE]: () => assistance("available"),
    [SKILLS]: () => jsonResponse({ ...skillsFixture, project_scope: scope, skills: [SKILL] }) } });
  // The stored draft, which the reload reads: the reference stays in it until the admission.
  const draft = () => sessionStorage.getItem(selectionReferencesKey(scope));
  const before = draft();
  await panel.sendWithSkill();
  await expect.poll(() => panel.isHeld(TREE)).toBe(true);
  const clicked = seen();
  const waiting = draft();
  await panel.remount();
  await expect.poll(() => panel.view().availability).toBe("available");
  await panel.release(TREE);
  await drained();

  expect({ stored: { kept: before !== null, waiting }, clicked, reloaded: seen(), recorded: panel.recorded(),
    commands: panel.requests.filter((request) => request === CREATE).length }).toEqual({
    stored: { kept: true, waiting: before },
    clicked: { current: SHOWN, history: [], text: "", chips: [], status: null },
    // The input and the Skills are not stored, so the reload has only the reference, as on `main`.
    reloaded: { current: null, history: [], text: "", chips: [REFERENCE_LABEL], status: null },
    recorded: undefined, commands: 0,
  });
});

// ADR 0123 rule 3: the display at the click changes no request of a send.
it("sends the same requests as on main: their order, methods, URLs, bodies, and command headers", async () => {
  const panel = await openPanel({ skills: [SKILL] });
  await panel.sendWithSkill();
  await expect.poll(() => panel.view().dispatch).toBe("queued");
  await expect.poll(() => panel.sent.length).toBe(5);
  const command = panel.sent.find((request) => request.url === `${P}/agent-runs`)!;
  const body = command.body as CreateAgentRunRequest;

  expect({ key: /^[0-9a-f]{8}-[0-9a-f]{4}-7/.test(command.headers.key ?? ""),
    pair: panel.sent.slice(0, 2), rest: panel.sent.slice(2) }).toEqual({ key: true,
    pair: [
      { method: "GET", url: `${P}/manuscript/tree`, headers: { key: null, antiForgery: null }, body: null },
      { method: "POST", url: `${P}/anti-forgery-challenges`, headers: { key: null, antiForgery: null }, body: {
        method: "POST", route_template: "/api/v1/projects/{project_id}/agent-runs",
        command_schema: "storyos.command.create-agent-run.request.v2",
        canonical_command_digest: await digestCreateAgentRun(body, crypto), idempotency_key: command.headers.key } },
    ],
    rest: [
      { method: "POST", url: `${P}/agent-runs`,
        headers: { key: command.headers.key, antiForgery: challengeFixture.nonce }, body: {
        command_schema: "storyos.command.create-agent-run.request.v2",
        create_agent_run_input: {
          conversation: { kind: "new" }, author_message: { text: MESSAGE },
          working_target: { kind: "selection_references", source_chapter_id: CHAPTER, references: [{
            kind: "chapter_text", chapter_id: CHAPTER, base_authoritative_revision_id: REVISION,
            coordinate_profile: "storyos.editor.utf16-code-unit.v1", start: { manuscript_block_id: BLOCK, offset: 0 },
            end: { manuscript_block_id: BLOCK, offset: 4 } }] },
          instruction: { kind: "absent" }, cause: { kind: "author_request" }, skill_selections: [SKILL.reference],
          reasoning_effort: "medium",
          client_contract_revision: RELEASE_1_PROTOCOL_PROFILE.release_identity.web_client_contract_revision,
          security_policy_revision: "storyos.web-security-policy.release-1.v1",
          correlation_id: body.create_agent_run_input.correlation_id,
        } } },
      { method: "GET", url: RUN.slice(4), headers: { key: null, antiForgery: null }, body: null },
      { method: "GET", url: `${RUN.slice(4)}/watch`, headers: { key: null, antiForgery: null }, body: null },
    ],
  });
});

// The menu marks the Conversation of the exchange that the panel draws. After `新对话`, that is a new Conversation. A
// send locks the menu until it ends.
it("marks no Conversation as current in the menu after 新对话, also after the first send fails", async () => {
  let trees = 0;
  const panel = await openPanel({ held: [TREE], answers: {
    // The tree read of the second send fails, so that the two Runs of the fake do not have one identity.
    [TREE]: () => (trees += 1) === 1 ? jsonResponse({ ...treeFixture, project_scope: scope,
      snapshot: { ...treeFixture.snapshot, project_scope: scope } }) : problem("project_store_unavailable", 503),
    [RUN]: () => jsonResponse({ ...agentRunFixture, project_scope: scope, run_id: createFixture.effect.run_id,
      status: "completed" }),
    [`${RUN}/research-sources`]: () => jsonResponse({ ...sourcesFixture, project_scope: scope,
      run_id: createFixture.effect.run_id, snapshots: [], gaps: [], unknown_calls: [] }),
    [`GET ${P}/conversations`]: () => jsonResponse({ ...listFixture, project_scope: scope,
      conversations: [{ ...listFixture.conversations[0]!, conversation_id: createFixture.conversation_id }] }) } });
  await panel.send();
  await expect.poll(() => panel.isHeld(TREE)).toBe(true);
  await panel.release(TREE);
  await expect.poll(() => panel.view().dispatch).toBe("completed");
  const history = () => document.querySelector<HTMLButtonElement>("[data-assistant-conversation-history]")!;
  /** Opens the menu, gives the check of each Conversation, and closes the menu. */
  const current = async () => {
    await userEvent.click(history());
    await expect.poll(() => document.querySelector("[data-assistant-conversation-entry]")).not.toBeNull();
    const checks = [...document.querySelectorAll("[data-assistant-conversation-entry]")]
      .map((entry) => entry.getAttribute("aria-checked"));
    await userEvent.keyboard("{Escape}");
    return checks;
  };
  const before = await current();
  await userEvent.click(document.querySelector<HTMLButtonElement>("[data-assistant-new-conversation]")!);
  const fresh = await current();
  await userEvent.type(document.querySelector("textarea")!, "Again.");
  await userEvent.click(document.querySelector("button.send-button")!);
  await expect.poll(() => panel.isHeld(TREE)).toBe(true);
  const clicked = { locked: history().disabled, message: lastMessage() };
  await panel.release(TREE);
  await expect.poll(() => seen().status).toBe(SEND_FAILED);

  expect({ before, fresh, clicked, failed: await current() }).toEqual({ before: ["true"], fresh: ["false"],
    clicked: { locked: true, message: "Again." }, failed: ["false"] });
});
