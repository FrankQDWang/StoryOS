import { act, createElement } from "react";
import { afterEach, expect, it } from "vitest";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import challengeFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-project-command-challenge.json";
import createFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-agent-run.json";
import treeFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-manuscript-tree.json";
import artifactFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-research-artifact.json";
import sourcesFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-research-sources.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import { USE_RESEARCH_MESSAGE } from "../../src/assistant-run-outcome.ts";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { openPanelHost, seedProseRequest } from "./assistant-panel-harness.ts";
import { runWatchFake } from "./run-watch-fake.ts";
import { CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";

const RUN = artifactFixture.artifact.lineage.run_id;
const NEXT_RUN = createFixture.effect.run_id;
const CONVERSATION = agentRunFixture.conversation_id;
const ARTIFACT = artifactFixture.artifact.research_artifact_id;
const PREDECESSOR = "018f0000-0000-7001-8000-000000000e95";

// The getAgentRun facts of a continuation whose Retrieve answered 404 and whose one successor
// settled the synthesis (ADR 0088): the retrieval keeps the unknown outcome of the predecessor.
const recovered = {
  original_result_retrieval: { kind: "present", reconciliation_id: "018f0000-0000-7001-8000-000000000e96",
    disposition: "kept_unknown", keep_reason: "unknown_result", original_model_attempt_id: PREDECESSOR,
    repeats_original_create: false, resumes_stream: false, proves_create_idempotency: false,
    supplies_decision: false, supplies_tool_call: false, advances_continuation: false,
    reservation_released: false, usage_kind: "unknown" },
  unknown_create_successor: { kind: "present", recovery_id: "018f0000-0000-7001-8000-000000000e97",
    disposition: "dispatched", predecessor_model_attempt_id: PREDECESSOR,
    successor_model_attempt_id: artifactFixture.artifact.lineage.model_attempt_id,
    model_invocation_id: "018f0000-0000-7001-8000-000000000e98", predecessor_fenced: true,
    allowance_consumed: true, predecessor_usage_kind: "reported", predecessor_reservation_released: true,
    successor_settles_predecessor: false, supplies_tool_call: false,
    advances_predecessor_continuation: false, reuses_changed_context: false },
};

// Each request that the fake does not serve. The cleanup asserts that it stays empty.
const unexpected: string[] = [];
let cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const step of cleanup.reverse()) await step();
  cleanup = [];
  localStorage.clear();
  expect(unexpected.splice(0)).toEqual([]);
});

/**
 * Opens the panel on a fake Server with a completed Run whose result is the research synthesis, and gives the
 * createAgentRun requests. `recovery` adds the getAgentRun facts of a recovered synthesis. `treeHeld` holds the
 * answer of each tree read until it resolves. With `saving`, the automatic save runs until `endSave`.
 */
async function openSynthesis(recovery: object, treeHeld?: Promise<void>, runHeld?: Promise<void>, saving = false) {
  const scope = { owner_user_id: OWNER, project_id: PROJECT };
  seedProseRequest({
    scope, message: "Check the tide tables of 1890.", chapterId: CHAPTER,
    correlationId: "018f0000-0000-7001-8000-000000000e92", idempotencyKey: "018f0000-0000-7001-8000-000000000e93",
    snapshotId: "018f0000-0000-7001-8000-000000000e94", runId: RUN, conversationId: CONVERSATION,
  });
  const created: Array<Record<string, unknown>> = [];
  const watch = runWatchFake();
  const project = `/api/v1/projects/${PROJECT}`;
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const route = `${init?.method ?? "GET"} ${path}`;
    if (route === `GET ${project}/assistance`) return jsonResponse({ ...assistanceFixture, project_scope: scope });
    if (route === `POST ${project}/anti-forgery-challenges`) return jsonResponse(challengeFixture);
    if (route === `GET ${project}/manuscript/tree`) {
      await treeHeld;
      return jsonResponse({ ...treeFixture, project_scope: scope,
        snapshot: { ...treeFixture.snapshot, project_scope: scope } });
    }
    if (route === `GET ${project}/agent-runs/${RUN}`) {
      return jsonResponse({ ...agentRunFixture, project_scope: scope, run_id: RUN, status: "completed",
        decision: { kind: "research_synthesis", decision_id: artifactFixture.artifact.lineage.decision_id,
          selected: true, research_artifact_id: ARTIFACT, continuation: { kind: "absent" } },
        results: [{ kind: "research_artifact", decision_id: artifactFixture.artifact.lineage.decision_id,
          research_artifact_id: ARTIFACT }], ...recovery });
    }
    if (route === `GET ${project}/agent-runs/${RUN}/research-sources`) {
      return jsonResponse({ ...sourcesFixture, project_scope: scope, run_id: RUN, snapshots: [], gaps: [],
        unknown_calls: [] });
    }
    if (route === `GET ${project}/skills`) return jsonResponse({ ...skillsFixture, project_scope: scope });
    if (route === `GET ${project}/research-artifacts/${ARTIFACT}`) {
      return jsonResponse({ ...artifactFixture, project_scope: scope });
    }
    if (route === `GET ${project}/agent-runs/${NEXT_RUN}`) {
      await runHeld;
      return jsonResponse({ ...agentRunFixture, project_scope: scope, run_id: NEXT_RUN, status: "queued",
        decision: { kind: "absent" } });
    }
    if (route === `GET ${project}/agent-runs/${NEXT_RUN}/watch`) return watch.answer(init);
    if (route === `POST ${project}/agent-runs`) {
      created.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return jsonResponse({ ...createFixture, project_scope: scope,
        conversation_id: CONVERSATION, effect: { ...createFixture.effect, conversation_id: CONVERSATION } }, 202);
    }
    if (route === `GET ${project}/activity`) {
      return new Response("", { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    unexpected.push(route);
    throw new Error(`Unexpected request ${route}`);
  };
  const panel = openPanelHost();
  cleanup.push(async () => {
    await panel.close();
    expect(watch.open).toBe(0);
  });
  const { host, root } = panel;
  const settle = async () => {
    for (let turn = 0; turn < 40; turn += 1) await act(async () => { await Promise.resolve(); });
  };
  const show = async (canSubmit: boolean, waitsForSave: boolean) => {
    await act(async () => {
      root.render(createElement(WritingAssistantPanel, {
        collapsed: false,
        context: { scope, chapterId: CHAPTER, canSubmit, waitsForSave, baseUrl: location.origin, fetchImpl,
          cryptoImpl: crypto },
      }));
    });
    await settle();
  };
  await show(!saving, saving);
  return {
    host, created, settle,
    /** The automatic save ends: applied, or with a problem. */
    endSave: (applied: boolean) => show(applied, false),
    useResearch: async () => {
      await act(async () => { host.querySelector<HTMLButtonElement>("[data-assistant-use-research]")!.click(); });
      await settle();
    },
  };
}

it.each([
  ["a synthesis", {}],
  ["the synthesis of a continuation successor", recovered],
])("shows %s with numbered citations and a gap reason, and sends the ordinary request to use it", async (_, recovery) => {
  const panel = await openSynthesis(recovery);
  const { host, created } = panel;
  const time = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" });
  const shown = host.querySelector("[data-assistant-research-artifact]");
  const { citations } = artifactFixture.artifact;
  const identifiers = [RUN, ARTIFACT, artifactFixture.artifact.content_digest,
    citations[0]!.snapshot!.source_snapshot_id, citations[1]!.gap!.source_gap_id, citations[0]!.snapshot!.tool_call_id];
  const view = {
    lines: [...shown?.querySelectorAll("p, li") ?? []].map(item => item.textContent),
    showsIdentifier: identifiers.some(id => host.textContent?.includes(id) ?? false),
  };
  await panel.useResearch();
  const input = created[0]?.create_agent_run_input as Record<string, unknown> | undefined;

  expect({ view, sent: created.length, conversation: input?.conversation, message: input?.author_message,
    target: input?.working_target }).toEqual({
    view: {
      lines: [
        "High water was at 10.42. The port log is not available.",
        "High water at Liverpool was at 10.42. [1]",
        "The port log could not be read. [2]",
        `[1] Liverpool tide table 1890（获取于 ${time.format(new Date("2026-11-11T03:00:00.000Z"))}）`,
        "[2] https://example.org/port：无法获取（读取失败）",
      ],
      showsIdentifier: false,
    },
    sent: 1,
    conversation: { kind: "existing", conversation_id: CONVERSATION, after_run_id: RUN },
    message: { text: USE_RESEARCH_MESSAGE },
    target: { kind: "current_chapter", chapter_id: CHAPTER },
  });
});

// ADR 0110: the Run of the button sends the effort that the composer shows, as a message does.
it("sends the kept Reasoning Effort with the Run that uses the research result", async () => {
  localStorage.setItem(`reasoning_effort:${OWNER}:${PROJECT}`, "low");
  const panel = await openSynthesis({});
  const shown = panel.host.querySelector("[data-model-choice]")?.textContent;
  await panel.useResearch();

  expect({ shown, sent: panel.created.map((request) =>
    (request.create_agent_run_input as Record<string, unknown>).reasoning_effort) })
    .toEqual({ shown: "豆包 Seed 2.1 Pro 低", sent: ["low"] });
});

// The panel starts the Run of the button, so the place of the send button stays open from the click until the read of
// that Run shows it working, also while that read waits, and the model button does not move in between (#2319).
it("keeps the place of the send button open from the click of 用到故事里 to the read of its Run", async () => {
  let release = () => {};
  const panel = await openSynthesis({}, undefined, new Promise<void>((resolve) => { release = resolve; }));
  const place = () => panel.host.querySelector<HTMLElement>(".composer-actions")!.dataset.open;
  const before = place();
  const places: string[] = [];
  const watch = new MutationObserver(() => places.push(place()!));
  watch.observe(panel.host, { subtree: true, attributes: true, attributeFilter: ["data-open"] });
  await panel.useResearch();
  const admitted = { sent: panel.created.length,
    runId: panel.host.querySelector("[data-writing-assistant]")!.getAttribute("data-assistant-run-id") };
  release();
  await panel.settle();
  watch.disconnect();

  expect({ before, admitted, places, after: place() }).toEqual({ before: "false",
    admitted: { sent: 1, runId: NEXT_RUN }, places: ["true"], after: "true" });
});

// ADR 0123: the message of the button shows at the click. It does not come from the composer, so the composer keeps
// its text.
it("shows the message of 用到故事里 at the click and keeps the text of the composer", async () => {
  let release = () => {};
  const panel = await openSynthesis({}, new Promise<void>((resolve) => { release = resolve; }));
  const textarea = panel.host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "My draft.");
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const shown = () => ({
    current: panel.host.querySelector("[data-assistant-current-run] .assistant-author-message")?.textContent,
    processing: panel.host.querySelector("[data-assistant-current-run] [data-assistant-run-status]") !== null,
    history: [...panel.host.querySelectorAll("[data-assistant-history-run] .assistant-author-message")]
      .map((message) => message.textContent),
    composer: textarea.value,
  });
  await panel.useResearch();
  const clicked = { ...shown(), sent: panel.created.length };
  release();
  await panel.settle();

  expect({ clicked, admitted: { ...shown(), sent: panel.created.length } }).toEqual({
    clicked: { current: USE_RESEARCH_MESSAGE, processing: true, history: ["Check the tide tables of 1890."],
      composer: "My draft.", sent: 0 },
    admitted: { current: USE_RESEARCH_MESSAGE, processing: true, history: ["Check the tide tables of 1890."],
      composer: "My draft.", sent: 1 },
  });
});

// After a failed save the composer cannot send, so 用到故事里 is disabled: no click goes without an effect.
it("disables 用到故事里 while the composer cannot send", async () => {
  const panel = await openSynthesis({});
  const button = () => panel.host.querySelector<HTMLButtonElement>("[data-assistant-use-research]")!;
  const before = button().disabled;
  await panel.endSave(false);
  expect([before, button().disabled]).toEqual([false, true]);
});

// 用到故事里 during the automatic save waits as a message of the composer does: the Run starts after the save, and a
// failed save puts the text into the input, so the click is not lost.
it.each([
  { name: "applied", applied: true, sent: [USE_RESEARCH_MESSAGE], input: "" },
  { name: "failed", applied: false, sent: [], input: USE_RESEARCH_MESSAGE },
])("waits with 用到故事里 for the automatic save, which $name", async ({ applied, sent, input }) => {
  const panel = await openSynthesis({}, undefined, undefined, true);
  await panel.useResearch();
  const waiting = { sent: panel.created.length,
    send: panel.host.querySelector(".composer-controls .send-button") !== null };
  await panel.endSave(applied);
  const messages = panel.created.map((request) =>
    (request.create_agent_run_input as { author_message: { text: string } }).author_message.text);
  expect({ waiting, messages, input: panel.host.querySelector("textarea")!.value })
    .toEqual({ waiting: { sent: 0, send: false }, messages: sent, input });
});
