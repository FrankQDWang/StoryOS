import { act, createElement } from "react";
import { afterEach, expect, it } from "vitest";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import challengeFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-project-command-challenge.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import sourcesFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-research-sources.json";
import steerFixture from "../../../../generated/golden-wire/storyos-public-release-1/steer-agent-run.json";
import { PIN_TOP } from "../../src/question-pin.tsx";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { openPanelHost, seedProseRequest } from "./assistant-panel-harness.ts";
import { runWatchFake } from "./run-watch-fake.ts";
import { CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";

// A steering input that the author sends after a scroll up shows in the panel, as a request does.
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
  watch: `GET ${project}/agent-runs/${RUN}/watch`,
  sources: `GET ${project}/agent-runs/${RUN}/research-sources`,
  challenge: `POST ${project}/anti-forgery-challenges`,
  steer: `POST ${project}/agent-runs/${RUN}/steering-inputs`,
};
// Two earlier exchanges with answers of six lines, so that the panel scrolls.
const answerTo = (message: string) => [`${message}的回答`, "第二行", "第三行", "第四行", "第五行", "第六行"].join("\n");
const EARLIER = [{ runId: id("fb7"), message: "第一个问题" }, { runId: id("fb8"), message: "第二个问题" }];
const advisory = (text: string) => ({ kind: "advisory", decision_id: id("fb6"), selected: true, text,
  continuation: { kind: "absent" } });
const runRead = (runId: string, message: string) => ({ ...agentRunFixture, project_scope: scope, run_id: runId,
  status: "completed", decision: advisory(answerTo(message)) });
// A kept answer of the current Run that is higher than the panel.
const LONG_ANSWER = Array.from({ length: 16 }, (_, at) => `保留的第${at + 1}行`).join("\n");

// The test page has no style sheet of the workspace. This gives the panel a height, so that it scrolls.
const style = document.createElement("style");
style.textContent = ".assistant-conversation { height: 200px; overflow: auto; } .assistant-result { white-space: pre-wrap; }";
document.head.append(style);

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (closers.length > 0) await closers.pop()!();
});

/**
 * Opens the panel on a claimed Run after two earlier exchanges. With `kept`, the Run shows that answer, else it has no
 * decision yet. The fake serves only the exact routes of `ROUTES` and records each
 * other request. When the steering input arrives, the Server keeps it, so each later Run read and event gives it. The
 * steering reply waits for `releaseSteer`.
 */
async function openPanel(kept: string | undefined) {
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
  const watch = runWatchFake();
  const claimedRun = () => ({ ...agentRunFixture, project_scope: scope, run_id: RUN, status: "claimed",
    decision: kept === undefined ? { kind: "absent" } : advisory(kept), ...steered ? { timeline: [{ kind: "steering_input",
      steering_input: { steering_input_id: STEERING, input_position: "1", author_message: GUIDANCE,
        input_snapshot_id: null, model_attempt_id: null } }] } : {} });
  const fetchImpl: typeof fetch = async (input, init) => {
    const route = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    if (route === ROUTES.assistance) return jsonResponse({ ...assistanceFixture, project_scope: scope });
    if (route === ROUTES.skills) return jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] });
    if (route === ROUTES.sources) return jsonResponse({ ...sourcesFixture, project_scope: scope, run_id: RUN,
      snapshots: [], gaps: [], unknown_calls: [] });
    if (route === ROUTES.run) {
      runReads += 1;
      return jsonResponse(claimedRun());
    }
    if (route === ROUTES.watch) return watch.answer(init);
    if (route === ROUTES.challenge) return jsonResponse(challengeFixture);
    if (route === ROUTES.steer && !steered) {
      steered = true;
      await steerHeld;
      return jsonResponse({ ...steerFixture, project_scope: scope, receipt: { ...steerFixture.receipt, project_scope: scope },
        effect: { ...steerFixture.effect, run_id: RUN, steering_input_id: STEERING } });
    }
    unexpected.push(route);
    throw new TypeError(`unexpected request ${route}`);
  };
  const panelHost = openPanelHost();
  const { host } = panelHost;
  closers.push(async () => {
    await panelHost.close();
    expect({ unexpected, open: watch.open }).toEqual({ unexpected: [], open: 0 });
  });
  const render = (collapsed: boolean) => act(async () => {
    panelHost.root.render(createElement(WritingAssistantPanel, {
      collapsed,
      context: { scope, chapterId: CHAPTER, canSubmit: true, baseUrl: location.origin, fetchImpl, cryptoImpl: crypto },
    }));
  });
  await render(false);
  const view = () => host.querySelector<HTMLElement>(".assistant-conversation")!;
  const guidance = () => [...host.querySelectorAll(".assistant-author-message")]
    .find((line) => line.textContent === GUIDANCE);
  return {
    steered: () => steered,
    runReads: () => runReads,
    /** The number of shown results of all exchanges. */
    results: () => host.querySelectorAll(".assistant-result").length,
    status: () => host.querySelector("[role=status]")?.textContent ?? null,
    /** The name of the run control of the composer. It is not there while a run control waits for its reply. */
    control: () => host.querySelector(".composer-actions button")?.getAttribute("aria-label") ?? null,
    releaseSteer: () => releaseSteer(),
    collapse: () => render(true),
    expand: () => render(false),
    shown: () => guidance() !== undefined,
    /** The number of open Run Watches. */
    watching: () => watch.open,
    /** Sends the current Run as an event of the Run Watch. */
    event: async () => {
      await act(async () => { watch.last.send(claimedRun()); });
    },
    /** True when the panel shows its bottom. */
    atBottom: () => view().scrollHeight - view().scrollTop - view().clientHeight < 2,
    /** The place of the steering input from the top of the view. */
    top: () => Math.round(guidance()!.closest("[data-steering-input]")!.getBoundingClientRect().top
      - view().getBoundingClientRect().top),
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
  ["no result, and the steering reply comes before the event that gives the input", undefined, false, false],
  ["no result, and an event gives the input before the steering reply comes", undefined, true, false],
  ["a kept result higher than the panel, and the steering reply comes first", LONG_ANSWER, false, false],
  ["a kept result higher than the panel, and the event that gives the input comes first", LONG_ANSWER, true, false],
  ["a kept result, the panel collapsed during the send, and the steering reply first", LONG_ANSWER, false, true],
  ["a kept result, the panel collapsed during the send, and the event first", LONG_ANSWER, true, true],
] as const)("shows a steering input that the author sends after a scroll up, for a Run with %s", async (
  _, kept, early, collapsed,
) => {
  const panel = await openPanel(kept);
  // The panel shows the answers at the bottom, read the Run, and opened the Run Watch.
  await expect.poll(() => panel.results() === (kept === undefined ? 2 : 3) && panel.atBottom()
    && panel.runReads() === 1 && panel.watching() === 1).toBe(true);
  await panel.scrollUp();
  await panel.send(GUIDANCE);
  await expect.poll(panel.steered).toBe(true);
  if (collapsed) await panel.collapse();
  if (early) {
    await panel.event();
    await expect.poll(panel.shown).toBe(true);
  }
  panel.releaseSteer();
  // The run control comes back after the reply in each order, and the reply shows no sentence (#2501).
  await expect.poll(() => [panel.control() !== null, panel.status()]).toEqual([true, null]);
  if (collapsed) await panel.expand();

  // With no result, the input is at the bottom, as a sent request is. Else it is at the place of the question at the
  // top, so its text does not move when the copy takes it, and the button 回到底部 shows (ADR 0148).
  await expect.poll(() => document.querySelector('button[aria-label="回到底部"]') !== null).toBe(kept !== undefined);
  expect({ visible: panel.visible(), bottom: panel.atBottom(), top: kept === undefined ? "bottom" : panel.top() })
    .toEqual({ visible: true, bottom: kept === undefined, top: kept === undefined ? "bottom" : PIN_TOP });
});
