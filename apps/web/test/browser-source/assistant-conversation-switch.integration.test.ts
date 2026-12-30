import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import cancelFixture from "../../../../generated/golden-wire/storyos-public-release-1/cancel-agent-run.json";
import conversationFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-conversation.json";
import listFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-project-conversations.json";
import artifactFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-research-artifact.json";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import subrunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-subrun.json";
import steerFixture from "../../../../generated/golden-wire/storyos-public-release-1/steer-agent-run.json";
import treeFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-manuscript-tree.json";
import { relativeTime } from "../../src/relative-time.ts";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { openPanelHost } from "./assistant-panel-harness.ts";
import { recordPages } from "./at-click-support.ts";
import { runWatchFake } from "./run-watch-fake.ts";
import { BLOCK, CHAPTER, OWNER, REVISION, jsonResponse } from "./scenario.ts";
import { authorCanSend } from "./send-control.ts";

// #1936: a Conversation switch shows the author messages at once and reads the Runs and the Proposals together.
// Each test has its own Project: the page keeps the research reads of a Project (research-turn.tsx), and a test must
// not use the reads of another test.
let scope = { owner_user_id: OWNER, project_id: "" };
let PREFIX = "";
beforeEach(() => {
  scope = { owner_user_id: OWNER, project_id: crypto.randomUUID() };
  PREFIX = `/api/v1/projects/${scope.project_id}`;
});
const id = (suffix: string) => `018f0000-0000-7001-8000-000000000${suffix}`;
const [A, B, C, P] = [id("e61"), id("e62"), id("e63"), id("e64")];
const [PROPOSAL_1, PROPOSAL_2] = [id("e71"), id("e72")];
const LOADING = "正在读取结果…";
const OPEN_FAILED = "无法打开这段对话，请稍后再试。";
const NEXT_IS_NEW = "下一条消息将开始新对话。";

type StoredRun = { runId: string; conversationId: string; message: string; decision?: object };
const run = (suffix: string, conversationId: string, message: string): StoredRun =>
  ({ runId: id(suffix), conversationId, message });
const STORED = run("e65", B, "B first");
const RUNS = [run("e66", A, "A first"), run("e67", A, "A second"), run("e68", A, "A third"),
  run("e69", C, "C first")];
const revised = (proposalId: string, suffix: string) => ({
  chapter_id: CHAPTER, manuscript_block_id: BLOCK, base_authoritative_revision_id: REVISION,
  candidate_text: `Candidate ${suffix}`, explanation: `Reason ${suffix}`, current: null,
  outcome: { kind: "revised", proposal_id: proposalId, operation_id: id(`e7${suffix}`), revision_id: id(`e8${suffix}`),
    prior_revision_id: id(`e9${suffix}`), validation_receipt_id: id(`ea${suffix}`) } });
const PROSE = { ...run("e6a", P, "P first"), decision: { kind: "prose_change", decision_id: id("e6b"), selected: true,
  text: "Two changes.", producer_input: "[]", locations: [revised(PROPOSAL_1, "3"), revised(PROPOSAL_2, "4")],
  continuation: { kind: "absent" }, authoritative: false, opened_proposal: { kind: "absent" } } };
// A reloaded Run of Conversation B with one revised Proposal.
const STORED_PROSE = { ...run("e60", B, "B first"), decision: { ...PROSE.decision, locations: [revised(PROPOSAL_1, "5")] } };
// A Run of Conversation B that runs at the first read and is completed with one revised Proposal at each later read.
const RUNNING = run("eb1", B, "B first");
const ALL_RUNS = [STORED, ...RUNS, PROSE];
const runRoute = (stored: StoredRun) => `GET /agent-runs/${stored.runId}`;
const [, , A3, C1] = RUNS.map(runRoute) as [string, string, string, string];
const A_READ = `GET /conversations/${A}`;
const [PROPOSAL_READ_1, PROPOSAL_READ_2] = [PROPOSAL_1, PROPOSAL_2]
  .map((proposalId) => `GET /proposals/${proposalId}`) as [string, string];

// The problems of the Server (crates/storyos-server/src/lib.rs).
const problem = (code: string, status: number) => jsonResponse({ schema_id: "storyos.problem.v1", code,
  message: "Not available." }, status);

let cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const step of cleanup) await step();
  cleanup = [];
});

/** One request to the fake Server. It is answered when the panel read the whole response body. */
type Request = { request: string; hold?: string; held: boolean; answered: boolean };

type Setup = {
  conversations: readonly string[];
  /** A changed answer of a route, or `null` for a route that the test does not send. */
  answers?: Record<string, (() => Response) | null>;
  /** The Run of Conversation B that the browser session holds. */
  stored?: StoredRun;
  /** The browser session holds the request with no Run ID, so the panel searches the Activity for it. */
  searched?: boolean;
  /** The routes that are held from the start. */
  held?: readonly string[];
  /** The status of a row in the read of a Conversation, by Run. Each other row is completed. */
  rows?: Readonly<Record<string, "queued" | "claimed" | "paused">>;
  /** More shown data of a Run in its row and in its Run read, by Run. */
  shown?: Readonly<Record<string, object>>;
};

const proposalRead = (proposalId: string) => jsonResponse({ ...proposalFixture, project_scope: scope,
  proposal: { ...proposalFixture.proposal, proposal_id: proposalId,
    source: { kind: "agent_run_decision", run_id: PROSE.runId, decision_id: id("e6b") } } });

/**
 * Opens the panel on a Run of Conversation B on a fake Server. The fake serves only the requests of the panel and of
 * `conversations`, with the Project in the path. A held request answers only after `release`.
 */
async function openPanel({ conversations, answers = {}, stored: storedRun = STORED, searched = false,
  held: heldAtStart = [], rows = {}, shown: more = {} }: Setup) {
  sessionStorage.setItem(`prose_request:${OWNER}:${scope.project_id}`, JSON.stringify({ scope,
    message: storedRun.message, chapterId: CHAPTER, correlationId: id("e6c"), idempotencyKey: id("e6d"),
    snapshotId: id("e6e"), ...searched ? {} : { runId: storedRun.runId }, conversationId: B }));
  const decision = (stored: StoredRun) => stored.decision ?? { kind: "advisory", decision_id: id("e6f"), selected: true,
    text: `Answer to ${stored.message}`, continuation: { kind: "absent" } };
  // The results of a completed Run, as the Server gives them: the Proposal of a prose change decision, else the final
  // answer.
  const results = (stored: StoredRun) => {
    const shown = decision(stored) as { kind: string; decision_id: string; text: string;
      locations?: ReturnType<typeof revised>[] };
    // One result for the one `propose_edit` call, with each of its locations.
    return shown.kind === "prose_change" ? [{ kind: "proposal", decision_id: shown.decision_id,
      proposal_id: shown.locations![0]!.outcome.proposal_id, locations: shown.locations }]
      : [{ kind: "answer", decision_id: shown.decision_id, text: shown.text }];
  };
  const runRead = (stored: StoredRun) => jsonResponse({ ...agentRunFixture, project_scope: scope, run_id: stored.runId,
    conversation_id: stored.conversationId, status: "completed", results: results(stored), decision: decision(stored),
    ...more[stored.runId] });
  const runsOf = (conversationId: string) => ALL_RUNS.filter((stored) => stored.conversationId === conversationId);
  // Each row has the shown data of the Run read of its Run (ADR 0115).
  const conversationRead = (conversationId: string) => jsonResponse({ ...conversationFixture, project_scope: scope,
    conversation_id: conversationId, completeness: "complete", runs: runsOf(conversationId).map((stored) => ({
      run_id: stored.runId, author_message: stored.message, chapter_id: CHAPTER,
      status: rows[stored.runId] ?? "completed", created_at: "2026-11-27T09:30:00.000Z",
      ...rows[stored.runId] === undefined ? { decision: decision(stored), results: results(stored) }
        : { decision: { kind: "absent" }, results: [] },
      unknown_create_successor: { kind: "absent" }, ...more[stored.runId] })) });
  const current = (stored: StoredRun): [string, () => Response] => [runRoute(stored), () => runRead(stored)];
  let runningReads = 0;
  const served: Record<string, (() => Response) | null> = {
    "GET /assistance": () => jsonResponse({ ...assistanceFixture, project_scope: scope }),
    "GET /skills": () => jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] }),
    ...Object.fromEntries([current(storedRun)]),
    "GET /conversations": () => jsonResponse({ ...listFixture, project_scope: scope, completeness: "complete",
      conversations: conversations.map((conversationId) => ({ conversation_id: conversationId, label: conversationId,
        first_run_created_at: "2026-11-27T09:00:00.000Z", newest_run_created_at: "2026-11-27T09:00:00.000Z",
        newest_run_status: "completed" })) }),
    // Only the newest Run of an opened Conversation gets a Run read (ADR 0115).
    ...Object.fromEntries(conversations.flatMap((conversationId) => [
      [`GET /conversations/${conversationId}`, () => conversationRead(conversationId)],
      current(runsOf(conversationId).at(-1)!)])),
    ...Object.fromEntries(conversations.includes(P) ? [PROPOSAL_1, PROPOSAL_2].map((proposalId) =>
      [`GET /proposals/${proposalId}`, () => proposalRead(proposalId)]) : []),
    ...storedRun === STORED_PROSE ? { [PROPOSAL_READ_1]: () => proposalRead(PROPOSAL_1) } : {},
    ...storedRun === RUNNING ? {
      [runRoute(RUNNING)]: () => (runningReads += 1) === 1
        ? jsonResponse({ ...agentRunFixture, project_scope: scope, run_id: RUNNING.runId, conversation_id: B,
          status: "claimed", results: [], decision: { kind: "absent" } })
        : runRead({ ...RUNNING, decision: STORED_PROSE.decision }),
      [`POST /agent-runs/${RUNNING.runId}/cancel`]: () => jsonResponse({ ...cancelFixture, project_scope: scope,
        receipt: { ...cancelFixture.receipt, project_scope: scope }, effect: { ...cancelFixture.effect, run_id: RUNNING.runId } }),
      [PROPOSAL_READ_1]: () => proposalRead(PROPOSAL_1),
    } : {},
    ...answers,
  };
  const routes = Object.fromEntries(Object.entries(served).flatMap(([route, answer]) =>
    answer === null ? [] : [[route, answer]]));
  const unexpected: string[] = [];
  const requests: Request[] = [];
  const bodies: Record<string, unknown> = {};
  const holds = new Map<string, { promise: Promise<void>; release: () => void }>();
  const hold = (...held: string[]) => {
    for (const request of held) {
      let release = () => {};
      const promise = new Promise<void>((resolve) => { release = resolve; });
      holds.set(request, { promise, release });
    }
  };
  hold(...heldAtStart);
  const watch = runWatchFake();
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const request = `${init?.method ?? "GET"} ${path.startsWith(`${PREFIX}/`) ? path.slice(PREFIX.length) : path}`;
    // The fake records each request before it checks the route. A hold of `<route>#<n>` holds only the request
    // number n of the route.
    const count = `${request}#${requests.filter((entry) => entry.request === request).length + 1}`;
    const entry: Request = { request, held: false, answered: false };
    requests.push(entry);
    // The Run Watch of a Run that the fake serves, in the Project, stays open. Its response is answered at the open.
    const watched = [...ALL_RUNS, STORED_PROSE, RUNNING].map(runRoute)
      .some((route) => route in routes && request === `${route}/watch`);
    if (path.startsWith(`${PREFIX}/`) && watched) {
      entry.answered = true;
      return watch.answer(init);
    }
    const answer = path.startsWith(`${PREFIX}/`) ? routes[request] : undefined;
    if (answer === undefined) {
      entry.answered = true;
      unexpected.push(request);
      throw new Error(`Unexpected request ${request}`);
    }
    const key = holds.has(request) ? request : holds.has(count) ? count : undefined;
    const holding = key === undefined ? undefined : holds.get(key);
    if (typeof init?.body === "string") bodies[request] = JSON.parse(init.body);
    if (key !== undefined) Object.assign(entry, { hold: key, held: true });
    await holding?.promise;
    let response: Response;
    try {
      response = answer();
    } catch (error) {
      // A read that fails with no answer has nothing more to read.
      entry.answered = true;
      throw error;
    }
    const text = response.text.bind(response);
    response.text = async () => {
      try {
        return await text();
      } finally {
        entry.answered = true;
      }
    };
    return response;
  };
  const opened: string[] = [];
  const panelHost = openPanelHost();
  const host = panelHost.host;
  cleanup.push(() => panelHost.close());
  // Waits until each request that is not held is answered, and the panel handled each answer: the work after an
  // answer runs in microtasks, and they all run before the next task.
  const settle = async () => {
    do {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    } while (requests.some((entry) => !entry.held && !entry.answered));
  };
  const render = () => act(async () => {
    panelHost.root.render(createElement(WritingAssistantPanel, {
      collapsed: false,
      onOpenedProposal: (locator) => { opened.push(locator.proposalId); },
      context: { scope, chapterId: CHAPTER, canSubmit: true, baseUrl: location.origin, fetchImpl, cryptoImpl: crypto },
    }));
  });
  await render();
  await settle();
  const click = async (selector: string) => {
    await act(async () => { host.querySelector<HTMLElement>(selector)!.click(); });
    await settle();
  };
  const button = (selector: string) => host.querySelector<HTMLButtonElement>(selector)!;
  return {
    host, unexpected, opened, hold, click, bodies,
    /** Shows the panel again on the same session storage, as the next page does. */
    reload: async () => {
      await panelHost.reload();
      await render();
      await settle();
    },
    /** The request that the session storage holds. */
    stored: () => sessionStorage.getItem(`prose_request:${OWNER}:${scope.project_id}`),
    /** Sends the next answer of the route of the Run `RUNNING` as an event of its Run Watch. */
    poll: async () => {
      const body: unknown = await routes[runRoute(RUNNING)]!().json();
      await act(async () => { watch.last.send(body as object); });
      await settle();
    },
    /** Sends `body` as an event of the newest Run Watch. */
    event: async (body: object) => {
      await act(async () => { watch.last.send(body); });
      await settle();
    },
    /** The number of the open Run Watches. */
    watching: () => watch.open,
    /** Each route that the fake serves and the panel did not request. */
    unused: () => Object.keys(routes).filter((route) => !requests.some((entry) => entry.request === route)),
    /** Each request that has no answer yet, also a second request of the same route. */
    /** Each request that the page sent. */
    requested: () => requests.map((entry) => entry.request),
    inFlight: () => requests.filter((entry) => !entry.answered).map((entry) => entry.request).sort(),
    release: async (...held: string[]) => {
      for (const request of held) {
        holds.get(request)!.release();
        holds.delete(request);
        for (const entry of requests) if (entry.hold === request) entry.held = false;
      }
      await settle();
    },
    select: async (conversationId: string) => {
      await click("[data-assistant-conversation-history]");
      await click(`[data-assistant-conversation-entry="${conversationId}"]`);
    },
    draft: () => host.querySelector("textarea")!.value,
    type: async (text: string) => {
      host.querySelector("textarea")!.focus();
      await applyTrustedInput({ operation: "insert_text", text });
      await settle();
    },
    /** Each exchange as its author message, its result, and its line of a result that loads. */
    currentSection: () => host.querySelector("[data-assistant-current-run]"),
    exchanges: () => [...host.querySelectorAll("[data-assistant-history-run], [data-assistant-current-run]")]
      .map((section) => [...section.querySelectorAll(".assistant-author-message, .assistant-result, "
        + "[data-assistant-result-loading]")].map((line) => line.textContent)),
    /** The dispatch state of the panel: the status of the shown Run. */
    dispatch: () => host.querySelector("#writing-assistant-panel")!.getAttribute("data-assistant-dispatch"),
    shownRunId: () => host.querySelector("[data-assistant-current-run]") === null ? null
      : host.querySelector("#writing-assistant-panel")!.getAttribute("data-assistant-run-id"),
    status: () => host.querySelector(".assistant-conversation [role=status]")?.textContent ?? null,
    lines: () => [...host.querySelectorAll(".assistant-status")].map((line) => line.textContent),
    controls: () => ({ send: authorCanSend(host),
      newConversation: !button("[data-assistant-new-conversation]").disabled,
      history: !button("[data-assistant-conversation-history]").disabled }),
  };
}

type Panel = Awaited<ReturnType<typeof openPanel>>;

const B_SHOWN = [["B first", "Answer to B first"]];
const A_SHOWN = [["A first", "Answer to A first"], ["A second", "Answer to A second"], ["A third", "Answer to A third"]];
const C_SHOWN = [["C first", "Answer to C first"]];
const SERVICE_UNAVAILABLE = () => problem("project_store_unavailable", 503);

it("shows the selected Conversation before its newest Run answers, and no part of the earlier one",
  async () => {
    const panel = await openPanel({ conversations: [A] });
    const before = panel.exchanges();
    await panel.type("Next request");
    panel.hold(A_READ, A3);
    await panel.select(A);
    const selected = { exchanges: panel.exchanges(), runId: panel.shownRunId() };
    await panel.release(A_READ);
    const messages = { exchanges: panel.exchanges(), controls: panel.controls() };
    const section = panel.currentSection();
    await panel.release(A3);

    expect({ before, selected, messages, opened: panel.exchanges(), runId: panel.shownRunId(),
      sameSection: panel.currentSection() === section, controls: panel.controls(), unexpected: panel.unexpected,
      unused: panel.unused() }).toEqual({
      before: B_SHOWN,
      selected: { exchanges: [], runId: null },
      // The Conversation read gives the result of each earlier Run (ADR 0115). The newest Run waits for its Run read,
      // and so do the composer and `新对话`. The list stays usable for another selection.
      messages: { exchanges: [...A_SHOWN.slice(0, 2), ["A third", LOADING]],
        controls: { send: false, newConversation: false, history: true } },
      opened: A_SHOWN,
      runId: RUNS[2]!.runId,
      // The end of the open keeps the current exchange and its controls.
      sameSection: true,
      controls: { send: true, newConversation: true, history: true },
      unexpected: [],
      unused: [],
    });
  });

// The place of the send button opens only for a send of the panel, or for a Run that its read shows as working (#2319).
// A page load and the open of a Conversation whose Runs ended do not move the model button.
it("keeps the place of the send button closed through a page load and the open of a Conversation whose Runs ended",
  async () => {
    const places: string[] = [];
    const watch = new MutationObserver((records) => {
      for (const record of records) places.push((record.target as HTMLElement).dataset.open!);
    });
    watch.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["data-open"] });
    const panel = await openPanel({ conversations: [A], held: [runRoute(STORED)] });
    const place = () => panel.host.querySelector<HTMLElement>(".composer-actions")!.dataset.open;
    const loading = place();
    await panel.release(runRoute(STORED));
    panel.hold(A_READ, A3);
    await panel.select(A);
    await panel.release(A_READ);
    await panel.release(A3);
    watch.disconnect();

    expect({ loading, places, opened: panel.exchanges(), unexpected: panel.unexpected })
      .toEqual({ loading: "false", places: [], opened: A_SHOWN, unexpected: [] });
  });

// A Run that works shows `正在处理…`, also before its Run read answers. The test above shows the
// result of a Run whose row is completed, and the table test below shows the plan of a Run that works.
it.each(["queued", "claimed", "paused"] as const)(
  "shows `正在处理…` for the newest Run of a selected Conversation whose row is %s", async (status) => {
    const panel = await openPanel({ conversations: [A], rows: { [RUNS[2]!.runId]: status } });
    panel.hold(A3);
    await panel.select(A);
    await expect.poll(panel.exchanges)
      .toEqual([["A first", "Answer to A first"], ["A second", "Answer to A second"], ["A third"]]);
    const held = panel.currentSection()?.querySelector("[data-assistant-run-status] .work-text")?.textContent ?? null;
    await panel.release(A3);

    expect({ held, opened: panel.exchanges(), unexpected: panel.unexpected, unused: panel.unused() }).toEqual({
      held: "正在处理…",
      opened: A_SHOWN,
      unexpected: [],
      unused: [],
    });
  });

// The row of a Run whose recovery paused tells that the Run ended (#2656).
it("shows the line of a result that loads for the newest Run whose row has a paused recovery", async () => {
  const run = RUNS[2]!.runId;
  const unknown_create_successor = { kind: "present", recovery_id: id("ea1"), disposition: "paused",
    pause_reason: "budget_insufficient", predecessor_model_attempt_id: id("ea2"), model_invocation_id: id("ea3"),
    predecessor_fenced: false, allowance_consumed: false, predecessor_usage_kind: "unknown",
    predecessor_reservation_released: false, successor_settles_predecessor: false, supplies_tool_call: false,
    advances_predecessor_continuation: false, reuses_changed_context: false };
  const panel = await openPanel({ conversations: [A], rows: { [run]: "paused" },
    shown: { [run]: { status: "paused", decision: { kind: "absent" }, results: [], unknown_create_successor } } });
  panel.hold(A3);
  await panel.select(A);
  await expect.poll(panel.exchanges)
    .toEqual([["A first", "Answer to A first"], ["A second", "Answer to A second"], ["A third", LOADING]]);
  await panel.release(A3);

  expect({ opened: panel.exchanges().at(-1), unexpected: panel.unexpected }).toEqual({
    opened: ["A third", "没有收到这次的结果，正文没有改动。请重新发送。"], unexpected: [] });
});

// Until the Run read of the newest Run answers, the newest exchange shows only the author message and the status
// line, also when its row has each shown part. Each part comes with the Run read (ADR 0115, ADR 0112).
const A3_ID = RUNS[2]!.runId;
const ARTIFACT = id("eb4");
const PARTS = { result: ".assistant-result", plan: "[data-assistant-plan] li", subruns: "[data-assistant-subrun]",
  skills: "[data-assistant-skill-uses]", manuscript: "[data-assistant-tool-uses] > li[data-tool-use-state]",
  research: "[data-assistant-research-artifact]", proposal: "[data-proposal-location]",
  steering: "[data-steering-input]" };
it.each([["completed", LOADING], ["claimed", "正在处理…"]] as const)(
  "shows only the message and the status line of the newest Run from a %s row with each part until its Run read",
  async (status, line) => {
    const decision = { ...PROSE.decision, locations: [revised(PROPOSAL_1, "3")] };
    const subrun = { subrun_id: id("eb2"), title: "通读前五章", state: "completed" };
    const search = { kind: "web_search", state: "done", query: "Lin",
      sources: [{ url: "https://example.org/lin", title: "Lin" }] };
    const shown = { status, decision, results: [
      { kind: "research_artifact", decision_id: decision.decision_id, research_artifact_id: ARTIFACT },
      { kind: "proposal", decision_id: decision.decision_id, proposal_id: PROPOSAL_1, locations: decision.locations }],
    plan: [{ text: "Read the chapter.", status: "completed" }],
    skill_uses: [{ provenance: "agent_selected", name: "pacing", reason: "A slow scene." }],
    timeline: [{ kind: "subrun", subrun }, { kind: "tool_use", tool_call_id: id("eb4"), tool_use: search },
      { kind: "steering_input", steering_input: { steering_input_id: id("eb3"), input_position: "1",
        author_message: "Shorter, please." } }] };
    const panel = await openPanel({ conversations: [A], shown: { [A3_ID]: shown },
      rows: status === "completed" ? {} : { [A3_ID]: status }, answers: {
        [PROPOSAL_READ_1]: () => proposalRead(PROPOSAL_1),
        // The panel reads the Research Artifact of a Run after its end.
        ...status === "claimed" ? {}
          : { [`GET /research-artifacts/${ARTIFACT}`]: () => jsonResponse({ ...artifactFixture, project_scope: scope,
            artifact: { ...artifactFixture.artifact, research_artifact_id: ARTIFACT,
              lineage: { ...artifactFixture.artifact.lineage, run_id: A3_ID } } }) } } });
    const parts = () => Object.fromEntries(Object.entries(PARTS).map(([part, selector]) =>
      [part, panel.currentSection()!.querySelectorAll(selector).length]));
    panel.hold(A3);
    await panel.select(A);
    const held = { lines: [...panel.currentSection()!.children]
      .map((element) => (element.querySelector(".work-text") ?? element).textContent), parts: parts(),
      requests: panel.requested().filter((request) => request.includes(A3_ID)) };
    await panel.release(A3);

    expect({ held, parts: parts(), unexpected: panel.unexpected, unused: panel.unused() }).toEqual({
      held: { lines: ["A third", line], parts: Object.fromEntries(Object.keys(PARTS).map((part) => [part, 0])),
        requests: [A3] },
      // A settled Run shows its results and no plan, and a Run that works shows its Proposals and its plan.
      parts: { ...status === "completed" ? { result: 2, plan: 0, skills: 1, research: 1 }
        : { result: 1, plan: 1, skills: 0, research: 0 }, subruns: 1, manuscript: 1, proposal: 1, steering: 1 },
      unexpected: [], unused: [] });
  });

it("reads only the newest Run of a Conversation of three Runs after its Conversation read", async () => {
  const panel = await openPanel({ conversations: [A] });
  panel.hold(A3);
  await panel.select(A);
  const inFlight = panel.inFlight();
  await panel.release(A3);

  expect({ inFlight, opened: panel.exchanges(), unexpected: panel.unexpected, unused: panel.unused() })
    .toEqual({ inFlight: [A3], opened: A_SHOWN, unexpected: [], unused: [] });
});

it("shows the time of each Run row of an opened Conversation below its answer, and no time for a record with none",
  async () => {
    const panel = await openPanel({ conversations: [A] });
    const times = () => [...panel.host.querySelectorAll("[data-answer-actions]")].map((row) => {
      const time = row.querySelector("time");
      return time === null ? null : [time.dateTime, time.textContent];
    });
    // The stored request of B is from before the time of a send, so its answer has no time.
    const before = times();
    await panel.select(A);
    await expect.poll(() => panel.exchanges()).toEqual(A_SHOWN);
    const shown = ["2026-11-27T09:30:00.000Z", relativeTime(new Date("2026-11-27T09:30:00.000Z"), new Date())];
    expect({ before, opened: times(), unexpected: panel.unexpected }).toEqual({ before: [null],
      opened: [shown, shown, shown], unexpected: [] });
  });

// The row of a Run gives its Run Timeline, its start time, and its end time, so an earlier turn of an opened
// Conversation has the groups and the time of the work of its Run read. A Run that ended before the end time was stored
// has no end time, and its steps show no time.
it("shows the groups and the time of the work of each row of an opened Conversation", async () => {
  const [first, second] = RUNS.slice(0, 2).map((stored) => stored.runId) as [string, string];
  const read = { kind: "chapter_read", state: "done", number: 1, chapter_id: CHAPTER, title: "渡口" };
  const search = { kind: "web_search", state: "done", query: "明代渡船" };
  // A Steering Input that the second RunStep read: the Run Timeline puts it before the calls of that RunStep.
  // The row gives no snapshot and no Model Attempt of the input.
  const input = { steering_input_id: id("ec2"), input_position: "1", author_message: "Shorter, please." };
  const panel = await openPanel({ conversations: [A], shown: {
    [first]: { timeline: [{ kind: "tool_use", tool_call_id: id("ec4"), tool_use: read }] },
    [second]: { ended_at: "2026-11-27T09:31:12.000Z", timeline: [
      { kind: "tool_use", tool_call_id: id("ec1"), tool_use: read },
      { kind: "steering_input", steering_input: input },
      { kind: "tool_use", tool_call_id: id("ec3"), tool_use: search }] } } });
  await panel.select(A);
  // The second turn shows its Steering Input (#2501 gives its place among the groups).
  await expect.poll(() => panel.exchanges()).toEqual([A_SHOWN[0], ["A second", "Shorter, please.", "Answer to A second"],
    A_SHOWN[2]]);
  const lines = (runId: string) => [...panel.host.querySelectorAll(`[data-assistant-history-run="${runId}"] `
    + "[data-assistant-steps]")].map((line) => line.textContent);

  expect({ first: lines(first), second: lines(second), unexpected: panel.unexpected }).toEqual({
    first: ["读了 1 章"], second: ["读了 1 章", "用时 1 分 12 秒 · 搜索了 1 次"], unexpected: [] });
});

it.each([
  ["its Conversation read", "the earlier selection", [A_READ], [A3]],
  ["its Conversation read", "the later selection", [A_READ], [A3]],
  ["the Run read of its newest Run", "the earlier selection", [A3], []],
  ["the Run read of its newest Run", "the later selection", [A3], []],
] as const)("keeps a later selection when the earlier one answers late at %s, and %s answers first",
  async (_, first, earlier, notSent) => {
    const panel = await openPanel({ conversations: [A, C],
      answers: Object.fromEntries(notSent.map((route) => [route, null])) });
    panel.hold(...earlier, C1);
    await panel.select(A);
    await panel.select(C);
    const selected = panel.exchanges();
    if (first === "the earlier selection") await panel.release(...earlier);
    else await panel.release(C1);
    const afterFirst = panel.exchanges();
    if (first === "the earlier selection") await panel.release(C1);
    else await panel.release(...earlier);

    expect({ selected, afterFirst, shown: panel.exchanges(), runId: panel.shownRunId(), unexpected: panel.unexpected,
      unused: panel.unused() }).toEqual({ selected: [["C first", LOADING]],
      afterFirst: first === "the earlier selection" ? [["C first", LOADING]] : C_SHOWN,
      shown: C_SHOWN, runId: RUNS[3]!.runId, unexpected: [], unused: [] });
  });

it.each([
  ["an opened Conversation", "the Proposal reads"],
  ["an opened Conversation", "the later selection"],
  ["the reloaded request", "the Proposal reads"],
  ["the reloaded request", "the later selection"],
] as const)("gives no Proposal of the Run of %s to the editor after a selection, with the answers of %s first",
  async (source, first) => {
    const reads = source === "an opened Conversation" ? [PROPOSAL_READ_1, PROPOSAL_READ_2] : [PROPOSAL_READ_1];
    const panel = source === "an opened Conversation" ? await openPanel({ conversations: [P, A] })
      : await openPanel({ conversations: [A], stored: STORED_PROSE, held: reads });
    if (source === "an opened Conversation") panel.hold(...reads);
    panel.hold(A_READ);
    if (source === "an opened Conversation") await panel.select(P);
    await panel.select(A);
    if (first === "the Proposal reads") await panel.release(...reads);
    else await panel.release(A_READ);
    const afterFirst = [...panel.opened];
    if (first === "the Proposal reads") await panel.release(A_READ);
    else await panel.release(...reads);

    expect({ afterFirst, opened: panel.opened, shown: panel.exchanges(), unexpected: panel.unexpected,
      unused: panel.unused() }).toEqual({ afterFirst: [], opened: [], shown: A_SHOWN, unexpected: [], unused: [] });
  });

const OTHER_CONVERSATION = () => jsonResponse({ ...agentRunFixture, project_scope: scope, run_id: RUNS[2]!.runId,
  conversation_id: B, status: "completed", results: [] });

// A send after the failure: the fake answers the steps of a send up to the AgentRun command, which it holds.
const SEND = { "GET /manuscript/tree": () => jsonResponse({ ...treeFixture, project_scope: scope,
  snapshot: { ...treeFixture.snapshot, project_scope: scope } }),
"POST /agent-runs": () => jsonResponse({ code: "not_reached" }, 500) };

it.each([
  ["a failed Conversation read", { [A_READ]: SERVICE_UNAVAILABLE, [A3]: null }, []],
  // The open reads only the newest Run (ADR 0115), so a failed Run read is the read of the newest Run.
  ["a failed Run read", { [A3]: SERVICE_UNAVAILABLE }, [A3]],
  ["a Run read of another Conversation", { [A3]: OTHER_CONVERSATION }, [A3]],
] as const)("gives the sentence of today for %s, shows no Conversation, and the next message starts a new one",
  async (_, answers, late) => {
    // The coordinator decided on #1966 that a failed open sets the new Conversation choice.
    const panel = await openPanel({ conversations: [A], answers: { ...answers, ...SEND } });
    await panel.type("Next request");
    panel.hold(...late, "POST /agent-runs");
    await panel.select(A);
    await panel.release(...late);
    const failed = { status: panel.status(), shown: panel.exchanges(), lines: panel.lines(),
      controls: panel.controls() };
    await panel.click("button.send-button");

    const request = panel.bodies["POST /agent-runs"] as { create_agent_run_input: { conversation: unknown } };
    expect({ failed, conversation: request.create_agent_run_input.conversation,
      earlierShown: panel.exchanges().flat().includes(STORED.message),
      unexpected: panel.unexpected, unused: panel.unused() }).toEqual({
      failed: { status: OPEN_FAILED, shown: [], lines: [NEXT_IS_NEW],
        controls: { send: true, newConversation: false, history: true } },
      conversation: { kind: "new" }, earlierShown: false, unexpected: [], unused: [] });
  });

// ADR 0123: `正在打开对话…` shows in the status line from the selection until the messages show, or until the
// sentence of a failed open.
const OPENING = "正在打开对话…";
/** The failure sentence of a search that ended with a 404. */
const UNREADABLE = "请求结果暂不可读取，请重新加载页面。";
it.each([
  ["opened", {}, [OPENING, null]],
  ["failed", { [A_READ]: SERVICE_UNAVAILABLE, [A3]: null }, [OPENING, OPEN_FAILED]],
] as const)("shows 正在打开对话… from the selection until the open is %s", async (_, answers, shown) => {
  const panel = await openPanel({ conversations: [A], answers });
  panel.hold(A_READ);
  const pages = recordPages(panel.status);
  await panel.select(A);
  const waiting = { status: panel.status(), exchanges: panel.exchanges() };
  await panel.release(A_READ);
  await expect.poll(panel.status).toBe(shown[1]);
  expect({ waiting, pages: pages.stop(), unexpected: panel.unexpected, unused: panel.unused() }).toEqual({
    waiting: { status: OPENING, exchanges: [] }, pages: [null, ...shown], unexpected: [], unused: [] });
});

// The open clears the status line at its start, so the failure sentence of an earlier open does not show during it.
it("shows 正在打开对话… over the failure sentence of an earlier open", async () => {
  const panel = await openPanel({ conversations: [A, C], answers: { [A_READ]: SERVICE_UNAVAILABLE, [A3]: null } });
  await panel.select(A);
  await expect.poll(panel.status).toBe(OPEN_FAILED);
  panel.hold(`GET /conversations/${C}`);
  const pages = recordPages(panel.status);
  await panel.select(C);
  const waiting = panel.status();
  await panel.release(`GET /conversations/${C}`);
  await expect.poll(panel.exchanges).toEqual(C_SHOWN);
  expect({ waiting, pages: pages.stop(), unexpected: panel.unexpected, unused: panel.unused() })
    .toEqual({ waiting: OPENING, pages: [OPEN_FAILED, OPENING, null], unexpected: [], unused: [] });
});

// The record has no Run ID, so its follow searches the Activity. A 404 ends the search with its failure sentence, and
// the exits open. The failure sentence is of the record, so it stays in the status during the open of C, and the open
// sentence shows first until the messages of C show.
it("shows 正在打开对话… over the failure sentence of a search that ended", async () => {
  const panel = await openPanel({ conversations: [C], searched: true, answers: {
    [runRoute(STORED)]: null,
    "GET /activity": () => problem("resource_unavailable", 404) } });
  await expect.poll(panel.status).toBe(UNREADABLE);
  panel.hold(`GET /conversations/${C}`);
  const pages = recordPages(panel.status);
  await panel.select(C);
  const waiting = panel.status();
  await panel.release(`GET /conversations/${C}`);
  await expect.poll(panel.exchanges).toEqual(C_SHOWN);
  expect({ waiting, pages: pages.stop(), unexpected: panel.unexpected, unused: panel.unused() })
    .toEqual({ waiting: OPENING, pages: [UNREADABLE, OPENING, null], unexpected: [], unused: [] });
});

// A read that fails with no answer, as the reads of a page that goes away fail in Chrome.
const NO_ANSWER = () => { throw new TypeError("Failed to fetch"); };

const pageEvent = (event: string) => act(async () => { globalThis.dispatchEvent(new PageTransitionEvent(event)); });

// #2046: when the page starts to go away, Chrome fires `pagehide`, and then each open read of the page fails. A failure
// of the open after `pagehide` changes nothing: the panel and the stored request stay on the earlier Conversation. So
// the page that comes back from the back-forward cache and the next page show that Conversation, and the author can
// start a new one.
it.each([["a read that the page stopped", NO_ANSWER], ["an answer with a failure status", SERVICE_UNAVAILABLE]] as const)(
  "keeps and shows the stored request and gives no sentence for %s after the page starts to go away",
  async (_, answer) => {
    const panel = await openPanel({ conversations: [A], answers: { [A3]: answer } });
    const stored = panel.stored();
    panel.hold(A3);
    await panel.select(A);
    await pageEvent("pagehide");
    await panel.release(A3);
    await pageEvent("pageshow");
    const failed = { stored: panel.stored(), status: panel.status(), shown: panel.exchanges(),
      controls: panel.controls() };
    await panel.reload();

    const shown = { status: null, shown: B_SHOWN, controls: { send: false, newConversation: true, history: true } };
    expect({ failed, reloaded: { stored: panel.stored(), shown: panel.exchanges() }, unexpected: panel.unexpected,
      unused: panel.unused() }).toEqual({ failed: { stored, ...shown }, reloaded: { stored, shown: B_SHOWN },
      unexpected: [], unused: [] });
  });

// After `pagehide` and then `pageshow`, the page is there again, and #1966 applies to a failure of a new open.
it("removes the stored request and gives the sentence of today when an open fails after the page came back",
  async () => {
    const panel = await openPanel({ conversations: [A], answers: { [A3]: SERVICE_UNAVAILABLE } });
    await pageEvent("pagehide");
    await pageEvent("pageshow");
    panel.hold(A3);
    await panel.select(A);
    await panel.release(A3);

    expect({ stored: panel.stored(), status: panel.status(), shown: panel.exchanges(), unexpected: panel.unexpected,
      unused: panel.unused() }).toEqual({ stored: null, status: OPEN_FAILED, shown: [], unexpected: [], unused: [] });
  });

// When the panel goes away during an open, the answers of the open change nothing.
it("keeps the stored request when an open read fails after the panel goes away", async () => {
  const panel = await openPanel({ conversations: [A], answers: { [A3]: NO_ANSWER } });
  const stored = panel.stored();
  panel.hold(A3);
  await panel.select(A);
  await panel.reload();
  await panel.release(A3);

  expect({ stored: panel.stored(), status: panel.status(), shown: panel.exchanges(), unexpected: panel.unexpected,
    unused: panel.unused() }).toEqual({ stored, status: null, shown: B_SHOWN, unexpected: [], unused: [] });
});

const runningRead = (status: string, decision: object) => () => jsonResponse({ ...agentRunFixture, project_scope: scope,
  run_id: RUNNING.runId, conversation_id: B, status, results: [], decision });
// The Run settles with a Proposal that the editor gets with no Proposal read.
const OPENED_PROPOSAL = runningRead("completed", { ...PROSE.decision, locations: [],
  opened_proposal: { kind: "present", proposal_id: PROPOSAL_1 } });
const CANCELLED = runningRead("cancelled", { kind: "absent" });

const CONTROL = "button[data-cancel-agent-run]";
const LATE_CANCEL = "任务已结束，这次操作未执行。";

it.each([
  ["the first Proposal read", PROPOSAL_READ_1, PROPOSAL_READ_2],
  ["the second Proposal read", PROPOSAL_READ_2, PROPOSAL_READ_1],
])("reads the Proposals of the opened Run together, and gives them in their order after the reads, when %s answers first",
  async (_, first, second) => {
    const panel = await openPanel({ conversations: [P] });
    panel.hold(first, second);
    await panel.select(P);
    const inFlight = panel.inFlight();
    await panel.release(first);
    const afterFirst = [...panel.opened];
    await panel.release(second);

    expect({ inFlight, afterFirst, opened: panel.opened, unexpected: panel.unexpected, unused: panel.unused() })
      .toEqual({ inFlight: [PROPOSAL_READ_1, PROPOSAL_READ_2].sort(), afterFirst: [], opened: [PROPOSAL_1, PROPOSAL_2],
        unexpected: [], unused: [] });
  });

// A run control that waits for an open check of the same Run ends after the whole check, also after its Proposal
// read, so the check does not clear the sentence of the run control. The check is the Run read of `pageshow`.
// A run control gets the outcome of its Run read when the panel applied the answer, with no wait for its Proposal read.
it("gives the sentence of a run control after an open check at the answer of its Run read, before the Proposal read",
  async () => {
  // The Run of the read is completed, so its cancel comes too late.
  const panel = await openPanel({ conversations: [], stored: RUNNING, answers: { "GET /conversations": null,
    [`POST /agent-runs/${RUNNING.runId}/cancel`]: () => jsonResponse({ ...cancelFixture, project_scope: scope,
      receipt: { ...cancelFixture.receipt, project_scope: scope, result: "conflicted" }, effect: { kind: "conflicted", reason: "terminal_run" } }) } });
  const heldRead = `${runRoute(RUNNING)}#2`;
  panel.hold(heldRead, PROPOSAL_READ_1);
  await expect.poll(() => panel.watching()).toBe(1);
  await pageEvent("pagehide");
  await pageEvent("pageshow");
  await panel.click(CONTROL);
  await panel.release(heldRead);
  const beforeProposal = { status: panel.status(), opened: [...panel.opened] };
  await panel.release(PROPOSAL_READ_1);

  expect({ beforeProposal, status: panel.status(), opened: panel.opened, dispatch: panel.dispatch(),
    unexpected: panel.unexpected, unused: panel.unused() }).toEqual({
    beforeProposal: { status: LATE_CANCEL, opened: [] }, status: LATE_CANCEL, opened: [PROPOSAL_1],
    dispatch: "completed", unexpected: [], unused: [] });
});

it.each(["the Run read", "the later selection"] as const)(
  "gives no Proposal to the editor from a Run read of a run control that started before a selection, with %s first",
  async (first) => {
    const panel = await openPanel({ conversations: [A], stored: RUNNING });
    const cancel = `POST /agent-runs/${RUNNING.runId}/cancel`;
    panel.hold(cancel);
    await panel.click("button[data-cancel-agent-run]");
    // An event finds the Run completed with its Proposal, and the list of Conversations becomes usable.
    await panel.poll();
    const beforeSelection = [...panel.opened];
    panel.hold(runRoute(RUNNING), A_READ);
    // The answer of the run control makes the panel read the Run again.
    await panel.release(cancel);
    await panel.select(A);
    if (first === "the Run read") await panel.release(runRoute(RUNNING));
    else await panel.release(A_READ);
    if (first === "the Run read") await panel.release(A_READ);
    else await panel.release(runRoute(RUNNING));

    expect({ beforeSelection, opened: panel.opened, shown: panel.exchanges(), unexpected: panel.unexpected,
      unused: panel.unused() }).toEqual({ beforeSelection: [PROPOSAL_1], opened: [PROPOSAL_1], shown: A_SHOWN,
      unexpected: [], unused: [] });
  });

it.each(["before", "after"] as const)(
  "shows no result of a run control whose answer arrives after a later selection, %s the selected Conversation opens",
  async (order) => {
    let reads = 0;
    const panel = await openPanel({ conversations: [A], stored: RUNNING, answers: {
      [runRoute(RUNNING)]: () => [runningRead("claimed", { kind: "absent" }), CANCELLED][reads++]!(),
      [PROPOSAL_READ_1]: null } });
    const cancel = `POST /agent-runs/${RUNNING.runId}/cancel`;
    panel.hold(cancel);
    await panel.click("button[data-cancel-agent-run]");
    // An event finds the Run cancelled, and the list of Conversations becomes usable.
    await panel.poll();
    if (order === "before") {
      panel.hold(A_READ);
      await panel.select(A);
      await panel.release(cancel, A_READ);
    } else {
      await panel.select(A);
      await panel.release(cancel);
    }

    expect({ reads, status: panel.status(), shown: panel.exchanges(), unexpected: panel.unexpected,
      unused: panel.unused() }).toEqual({ reads: 2, status: null, shown: A_SHOWN, unexpected: [], unused: [] });
  });

it("gives the Proposal of the opened Run to the editor when the browser storage is full", async () => {
  const panel = await openPanel({ conversations: [P], answers: {
    [runRoute(PROSE)]: () => jsonResponse({ ...agentRunFixture, project_scope: scope, run_id: PROSE.runId,
      conversation_id: P, status: "completed", results: [], decision: { ...PROSE.decision, locations: [],
        opened_proposal: { kind: "present", proposal_id: PROPOSAL_1 } } }),
    [PROPOSAL_READ_1]: null, [PROPOSAL_READ_2]: null } });
  const setItem = Storage.prototype.setItem;
  Storage.prototype.setItem = () => { throw new DOMException("full", "QuotaExceededError"); };
  cleanup.push(async () => { Storage.prototype.setItem = setItem; });
  await panel.select(P);

  expect({ opened: panel.opened, runId: panel.shownRunId(), unexpected: panel.unexpected, unused: panel.unused() })
    .toEqual({ opened: [PROPOSAL_1], runId: PROSE.runId, unexpected: [], unused: [] });
});

it("gives the Proposals of the revised locations of the opened Run to the editor when the browser storage is full",
  async () => {
  const panel = await openPanel({ conversations: [P] });
  const setItem = Storage.prototype.setItem;
  Storage.prototype.setItem = () => { throw new DOMException("full", "QuotaExceededError"); };
  cleanup.push(async () => { Storage.prototype.setItem = setItem; });
  await panel.select(P);

  await expect.poll(() => panel.opened).toEqual([PROPOSAL_1, PROPOSAL_2]);
  expect({ runId: panel.shownRunId(), unexpected: panel.unexpected, unused: panel.unused() })
    .toEqual({ runId: PROSE.runId, unexpected: [], unused: [] });
});

it("takes the events of the Run Watch of an opened Conversation when the browser storage refuses its record",
  async () => {
    const newest = { ...agentRunFixture, project_scope: scope, run_id: RUNS[2]!.runId, conversation_id: A, results: [] };
    const panel = await openPanel({ conversations: [A], rows: { [RUNS[2]!.runId]: "claimed" }, answers: {
      [A3]: () => jsonResponse({ ...newest, status: "claimed", decision: { kind: "absent" } }) } });
    refuseRecordsOf(A);
    await panel.select(A);
    const working = { dispatch: panel.dispatch(), watching: panel.watching() };

    await panel.event({ ...newest, status: "completed", decision: { kind: "advisory", decision_id: id("e6f"),
      selected: true, text: "Answer to A third", continuation: { kind: "absent" } } });

    expect({ working, dispatch: panel.dispatch(), shown: panel.exchanges(), watching: panel.watching(),
      stored: panel.stored()?.includes(A), unexpected: panel.unexpected, unused: panel.unused() }).toEqual({
      working: { dispatch: "claimed", watching: 1 }, dispatch: "completed", shown: A_SHOWN, watching: 0, stored: false,
      unexpected: [], unused: [] });
  });

const WORKING_A3 = () => jsonResponse({ ...agentRunFixture, project_scope: scope, run_id: RUNS[2]!.runId,
  conversation_id: A, results: [], status: "claimed", decision: { kind: "absent" } });

// The decision in the review of the fix of round 3: a follow that starts between `pagehide` and `pageshow` starts in
// the hidden step. It reads the Run at `pageshow`, and opens the Run Watch after that read.
it("opens no Run Watch for the working newest Run of a Conversation that opened after `pagehide` until `pageshow`",
  async () => {
    let reads = 0;
    const panel = await openPanel({ conversations: [A], rows: { [RUNS[2]!.runId]: "claimed" }, answers: {
      [A3]: () => { reads += 1; return WORKING_A3(); } } });
    panel.hold(A3);
    await panel.select(A);
    await pageEvent("pagehide");
    await panel.release(A3);
    await expect.poll(panel.dispatch).toBe("claimed");
    const hidden = { watching: panel.watching(), reads };
    await pageEvent("pageshow");
    await expect.poll(panel.watching).toBe(1);

    expect({ hidden, reads, unexpected: panel.unexpected, unused: panel.unused() })
      .toEqual({ hidden: { watching: 0, reads: 1 }, reads: 2, unexpected: [], unused: [] });
  });

// The first answer of an opened Conversation gets the check of the last outcome, as an event does: its Proposal read
// gives nothing to the editor after a newer answer.
it("gives no Proposal of the first answer of an opened Conversation to the editor after a newer event", async () => {
  const newest = (status: string, proposalId: string, suffix: string) => () => jsonResponse({ ...agentRunFixture,
    project_scope: scope, run_id: RUNS[2]!.runId, conversation_id: A, results: [], status,
    decision: { ...PROSE.decision, locations: [revised(proposalId, suffix)] } });
  const panel = await openPanel({ conversations: [A], rows: { [RUNS[2]!.runId]: "claimed" }, answers: {
    [A3]: newest("claimed", PROPOSAL_1, "3"), [PROPOSAL_READ_1]: () => proposalRead(PROPOSAL_1),
    [PROPOSAL_READ_2]: () => proposalRead(PROPOSAL_2) } });
  panel.hold(PROPOSAL_READ_1);
  await panel.select(A);
  await panel.event(await newest("completed", PROPOSAL_2, "4")().json() as object);
  const newer = [...panel.opened];
  await panel.release(PROPOSAL_READ_1);

  expect({ newer, opened: panel.opened, unexpected: panel.unexpected, unused: panel.unused() })
    .toEqual({ newer: [PROPOSAL_2], opened: [PROPOSAL_2], unexpected: [], unused: [] });
});

/** Makes the browser storage refuse each record that names `conversationId`, as a full storage refuses a large one. */
function refuseRecordsOf(conversationId: string) {
  const setItem = Storage.prototype.setItem;
  Storage.prototype.setItem = function (this: Storage, key: string, value: string) {
    if (value.includes(conversationId)) throw new DOMException("full", "QuotaExceededError");
    setItem.call(this, key, value);
  };
  cleanup.push(async () => { Storage.prototype.setItem = setItem; });
}

it.each(["before", "after"] as const)(
  "keeps the selected Conversation when the storage refuses its record and an earlier Run read answers %s it opens",
  async (order) => {
    let reads = 0;
    const panel = await openPanel({ conversations: [A], stored: RUNNING, answers: {
      [runRoute(RUNNING)]: () => [runningRead("claimed", { kind: "absent" }), OPENED_PROPOSAL, OPENED_PROPOSAL][reads++]!(),
      [PROPOSAL_READ_1]: null } });
    const cancel = `POST /agent-runs/${RUNNING.runId}/cancel`;
    panel.hold(cancel);
    await panel.click("button[data-cancel-agent-run]");
    // An event finds the Run completed, and the list of Conversations becomes usable. The earlier Run read is the read
    // after the run control.
    await panel.poll();
    const beforeSelection = [...panel.opened];
    const heldRead = `${runRoute(RUNNING)}#2`;
    panel.hold(heldRead);
    await panel.release(cancel);
    refuseRecordsOf(A);
    if (order === "before") {
      panel.hold(A_READ);
      await panel.select(A);
      await panel.release(heldRead, A_READ);
    } else {
      await panel.select(A);
      await panel.release(heldRead);
    }

    expect({ opened: panel.opened, status: panel.status(), shown: panel.exchanges(), runId: panel.shownRunId(),
      unexpected: panel.unexpected, unused: panel.unused() }).toEqual({ opened: beforeSelection, status: null,
      shown: A_SHOWN, runId: RUNS[2]!.runId, unexpected: [], unused: [] });
  });

it("keeps the draft that the author typed after a later selection when an earlier guidance is retained", async () => {
  let reads = 0;
  const steer = `POST /agent-runs/${RUNNING.runId}/steering-inputs`;
  const panel = await openPanel({ conversations: [A], stored: RUNNING, answers: {
    [`POST /agent-runs/${RUNNING.runId}/cancel`]: null, [PROPOSAL_READ_1]: null,
    [runRoute(RUNNING)]: () => [runningRead("claimed", { kind: "absent" }), CANCELLED][reads++]!(),
    [steer]: () => jsonResponse({ ...steerFixture, project_scope: scope,
      receipt: { ...steerFixture.receipt, project_scope: scope },
      effect: { ...steerFixture.effect, run_id: RUNNING.runId } }) } });
  panel.hold(steer);
  await panel.type("guide");
  await panel.click("button.send-button");
  // An event finds the Run settled, and the list of Conversations becomes usable.
  await panel.poll();
  await panel.select(A);
  await panel.type(" for A");
  const typed = panel.draft();
  await panel.release(steer);

  expect({ typed, draft: panel.draft(), reads, status: panel.status(), shown: panel.exchanges(),
    unexpected: panel.unexpected, unused: panel.unused() }).toEqual({ typed: "guide for A", draft: "guide for A",
    reads: 2, status: null, shown: A_SHOWN, unexpected: [], unused: [] });
});
