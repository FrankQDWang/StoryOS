import { act, createElement, type ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import createFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-agent-run.json";
import listFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-project-conversations.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import type { AgentRunResultInspect, AgentRunStatus, CreateAgentRunRequest, ProjectConversationEntry,
  SkillUseInspect, UnknownResearchCallInspect } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { relativeTime } from "../../src/relative-time.ts";
import {
  WritingAssistantPanel, type ConversationOpener, type OpenResult,
} from "../../src/writing-assistant-panel.tsx";
import { useWorkspaceColumns } from "../../src/workspace-columns.ts";
import { WritingWorkspace } from "../../src/writing-workspace.tsx";
import { conversationAnswer } from "../support/conversation-answer.ts";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { openPanelHost, settle } from "./assistant-panel-harness.ts";
import { baseColour } from "./base-colour.ts";
import { frames } from "./frames.ts";
import { runWatchFake } from "./run-watch-fake.ts";
import { CHAPTER, OWNER, jsonResponse } from "./scenario.ts";
import { authorCanSend } from "./send-control.ts";

// The author opens an earlier Project Conversation in the panel and continues it (ADR 0094).
// Each test has its own Project: the page keeps the research reads of a Project (research-turn.tsx), and a test must
// not use the reads of another test.
let scope = { owner_user_id: OWNER, project_id: "" };
beforeEach(() => {
  scope = { owner_user_id: OWNER, project_id: crypto.randomUUID() };
});
const id = (suffix: string) => `018f0000-0000-7001-8000-000000000${suffix}`;
const [A, B, C] = [id("f01"), id("f02"), id("f03")];
const NOT_FOUND = "找不到这段对话。";
// The reads of each mount of the panel.
const MOUNTED = ["GET /assistance", "GET /skills"];
const SKILL: SkillUseInspect = { provenance: "author_selected", name: "dialogue-style-guide" };

type StoredRun = { runId: string; conversationId: string; message: string; status: AgentRunStatus; uses?: SkillUseInspect[];
  /** The results of a settled Run before its final answer. */
  before?: AgentRunResultInspect[];
  /** The research calls of a Run with an unknown outcome. */
  unknownCalls?: UnknownResearchCallInspect[] };
// A Conversation that the Host does not give.
const MISSING = id("f04");

type Setup = {
  runs?: readonly StoredRun[];
  /** The Run of this browser session that `sessionStorage` holds. */
  stored?: StoredRun;
  list?: ProjectConversationEntry[] | "failed" | "other_scope";
  truncated?: boolean;
  /** A change of each Conversation read or Run read, as a response of another Scope. */
  conversationOverride?: Record<string, unknown>;
  runOverride?: Record<string, unknown>;
  requested?: string;
  /** The automatic save of the editor is in progress until `saved`. */
  saving?: boolean;
  /** The list read answers after this promise. */
  listHeld?: Promise<void>;
  /** A record of this browser session of a send in this Conversation with no answer. Each copy of it gets none. */
  lost?: string;
  /** The panel is in the writing workspace, which gives this function the opener of a Conversation. */
  workspace?: (open: ConversationOpener | undefined) => void;
  /** Each createAgentRun answers after this promise. */
  createHeld?: Promise<void>;
  /** The Skills of the deployment. */
  skills?: object[];
  /** The start of each Run. */
  started?: string;
  /** The earlier exchanges of the stored record. */
  history?: object[];
};

/** The relative time of `time` now, as the menu shows it. relative-time.test.ts gives each case of it. */
const since = (time: string) => relativeTime(new Date(time), new Date());
const entry = (conversationId: string, label: string, newest: string): ProjectConversationEntry => ({
  conversation_id: conversationId, label, first_run_created_at: "2026-11-16T09:00:00.000Z",
  newest_run_created_at: newest, newest_run_status: "completed" });

let cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const step of cleanup) await step();
  cleanup = [];
  sessionStorage.clear();
});

function Workspace(props: Pick<ComponentProps<typeof WritingWorkspace>, "assistant" | "onConversationOpener">) {
  return createElement(WritingWorkspace, { columns: useWorkspaceColumns(), tree: null, more: null, editor: null, ...props });
}

/** Opens the panel on a fake Server that holds `runs`, the oldest first. */
async function openPanel(setup: Setup) {
  const runs = [...setup.runs ?? []];
  let saving = setup.saving === true;
  if (setup.stored !== undefined) {
    runs.push(setup.stored);
    sessionStorage.setItem(`prose_request:${OWNER}:${scope.project_id}`, JSON.stringify({
      scope, message: setup.stored.message, chapterId: CHAPTER, correlationId: id("f91"), idempotencyKey: id("f92"),
      runId: setup.stored.runId, conversationId: setup.stored.conversationId,
      ...setup.history === undefined ? {} : { history: setup.history } }));
  }
  if (setup.lost !== undefined) {
    const correlation = id("f91");
    sessionStorage.setItem(`prose_request:${OWNER}:${scope.project_id}`, JSON.stringify({ scope, message: "Lost.",
      chapterId: CHAPTER, correlationId: correlation, idempotencyKey: id("f92"), conversationId: setup.lost,
      request: { command_schema: "storyos.command.create-agent-run.request.v2", create_agent_run_input: {
        conversation: { kind: "existing", conversation_id: setup.lost }, author_message: { text: "Lost." },
        working_target: { kind: "current_chapter", chapter_id: CHAPTER }, instruction: { kind: "absent" },
        cause: { kind: "author_request" }, client_contract_revision: "web", security_policy_revision: "policy",
        correlation_id: correlation } } }));
  }
  const started = setup.started ?? "2026-11-16T09:30:00.000Z";
  const requests: string[] = [];
  const creates: CreateAgentRunRequest[] = [];
  // The key of the stored message, and each key that went to the Server.
  const keys = new Set([id("f92")]);
  const watch = runWatchFake();
  const unexpected: string[] = [];
  // A settled Run has an advisory decision, and its results end with the final answer, as the Server gives them.
  const settled = (run: StoredRun) => ["completed", "refused", "cancelled"].includes(run.status);
  const runRead = (run: StoredRun) => ({ ...agentRunFixture, project_scope: scope,
    run_id: run.runId, conversation_id: run.conversationId, status: run.status, started_at: started,
    results: settled(run) ? [...run.before ?? [],
      { kind: "answer", decision_id: id("f99"), text: `Answer to ${run.message}` }] : [],
    decision: settled(run)
      ? { kind: "advisory", decision_id: id("f99"), selected: true, text: `Answer to ${run.message}`,
        continuation: { kind: "absent" } } : { kind: "absent" },
    ...run.uses === undefined ? {} : { skill_uses: run.uses },
    ...run.unknownCalls === undefined ? {} : { unknown_calls: run.unknownCalls }, ...setup.runOverride });
  // The page reads only the newest Run of a Conversation: the Run of its stored record, or a new Run.
  const newest = (name: string, suffix: string) => runs.find((run) => name === `GET /agent-runs/${run.runId}${suffix}`
    && runs.filter((other) => other.conversationId === run.conversationId).at(-1) === run);
  // The problems of the Server (crates/storyos-server/src/lib.rs).
  const problem = (code: string, status: number) => jsonResponse({ schema_id: "storyos.problem.v1", code,
    message: "Not available." }, status);
  const P = `/api/v1/projects/${scope.project_id}`;
  // The fake matches the method and the whole path. It records and throws on each other request.
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    // A path outside the Project keeps its prefix, so it matches no route.
    const name = `${init?.method ?? "GET"} ${path.startsWith(`${P}/`) ? path.slice(P.length) : `outside ${path}`}`;
    requests.push(name);
    if (name === "GET /assistance") return jsonResponse({ ...assistanceFixture, project_scope: scope });
    if (name === "GET /skills") return jsonResponse({ ...skillsFixture, project_scope: scope, skills: setup.skills ?? [] });
    if (name === "GET /conversations") {
      await setup.listHeld;
      if (setup.list === "failed") return problem("project_store_unavailable", 503);
      return jsonResponse({ ...listFixture, conversations: Array.isArray(setup.list) ? setup.list : [],
        completeness: setup.truncated === true ? "truncated" : "complete",
        project_scope: setup.list === "other_scope" ? { ...scope, project_id: id("f98") } : scope });
    }
    // The Conversations of the stored Runs, and `MISSING`, which the Host does not give.
    const conversationId = [...runs.map((run) => run.conversationId), MISSING]
      .find((conversation) => name === `GET /conversations/${conversation}`);
    if (conversationId !== undefined) {
      const rows = runs.filter((run) => run.conversationId === conversationId);
      if (rows.length === 0) return problem("resource_unavailable", 404);
      return jsonResponse(conversationAnswer(scope, rows.map((run) => ({ read: runRead(run), message: run.message,
        chapterId: CHAPTER })), { conversation_id: conversationId,
        completeness: setup.truncated === true ? "truncated" : "complete", ...setup.conversationOverride }));
    }
    if (runs.some((run) => name === `GET /agent-runs/${run.runId}/watch`)) return watch.answer(init);
    const read = newest(name, "");
    if (read !== undefined) return jsonResponse(runRead(read));
    if (name === "POST /agent-runs") keys.add(new Headers(init?.headers).get("idempotency-key") ?? "");
    if ([...keys].some((key) => name === `POST /agent-run-outcomes/${key}/close`)) return jsonResponse({
      schema_id: "storyos.command.close-agent-run-key.response.v1", correlation_id: id("f94"), project_scope: scope,
      outcome: { outcome_kind: "closed" } });
    if (setup.lost !== undefined && name === "POST /agent-runs") throw new TypeError("Failed to fetch");
    if (name !== "POST /agent-runs") {
      unexpected.push(name);
      throw new Error(`unexpected request ${name}`);
    }
    // createAgentRun: the Host admits the Run in the Conversation that the request names, or in Conversation C.
    const request = JSON.parse(String(init?.body)) as CreateAgentRunRequest;
    creates.push(request);
    await setup.createHeld;
    const conversation = request.create_agent_run_input.conversation;
    const created: StoredRun = { runId: id(`f2${creates.length}`), message: request.create_agent_run_input.author_message?.text ?? "",
      conversationId: conversation.kind === "existing" ? conversation.conversation_id : C, status: "completed" };
    runs.push(created);
    return jsonResponse({ ...createFixture, project_scope: scope, conversation_id: created.conversationId,
      effect: { ...createFixture.effect, run_id: created.runId, conversation_id: created.conversationId } }, 202);
  };
  const panelHost = openPanelHost();
  const host = panelHost.host;
  const mount = async (requested?: string) => {
    const context = { scope, chapterId: CHAPTER, canSubmit: !saving, waitsForSave: saving, baseUrl: location.origin,
      fetchImpl, cryptoImpl: crypto };
    await act(async () => {
      panelHost.root.render(setup.workspace === undefined ? createElement(WritingAssistantPanel, {
        collapsed: false, requestedConversationId: requested, context })
        : createElement(Workspace, { assistant: context, onConversationOpener: setup.workspace }));
    });
    await settle();
  };
  cleanup.push(async () => {
    await panelHost.close();
    expect({ unexpected, open: watch.open }).toEqual({ unexpected: [], open: 0 });
  });
  await mount(setup.requested);
  const click = async (selector: string) => {
    await act(async () => { host.querySelector<HTMLElement>(selector)!.click(); });
    await settle();
  };
  const panel = {
    requests, creates, runs, click, host,
    sendable: () => authorCanSend(host),
    historyButton: () => host.querySelector<HTMLButtonElement>("[data-assistant-conversation-history]")!,
    openList: () => click("[data-assistant-conversation-history]"),
    open: async (conversationId: string) => {
      await panel.openList();
      await click(`[data-assistant-conversation-entry="${conversationId}"]`);
    },
    send: async (text: string) => {
      host.querySelector("textarea")!.focus();
      await applyTrustedInput({ operation: "insert_text", text });
      await settle();
      await act(async () => { host.querySelector<HTMLButtonElement>("button.send-button")!.click(); });
      await settle();
    },
    /** The automatic save ends with no problem. */
    saved: async () => {
      saving = false;
      await mount();
    },
    /** Renders the workspace again with another function that gets the opener. */
    receive: async (next: (open: ConversationOpener | undefined) => void) => {
      setup.workspace = next;
      await mount();
    },
    /** Opens a Conversation with the function that the workspace gave. */
    openWith: async (open: ConversationOpener | undefined, conversationId: string) => {
      let result: OpenResult | undefined;
      await act(async () => { result = open!(conversationId); });
      await settle();
      return result;
    },
    text: () => host.querySelector("textarea")!.value,
    /** Sends the newest Run of the open Run Watch, as it is now, as one event. */
    refresh: async () => {
      const runId = host.querySelector("[data-writing-assistant]")!.getAttribute("data-assistant-run-id");
      await act(async () => { watch.last.send(runRead(runs.find((run) => run.runId === runId)!)); });
      await settle();
    },
    reload: async () => {
      await panelHost.reload();
      await mount();
    },
    /** The menu of 历史对话: each Conversation, the controls of the menu, and the lines that tell its state. */
    list: () => {
      const list = host.querySelector("[data-assistant-conversation-list]");
      return list === null ? null : {
        entries: [...list.querySelectorAll("[data-assistant-conversation-entry]")].map((row) => [
          row.querySelector(".menu-label")?.textContent, row.querySelector("time")?.getAttribute("datetime"),
          row.querySelector("time")?.textContent, row.getAttribute("aria-checked")]),
        controls: list.querySelectorAll("button:enabled, input, a").length,
        lines: [...list.querySelectorAll("[role=status]")].map((line) => line.textContent),
      };
    },
    /** Each exchange as its notice lines, its labels, its author message, and its result, in the order of the page. */
    exchanges: () => [...host.querySelectorAll("[data-assistant-history-run], [data-assistant-current-run]")]
      .map((section) => [...section.querySelectorAll(".assistant-author-message, .assistant-result, "
        + "[data-sent-reference-label], [data-sent-skill-label], [data-assistant-earlier-hidden], .memory-line-sum, [data-assistant-unknown-calls] li")]
        .map((line) => line.textContent)),
    status: () => host.querySelector(".assistant-conversation [role=status]")?.textContent ?? null,
    runStatus: () => host.querySelector("[data-assistant-run-status] .work-text")?.textContent ?? null,
    /** The time of the live line. */
    time: () => host.querySelector("[data-work-time]")?.textContent ?? null,
    /** The line of the empty panel: its text, and whether its button takes a press. */
    lastLine: () => {
      const line = host.querySelector("[data-last-conversation]");
      return line === null ? null : [line.textContent, !line.querySelector("button")!.disabled];
    },
  };
  return panel;
}

const run = (runId: string, conversationId: string, message: string, extra: Partial<StoredRun> = {}): StoredRun =>
  ({ runId, conversationId, message, status: "completed", ...extra });
const earlier = [run(id("f11"), A, "A first", { uses: [SKILL] }), run(id("f12"), A, "A second")];
const current = run(id("f13"), B, "B first");

const LISTED = "GET /conversations";
const listsIn = (panel: { requests: string[] }) => panel.requests.filter((name) => name === LISTED).length;

// The panel keeps the list (ADR 0175).
it("shows the kept list at the click of 历史对话, and replaces it with the answer of one read", async () => {
  const setup: Setup = { runs: earlier, stored: current, truncated: true,
    list: [entry(A, "A first", "2026-11-16T09:45:00.000Z")] };
  const panel = await openPanel(setup);
  const atLoad = listsIn(panel);
  panel.requests.length = 0;
  let answer = () => {};
  setup.listHeld = new Promise<void>((resolve) => { answer = resolve; });
  setup.list = [entry(B, "B first", "2026-11-16T10:15:00.000Z"), ...setup.list as ProjectConversationEntry[]];
  await panel.openList();
  const kept = panel.list();
  await act(async () => { answer(); });
  await expect.poll(() => panel.list()?.entries.length).toBe(2);
  const shown = panel.list();
  await panel.openList();
  const closed = panel.list();
  setup.list = "failed";
  await panel.openList();
  const failed = { list: panel.list(), status: panel.status() };
  await panel.openList();
  setup.list = "other_scope";
  await panel.openList();
  const otherScope = panel.list();
  await panel.openList();
  setup.list = [];
  setup.truncated = false;
  await panel.openList();

  const older = ["A first", "2026-11-16T09:45:00.000Z", since("2026-11-16T09:45:00.000Z"), "false"];
  expect({ atLoad, kept, shown, closed, failed, otherScope, empty: panel.list(), requests: panel.requests }).toEqual({
    atLoad: 1,
    kept: { entries: [older], controls: 1, lines: ["只显示最近的对话。"] },
    shown: { entries: [["B first", "2026-11-16T10:15:00.000Z", since("2026-11-16T10:15:00.000Z"), "true"], older],
      controls: 2, lines: ["只显示最近的对话。"] },
    closed: null, failed: { list: shown, status: null }, otherScope: shown,
    empty: { entries: [], controls: 0, lines: ["还没有对话。"] },
    requests: [LISTED, LISTED, LISTED, LISTED],
  });
});

it.each(["failed", "other_scope"] as const)("tells in 历史对话 that the read of the list is %s with no kept list, and reads"
  + " again at the next open", async (list) => {
  const setup: Setup = { runs: earlier, stored: current, list };
  const panel = await openPanel(setup);
  await panel.openList();
  const failed = { list: panel.list(), status: panel.status() };
  const usable = !panel.historyButton().disabled && !document.querySelector("textarea")!.disabled;
  await panel.openList();
  let answer = () => {};
  setup.listHeld = new Promise<void>((resolve) => { answer = resolve; });
  setup.list = [entry(A, "A first", "2026-11-16T09:45:00.000Z")];
  await panel.openList();
  const reading = panel.list();
  await act(async () => { answer(); });
  await expect.poll(() => panel.list()?.entries.length).toBe(1);

  expect({ failed, usable, reading, lists: listsIn(panel) }).toEqual({
    // The menu tells the failure, and the status line of the panel stays empty.
    failed: { list: { entries: [], controls: 0, lines: ["无法读取历史对话，请稍后再试。"] }, status: null }, usable: true,
    reading: { entries: [], controls: 0, lines: ["正在读取…"] }, lists: 3 });
});

it("shows the first answer in 历史对话 that opened before it, and replaces it with the answer of its own read", async () => {
  let first = () => {}, second = () => {};
  const setup: Setup = { runs: earlier, stored: current, list: [entry(A, "A first", "2026-11-16T09:45:00.000Z")],
    listHeld: new Promise<void>((resolve) => { first = resolve; }) };
  const panel = await openPanel(setup);
  await expect.poll(() => listsIn(panel)).toBe(1);
  setup.listHeld = new Promise<void>((resolve) => { second = resolve; });
  await panel.openList();
  const labels = () => panel.list()?.entries.map(([label]) => label);
  const reading = panel.list()?.lines;
  await act(async () => { first(); });
  await expect.poll(labels).toEqual(["A first"]);
  const filled = panel.list()?.lines;
  setup.list = [entry(B, "B first", "2026-11-16T10:15:00.000Z"), ...setup.list as ProjectConversationEntry[]];
  await act(async () => { second(); });
  await expect.poll(labels).toEqual(["B first", "A first"]);

  expect({ reading, filled, lists: listsIn(panel) }).toEqual({ reading: ["正在读取…"], filled: [], lists: 2 });
});

it("reads the list one time at the admission of a message, so 历史对话 shows its Conversation first at the click", async () => {
  const setup: Setup = { runs: earlier, stored: current, list: [entry(B, "B first", "2026-11-16T10:15:00.000Z")] };
  const panel = await openPanel(setup);
  const atLoad = listsIn(panel);
  await panel.click("[data-assistant-new-conversation]");
  const afterNew = listsIn(panel);
  setup.list = [entry(C, "C first", "2026-11-16T10:30:00.000Z"), ...setup.list as ProjectConversationEntry[]];
  await panel.send("C first");
  await expect.poll(panel.exchanges).toEqual([["C first", "Answer to C first"]]);
  const afterSend = listsIn(panel);
  setup.listHeld = new Promise<void>(() => {});
  await panel.openList();

  expect({ atLoad, afterNew, afterSend, labels: panel.list()?.entries.map(([label]) => label) })
    .toEqual({ atLoad: 1, afterNew: 1, afterSend: 2, labels: ["C first", "B first"] });
});

// The menu of 历史对话 (#2319): a slow read, a long list, a label with no text, a long label, and the keys. The open
// Conversation comes with the list, below the first view, and the highlight goes to it.
it("shows 正在读取… until the list answers, scrolls a list of 50 to the open Conversation, keeps the time of a cut"
  + " label, and opens a Conversation with the keys", async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  await new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; document.head.append(styles); });
  cleanup.push(async () => { styles.remove(); });
  let answer = () => {};
  const listHeld = new Promise<void>((resolve) => { answer = resolve; });
  const others = Array.from({ length: 46 }, (_, index) => entry(id(`a${String(index).padStart(2, "0")}`),
    `Other ${index}`, "2026-11-01T09:00:00.000Z"));
  const LONG = "长".repeat(80);
  const panel = await openPanel({ runs: earlier, stored: current, listHeld, list: [...others.slice(0, 20),
    entry(B, "B first", "2026-11-16T10:15:00.000Z"), entry(A, "A first", "2026-11-16T09:45:00.000Z"),
    entry(id("f97"), "  \n ", "2026-11-15T09:45:00.000Z"), entry(id("f96"), LONG, "2026-11-15T09:40:00.000Z"),
    ...others.slice(20)] });
  const menu = () => document.querySelector<HTMLElement>("[data-assistant-conversation-list]");
  panel.historyButton().focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(menu).not.toBeNull();
  const reading = { ...panel.list(), color: getComputedStyle(menu()!.querySelector("[role=status]")!).color };
  answer();
  await expect.poll(() => panel.list()?.entries.length).toBe(50);
  const box = menu()!.getBoundingClientRect();
  const row = (conversationId: string) => menu()!.querySelector(`[data-assistant-conversation-entry="${conversationId}"]`)!;
  const label = row(id("f96")).querySelector<HTMLElement>(".menu-label")!;
  const time = row(id("f96")).querySelector("time")!.getBoundingClientRect();
  const open = row(B).getBoundingClientRect();
  const shown = { heading: menu()!.querySelector(".menu-heading")?.textContent, width: Math.round(box.width),
    height: Math.round(box.height), scrolls: menu()!.scrollHeight > menu()!.clientHeight,
    openInView: open.top >= box.top && open.bottom <= box.bottom,
    timeColor: getComputedStyle(row(A).querySelector("time")!).color,
    blank: row(id("f97")).querySelector(".menu-label")?.textContent, cut: label.scrollWidth > label.clientWidth,
    time: time.width > 0 && time.right <= box.right };
  const focused = document.activeElement?.getAttribute("data-assistant-conversation-entry");
  await userEvent.keyboard("{ArrowDown}");
  const next = document.activeElement?.getAttribute("data-assistant-conversation-entry");
  await userEvent.keyboard("{Enter}");
  await expect.poll(panel.exchanges).toEqual([["dialogue-style-guide", "A first", "Answer to A first"],
    ["A second", "Answer to A second"]]);

  expect({ reading, shown, focused, next, closed: menu(), back: document.activeElement === panel.historyButton(),
    outside: panel.requests.filter((request) => request.startsWith("outside")) }).toEqual({
    reading: { entries: [], controls: 0, lines: ["正在读取…"], color: baseColour("--muted") },
    shown: { heading: "历史对话", width: 300, height: 405, scrolls: true, openInView: true,
      timeColor: baseColour("--muted"), blank: "无标题对话", cut: true, time: true },
    focused: B, next: A, closed: null, back: true, outside: [] });
});

// A send with no answer goes on with its tries. A choice in 历史对话, also of the same Conversation, works as 停止: the
// message goes back into the input, and the author can send again.
it("reads the open Conversation again when the author chooses it in 历史对话 during a send with no answer", async () => {
  const panel = await openPanel({ runs: [...earlier, current], lost: B,
    list: [entry(B, "B first", "2026-11-16T10:15:00.000Z")] });
  panel.host.querySelector("textarea")!.focus();
  await applyTrustedInput({ operation: "insert_text", text: "Again." });
  const before = { send: panel.sendable(), status: panel.status() };
  await panel.open(B);
  await expect.poll(panel.sendable).toBe(true);
  const reads = panel.requests.filter((name) => name.startsWith(`GET /conversations/`)
    || name.startsWith("GET /agent-runs") || name.endsWith("/close"));

  expect({ before, reads: reads.sort(), exchanges: panel.exchanges(), text: panel.text() }).toEqual({
    before: { send: false, status: null },
    reads: [`GET /conversations/${B}`, `POST /agent-run-outcomes/${id("f92")}/close`],
    exchanges: [["B first", "Answer to B first"]], text: "Lost.\nAgain." });
});

// The workspace gives the function that opens a Conversation in the panel with no page load (the settings card uses
// it). It opens a collapsed panel, keeps the draft, and works during a send with no answer as 历史对话 does: the message
// goes back into the input.
it("opens a Conversation with the function of the workspace, from a collapsed panel, and keeps the draft", async () => {
  let release = () => {};
  const createHeld = new Promise<void>((resolve) => { release = resolve; });
  const given: Array<ConversationOpener | undefined> = [];
  const panel = await openPanel({ runs: earlier, stored: current, createHeld, workspace: (open) => given.push(open) });
  const open = given.at(-1);
  panel.host.querySelector("textarea")!.focus();
  await applyTrustedInput({ operation: "insert_text", text: "Draft." });
  await panel.click("[data-assistant-toggle]");
  const collapsed = panel.host.querySelector(".assistant-body")!.hasAttribute("hidden");
  panel.requests.length = 0;
  const first = await panel.openWith(open, A);
  const opened = { first, shown: !panel.host.querySelector(".assistant-body")!.hasAttribute("hidden"),
    expanded: panel.host.querySelector("[data-assistant-toggle]")!.getAttribute("aria-expanded"),
    exchanges: panel.exchanges(), text: panel.text(), requests: [...panel.requests] };
  await panel.openWith(open, MISSING);
  const missing = panel.status();
  await panel.openWith(open, A);
  await act(async () => { panel.host.querySelector<HTMLButtonElement>("button.send-button")!.click(); });
  await expect.poll(() => panel.creates.length).toBe(1);
  panel.requests.length = 0;
  const sending = { started: await panel.openWith(open, A), text: panel.text(), exchanges: panel.exchanges().length };
  release();
  await expect.poll(panel.runStatus).toBe(null);
  const replaced: Array<ConversationOpener | undefined> = [];
  await panel.receive((next) => replaced.push(next));

  expect({ collapsed, opened, missing, sending, given: given.map((item) => typeof item),
    replaced: replaced.map((item) => typeof item) }).toEqual({
    collapsed: true,
    opened: { first: { opened: true }, shown: true, expanded: "true", exchanges: [["dialogue-style-guide", "A first", "Answer to A first"],
      ["A second", "Answer to A second"]], text: "Draft.",
      requests: [`GET /conversations/${A}`] },
    missing: "无法打开这段对话，请稍后再试。",
    sending: { started: { opened: true }, text: "Draft.", exchanges: 2 },
    // The earlier function gets `undefined` when the new one gets the opener.
    given: ["function", "undefined"], replaced: ["function"] });
});

// The message of the author (docs/design/ui-standards.md, "Writing assistant"): a bubble at the right with the width
// of its text and at most 85% of the column, with its labels above it. A Skill label has the spark and the name of the
// Skill list, and a screen reader reads that it is a Skill.
it("shows the labels above each bubble at the right, keeps the line breaks and a long word in the bubble, and names a"
  + " Skill as the Skill list does", async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  await new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; document.head.append(styles); });
  cleanup.push(async () => { styles.remove(); });
  const [EARLIER, STEERING] = [id("f31"), id("f32")];
  const [REFERENCE, GUIDANCE_REFERENCE, LINES, WORD] = ["第 1 章 渡口（第 1–2 段）", "第 1 章 渡口（第 3 段）",
    "第一行\n\n\n第四行", "a".repeat(200)];
  const listed = { ...skillsFixture.skills[0]!, description: "对话：小说对话的规则。" };
  const steered = { ...agentRunFixture, project_scope: scope, run_id: EARLIER, conversation_id: B, status: "completed",
    timeline: [{ kind: "steering_input", steering_input: { steering_input_id: STEERING, input_position: "1",
      author_message: WORD } }] };
  const panel = await openPanel({ runs: [current], stored: current, skills: [listed], history: [{ requestId: id("f33"),
    chapterId: CHAPTER, conversationId: B, runId: EARLIER, run: steered, message: LINES, status: "completed",
    result: "好的。", referenceLabels: [REFERENCE], skillNames: [listed.reference.name, "not-listed"],
    guidance: [{ steeringInputId: STEERING, labels: [GUIDANCE_REFERENCE], references: [] }] }] });
  panel.host.style.width = "390px";
  const symbolOf = (label: Element) => {
    const path = label.querySelector("svg path")?.getAttribute("d");
    return path === "M3 4h10M3 8h10M3 12h6" ? "lines" : path === "M8 1.5l1.5 5 5 1.5-5 1.5-1.5 5-1.5-5-5-1.5 5-1.5z"
      ? "spark" : path;
  };
  const messages = [...panel.host.querySelectorAll<HTMLElement>(".assistant-author")].map((author) => {
    const bubble = author.querySelector<HTMLElement>(".assistant-author-message")!;
    const labels = author.querySelector(".assistant-reference-labels");
    const column = author.closest(".assistant-exchange")!;
    const inner = column.getBoundingClientRect().right - parseFloat(getComputedStyle(column).paddingRight);
    const box = bubble.getBoundingClientRect();
    return {
      labels: labels === null ? null : [...labels.children].map((label) => ({ text: label.textContent,
        symbol: symbolOf(label), read: label.querySelector("[role=img]")?.getAttribute("aria-label") ?? null })),
      labelsFirst: labels === null || ((labels.compareDocumentPosition(bubble) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
        && labels.getBoundingClientRect().bottom <= box.top),
      atRight: Math.round(inner - box.right),
      widthOfColumn: Math.round(box.width / author.getBoundingClientRect().width * 100),
      lines: Math.round((box.height - 16) / 22),
      inside: bubble.scrollWidth <= bubble.clientWidth,
      text: bubble.textContent,
    };
  });
  const look = getComputedStyle(panel.host.querySelector(".assistant-author-message")!);

  expect({ messages, look: { radius: look.borderTopLeftRadius, fill: look.backgroundColor, padding: look.padding } })
    .toEqual({
      messages: [
        { labels: [{ text: REFERENCE, symbol: "lines", read: null }, { text: "对话", symbol: "spark", read: "技能" },
          { text: "not-listed", symbol: "spark", read: "技能" }], labelsFirst: true, atRight: 0,
        widthOfColumn: expect.toSatisfy((width: number) => width < 85), lines: 4, inside: true, text: LINES },
        { labels: [{ text: GUIDANCE_REFERENCE, symbol: "lines", read: null }], labelsFirst: true, atRight: 0,
          widthOfColumn: 85, lines: expect.toSatisfy((lines: number) => lines > 1), inside: true, text: WORD },
        { labels: null, labelsFirst: true, atRight: 0, widthOfColumn: expect.toSatisfy((width: number) => width < 25),
          lines: 1, inside: true, text: "B first" },
      ],
      look: { radius: "12px", fill: baseColour("--fill"), padding: "8px 14px" },
    });
});

it("opens an earlier Conversation with only its exchanges, the oldest first",
  async () => {
    const panel = await openPanel({ runs: earlier, stored: current, list: [entry(A, "A first", "2026-11-16T09:45:00.000Z")],
      truncated: true });
    panel.requests.length = 0;
    await panel.open(A);
    const opened = panel.exchanges();
    const requests = [...panel.requests];
    await panel.reload();

    const reloadRequests = panel.requests.slice(requests.length);

    expect({ opened, requests, reloaded: panel.exchanges(), reloadRequests })
      .toEqual({
        opened: [["更早的消息没有显示。", "dialogue-style-guide", "A first", "Answer to A first"],
          ["A second", "Answer to A second"]],
        requests: [LISTED, `GET /conversations/${A}`],
        reloaded: [["更早的消息没有显示。", "dialogue-style-guide", "A first", "Answer to A first"],
          ["A second", "Answer to A second"]],
        // A reload reads the newest Run of the recorded Conversation, and not the Conversation again.
        reloadRequests: [...MOUNTED, `GET /agent-runs/${id("f12")}`, LISTED],
      });
  });

// The Conversation read has the shown data of each Run and the Run read answer of the newest Run (ADR 0175). The
// Memory write of the second Run shows only from its results, and its research call from its unknown calls (#2539).
it("opens a Conversation of 3 Runs with one request, and shows each result", async () => {
  const remembered: AgentRunResultInspect = { kind: "memory_write", decision_id: id("f99"), action: "create",
    memory_entry_id: id("f98"), entry_type: "other", title: "Harbor", current: true };
  const three = [earlier[0]!, run(id("f12"), A, "A second", { before: [remembered],
    unknownCalls: [{ tool_call_id: id("f97"), decision_id: id("f96"), late_result: false,
      call: { kind: "search", query: "harbour log", outcome: "unknown" } }] }), run(id("f16"), A, "A third")];
  const panel = await openPanel({ runs: three, stored: current, list: [entry(A, "A first", "2026-11-16T09:45:00.000Z")] });
  panel.requests.length = 0;
  await panel.open(A);

  expect({ opened: panel.exchanges(), requests: panel.requests }).toEqual({
    opened: [["dialogue-style-guide", "A first", "Answer to A first"],
      ["A second", "Answer to A second", "可能已联网搜索，但没有收到结果：harbour log", "已记住：其他 · Harbor"], ["A third", "Answer to A third"]],
    requests: [LISTED, `GET /conversations/${A}`],
  });
});

it("keeps a suggestion below the steering input that came before its call in an earlier turn", async () => {
  const CALL = id("f95");
  const suggestion: AgentRunResultInspect = { kind: "proposal", tool_call_id: CALL, decision_id: id("f96"), proposal_id: id("f97"),
    locations: [] };
  const panel = await openPanel({ requested: A,
    runs: ["f11", "f12"].map((run) => ({ runId: id(run), conversationId: A, message: "Shorten it.", status: "completed", before: [suggestion] })),
    runOverride: { timeline: [
      { kind: "kept_text", model_attempt_id: id("f93"), text: "The first answer." },
      { kind: "steering_input", steering_input: { steering_input_id: id("f94"), input_position: "1", author_message: "And the end?",
        input_snapshot_id: id("f9a"), model_attempt_id: id("f9b") } },
      { kind: "tool_use", tool_call_id: CALL, tool_use: { kind: "change_proposal", state: "done" } }] } });
  const parts = (turn: string) => [...panel.host.querySelectorAll(
    `[${turn}] :is(.assistant-result, [data-steering-input], .assistant-steps > button)`)].map((part) => part.textContent);

  const shown = ["The first answer.", "And the end?", "写了修改建议", "本次修改建议已生成，可以在正文中查看。", "Answer to Shorten it."];
  await expect.poll(() => [parts("data-assistant-history-run"), parts("data-assistant-current-run")]).toEqual([shown, shown]);
});

it("opens an earlier Conversation when the browser storage is full, and only the reload record is lost", async () => {
  const panel = await openPanel({ runs: earlier, stored: current, list: [entry(A, "A first", "2026-11-16T09:45:00.000Z")],
    truncated: true });
  const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
  });
  cleanup.push(async () => { full.mockRestore(); });
  await panel.open(A);

  expect({ opened: panel.exchanges(), status: panel.status(), saves: full.mock.calls.length }).toEqual({
    opened: [["更早的消息没有显示。", "dialogue-style-guide", "A first", "Answer to A first"],
      ["A second", "Answer to A second"]],
    status: null,
    saves: 1,
  });
});

it("continues the opened Conversation, and `新对话` then starts a new Conversation", async () => {
  const panel = await openPanel({ runs: earlier, stored: current, list: [entry(A, "A first", "2026-11-16T09:45:00.000Z")] });
  await panel.open(A);
  await panel.send("A third");
  const continued = panel.exchanges();
  await panel.click("[data-assistant-new-conversation]");
  await panel.send("C first");

  expect({ conversations: panel.creates.map((request) => request.create_agent_run_input.conversation),
    continued, last: panel.exchanges().at(-1) }).toEqual({
    conversations: [{ kind: "existing", conversation_id: A, after_run_id: id("f12") }, { kind: "new" }],
    continued: [["dialogue-style-guide", "A first", "Answer to A first"], ["A second", "Answer to A second"],
      ["A third", "Answer to A third"]],
    last: ["C first", "Answer to C first"],
  });
});

it("follows the newest Run of an opened Conversation until it settles, with the controls of a Run in progress",
  async () => {
    const claimed = run(id("f14"), A, "A in progress", { status: "claimed" });
    const panel = await openPanel({ runs: [earlier[0]!, claimed], stored: current,
      list: [entry(A, "A first", "2026-11-16T09:45:00.000Z")] });
    await panel.open(A);
    // The answer of the open has the Run read answer of the newest Run, so the Run Watch opens with no Run read.
    const inProgress = { runStatus: panel.runStatus(), history: panel.historyButton().disabled,
      cancel: document.querySelector("[data-cancel-agent-run]") !== null,
      send: authorCanSend(),
      reads: panel.requests.filter((request) => request.startsWith(`GET /agent-runs/${claimed.runId}`)) };
    claimed.status = "completed";
    await panel.refresh();

    expect({ inProgress, settled: panel.exchanges().at(-1), history: panel.historyButton().disabled }).toEqual({
      inProgress: { runStatus: "正在思考…", history: true, cancel: true, send: false,
        reads: [`GET /agent-runs/${claimed.runId}/watch`] },
      settled: ["A in progress", "Answer to A in progress"],
      history: false,
    });
  });

// The text of the answer of an open grows as the text of a Run Watch read, so `正在思考…` does not show above it.
it("shows no 正在思考… above the growing answer of the newest Run of an opened Conversation", async () => {
  const claimed = run(id("f14"), A, "A in progress", { status: "claimed" });
  const panel = await openPanel({ runs: [earlier[0]!, claimed], stored: current,
    list: [entry(A, "A first", "2026-11-16T09:45:00.000Z")], runOverride: { run_preview: { answer_text: "节奏偏慢。" } } });
  await panel.open(A);
  await expect.poll(() => document.querySelector("[data-assistant-current-run] [data-work-note]")?.textContent)
    .toBe("节奏偏慢。");

  expect(panel.runStatus()).toBe(null);
});

// #2523: the text of the open is known to the pacing, and the next text of the Run is paced from its first character.
it("paces the next text of the newest Run of an opened Conversation that has a text", async () => {
  const claimed = run(id("f14"), A, "A in progress", { status: "claimed" });
  const setup: Setup = { runs: [earlier[0]!, claimed], stored: current,
    list: [entry(A, "A first", "2026-11-16T09:45:00.000Z")], runOverride: { run_preview: { answer_text: "节奏偏慢。" } } };
  const panel = await openPanel(setup);
  await panel.open(A);
  await expect.poll(() => document.querySelector("[data-assistant-current-run] [data-work-note]")?.textContent)
    .toBe("节奏偏慢。");
  const said = "我先读第 3 章，看林舟在渡口等船的那一段，再看船夫的话是不是太多了，然后决定从哪里开始改。";
  const lengths: number[] = [];
  let sampling = true;
  const sample = () => {
    if (!sampling) return;
    const note = document.querySelectorAll("[data-work-note]")[1] ?? null;
    if (note !== null) lengths.push(note.textContent!.length);
    requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
  setup.runOverride = { run_preview: { work_notes: ["节奏偏慢。", said] } };
  await panel.refresh();
  await expect.poll(() => lengths.at(-1), { timeout: 5000 }).toBe(said.length);
  sampling = false;

  expect(lengths[0]).toBeLessThanOrEqual(3);
});

// Issue 2645.
it("shows the time of the newest Run of a Conversation from its open in 历史对话", async () => {
  const claimed = run(id("f14"), A, "A in progress", { status: "claimed" });
  const panel = await openPanel({ runs: [earlier[0]!, claimed], stored: current,
    list: [entry(A, "A first", "2026-11-16T09:45:00.000Z")], started: new Date(Date.now() - 600_000).toISOString() });
  await panel.open(A);

  expect([panel.runStatus(), panel.time()]).toEqual(["正在思考…", expect.stringMatching(/^10 分 \d+ 秒$/)]);
});

it("shows an empty panel in a new browser session and reads no Conversation, only their list", async () => {
  const panel = await openPanel({ runs: earlier });

  expect({ exchanges: panel.exchanges(), line: panel.lastLine(), requests: panel.requests })
    .toEqual({ exchanges: [], line: null, requests: [...MOUNTED, "GET /conversations"] });
});

// Issue 2639: the line of an empty panel to the newest Conversation.
const LIST = [entry(A, "A first", "2026-11-16T10:15:00.000Z"), entry(B, "B first", "2026-11-16T09:45:00.000Z")];
const LINE = () => [`上次的对话：A first${since("2026-11-16T10:15:00.000Z")}`, true];

it("shows the newest Conversation in an empty panel, and a click opens it as its row in 历史对话 does", async () => {
  const panel = await openPanel({ runs: earlier, list: LIST });
  const empty = { line: panel.lastLine(), focus: document.activeElement === document.body };
  await panel.click("[data-last-conversation] button");

  expect({ empty, line: panel.lastLine(), exchanges: panel.exchanges(), focus: document.activeElement === panel.historyButton() })
    .toEqual({ empty: { line: LINE(), focus: true }, line: null,
      exchanges: [["dialogue-style-guide", "A first", "Answer to A first"], ["A second", "Answer to A second"]], focus: true });
});

it("shows the line at the click of 新对话 from the kept list with no read, and not with a Conversation, also after a"
  + " reload", async () => {
  const panel = await openPanel({ runs: earlier, stored: current, list: LIST });
  const shows = [panel.lastLine(), listsIn(panel)];
  await panel.reload();
  const reloaded = [panel.lastLine(), listsIn(panel)];
  act(() => { panel.host.querySelector<HTMLElement>("[data-assistant-new-conversation]")!.click(); });
  const fresh = panel.lastLine();
  await settle();

  expect({ shows, reloaded, fresh, lists: listsIn(panel) })
    .toEqual({ shows: [null, 1], reloaded: [null, 2], fresh: LINE(), lists: 2 });
});

it.each(["failed", "other_scope"] as const)("shows no line and no message when the read of the list is %s", async (list) => {
  const panel = await openPanel({ runs: earlier, list });

  expect({ line: panel.lastLine(), text: panel.host.querySelector(".assistant-conversation")?.textContent, status: panel.status() })
    .toEqual({ line: null, text: "", status: null });
});

it.each([["a send", false], ["a message that waits for the save", true]])(
  "takes the line away at %s, and the message starts a new Conversation", async (_, saving) => {
    const panel = await openPanel({ runs: earlier, list: LIST, saving });
    const before = panel.lastLine();
    await panel.send("C first");
    const after = panel.lastLine();
    if (saving) await panel.saved();

    expect({ before, after, conversations: panel.creates.map((request) => request.create_agent_run_input.conversation) })
      .toEqual({ before: LINE(), after: null, conversations: [{ kind: "new" }] });
  });

it("shows no line when the list answers after a send", async () => {
  let answer = () => {};
  const panel = await openPanel({ runs: earlier, list: LIST, listHeld: new Promise<void>((resolve) => { answer = resolve; }) });
  const waiting = panel.lastLine();
  await panel.send("C first");
  await act(async () => { answer(); });
  await frames(2);

  expect([waiting, panel.lastLine(), panel.exchanges()]).toEqual([null, null, [["C first", "Answer to C first"]]]);
});

it.each([
  ["a Conversation of the Project", { requested: A, runs: [earlier[0]!, run(id("f17"), A, "A second")] },
    [`GET /conversations/${A}`, LISTED], null],
  ["a value that is not a UUID", { requested: "conversation-a" }, [LISTED], NOT_FOUND],
  ["a Conversation that the Host does not give", { requested: MISSING }, [`GET /conversations/${MISSING}`, LISTED], NOT_FOUND],
  ["a response of another Project Scope", { requested: A,
    conversationOverride: { project_scope: { ...scope, project_id: id("f98") } } }, [`GET /conversations/${A}`, LISTED], NOT_FOUND],
  ["a newest Run of another Conversation", { requested: A, runOverride: { conversation_id: B } },
    [`GET /conversations/${A}`, LISTED], NOT_FOUND],
  ["a panel with a request that is not settled", { requested: A, stored: run(id("f15"), B, "B waits", { status: "queued" }) },
    [`GET /agent-runs/${id("f15")}`, `GET /agent-runs/${id("f15")}/watch`, LISTED], NOT_FOUND],
] as const)("opens the Conversation of the address for %s, or gives one sentence", async (_, setup, requests, status) => {
  const panel = await openPanel({ runs: earlier, ...setup });
  const shown = panel.exchanges().filter((exchange) => exchange.some((line) => line?.startsWith("A")));

  expect({ requests: panel.requests, status: panel.status(), shown: shown.length }).toEqual({
    requests: [...MOUNTED, ...requests], status, shown: status === null ? 2 : 0 });
});

// #1994: a message sent during the automatic save waits for that save.
it.each([
  ["opens", A, null],
  ["fails to open", MISSING, "无法打开这段对话，请稍后再试。"],
] as const)("sends no message that waited for the save after the author %s a Conversation from the history",
  async (_, conversationId, status) => {
    const panel = await openPanel({ runs: earlier, saving: true, list: [entry(conversationId, "A first",
      "2026-11-16T09:45:00.000Z")] });
    await panel.send("Help.");
    const waiting = panel.creates.length;
    await panel.open(conversationId);
    const opened = panel.status();
    await panel.saved();
    const saved = { creates: panel.creates.length, text: panel.text() };
    await panel.click("button.send-button");
    await expect.poll(() => panel.creates.length).toBe(1);

    expect({ waiting, opened, saved, conversation: panel.creates[0]!.create_agent_run_input.conversation.kind }).toEqual({
      waiting: 0, opened: status, saved: { creates: 0, text: "Help." },
      conversation: status === null ? "existing" : "new" });
  });
