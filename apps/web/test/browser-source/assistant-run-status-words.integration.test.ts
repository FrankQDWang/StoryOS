import { act, createElement } from "react";
import { afterEach, expect, it } from "vitest";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import sourcesFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-research-sources.json";
import type {
  GetAgentRunResponse,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { NO_RESULT_SENTENCE } from "../../src/assistant-run-outcome.ts";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { openPanelHost, seedProseRequest } from "./assistant-panel-harness.ts";
import { CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";

// ADR 0108 section 1: plain status words, one Skill use line, and a shown result that stays until the Run settles.

const scope = { owner_user_id: OWNER, project_id: PROJECT };
const id = (suffix: string) => `018f0000-0000-7001-8000-000000000${suffix}`;
const RUN = id("fa1");
const DECISION = id("fa5");
const FINAL = id("fa6");
const project = `/api/v1/projects/${PROJECT}`;
const ROUTES = {
  assistance: `GET ${project}/assistance`,
  skills: `GET ${project}/skills`,
  run: `GET ${project}/agent-runs/${RUN}`,
  sources: `GET ${project}/agent-runs/${RUN}/research-sources`,
};

type Read = Pick<GetAgentRunResponse, "status" | "decision"> & Partial<GetAgentRunResponse>;
const absent = { kind: "absent" } as const;
const advisory = (decisionId: string, text: string) =>
  ({ kind: "advisory", decision_id: decisionId, selected: true, text, continuation: { kind: "absent" } }) as const;
const settled: Read = { status: "completed", decision: advisory(FINAL, "最后的回答。") };

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (closers.length > 0) await closers.pop()!();
});

/**
 * Opens the panel on a seeded request of `RUN`. The fake answers the Run read with `reads` in order, and holds the
 * first read until `release` when `held` is true. It answers only the exact routes of `ROUTES` and records each other
 * request. The panel reads the Run again only when the test fires the scheduled refresh.
 */
async function openPanel(reads: readonly Read[], { held = false } = {}) {
  seedProseRequest({
    scope, message: "帮我看看这一段。", chapterId: CHAPTER,
    correlationId: id("fa2"), idempotencyKey: id("fa3"), snapshotId: id("fa4"), runId: RUN,
    conversationId: agentRunFixture.conversation_id,
  });
  let release = () => {};
  const hold = held ? new Promise<void>((resolve) => { release = resolve; }) : Promise.resolve();
  const unexpected: string[] = [];
  let answered = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    const route = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    if (route === ROUTES.assistance) return jsonResponse({ ...assistanceFixture, project_scope: scope });
    if (route === ROUTES.skills) return jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] });
    if (route === ROUTES.sources) return jsonResponse({ ...sourcesFixture, project_scope: scope, run_id: RUN,
      snapshots: [], gaps: [], unknown_calls: [] });
    if (route === ROUTES.run && answered < reads.length) {
      if (answered === 0) await hold;
      const read = reads[answered]!;
      answered += 1;
      return jsonResponse({ ...agentRunFixture, project_scope: scope, run_id: RUN, ...read });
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
  const turn = () => host.querySelector("[data-assistant-current-run]");
  return {
    release,
    answered: () => answered,
    /** Runs the next scheduled read of the Run and waits for its answer. */
    refresh: async () => {
      const before = answered;
      await act(async () => { scheduled.shift()!(); });
      await expect.poll(() => answered).toBe(before + 1);
    },
    /** The status line, the result lines, and the controls of the current turn. */
    shown: () => ({
      status: turn()?.querySelector("[data-assistant-run-status]")?.textContent ?? null,
      results: [...turn()?.querySelectorAll(".assistant-result") ?? []].map((line) => line.textContent),
      buttons: [...turn()?.querySelectorAll("button") ?? []].map((button) => button.textContent),
      skills: turn()?.querySelector("[data-assistant-skill-uses]")?.textContent ?? null,
    }),
    text: () => host.textContent ?? "",
  };
}

const searching: Read["decision"] = { kind: "tool_request", decision_id: DECISION,
  calls: [{ kind: "search", query: "1890 年的潮汐表", outcome: "pending" }] };

it.each([
  ["the tool lines of a tool step", searching, "正在联网搜索：1890 年的潮汐表"],
  ["the text of an answer", advisory(DECISION, "先看第二句。"), "先看第二句。"],
] as const satisfies ReadonlyArray<readonly [string, Read["decision"], string]>)("keeps %s on the screen until the Run settles, when a read with no decision follows", async (
  _, decision, text,
) => {
  const panel = await openPanel([{ status: "claimed", decision }, { status: "claimed", decision: absent }, settled]);
  await expect.poll(() => panel.shown().results).toEqual([text]);
  const shown = panel.shown();
  await panel.refresh();
  // The read with no decision has an answer now. The panel reacts in the same act, so the state is final here.
  const between = panel.shown();
  await panel.refresh();

  await expect.poll(() => panel.shown().results).toEqual(["最后的回答。"]);
  expect({ shown, between, settled: panel.shown().status }).toEqual({
    shown: { status: "正在处理…", results: [text], buttons: ["刷新"], skills: null },
    between: { status: "正在处理…", results: [text], buttons: ["刷新"], skills: null },
    settled: null,
  });
});

it("shows the settled outcome, and not the kept text, when the Run settles with no decision", async () => {
  const panel = await openPanel([{ status: "claimed", decision: advisory(DECISION, "先看第二句。") },
    { status: "completed", decision: absent }]);
  await expect.poll(() => panel.shown().results).toEqual(["先看第二句。"]);
  await panel.refresh();

  expect(panel.shown()).toEqual({ status: null, results: [NO_RESULT_SENTENCE], buttons: [], skills: null });
});

it.each(["queued", "claimed", "paused"] as const)(
  "shows only `正在处理…` and the button `刷新` for a %s Run with no decision",
  async (status) => {
    const panel = await openPanel([{ status, decision: absent }]);
    await expect.poll(panel.answered).toBe(1);

    await expect.poll(panel.shown).toEqual({ status: "正在处理…", results: [], buttons: ["刷新"], skills: null });
    expect(panel.text()).not.toMatch(/请求结果待确认|结果尚未生成|检查结果/);
  },
);

it("shows `正在处理…` before the first read of the Run answers", async () => {
  const panel = await openPanel([{ status: "claimed", decision: absent }], { held: true });
  await expect.poll(() => panel.shown().status).not.toBeNull();
  const before = panel.shown();
  panel.release();
  await expect.poll(panel.answered).toBe(1);

  expect(before).toEqual({ status: "正在处理…", results: [], buttons: ["刷新"], skills: null });
});

it("names each Skill of a turn one time in one line, with no reason", async () => {
  const panel = await openPanel([{ ...settled, skill_uses: [
    { provenance: "author_selected", name: "dialogue-style-guide" },
    { provenance: "agent_selected", name: "internal-comms", reason: "The request asks for an update." },
    { provenance: "agent_selected", name: "dialogue-style-guide", reason: "The scene has dialogue." },
  ] }]);

  await expect.poll(() => panel.shown().skills).toBe("用了技能：dialogue-style-guide、internal-comms");
  expect(panel.text()).not.toContain("The request asks for an update.");
});
