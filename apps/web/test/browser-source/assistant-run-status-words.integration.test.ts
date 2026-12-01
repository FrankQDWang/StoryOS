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
import { BLOCK, CHAPTER, OWNER, PROJECT, REVISION, jsonResponse } from "./scenario.ts";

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
 * Opens the panel on a seeded request of `RUN`. The fake answers the nth Run read with `reads[n]`, and holds the answer
 * of each read in `held` until `release(n)`. It answers only the exact routes of `ROUTES` and records each other
 * request. The panel reads the Run again only when the test fires the scheduled refresh or presses `刷新`.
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
  let requested = 0;
  let answered = 0;
  // The reads whose body the panel read. The panel handles a read in the microtasks after its body.
  const handled = new Set<number>();
  const fetchImpl: typeof fetch = async (input, init) => {
    const route = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    if (route === ROUTES.assistance) return jsonResponse({ ...assistanceFixture, project_scope: scope });
    if (route === ROUTES.skills) return jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] });
    if (route === ROUTES.sources) return jsonResponse({ ...sourcesFixture, project_scope: scope, run_id: RUN,
      snapshots: [], gaps: [], unknown_calls: [] });
    if (route === ROUTES.run && requested < reads.length) {
      const read = requested;
      requested += 1;
      await holds.get(read)?.promise;
      answered += 1;
      const response = jsonResponse({ ...agentRunFixture, project_scope: scope, run_id: RUN, ...reads[read] });
      const body = response.text.bind(response);
      response.text = async () => {
        const text = await body();
        handled.add(read);
        return text;
      };
      return response;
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
    release: (read: number) => holds.get(read)!.release(),
    /** Releases the held read `read` and waits until the panel handled it, in one act. */
    answer: async (read: number) => {
      await act(async () => {
        holds.get(read)!.release();
        await expect.poll(() => handled.has(read)).toBe(true);
      });
    },
    requested: () => requested,
    answered: () => answered,
    /** The number of scheduled reads of the Run. The panel schedules a read after each read that it shows. */
    pending: () => scheduled.length,
    /** Starts the next scheduled read of the Run. */
    fire: async () => {
      await act(async () => { scheduled.shift()!(); });
    },
    /** Runs the next scheduled read of the Run and waits for its answer. */
    refresh: async () => {
      const before = answered;
      await act(async () => { scheduled.shift()!(); });
      await expect.poll(() => answered).toBe(before + 1);
    },
    /** Presses `刷新`. */
    press: async () => {
      await act(async () => { turn()!.querySelector<HTMLButtonElement>("[data-assistant-inspect]")!.click(); });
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

// One Run read is open at a time (ADR 0109 section 3). A read of `刷新` waits for the open scheduled read, and the
// panel shows each read when it answers.
it("shows each decision in order when the author presses `刷新` while a scheduled read is open", async () => {
  const panel = await openPanel([{ status: "claimed", decision: advisory(DECISION, "先看第二句。") },
    { status: "claimed", decision: advisory(id("fa7"), "较早的回答。") },
    { status: "claimed", decision: advisory(id("fac"), "较新的回答。") }, settled], { held: [1, 2] });
  await expect.poll(() => panel.shown().results).toEqual(["先看第二句。"]);
  await expect.poll(panel.pending).toBe(1);
  await panel.fire();
  await panel.press();
  const whileOpen = panel.requested();
  await panel.answer(1);
  await expect.poll(panel.requested).toBe(3);
  const first = panel.shown().results;
  await panel.answer(2);
  const second = panel.shown().results;
  await expect.poll(panel.pending).toBe(1);
  await panel.refresh();

  await expect.poll(() => panel.shown().results).toEqual(["最后的回答。"]);
  expect([whileOpen, first, second]).toEqual([2, ["较早的回答。"], ["较新的回答。"]]);
});

// Reads stop when the Run settles (ADR 0109 section 3). A check of `刷新` that waited for an open read that found the
// Run settled sends no read.
it("sends no Run read for a check of `刷新` that waited for a read that found the Run settled", async () => {
  const panel = await openPanel([{ status: "claimed", decision: advisory(DECISION, "先看第二句。") }, settled],
    { held: [1] });
  await expect.poll(() => panel.shown().results).toEqual(["先看第二句。"]);
  await expect.poll(panel.pending).toBe(1);
  await panel.fire();
  await panel.press();
  await panel.answer(1);

  await expect.poll(() => panel.shown().results).toEqual(["最后的回答。"]);
  expect({ requested: panel.requested(), unavailable: panel.text().includes("请求结果暂不可读取") })
    .toEqual({ requested: 2, unavailable: false });
});

// A check of `刷新` that waited for an open check of the same Run uses only an outcome that passed the checks of the
// read. A Run of another Project is a failure, so the second check reads the Run itself and shows its failure.
it("shows the failure of a check of `刷新` that waited for a check that found a Run of another Project", async () => {
  const other = { ...settled, project_scope: { ...scope, project_id: id("fae") } };
  const panel = await openPanel([{ status: "claimed", decision: advisory(DECISION, "先看第二句。") }, other, other],
    { held: [1] });
  await expect.poll(() => panel.shown().results).toEqual(["先看第二句。"]);
  await panel.press();
  await panel.press();
  await panel.answer(1);

  await expect.poll(panel.answered).toBe(3);
  await expect.poll(() => panel.text().includes("请求结果暂不可读取")).toBe(true);
  expect(panel.requested()).toBe(3);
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
  const panel = await openPanel([{ status: "claimed", decision: absent }], { held: [0] });
  await expect.poll(() => panel.shown().status).not.toBeNull();
  const before = panel.shown();
  panel.release(0);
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

it("names the control back to the Chapter of the request `回到原来的章节`", async () => {
  const location = { chapter_id: CHAPTER, manuscript_block_id: BLOCK, base_authoritative_revision_id: REVISION,
    candidate_text: "潮水在十点涨起。", explanation: "保持叙述的语气。", current: null,
    outcome: { kind: "opened", proposal_id: id("fa8"), operation_id: id("fa9"), revision_id: id("faa"),
      validation_receipt_id: id("fab") } } as const;
  const panel = await openPanel([{ status: "completed", decision: { kind: "prose_change", decision_id: DECISION,
    selected: true, text: "改了一处。", producer_input: "[]", locations: [location], continuation: { kind: "absent" },
    authoritative: false, opened_proposal: { kind: "present", proposal_id: id("fa8") } } }]);

  await expect.poll(() => panel.shown().buttons).toEqual(["· 第1处修改↗保持叙述的语气。", "回到原来的章节"]);
});
