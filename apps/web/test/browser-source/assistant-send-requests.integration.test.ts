import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import "../support/short-poll.ts";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import conversationFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-conversation.json";
import createFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-agent-run.json";
import listFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-project-conversations.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import { RELEASE_1_OPERATIONS }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { CreateAgentRunRequest, SkillCatalogEntry }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_1_PROTOCOL_PROFILE }
  from "../../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { addDraftReferences, clearDraftReferences, draftEntries, selectionReferencesKey }
  from "../../src/selection-reference-draft.ts";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { openPanelHost, settle } from "./assistant-panel-harness.ts";
import { runWatchFake } from "./run-watch-fake.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, REVISION, jsonResponse, noConversations } from "./scenario.ts";
import { authorCanSend } from "./send-control.ts";

// The requests of one send of the writing assistant (#2059).
const scope = { owner_user_id: OWNER, project_id: PROJECT };
const P = `/api/v1/projects/${PROJECT}`;
const ASSISTANCE = `GET ${P}/assistance`;
const SKILLS = `GET ${P}/skills`;
const CONVERSATIONS = `GET ${P}/conversations`;
const CREATE = `POST ${P}/agent-runs`;
const RUN = `GET ${P}/agent-runs/${createFixture.effect.run_id}`;
/** The close of the key of a message, for each key. */
const CLOSE = `POST ${P}/agent-run-outcomes/KEY/close`;
const CONVERSATION = createFixture.effect.conversation_id;
const OPEN = `GET ${P}/conversations/${CONVERSATION}`;
const MESSAGE = "Help with this passage.";
const UNAVAILABLE = "写作助手当前不可用。你仍可以直接写作。";

const assistance = (availability: string) => jsonResponse({ ...assistanceFixture, project_scope: scope,
  assistance: { ...assistanceFixture.assistance, availability } });
// As the Server answers: the Project and the correlation ID of the request.
const admission = (init: RequestInit | undefined) => jsonResponse({ ...createFixture, project_scope: scope,
  correlation_id: (JSON.parse(String(init?.body)) as CreateAgentRunRequest).create_agent_run_input.correlation_id,
  project: { ...createFixture.project, project_id: PROJECT,
    open: { kind: "current_chapter", current_chapter_id: CHAPTER } } }, 202);
const closed = () => jsonResponse({ schema_id: "storyos.command.close-agent-run-key.response.v1",
  correlation_id: createFixture.correlation_id, project_scope: scope, outcome: { outcome_kind: "closed" } });
const offline = (): Response => { throw new TypeError("Failed to fetch"); };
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
  // Each request after the open: its method, its URL, its body, and its idempotency key.
  const sent: Array<{ method: string; url: string; body: unknown; key: string | null }> = [];
  const unexpected: string[] = [];
  // The held requests of each route, in the order of the requests.
  const releases = new Map<string, Array<() => void>>();
  // The routes whose answer the panel read.
  const read = new Set<string>();
  let opened = false;
  const watch = runWatchFake();
  const routes: Record<string, (init: RequestInit | undefined, url: URL) => Response> = {
    [ASSISTANCE]: () => assistance("available"),
    [SKILLS]: () => jsonResponse({ ...skillsFixture, project_scope: scope, skills }),
    [CONVERSATIONS]: () => jsonResponse(noConversations(scope)),
    [CREATE]: admission,
    [CLOSE]: closed,
    // The admitted Run of the fake stays queued.
    [RUN]: () => jsonResponse({ ...agentRunFixture, project_scope: scope, run_id: createFixture.effect.run_id }),
    [`${RUN}/watch`]: (init) => watch.answer(init),
  };
  // After the open, the panel reads the assistance and the Skills only when the test gives an answer for it.
  const served = (route: string) => answers[route] !== undefined && opened ? answers[route]
    : opened && (route === ASSISTANCE || route === SKILLS) ? undefined : routes[route];
  // The keys of the messages: the ones in the storage at the open, and the ones that went to the Server.
  const keys = new Set([...JSON.stringify({ ...sessionStorage }).matchAll(/idempotencyKey\W+([0-9a-f-]{36})/g)]
    .map(([, key]) => key));
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const headers = new Headers(init?.headers);
    if (`${init?.method} ${url.pathname}` === CREATE) keys.add(headers.get("idempotency-key") ?? "");
    const route = `${init?.method ?? "GET"} ${url.pathname
      .replace(/(agent-run-outcomes)\/([^/]+)/, (path, before: string, key: string) => keys.has(key) ? `${before}/KEY` : path)}`;
    requests.push(route);
    if (opened) sent.push({ method: init?.method ?? "GET", url: `${url.pathname}${url.search}`,
      body: init?.body === undefined ? null : JSON.parse(String(init.body)) as unknown,
      key: headers.get("idempotency-key") });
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
    });
  await act(async () => { panelHost.root.render(element); });
  const shown = () => host.querySelector("[data-writing-assistant]")!;
  await expect.poll(() => [shown().getAttribute("data-assistant-availability"), requests.includes(SKILLS),
    requests.includes(CONVERSATIONS)]).toEqual(["available", true, true]);
  requests.length = 0;
  read.clear();
  opened = true;
  return {
    requests, sent, watch,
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
    /** The key of the stored request record. */
    recorded: () => (JSON.parse(sessionStorage.getItem(`prose_request:${OWNER}:${PROJECT}`) ?? "{}") as {
      idempotencyKey?: string }).idempotencyKey,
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

it("sends the command, then the Run read, one read of the list, and the Run Watch, and no assistance read", async () => {
    const panel = await openPanel();
    await panel.send();
    await expect.poll(() => panel.view().dispatch).toBe("queued");
    await expect.poll(() => panel.requests.length).toBe(4);

    expect(panel.requests).toEqual([CREATE, RUN, CONVERSATIONS, `${RUN}/watch`]);
  });

// ADR 0112: a Run read after the send that gets no answer gives P1, and the panel reads again after 1 s. The
// status 401 gives P2, and the panel sends no more request for the Run.
it.each([
  ["no answer, waits 1 s, and then reads the Run again", () => { throw new TypeError("Failed to fetch"); }, 1_000,
    [CREATE, RUN, CONVERSATIONS, RUN], "无法确认请求结果，请稍后检查。"],
  ["the status 401, shows P2 and sends no more request for the Run", () => problem("authentication_required", 401),
    60_000, [CREATE, RUN, CONVERSATIONS], "登录状态已过期，请重新加载页面。"],
] as const)("after a Run read after the send that gets %s", async (_, answer, later, requests, status) => {
  const panel = await openPanel({ answers: { [RUN]: answer }, held: [CREATE] });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  cleanup.push(async () => { vi.useRealTimers(); });
  await panel.send();
  await expect.poll(() => panel.isHeld(CREATE)).toBe(true);

  await panel.release(CREATE);
  // No poll of Vitest here, because it moves the fake timers.
  await settle();
  const shown = [...panel.requests];
  await act(async () => { vi.advanceTimersByTime(999); });
  await settle();
  const early = [...panel.requests];
  await act(async () => { vi.advanceTimersByTime(later - 999); });
  await settle();

  expect({ shown, early, later: panel.requests, status: panel.view().status })
    .toEqual({ shown: [CREATE, RUN, CONVERSATIONS], early: [CREATE, RUN, CONVERSATIONS], later: requests, status });
});

const WATCH = `${RUN}/watch`;
type Panel = Awaited<ReturnType<typeof openPanel>>;

// The decision after review round 3: the send starts the follow, and its admission is a request for a read in the step
// of the follow. An admission starts no second read and no second Run Watch.
it("reads the admitted Run one time and opens one Run Watch at the admission of a send", async () => {
  const panel = await openPanel({ held: [CREATE] });
  await panel.send();
  await expect.poll(() => panel.isHeld(CREATE)).toBe(true);

  await panel.release(CREATE);
  await drained();
  await expect.poll(() => panel.requests).toEqual([CREATE, RUN, CONVERSATIONS, WATCH]);
  await drained();

  expect({ requests: panel.requests, open: panel.watch.open, status: panel.view().status })
    .toEqual({ requests: [CREATE, RUN, CONVERSATIONS, WATCH], open: 1, status: null });
});

it("sends the command at the click, with the key of the stored request record", async () => {
  const panel = await openPanel({ held: [CREATE] });
  await panel.send();
  await expect.poll(() => panel.isHeld(CREATE)).toBe(true);

  expect({ requests: panel.requests, key: panel.sent[0]!.key === panel.recorded(), view: panel.view() }).toEqual({
    requests: [CREATE], key: true, view: { availability: "available", dispatch: "sending", text: "", references: 0,
      exchange: true, status: null } });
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

  expect({ reading, requests: panel.requests, view: panel.view() }).toEqual({
    reading: { availability: "available", dispatch: "sending", text: MESSAGE, references: 1, exchange: false,
      status: UNAVAILABLE },
    requests: [CREATE, ASSISTANCE],
    view: { availability: "unavailable", dispatch: "idle", text: MESSAGE, references: 1, exchange: false,
      status: UNAVAILABLE },
  });
});

/**
 * The first send is admitted and completes. The command of the second send is held, and the panel ends and mounts
 * again on the same storage, as when the author opens the Project again. That panel sends the same request again, and
 * `refusal` answers it.
 */
async function openedAgain(refusal: () => Response, { answers = {}, held = [] }: {
  answers?: Record<string, (init: RequestInit | undefined, url: URL) => Response | undefined>; held?: string[] } = {}) {
  let creates = 0;
  const panel: Panel = await openPanel({ held: [CREATE, ...held], answers: {
    [CREATE]: (init) => (creates += 1) > 1 ? refusal() : admission(init),
    [RUN]: () => jsonResponse({ ...agentRunFixture, project_scope: scope, run_id: createFixture.effect.run_id,
      status: "completed" }),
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
  await expect.poll(() => panel.isHeld(CREATE, 2)).toBe(true);
  if (!held.includes(ASSISTANCE)) await expect.poll(() => panel.view().availability).toBe("available");
  const [, before, again] = panel.sent.filter((request) => request.url === `${P}/agent-runs`);
  return { ...panel, same: before!.key === again!.key && JSON.stringify(before!.body) === JSON.stringify(again!.body),
    /** Gives the answer to the copy of the panel that opened again. */
    refuse: () => panel.release(CREATE, "last") };
}
const lastMessage = () => [...document.querySelectorAll(".assistant-author-message")].at(-1)?.textContent;
// The send button shows only when the author can send.
const sendEnabled = () => authorCanSend();

it("shows the earlier exchange and the refusal sentence, and gives the message back, when a refusal comes after the "
  + "panel of the Project opened again, and the author can send", async () => {
  const panel = await openedAgain(() => problem("conversation_busy", 422));
  const reopened = { ...panel.view(), message: lastMessage() };
  await userEvent.type(document.querySelector("textarea")!, "Draft.");
  const asked = panel.requests.length;
  await panel.refuse();
  await expect.poll(() => panel.view().dispatch).toBe("completed");
  // The refusal is of the second copy, so the panel closes the key. The record has the earlier exchange.
  await expect.poll(() => panel.requests.slice(asked).sort()).toEqual([ASSISTANCE, CLOSE].sort());
  const refused = { ...panel.view(), message: lastMessage() };
  await userEvent.type(document.querySelector("textarea")!, "Next.");

  expect({ same: panel.same, reopened, refused, enabled: sendEnabled() }).toEqual({ same: true,
    reopened: { availability: "available", dispatch: "sending", text: "", references: 0, exchange: true, status: null,
      message: "Again." },
    refused: { availability: "available", dispatch: "completed", text: "Again.\nDraft.", references: 0, exchange: true,
      status: "本次请求未被接收。请检查当前章节和写作助手状态。", message: MESSAGE },
    enabled: true,
  });
});

// #2407 (ADR 0137): a late 409 `run_has_following_turn` of a send of an ended panel. The panel that opened again does
// what the panel of the send does: it reads the newest path of the Conversation, and the message goes back.
it("reads the newest path and gives the message back when a late 409 comes after the panel of the Project opened again",
  async () => {
    const conversationId = CONVERSATION;
    const later = "018f0000-0000-7001-8000-000000240e01";
    const decision = { kind: "advisory", decision_id: "018f0000-0000-7001-8000-000000240e02", selected: true,
      text: "Later answer.", continuation: { kind: "absent" } };
    const panel = await openedAgain(() => problem("run_has_following_turn", 409), { answers: {
      [`GET ${P}/conversations/${conversationId}`]: (_, url) => url.search !== "" ? undefined : jsonResponse({
        ...conversationFixture, project_scope: scope, conversation_id: conversationId, completeness: "complete",
        runs: [{ ...conversationFixture.runs[0], run_id: later, conversation_id: conversationId, chapter_id: CHAPTER,
          author_message: "Later.", status: "completed", results: [], decision }],
        newest_run: { ...agentRunFixture, project_scope: scope, run_id: later, conversation_id: conversationId,
          status: "completed", results: [], decision } }) } });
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
      await panel.refuse();
      await expect.poll(() => panel.view().text).toBe("Again.");
      await expect.poll(lastMessage).toBe("Later.");

      expect({ view: panel.view(), reads: panel.requests.slice(asked).sort(),
        resend: sessionStorage.getItem(`run_control:${OWNER}:${PROJECT}`) }).toEqual({
        view: { availability: "available", dispatch: "completed", text: "Again.", references: 0, exchange: true,
          status: "这段对话有了新的消息，已显示最新内容。你的消息已放回输入框。" },
        reads: [OPEN, CLOSE].sort(),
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
  await panel.refuse();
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

/** The answers of a panel that mounts again. */
const REMOUNT = { [ASSISTANCE]: () => assistance("available"),
  [SKILLS]: () => jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] }) };
const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!;
const STOP = "button[data-cancel-agent-run]";

it("goes on after a reload with a send that got no answer: the same request goes again with its key", async () => {
  let copies = 0;
  const panel = await openPanel({ answers: { ...REMOUNT,
    [CREATE]: (init) => (copies += 1) === 1 ? offline() : admission(init) }, held: [CREATE] });
  await panel.send();
  await expect.poll(() => panel.isHeld(CREATE)).toBe(true);
  await panel.release(CREATE);
  await panel.remount();
  await expect.poll(() => [panel.isHeld(CREATE), panel.view().availability]).toEqual([true, "available"]);
  const reopened = { ...panel.view(), message: lastMessage(), stop: button(STOP) !== null };
  await panel.release(CREATE, "last");
  await expect.poll(() => panel.view().dispatch).toBe("queued");
  const sent = panel.sent.filter((request) => request.url === `${P}/agent-runs`);

  expect({ reopened, same: sent.every(({ key, body }) => key === sent[0]!.key
    && JSON.stringify(body) === JSON.stringify(sent[0]!.body)), references: panel.view().references }).toEqual({
    reopened: { availability: "available", dispatch: "sending", text: "", references: 0, exchange: true, status: null,
      message: MESSAGE, stop: true }, same: true, references: 0 });
});

// ADR 0123: a send shows its exchange at the click, and a send with no admission gives the composer its message back.
const SKILL = skillsFixture.skills[0]!;
const REFERENCE_LABEL = "第 1 章 渡口（第 1 段）";
const SKILL_LABEL = SKILL.reference.name;
const REFUSED = "本次请求未被接收。请检查当前章节和写作助手状态。";

/** The exchanges of the Conversation and the composer, as the author sees them. */
function seen() {
  const texts = (root: ParentNode, selector: string) => [...root.querySelectorAll(selector)]
    .map((node) => node.textContent);
  const current = document.querySelector("[data-assistant-current-run]");
  return {
    current: current === null ? null : { message: current.querySelector(".assistant-author-message")?.textContent,
      labels: texts(current, "[data-sent-reference-label], [data-sent-skill-label]"),
      processing: current.querySelector("[data-assistant-run-status] .work-text")?.textContent ?? null },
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

it("shows the message, its labels, and 正在处理… at the click, and keeps the composer empty to the admission",
  async () => {
    const panel = await openPanel({ skills: [SKILL], held: [CREATE] });
    await panel.sendWithSkill();
    await expect.poll(() => panel.isHeld(CREATE)).toBe(true);
    const clicked = { ...seen(), dispatch: panel.view().dispatch };
    await panel.release(CREATE);
    await expect.poll(() => panel.view().dispatch).toBe("queued");

    expect({ clicked, admitted: seen() }).toEqual({
      clicked: { current: SHOWN, history: [], text: "", chips: [], status: null, dispatch: "sending" },
      admitted: { current: SHOWN, history: [], text: "", chips: [], status: null },
    });
  });

it("shows the earlier exchange above the new message at the click in a Conversation with an earlier exchange, and "
  + "shows it again as the current exchange when the send fails", async () => {
  let sends = 0;
  const panel = await openPanel({ held: [CREATE], answers: { [ASSISTANCE]: () => assistance("available"),
    // The Server refuses the second send, so that the two Runs of the fake do not have one identity.
    [CREATE]: (init) => (sends += 1) === 1 ? admission(init) : problem("conversation_busy", 422),
    [RUN]: () => jsonResponse({ ...agentRunFixture, project_scope: scope, run_id: createFixture.effect.run_id,
      status: "completed" }) } });
  await panel.send();
  await expect.poll(() => panel.isHeld(CREATE)).toBe(true);
  await panel.release(CREATE);
  await expect.poll(() => panel.view().dispatch).toBe("completed");
  const earlier = seen().current;
  await userEvent.type(document.querySelector("textarea")!, "Again.");
  await userEvent.click(document.querySelector("button.send-button")!);
  await expect.poll(() => panel.isHeld(CREATE)).toBe(true);
  const clicked = seen();
  await panel.release(CREATE);
  await expect.poll(() => seen().status).toBe(REFUSED);

  expect({ clicked, failed: seen() }).toEqual({
    clicked: { current: { message: "Again.", labels: [], processing: "正在处理…" }, history: [MESSAGE], text: "",
      chips: [], status: null },
    failed: { current: earlier, history: [], text: "Again.", chips: [], status: REFUSED },
  });
});

// The page before the click shows again, with the sentence of `main`. The message, its references, and its Skills
// go back into the composer. At the Skill refusal the Skills do not go back: the Server said that they are not
// available.
it.each([
  ["the Server refuses the command", CREATE, { [CREATE]: () => problem("conversation_busy", 422),
    [ASSISTANCE]: () => assistance("available") }, REFUSED, BEFORE],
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
    const panel = await openPanel({ skills: [SKILL], held: [CREATE], answers: {
      [CREATE]: () => problem("conversation_busy", 422), [ASSISTANCE]: () => assistance("available") } });
    await panel.sendWithSkill();
    await expect.poll(() => panel.isHeld(CREATE)).toBe(true);
    await userEvent.type(document.querySelector("textarea")!, " New\ttext ");
    await panel.release(CREATE);
    await expect.poll(() => seen().status).toBe(REFUSED);

    expect(seen()).toEqual({ ...BEFORE, text: `${MESSAGE}\n New\ttext `, status: REFUSED });
  });

it("tells after 30 seconds that a send has no answer, and 停止 gives the message, its reference, and its Skill back",
  async () => {
    const panel = await openPanel({ skills: [SKILL], held: [CREATE], answers: { [CREATE]: offline } });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    cleanup.push(async () => { vi.useRealTimers(); });
    await panel.sendWithSkill();
    await expect.poll(() => panel.isHeld(CREATE)).toBe(true);
    const line = () => document.querySelector("[data-assistant-run-status]")!;
    const style = () => { const { fontSize, color } = getComputedStyle(line()); return { fontSize, color }; };
    const processing = style();
    const after = async (ms: number) => {
      await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
      return { line: line().textContent, shimmer: line().querySelector(".work-text") !== null, stop: button(STOP) !== null };
    };
    const early = await after(28_000);
    const late = await after(3_000);
    const same = JSON.stringify(style()) === JSON.stringify(processing);
    const text = document.querySelector("textarea")!;
    await userEvent.type(text, "More.");
    const typing = { send: sendEnabled(), stop: button(STOP) !== null };
    await userEvent.click(button(STOP));

    expect({ early, late, same, typing, stopped: seen(), dispatch: panel.view().dispatch }).toEqual({
      early: { line: "正在处理…", shimmer: true, stop: true },
      late: { line: "暂时连不上，连上后会自动发出。", shimmer: false, stop: true }, same: true,
      typing: { send: false, stop: true },
      stopped: { ...BEFORE, text: `${MESSAGE}\nMore.` }, dispatch: "idle" });
  });

it("leaves a send with no answer by 新对话: the message is in the input there, and its key closes before the next send",
  async () => {
    let copies = 0;
    const panel = await openPanel({ answers: { [CREATE]: (init) => (copies += 1) === 1 ? offline() : admission(init) } });
    await panel.send();
    await expect.poll(() => copies).toBe(1);
    const exits = [button("[data-assistant-new-conversation]").disabled,
      button("[data-assistant-conversation-history]").disabled];
    await userEvent.click(button("[data-assistant-new-conversation]"));
    const left = seen();
    await userEvent.click(button("button.send-button"));
    await expect.poll(() => panel.view().dispatch).toBe("queued");
    const [first, next] = panel.sent.filter((request) => request.url === `${P}/agent-runs`);
    const conversationOf = (sent: typeof first) => (sent!.body as CreateAgentRunRequest).create_agent_run_input.conversation;

    expect({ exits, left, otherKey: first!.key !== next!.key, conversations: [conversationOf(first), conversationOf(next)],
      order: panel.requests.filter((route) => route === CREATE || route === CLOSE) }).toEqual({ exits: [false, false],
      left: { ...BEFORE, chips: [REFERENCE_LABEL] }, otherKey: true, conversations: [{ kind: "new" }, { kind: "new" }],
      order: [CREATE, CLOSE, CREATE] });
  });

// The browser storage has the message and its draft from the click to the store of the record (#2634). A send waits for
// the close of the key of the message that the author stopped.
it("shows the page from before the click after a reload between the click and the store of the record", async () => {
  // The draft cache of the page can hold the reference of an earlier test, and then `openPanel` writes no draft into
  // the browser storage. The draft is empty first, so the stored draft has the reference.
  clearDraftReferences(scope, draftEntries(scope).map((entry) => entry.key));
  const panel = await openPanel({ skills: [SKILL], held: [CLOSE], answers: { ...REMOUNT, [CREATE]: offline,
    [SKILLS]: () => jsonResponse({ ...skillsFixture, project_scope: scope, skills: [SKILL] }) } });
  // The stored draft, which the reload reads: the reference stays in it until the admission.
  const draft = () => sessionStorage.getItem(selectionReferencesKey(scope));
  const before = draft();
  await panel.sendWithSkill();
  await expect.poll(() => panel.requests.includes(CREATE)).toBe(true);
  await userEvent.click(button(STOP));
  await expect.poll(() => panel.isHeld(CLOSE)).toBe(true);
  const commands = () => panel.requests.filter((request) => request === CREATE).length;
  const sent = commands();
  await userEvent.click(button("button.send-button"));
  const clicked = seen();
  const waiting = draft();
  await panel.remount();
  await expect.poll(() => panel.view().availability).toBe("available");
  await expect.poll(() => panel.isHeld(CLOSE, 2)).toBe(true);
  await panel.release(CLOSE, "last");
  await drained();

  expect({ stored: { kept: before !== null, waiting }, clicked, reloaded: seen(), recorded: panel.recorded(),
    commands: commands() - sent }).toEqual({
    stored: { kept: true, waiting: before },
    clicked: { current: SHOWN, history: [], text: "", chips: [], status: null },
    reloaded: BEFORE,
    recorded: undefined, commands: 0,
  });
});

// The display at the click changes no request of a send.
it("sends the exact requests of a send: their order, methods, URLs, bodies, and keys", async () => {
  const panel = await openPanel({ skills: [SKILL] });
  await panel.sendWithSkill();
  await expect.poll(() => panel.view().dispatch).toBe("queued");
  await expect.poll(() => panel.sent.length).toBe(4);
  const command = panel.sent.find((request) => request.url === `${P}/agent-runs`)!;
  const body = command.body as CreateAgentRunRequest;

  expect({ key: /^[0-9a-f]{8}-[0-9a-f]{4}-7/.test(command.key ?? ""),
    sent: panel.sent }).toEqual({ key: true,
    sent: [
      { method: "POST", url: `${P}/agent-runs`, key: command.key, body: {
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
      { method: "GET", url: RUN.slice(4), key: null, body: null },
      { method: "GET", url: CONVERSATIONS.slice(4), key: null, body: null },
      { method: "GET", url: `${RUN.slice(4)}/watch`, key: null, body: null },
    ],
  });
});

// The menu marks the Conversation of the exchange that the panel draws. After `新对话`, that is a new Conversation. A
// send with no answer locks no menu.
it("marks no Conversation as current in the menu after 新对话, also after the first send fails", async () => {
  let sends = 0;
  const panel = await openPanel({ held: [CREATE], answers: { [ASSISTANCE]: () => assistance("available"),
    // The Server refuses the second send, so that the two Runs of the fake do not have one identity.
    [CREATE]: (init) => (sends += 1) === 1 ? admission(init) : problem("conversation_busy", 422),
    [RUN]: () => jsonResponse({ ...agentRunFixture, project_scope: scope, run_id: createFixture.effect.run_id,
      status: "completed" }),
    [`GET ${P}/conversations`]: () => jsonResponse({ ...listFixture, project_scope: scope,
      conversations: [{ ...listFixture.conversations[0]!, conversation_id: createFixture.conversation_id }] }) } });
  await panel.send();
  await expect.poll(() => panel.isHeld(CREATE)).toBe(true);
  await panel.release(CREATE);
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
  await expect.poll(() => panel.isHeld(CREATE)).toBe(true);
  const clicked = { locked: history().disabled, message: lastMessage() };
  await panel.release(CREATE);
  await expect.poll(() => seen().status).toBe(REFUSED);

  expect({ before, fresh, clicked, failed: await current() }).toEqual({ before: ["true"], fresh: ["false"],
    clicked: { locked: false, message: "Again." }, failed: ["false"] });
});
