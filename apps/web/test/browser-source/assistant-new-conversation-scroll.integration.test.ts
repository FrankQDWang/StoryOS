import { act, createElement } from "react";
import { afterEach, beforeEach, expect, it } from "vitest";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import challengeFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-project-command-challenge.json";
import conversationFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-conversation.json";
import createFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-agent-run.json";
import listFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-project-conversations.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import sourcesFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-research-sources.json";
import treeFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-manuscript-tree.json";
import type { CreateAgentRunRequest } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { openPanelHost } from "./assistant-panel-harness.ts";
import { CHAPTER, OWNER, jsonResponse } from "./scenario.ts";

// `新对话` shows an empty new Conversation, and the panel shows the newest message.
// Each test has its own Project: the page keeps the research reads of a Project (research-turn.tsx), and a test must
// not use the reads of another test.
let scope = { owner_user_id: OWNER, project_id: "" };
let project = "";
beforeEach(() => {
  scope = { owner_user_id: OWNER, project_id: crypto.randomUUID() };
  project = `/api/v1/projects/${scope.project_id}`;
});
const id = (suffix: string) => `018f0000-0000-7001-8000-000000000${suffix}`;
const [A, B, C] = [id("f8b"), id("f8c"), id("f8d")];
const NEW_RUN = id("f8a");

type StoredRun = { runId: string; conversationId: string; message: string };
const EARLIER: StoredRun[] = [{ runId: id("f86"), conversationId: A, message: "A first" },
  { runId: id("f87"), conversationId: A, message: "A second" }, { runId: id("f88"), conversationId: A, message: "A third" }];
const CURRENT: StoredRun = { runId: id("f89"), conversationId: A, message: "A fourth" };
const IN_B: StoredRun = { runId: id("f8f"), conversationId: B, message: "B first" };
// An answer of six lines, so that its arrival makes the panel higher.
const answerTo = (message: string) => [`Answer to ${message}`, "第二行", "第三行", "第四行", "第五行", "第六行"].join("\n");
const answer = (run: StoredRun) => answerTo(run.message);
// A completed advisory Run has its final answer as its one result, as the Server gives it.
const runRead = (run: StoredRun) => ({ ...agentRunFixture, project_scope: scope, run_id: run.runId,
  conversation_id: run.conversationId, status: "completed",
  results: [{ kind: "answer", decision_id: id("f8e"), text: answer(run) }], decision: { kind: "advisory",
    decision_id: id("f8e"), selected: true, text: answer(run), continuation: { kind: "absent" } } });

// The test page has no style sheet of the workspace. This gives the panel a height, so that it scrolls.
const style = document.createElement("style");
// The rule of `.assistant-result` is the rule of writing-workspace.css, so that each line of an answer shows as a line.
style.textContent = ".assistant-conversation { height: 200px; overflow: auto; } .assistant-result { white-space: pre-wrap; }";
document.head.append(style);

let cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const step of cleanup) await step();
  cleanup = [];
});

/**
 * Opens the panel on a fake Server that holds `runs`. The browser session holds `stored` with the earlier exchanges
 * `earlier` of its Conversation. The fake serves only the exact requests of the panel, and a route of `held` answers
 * only after its `release`. With `saving`, the automatic save of the editor is in progress until `saved`.
 */
async function openPanel({ stored, earlier = [], runs = [], held = [], saving: startSaving = false }: {
  stored?: StoredRun; earlier?: StoredRun[]; runs?: StoredRun[]; held?: readonly string[]; saving?: boolean }) {
  let saving = startSaving;
  if (stored !== undefined) {
    sessionStorage.setItem(`prose_request:${OWNER}:${scope.project_id}`, JSON.stringify({ scope,
      message: stored.message, chapterId: CHAPTER, correlationId: id("f80"),
      idempotencyKey: id("f81"), snapshotId: id("f82"), runId: stored.runId, conversationId: stored.conversationId,
      history: earlier.map((run, at) => ({ requestId: id(`f8${at + 3}`), chapterId: CHAPTER,
        conversationId: run.conversationId, runId: run.runId, run: runRead(run), message: run.message,
        status: "completed", result: answer(run) })) }));
  }
  const known = [...earlier, ...runs, ...stored === undefined ? [] : [stored]];
  const holds = new Map(held.map((route) => {
    let release = () => {};
    const promise = new Promise<void>((resolve) => { release = resolve; });
    return [route, { promise, release }];
  }));
  const reached = new Set<string>();
  const creates: CreateAgentRunRequest[] = [];
  const unexpected: string[] = [];
  const requests: string[] = [];
  let skillReads = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    // The fake records each request before it checks the route.
    requests.push(`${init?.method ?? "GET"} ${path.startsWith(`${project}/`) ? path.slice(project.length) : path}`);
    // Each route of the fake has the Project in its path. Another path is an unexpected request.
    if (!path.startsWith(`${project}/`)) {
      unexpected.push(`${init?.method ?? "GET"} ${path}`);
      throw new TypeError(`unexpected request ${init?.method ?? "GET"} ${path}`);
    }
    const route = `${init?.method ?? "GET"} ${path.slice(project.length)}`;
    if (holds.has(route)) reached.add(route);
    await holds.get(route)?.promise;
    if (route === "GET /assistance") return jsonResponse({ ...assistanceFixture, project_scope: scope });
    if (route === "GET /skills") {
      skillReads += 1;
      return jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] });
    }
    if (route === "GET /manuscript/tree") return jsonResponse({ ...treeFixture, project_scope: scope,
      snapshot: { ...treeFixture.snapshot, project_scope: scope } });
    if (route === "POST /anti-forgery-challenges") return jsonResponse(challengeFixture);
    if (route === "GET /conversations") return jsonResponse({ ...listFixture, project_scope: scope, completeness: "complete",
      conversations: [{ conversation_id: A, label: "A first", first_run_created_at: "2026-11-29T09:00:00.000Z",
        newest_run_created_at: "2026-11-29T09:30:00.000Z", newest_run_status: "completed" }] });
    if (route === `GET /conversations/${A}`) return jsonResponse({ ...conversationFixture, project_scope: scope,
      conversation_id: A, completeness: "complete", runs: known.filter((run) => run.conversationId === A)
        // Each row has the shown data of the Run read of its Run (ADR 0115).
        .map((run) => ({ run_id: run.runId, author_message: run.message, chapter_id: CHAPTER, status: "completed",
          created_at: "2026-11-29T09:30:00.000Z", steering_inputs: [], decision: runRead(run).decision,
          results: runRead(run).results,
          unknown_create_successor: { kind: "absent" } })) });
    for (const run of known) {
      if (route === `GET /agent-runs/${run.runId}`) return jsonResponse(runRead(run));
      if (route === `GET /agent-runs/${run.runId}/research-sources`) return jsonResponse({ ...sourcesFixture,
        project_scope: scope, run_id: run.runId, snapshots: [], gaps: [], unknown_calls: [] });
    }
    if (route === "POST /agent-runs" && creates.length === 0) {
      const request = JSON.parse(String(init?.body)) as CreateAgentRunRequest;
      creates.push(request);
      const conversation = request.create_agent_run_input.conversation;
      const conversationId = conversation.kind === "existing" ? conversation.conversation_id : C;
      known.push({ runId: NEW_RUN, conversationId, message: request.create_agent_run_input.author_message?.text ?? "" });
      return jsonResponse({ ...createFixture, project_scope: scope, conversation_id: conversationId,
        effect: { ...createFixture.effect, run_id: NEW_RUN, conversation_id: conversationId } }, 202);
    }
    unexpected.push(route);
    throw new TypeError(`unexpected request ${route}`);
  };
  const panelHost = openPanelHost();
  const host = panelHost.host;
  const render = async (collapsed: boolean) => {
    await act(async () => {
      panelHost.root.render(createElement(WritingAssistantPanel, {
        collapsed,
        context: { scope, chapterId: CHAPTER, canSubmit: !saving, waitsForSave: saving, baseUrl: location.origin,
          fetchImpl, cryptoImpl: crypto },
      }));
    });
  };
  // The panel is ready when it shows the availability and read the Skills.
  const mount = async () => {
    const reads = skillReads;
    await render(false);
    await expect.poll(() => host.querySelector("[data-assistant-availability=available]") !== null
      && skillReads > reads).toBe(true);
  };
  cleanup.push(() => panelHost.close());
  cleanup.push(async () => { expect(unexpected).toEqual([]); });
  await mount();
  const view = () => host.querySelector<HTMLElement>(".assistant-conversation")!;
  const panel = {
    creates, view, requests,
    release: (route: string) => holds.get(route)!.release(),
    /** True when the fake holds the answer to `route`. */
    reached: (route: string) => reached.has(route),
    collapse: () => render(true),
    /** The automatic save ends with no problem. */
    saved: async () => {
      saving = false;
      await render(false);
    },
    expand: () => render(false),
    /** The history of the request record of the browser session. */
    storedHistory: () => (JSON.parse(sessionStorage.getItem(`prose_request:${OWNER}:${scope.project_id}`)!) as
      { history?: unknown[] }).history,
    reload: async () => {
      await panelHost.reload();
      await mount();
    },
    click: async (selector: string) => {
      await act(async () => { host.querySelector<HTMLElement>(selector)!.click(); });
    },
    send: async (text: string) => {
      host.querySelector("textarea")!.focus();
      await applyTrustedInput({ operation: "insert_text", text });
      await act(async () => { host.querySelector<HTMLButtonElement>("button.send-button")!.click(); });
    },
    /** Each exchange as its author message and its result. */
    exchanges: () => [...host.querySelectorAll("[data-assistant-history-run], [data-assistant-current-run]")]
      .map((section) => [...section.querySelectorAll(".assistant-author-message, .assistant-result")]
        .map((line) => line.textContent)),
    /** The lines of the panel that are not in an exchange or in the list. */
    lines: () => [...view().querySelectorAll(":scope > p")].map((line) => line.textContent),
    boundaries: () => view().querySelectorAll(".assistant-conversation-boundary").length,
    /** True when the panel shows its bottom. */
    atBottom: () => view().scrollHeight - view().scrollTop - view().clientHeight < 2,
    /** True when `selector` is in the visible part of the panel. */
    visible: (selector: string) => {
      const shown = view().getBoundingClientRect();
      const element = host.querySelector(selector)?.getBoundingClientRect();
      return element !== undefined && element.top >= shown.top - 1 && element.bottom <= shown.bottom + 1;
    },
    /** Scrolls the panel as the author does, and waits for the scroll event when the panel moves. */
    scroll: async (top: number) => {
      if (view().scrollTop === top) return;
      const scrolled = new Promise((resolve) => { view().addEventListener("scroll", resolve, { once: true }); });
      view().scrollTop = top;
      await scrolled;
    },
  };
  return panel;
}

const shownExchanges = (runs: StoredRun[], waiting: readonly string[] = []) => runs.map((run) =>
  waiting.includes(run.runId) ? [run.message] : [run.message, answer(run)]);
const CURRENT_READ = `GET /agent-runs/${CURRENT.runId}`;
const NEW_READ = `GET /agent-runs/${NEW_RUN}`;
const RESULT = "[data-assistant-current-run] .assistant-result";

it("shows an empty new Conversation after `新对话` and after a reload, and keeps the earlier one in `历史对话`",
  async () => {
    const panel = await openPanel({ stored: CURRENT, earlier: EARLIER });
    await expect.poll(panel.exchanges).toEqual(shownExchanges([...EARLIER, CURRENT]));
    await panel.click("[data-assistant-new-conversation]");
    const fresh = { exchanges: panel.exchanges(), lines: panel.lines(), boundaries: panel.boundaries() };
    await panel.reload();
    const reloaded = { exchanges: panel.exchanges(), lines: panel.lines(), boundaries: panel.boundaries() };
    await panel.click("[data-assistant-conversation-history]");
    await expect.poll(() => document.querySelector(`[data-assistant-conversation-entry="${A}"]`) !== null).toBe(true);
    // The empty new Conversation is not in the list, so no entry has the check.
    const listed = document.querySelectorAll("[data-assistant-conversation-list] [aria-checked=true]").length;
    await panel.click(`[data-assistant-conversation-entry="${A}"]`);

    await expect.poll(panel.exchanges).toEqual(shownExchanges([...EARLIER, CURRENT]));
    expect({ fresh, reloaded, listed }).toEqual({ fresh: { exchanges: [], lines: [], boundaries: 0 },
      reloaded: { exchanges: [], lines: [], boundaries: 0 }, listed: 0 });
  });

it("starts the new Project Conversation at the next send, with only its own exchange, also after a reload", async () => {
  const panel = await openPanel({ stored: CURRENT, earlier: EARLIER });
  await expect.poll(panel.exchanges).toEqual(shownExchanges([...EARLIER, CURRENT]));
  await panel.click("[data-assistant-new-conversation]");
  await panel.send("C first");
  const first = [["C first", answerTo("C first")]];
  await expect.poll(panel.exchanges).toEqual(first);
  const sent = { conversation: panel.creates[0]?.create_agent_run_input.conversation, lines: panel.lines(),
    boundaries: panel.boundaries(), stored: panel.storedHistory() };
  await panel.reload();

  await expect.poll(panel.exchanges).toEqual(first);
  expect(sent).toEqual({ conversation: { kind: "new" }, lines: [], boundaries: 0, stored: [] });
});

it("shows only the exchanges of the current Conversation from a browser session of an earlier version", async () => {
  const panel = await openPanel({ stored: CURRENT, earlier: [IN_B, EARLIER[0]!] });

  await expect.poll(panel.exchanges).toEqual(shownExchanges([EARLIER[0]!, CURRENT]));
  expect(panel.boundaries()).toBe(0);
});

it("shows the author message at the bottom after a send, and follows the result that arrives at the bottom",
  async () => {
    const panel = await openPanel({ stored: CURRENT, earlier: EARLIER, held: [NEW_READ] });
    await expect.poll(panel.exchanges).toEqual(shownExchanges([...EARLIER, CURRENT]));
    await panel.scroll(0);
    await panel.send("A fifth");
    await expect.poll(() => panel.exchanges().at(-1)).toEqual(["A fifth"]);
    const sent = { bottom: panel.atBottom(), message: panel.visible("[data-assistant-current-run] .assistant-author-message") };
    const height = panel.view().scrollHeight;
    panel.release(NEW_READ);
    await expect.poll(() => panel.exchanges().at(-1)).toEqual(["A fifth", answerTo("A fifth")]);

    expect({ sent, grew: panel.view().scrollHeight > height, bottom: panel.atBottom(), result: panel.visible(RESULT) })
      .toEqual({ sent: { bottom: true, message: true }, grew: true, bottom: true, result: true });
  });

// ADR 0123: the sent message shows at the click, so the panel goes to the bottom then, and the store of the record
// keeps a place that the author took after the click.
it("shows the sent message at the bottom at the click, and keeps the place that the author took while the send "
  + "waited for its Challenge", async () => {
  const challenge = "POST /anti-forgery-challenges";
  const panel = await openPanel({ stored: CURRENT, earlier: EARLIER, held: [challenge, NEW_READ] });
  await expect.poll(panel.exchanges).toEqual(shownExchanges([...EARLIER, CURRENT]));
  await panel.send("A fifth");
  await expect.poll(() => panel.reached(challenge)).toBe(true);
  await expect.poll(() => panel.exchanges().at(-1)).toEqual(["A fifth"]);
  const sent = { bottom: panel.atBottom(), message: panel.visible("[data-assistant-current-run] .assistant-author-message") };
  await panel.scroll(0);
  panel.release(challenge);
  await expect.poll(() => panel.reached(NEW_READ)).toBe(true);
  const recorded = panel.view().scrollTop;
  panel.release(NEW_READ);
  await expect.poll(() => panel.exchanges().at(-1)).toEqual(["A fifth", answerTo("A fifth")]);

  expect({ sent, recorded }).toEqual({ sent: { bottom: true, message: true }, recorded: 0 });
});

it("keeps the place of the author when a result arrives after the author scrolled up", async () => {
  const panel = await openPanel({ stored: CURRENT, earlier: EARLIER, held: [NEW_READ] });
  await expect.poll(panel.exchanges).toEqual(shownExchanges([...EARLIER, CURRENT]));
  await panel.send("A fifth");
  await expect.poll(() => panel.exchanges().at(-1)).toEqual(["A fifth"]);
  await expect.poll(panel.atBottom).toBe(true);
  await panel.scroll(0);
  panel.release(NEW_READ);
  await expect.poll(() => panel.exchanges().at(-1)).toEqual(["A fifth", answerTo("A fifth")]);

  expect(panel.view().scrollTop).toBe(0);
});

it("shows the newest exchange after a load of the page, also when its result arrives later", async () => {
  // No Run read answers before the check, so that no later change of the panel moves it to the bottom.
  const reads = [...EARLIER.map((run) => `GET /agent-runs/${run.runId}`), CURRENT_READ];
  const panel = await openPanel({ stored: CURRENT, earlier: EARLIER, held: reads });
  await expect.poll(panel.exchanges).toEqual(shownExchanges([...EARLIER, CURRENT], [CURRENT.runId]));
  const loaded = { overflows: panel.view().scrollHeight > 2 * panel.view().clientHeight, bottom: panel.atBottom() };
  const height = panel.view().scrollHeight;
  reads.forEach(panel.release);
  await expect.poll(panel.exchanges).toEqual(shownExchanges([...EARLIER, CURRENT]));

  expect({ loaded, grew: panel.view().scrollHeight > height, bottom: panel.atBottom(), result: panel.visible(RESULT) })
    .toEqual({ loaded: { overflows: true, bottom: true }, grew: true, bottom: true, result: true });
});

// The edge above the composer shows only while more of the conversation follows below the view (#2318).
it("shows the soft edge above the composer only while more of the conversation follows, also after new text, and keeps"
  + " 20 px free at the right of each part", async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  await new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; document.head.append(styles); });
  cleanup.push(async () => { styles.remove(); });
  const panel = await openPanel({ stored: CURRENT, earlier: EARLIER, held: [CURRENT_READ] });
  await expect.poll(panel.exchanges).toEqual(shownExchanges([...EARLIER, CURRENT], [CURRENT.runId]));
  const dock = panel.view().closest(".assistant-body")!.querySelector(".composer-dock")!;
  // The edge is in the scroll area of the conversation, so the scrollbar stays clear.
  const edge = () => {
    const look = getComputedStyle(panel.view(), "::after");
    return { height: look.height, shown: look.opacity === "1" };
  };
  const bottom = edge();
  await panel.scroll(0);
  await expect.poll(() => edge().shown).toBe(true);
  // The result arrives below the view, so more text still follows.
  panel.release(CURRENT_READ);
  await expect.poll(panel.exchanges).toEqual(shownExchanges([...EARLIER, CURRENT]));
  const arrived = { top: panel.view().scrollTop, edge: edge() };
  await panel.scroll(panel.view().scrollHeight - panel.view().clientHeight);
  await expect.poll(() => edge().shown).toBe(false);
  const right = panel.view().getBoundingClientRect().right;
  const parts = [...panel.view().querySelectorAll("*")]
    .filter((part) => part.children.length === 0 && (part.textContent ?? "").trim().length > 0)
    .map((part) => right - part.getBoundingClientRect().right);

  expect({ free: getComputedStyle(dock).paddingTop, bottom, arrived, atBottom: panel.atBottom(),
    leastFree: Math.min(...parts) >= 20 }).toEqual({ free: "8px", bottom: { height: "4px", shown: false },
    arrived: { top: 0, edge: { height: "4px", shown: true } }, atBottom: true, leastFree: true });
});

it("shows the newest result when the collapsed panel opens again after the result arrived", async () => {
  const panel = await openPanel({ stored: CURRENT, earlier: EARLIER, held: [CURRENT_READ] });
  await expect.poll(panel.exchanges).toEqual(shownExchanges([...EARLIER, CURRENT], [CURRENT.runId]));
  await expect.poll(panel.atBottom).toBe(true);
  await panel.collapse();
  panel.release(CURRENT_READ);
  await expect.poll(panel.exchanges).toEqual(shownExchanges([...EARLIER, CURRENT]));
  await panel.expand();

  expect({ bottom: panel.atBottom(), result: panel.visible(RESULT) }).toEqual({ bottom: true, result: true });
});

// The Conversation read gives the result of each earlier Run, and only the newest Run gets a Run read (ADR 0115).
it("shows the newest exchange after the selection of a Conversation, and its result at the bottom after its Run read",
  async () => {
    const panel = await openPanel({ stored: IN_B, runs: [...EARLIER, CURRENT], held: [CURRENT_READ] });
    await expect.poll(panel.exchanges).toEqual(shownExchanges([IN_B]));
    await panel.click("[data-assistant-conversation-history]");
    await expect.poll(() => document.querySelector(`[data-assistant-conversation-entry="${A}"]`) !== null)
      .toBe(true);
    const listed = panel.requests.length;
    await panel.click(`[data-assistant-conversation-entry="${A}"]`);
    await expect.poll(panel.exchanges).toEqual(shownExchanges([...EARLIER, CURRENT], [CURRENT.runId]));
    await expect.poll(panel.atBottom).toBe(true);
    const height = panel.view().scrollHeight;
    panel.release(CURRENT_READ);
    await expect.poll(panel.exchanges).toEqual(shownExchanges([...EARLIER, CURRENT]));

    expect({ grew: panel.view().scrollHeight > height, bottom: panel.atBottom(), result: panel.visible(RESULT),
      requests: panel.requests.slice(listed) }).toEqual({ grew: true, bottom: true, result: true,
      requests: [`GET /conversations/${A}`, CURRENT_READ, `${CURRENT_READ}/research-sources`] });
  });

// 历史对话 is a menu below its button (#2319), so the conversation keeps its place while the menu is open.
it("opens the menu of `历史对话` in the window and keeps the place of the conversation, also when its read arrives"
  + " later", async () => {
  const panel = await openPanel({ stored: CURRENT, earlier: EARLIER, held: ["GET /conversations"] });
  await expect.poll(panel.exchanges).toEqual(shownExchanges([...EARLIER, CURRENT]));
  await expect.poll(panel.atBottom).toBe(true);
  const inWindow = () => {
    const box = document.querySelector("[data-assistant-conversation-list]")?.getBoundingClientRect();
    return box !== undefined && box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth;
  };
  await panel.click("[data-assistant-conversation-history]");
  await expect.poll(() => document.querySelector("[data-assistant-conversation-list]") !== null).toBe(true);
  const opened = { shown: inWindow(), bottom: panel.atBottom() };
  panel.release("GET /conversations");
  await expect.poll(() => document.querySelector(`[data-assistant-conversation-entry="${A}"]`) !== null).toBe(true);

  expect({ opened, read: { shown: inWindow(), bottom: panel.atBottom() } }).toEqual({
    opened: { shown: true, bottom: true }, read: { shown: true, bottom: true } });
});

// ADR 0123: a message that waits for the save shows at the click, and its send after the save does not go to the
// bottom again.
it("shows a message that waits for the save at the bottom at the click, and keeps the place that the author took "
  + "during the wait, at the send, at the store, and when the result arrives", async () => {
  const challenge = "POST /anti-forgery-challenges";
  const panel = await openPanel({ stored: CURRENT, earlier: EARLIER, held: [challenge, NEW_READ], saving: true });
  await expect.poll(panel.exchanges).toEqual(shownExchanges([...EARLIER, CURRENT]));
  await panel.send("A fifth");
  await expect.poll(() => panel.exchanges().at(-1)).toEqual(["A fifth"]);
  const held = { bottom: panel.atBottom(), message: panel.visible("[data-assistant-current-run] .assistant-author-message") };
  await panel.scroll(0);
  await panel.saved();
  await expect.poll(() => panel.reached(challenge)).toBe(true);
  const sent = panel.view().scrollTop;
  panel.release(challenge);
  await expect.poll(() => panel.reached(NEW_READ)).toBe(true);
  const recorded = panel.view().scrollTop;
  panel.release(NEW_READ);
  await expect.poll(() => panel.exchanges().at(-1)).toEqual(["A fifth", answerTo("A fifth")]);

  expect({ held, sent, recorded, answered: panel.view().scrollTop }).toEqual({ held: { bottom: true, message: true },
    sent: 0, recorded: 0, answered: 0 });
});
