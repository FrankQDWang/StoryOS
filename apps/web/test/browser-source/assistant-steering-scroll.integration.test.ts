import { act, createElement } from "react";
import { afterEach, expect, it } from "vitest";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import challengeFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-project-command-challenge.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import sourcesFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-research-sources.json";
import steerFixture from "../../../../generated/golden-wire/storyos-public-release-1/steer-agent-run.json";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { openPanelHost, seedProseRequest } from "./assistant-panel-harness.ts";
import { CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";

// ADR 0108 section 1: a steering input that the author sends after a scroll up shows at the bottom, as a request does.
const scope = { owner_user_id: OWNER, project_id: PROJECT };
const id = (suffix: string) => `018f0000-0000-7001-8000-000000000${suffix}`;
const RUN = id("fb1");
const STEERING = id("fb5");
const GUIDANCE = "更短一些。";
const project = `/api/v1/projects/${PROJECT}`;
const ROUTES = {
  assistance: `GET ${project}/assistance`,
  skills: `GET ${project}/skills`,
  run: `GET ${project}/agent-runs/${RUN}`,
  sources: `GET ${project}/agent-runs/${RUN}/research-sources`,
  challenge: `POST ${project}/anti-forgery-challenges`,
  steer: `POST ${project}/agent-runs/${RUN}/steering-inputs`,
};
// Two earlier exchanges with answers of six lines, so that the panel scrolls.
const answerTo = (message: string) => [`${message}的回答`, "第二行", "第三行", "第四行", "第五行", "第六行"].join("\n");
const EARLIER = [{ runId: id("fb7"), message: "第一个问题" }, { runId: id("fb8"), message: "第二个问题" }];
const runRead = (runId: string, message: string) => ({ ...agentRunFixture, project_scope: scope, run_id: runId,
  status: "completed", decision: { kind: "advisory", decision_id: id("fb6"), selected: true, text: answerTo(message),
    continuation: { kind: "absent" } } });

// The test page has no style sheet of the workspace. This gives the panel a height, so that it scrolls.
const style = document.createElement("style");
style.textContent = ".assistant-conversation { height: 200px; overflow: auto; } .assistant-result { white-space: pre-wrap; }";
document.head.append(style);

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (closers.length > 0) await closers.pop()!();
});

/**
 * Opens the panel on a claimed Run with no decision yet, after two earlier exchanges. The fake serves only the exact routes of `ROUTES` and records each
 * other request. When the steering input arrives, the Server keeps it, so each later Run read gives it. With
 * `holdSteer`, the steering reply waits for `releaseSteer`.
 */
async function openPanel({ holdSteer = false } = {}) {
  seedProseRequest({ scope, message: "帮我看看这一段。", chapterId: CHAPTER, correlationId: id("fb2"),
    idempotencyKey: id("fb3"), snapshotId: id("fb4"), runId: RUN, conversationId: agentRunFixture.conversation_id,
    history: EARLIER.map((run, at) => ({ requestId: id(["fb9", "fba"][at]!), chapterId: CHAPTER,
      conversationId: agentRunFixture.conversation_id, runId: run.runId, run: runRead(run.runId, run.message),
      message: run.message, status: "completed", result: answerTo(run.message) })) });
  let steered = false;
  let runReads = 0;
  let releaseSteer = () => {};
  const steerHeld = new Promise<void>((resolve) => { releaseSteer = resolve; });
  const unexpected: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const route = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    if (route === ROUTES.assistance) return jsonResponse({ ...assistanceFixture, project_scope: scope });
    if (route === ROUTES.skills) return jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] });
    if (route === ROUTES.sources) return jsonResponse({ ...sourcesFixture, project_scope: scope, run_id: RUN,
      snapshots: [], gaps: [], unknown_calls: [] });
    if (route === ROUTES.run) {
      runReads += 1;
      return jsonResponse({ ...agentRunFixture, project_scope: scope, run_id: RUN, status: "claimed",
        decision: { kind: "absent" }, steering_inputs: steered ? [{ steering_input_id: STEERING, input_position: "1", author_message: GUIDANCE,
        input_snapshot_id: null, model_attempt_id: null }] : [] });
    }
    if (route === ROUTES.challenge) return jsonResponse(challengeFixture);
    if (route === ROUTES.steer && !steered) {
      steered = true;
      if (holdSteer) await steerHeld;
      return jsonResponse({ ...steerFixture, project_scope: scope, receipt: { ...steerFixture.receipt, project_scope: scope },
        effect: { ...steerFixture.effect, run_id: RUN, steering_input_id: STEERING } });
    }
    unexpected.push(route);
    throw new TypeError(`unexpected request ${route}`);
  };
  const scheduled: Array<() => void> = [];
  const panelHost = openPanelHost();
  const { host } = panelHost;
  closers.push(async () => {
    await panelHost.close();
    expect(unexpected).toEqual([]);
  });
  await act(async () => {
    panelHost.root.render(createElement(WritingAssistantPanel, {
      collapsed: false,
      context: { scope, chapterId: CHAPTER, canSubmit: true, baseUrl: location.origin, fetchImpl, cryptoImpl: crypto },
      scheduleRefresh: (refresh) => {
        scheduled.push(refresh);
        return () => {
          const index = scheduled.indexOf(refresh);
          if (index >= 0) scheduled.splice(index, 1);
        };
      },
    }));
  });
  const view = () => host.querySelector<HTMLElement>(".assistant-conversation")!;
  const guidance = () => [...host.querySelectorAll(".assistant-author-message")]
    .find((line) => line.textContent === GUIDANCE);
  return {
    steered: () => steered,
    runReads: () => runReads,
    /** The number of shown results of the earlier exchanges. */
    earlierResults: () => host.querySelectorAll("[data-assistant-history-run] .assistant-result").length,
    releaseSteer: () => releaseSteer(),
    shown: () => guidance() !== undefined,
    pending: () => scheduled.length,
    /** Starts the next scheduled read of the Run. */
    fire: async () => {
      await act(async () => { scheduled.shift()!(); });
    },
    /** True when the panel shows its bottom. */
    atBottom: () => view().scrollHeight - view().scrollTop - view().clientHeight < 2,
    /** True when the steering input is in the visible part of the panel. */
    visible: () => {
      const shown = view().getBoundingClientRect();
      const line = guidance()?.getBoundingClientRect();
      return line !== undefined && line.top >= shown.top - 1 && line.bottom <= shown.bottom + 1;
    },
    /** Scrolls the panel to the top as the author does, and waits for the scroll event. */
    scrollUp: async () => {
      const scrolled = new Promise((resolve) => { view().addEventListener("scroll", resolve, { once: true }); });
      view().scrollTop = 0;
      await scrolled;
    },
    send: async (text: string) => {
      host.querySelector("textarea")!.focus();
      await applyTrustedInput({ operation: "insert_text", text });
      await act(async () => { host.querySelector<HTMLButtonElement>("button.send-button")!.click(); });
    },
  };
}

it.each([
  ["the steering reply comes before the Run read that gives the input", false],
  ["a scheduled Run read gives the input before the steering reply comes", true],
])("shows a steering input that the author sends after a scroll up at the bottom, when %s", async (_, early) => {
  const panel = await openPanel({ holdSteer: early });
  // The panel shows the earlier answers at the bottom, read the Run, and scheduled the next read.
  await expect.poll(() => panel.earlierResults() === 2 && panel.atBottom() && panel.runReads() === 1
    && panel.pending() === 1).toBe(true);
  await panel.scrollUp();
  await panel.send(GUIDANCE);
  if (early) {
    await expect.poll(panel.steered).toBe(true);
    await panel.fire();
    await expect.poll(panel.shown).toBe(true);
    const before = panel.atBottom();
    panel.releaseSteer();
    // The panel goes to the bottom when the steering reply comes.
    await expect.poll(panel.atBottom).toBe(true);
    expect({ before, visible: panel.visible() }).toEqual({ before: false, visible: true });
  } else {
    await expect.poll(panel.shown).toBe(true);
      expect({ bottom: panel.atBottom(), visible: panel.visible() }).toEqual({ bottom: true, visible: true });
  }
});
