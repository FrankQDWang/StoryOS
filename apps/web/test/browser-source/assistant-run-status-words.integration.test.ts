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
import { runWatchFake } from "./run-watch-fake.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, REVISION, jsonResponse } from "./scenario.ts";

// Plain status words, one Skill use line, and a shown result that stays until the Run settles.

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
  watch: `GET ${project}/agent-runs/${RUN}/watch`,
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
 * Opens the panel on a seeded request of `RUN`. The fake answers the nth Run read with `reads[n]`, and holds the answer
 * of each read in `held` until `release(n)`. It answers only the exact routes of `ROUTES` and records each other
 * request. `event` sends the next item of `reads` as an event of the Run Watch.
 */
async function openPanel(reads: readonly Read[], { held = [] as readonly number[] } = {}) {
  seedProseRequest({
    scope, message: "帮我看看这一段。", chapterId: CHAPTER,
    correlationId: id("fa2"), idempotencyKey: id("fa3"), snapshotId: id("fa4"), runId: RUN,
    conversationId: agentRunFixture.conversation_id,
  });
  const holds = new Map(held.map((read) => {
    let release = () => {};
    const promise = new Promise<void>((resolve) => { release = resolve; });
    return [read, { promise, release }];
  }));
  const unexpected: string[] = [];
  const watch = runWatchFake();
  let requested = 0;
  let answered = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    const route = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    if (route === ROUTES.assistance) return jsonResponse({ ...assistanceFixture, project_scope: scope });
    if (route === ROUTES.skills) return jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] });
    if (route === ROUTES.sources) return jsonResponse({ ...sourcesFixture, project_scope: scope, run_id: RUN,
      snapshots: [], gaps: [], unknown_calls: [] });
    if (route === ROUTES.watch) return watch.answer(init);
    if (route === ROUTES.run && requested < reads.length) {
      const read = requested;
      requested += 1;
      await holds.get(read)?.promise;
      answered += 1;
      return jsonResponse({ ...agentRunFixture, project_scope: scope, run_id: RUN, ...reads[read] });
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
  await act(async () => {
    panelHost.root.render(createElement(WritingAssistantPanel, {
      collapsed: false,
      context: { scope, chapterId: CHAPTER, canSubmit: true, baseUrl: location.origin, fetchImpl, cryptoImpl: crypto },
    }));
  });
  const turn = () => host.querySelector("[data-assistant-current-run]");
  return {
    release: (read: number) => holds.get(read)!.release(),
    answered: () => answered,
    /** Sends the next item of `reads` as an event, when the Run Watch is open, and waits until the page took it. */
    event: async () => {
      await expect.poll(() => watch.open).toBe(1);
      await act(async () => {
        watch.last.send({ ...agentRunFixture, project_scope: scope, run_id: RUN, ...reads[requested++] });
        while (!watch.last.read) await nextTask();
      });
    },
    /** The status line, the result lines, and the controls of the current turn. */
    shown: () => ({
      status: turn()?.querySelector("[data-assistant-run-status]")?.textContent ?? null,
      results: [...turn()?.querySelectorAll(".assistant-result") ?? []].map((line) => line.textContent),
      buttons: [...turn()?.querySelectorAll("button") ?? []].map((button) => button.getAttribute("aria-label")
        ?? button.textContent),
      skills: turn()?.querySelector("[data-assistant-skill-uses]")?.textContent ?? null,
    }),
    text: () => host.textContent ?? "",
  };
}

/** Runs the next task. */
const nextTask = () => new Promise((resolve) => {
  const channel = new MessageChannel();
  channel.port1.onmessage = resolve;
  channel.port2.postMessage(undefined);
});

// Only a call that has no step in the Run Timeline has a tool line (issue 2524).
const searching: Read["decision"] = { kind: "tool_request", decision_id: DECISION,
  calls: [{ kind: "search", query: "1890 年的潮汐表", outcome: "unknown" }] };

it.each([
  ["the tool lines of a tool step", searching, "可能已联网搜索，但没有收到结果：1890 年的潮汐表"],
  ["the text of an answer", advisory(DECISION, "先看第二句。"), "先看第二句。"],
] as const satisfies ReadonlyArray<readonly [string, Read["decision"], string]>)("keeps %s on the screen until the Run settles, when an event with no decision follows", async (
  _, decision, text,
) => {
  const panel = await openPanel([{ status: "claimed", decision }, { status: "claimed", decision: absent }, settled]);
  await expect.poll(() => panel.shown().results).toEqual([text]);
  const shown = panel.shown();
  await panel.event();
  // The panel handled the event with no decision in the same act, so the state is final here.
  const between = panel.shown();
  await panel.event();

  await expect.poll(() => panel.shown().results).toEqual(["最后的回答。"]);
  expect({ shown, between, settled: panel.shown().status }).toEqual({
    shown: { status: "正在处理…", results: [text], buttons: [], skills: null },
    between: { status: "正在处理…", results: [text], buttons: [], skills: null },
    settled: null,
  });
});

it("shows the settled outcome, and not the kept text, when the Run settles with no decision", async () => {
  const panel = await openPanel([{ status: "claimed", decision: advisory(DECISION, "先看第二句。") },
    { status: "completed", decision: absent }]);
  await expect.poll(() => panel.shown().results).toEqual(["先看第二句。"]);
  await panel.event();

  // The settled last turn has its row, with 重新生成 and no 复制.
  expect(panel.shown()).toEqual({ status: null, results: [NO_RESULT_SENTENCE], buttons: ["重新生成"], skills: null });
});

it.each(["queued", "claimed", "paused"] as const)(
  "shows only `正在处理…` for a %s Run with no decision",
  async (status) => {
    const panel = await openPanel([{ status, decision: absent }]);
    await expect.poll(panel.answered).toBe(1);

    await expect.poll(panel.shown).toEqual({ status: "正在处理…", results: [], buttons: [], skills: null });
    expect(panel.text()).not.toMatch(/请求结果待确认|结果尚未生成|检查结果/);
  },
);

it("shows `正在处理…` before the first read of the Run answers", async () => {
  const panel = await openPanel([{ status: "claimed", decision: absent }], { held: [0] });
  await expect.poll(() => panel.shown().status).not.toBeNull();
  const before = panel.shown();
  panel.release(0);
  await expect.poll(panel.answered).toBe(1);

  expect(before).toEqual({ status: "正在处理…", results: [], buttons: [], skills: null });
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

it("names the control back to the Chapter of the request `回到原来的章节`", async () => {
  const location = { chapter_id: CHAPTER, manuscript_block_id: BLOCK, base_authoritative_revision_id: REVISION,
    candidate_text: "潮水在十点涨起。", explanation: "保持叙述的语气。", current: null,
    outcome: { kind: "opened", proposal_id: id("fa8"), operation_id: id("fa9"), revision_id: id("faa"),
      validation_receipt_id: id("fab") } } as const;
  const panel = await openPanel([{ status: "completed", decision: { kind: "prose_change", decision_id: DECISION,
    selected: true, text: "改了一处。", producer_input: "[]", locations: [location], continuation: { kind: "absent" },
    authoritative: false, opened_proposal: { kind: "present", proposal_id: id("fa8") } },
    results: [{ kind: "proposal", decision_id: DECISION, proposal_id: id("fa8"), locations: [location] }] }]);

  await expect.poll(() => panel.shown().buttons)
    .toEqual([" · 第1处修改保持叙述的语气。", "回到原来的章节", "复制", "重新生成"]);
});
