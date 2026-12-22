import { act, createElement } from "react";
import { expect, it } from "vitest";
import type {
  ListResearchSourcesResponse, SourceGapReason,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import sourcesFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-research-sources.json";
import { researchSourceLines } from "../../src/assistant-run-outcome.ts";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { openPanelHost, seedProseRequest } from "./assistant-panel-harness.ts";
import { runWatchFake } from "./run-watch-fake.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, REVISION, jsonResponse } from "./scenario.ts";

const RUN = "018f0000-0000-7001-8000-000000000c91";

it("lists the sources of the current turn by title or URL with the capture time, a gap as not available with its reason, and a call that may have run", async () => {
  const scope = { owner_user_id: OWNER, project_id: PROJECT };
  seedProseRequest({
    scope, message: "Check the tide tables of 1890.", chapterId: CHAPTER,
    correlationId: "018f0000-0000-7001-8000-000000000c92", idempotencyKey: "018f0000-0000-7001-8000-000000000c93",
    snapshotId: "018f0000-0000-7001-8000-000000000c94", runId: RUN, conversationId: agentRunFixture.conversation_id,
  });
  const [entry] = sourcesFixture.snapshots;
  const page = { ...entry!, kind: "page", title: null, locator: "https://example.org/port-log",
    source_snapshot_id: "018f0000-0000-7001-8000-000000000c95", captured_at: "2026-11-10T03:05:00.000Z" };
  const fetchImpl: typeof fetch = async (input) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    if (path.endsWith("/assistance")) return jsonResponse({ ...assistanceFixture, project_scope: scope });
    if (path.endsWith(`/agent-runs/${RUN}`)) {
      return jsonResponse({ ...agentRunFixture, project_scope: scope, run_id: RUN, status: "completed",
        decision: { kind: "advisory", decision_id: "018f0000-0000-7001-8000-000000000c96", text: "High water was at 10.42." } });
    }
    if (path.endsWith(`/agent-runs/${RUN}/research-sources`)) {
      return jsonResponse({ ...sourcesFixture, project_scope: scope, run_id: RUN, snapshots: [entry, page] });
    }
    throw new Error(`Unexpected request ${path}`);
  };
  const panel = openPanelHost();
  const { host, root } = panel;
  try {
    await act(async () => {
      root.render(createElement(WritingAssistantPanel, {
        collapsed: false,
        context: { scope, chapterId: CHAPTER, canSubmit: true, baseUrl: location.origin, fetchImpl, cryptoImpl: crypto },
      }));
    });
    for (let turn = 0; turn < 8; turn += 1) await act(async () => { await Promise.resolve(); });

    const time = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" });
    const list = host.querySelector("[data-assistant-research-sources]");
    expect({
      lines: [...list?.querySelectorAll("li") ?? []].map(item => item.textContent),
      showsIdentifier: [RUN, entry!.source_snapshot_id, page.source_snapshot_id, entry!.tool_call_id,
        sourcesFixture.gaps[0]!.source_gap_id, sourcesFixture.unknown_calls[0]!.tool_call_id,
        entry!.content_digest].some(id => host.textContent?.includes(id) ?? false),
    }).toEqual({
      lines: [
        `Liverpool tide table 1890（获取于 ${time.format(new Date("2026-11-10T03:00:00.000Z"))}）`,
        `https://example.org/port-log（获取于 ${time.format(new Date("2026-11-10T03:05:00.000Z"))}）`,
        "https://example.org/port：无法获取（读取失败）",
        "可能已联网搜索，但没有收到结果：harbour log of 1890",
      ],
      showsIdentifier: false,
    });
  } finally {
    await panel.close();
  }
});

it("shows the reason of each gap in the source list with the words of the citation list", () => {
  const [gap] = sourcesFixture.gaps;
  const reasons: SourceGapReason[] = ["failed", "empty", "missing", "unattributed"];
  const sources: ListResearchSourcesResponse = {
    ...sourcesFixture, snapshots: [], unknown_calls: [],
    gaps: reasons.map(reason => ({ ...gap!, locator: `https://example.org/${reason}`, reason })),
  };
  expect(researchSourceLines(sources, undefined)).toEqual([
    "https://example.org/failed：无法获取（读取失败）",
    "https://example.org/empty：无法获取（网页没有文字）",
    "https://example.org/missing：无法获取（检索结果中没有这个网页）",
    "https://example.org/unattributed：无法获取（无法确认内容来自这个网页）",
  ]);
});

const UNKNOWN_LINE = "可能已联网搜索，但没有收到结果：harbour log of 1890";
const FAILED_LINE = "有一次联网检索没有完成。";
const SEARCH = "018f0000-0000-7001-8000-000000000c97";
const PROPOSAL = "018f0000-0000-7001-8000-000000000c98";
const PROPOSAL_SENTENCE = "这次修改涉及 1 个章节、1 处文字，具体建议在下方。";
const changeLocation = { chapter_id: CHAPTER, manuscript_block_id: BLOCK, base_authoritative_revision_id: REVISION,
  candidate_text: "The tide rose at ten.", explanation: "Keep the narrator voice.", current: null,
  outcome: { kind: "opened", proposal_id: PROPOSAL, operation_id: "018f0000-0000-7001-8000-000000000c99",
    revision_id: "018f0000-0000-7001-8000-000000000c9a", validation_receipt_id: "018f0000-0000-7001-8000-000000000c9b" } };
const proposal = { kind: "proposal", decision_id: "018f0000-0000-7001-8000-000000000c9c", proposal_id: PROPOSAL,
  locations: [changeLocation] };

/**
 * A Run in `status` whose newest request has a web search with an unknown outcome and one that failed, with or with no
 * earlier Proposal. A Run that works or that the author cancelled shows the function request of the search; a completed
 * Run shows the answer of its last request, which is the `prose_change` of the Proposal when the Run has one.
 */
function searchRun(runId: string, status: "claimed" | "cancelled" | "completed", earlier: boolean) {
  const answer = "High water was at 10.42.";
  const decision = status !== "completed" ? { kind: "tool_request", decision_id: SEARCH, calls: [
    { kind: "search", query: "harbour log of 1890", outcome: "unknown" },
    { kind: "search", query: "tide table", outcome: "failed" }] }
    : earlier ? { kind: "prose_change", decision_id: proposal.decision_id, selected: true, text: answer, producer_input: "[]",
      locations: [changeLocation], continuation: { kind: "absent" }, authoritative: false,
      opened_proposal: { kind: "present", proposal_id: PROPOSAL } }
    : { kind: "advisory", decision_id: "018f0000-0000-7001-8000-000000000c9d", selected: true, text: answer,
      continuation: { kind: "absent" } };
  const results = [...earlier ? [proposal] : [],
    ...status === "completed" ? [{ kind: "answer", decision_id: "018f0000-0000-7001-8000-000000000c9d", text: answer }] : []];
  return { ...agentRunFixture, project_scope: { owner_user_id: OWNER, project_id: PROJECT }, run_id: runId, status,
    decision, results };
}

// Issue 2530, fault 2: the line of a research call with no result shows one time in each turn: from the function request
// of a Run that works or that the author cancelled (also beside an earlier Proposal, in the current turn and in a history
// turn), and from the source list of a completed Run, whose last request is not the request of the call. The failed call
// has a line only beside its function request (ADR 0040). A history turn of a completed Run shows no source list, so it
// has no line (a limit of issue 2530).
it.each([
  ["works", "claimed", false, [[1, 1, 0]]],
  ["works", "claimed", true, [[1, 1, 1]]],
  ["was cancelled", "cancelled", false, [[1, 1, 0], [1, 1, 0]]],
  ["was cancelled", "cancelled", true, [[1, 1, 1], [1, 1, 1]]],
  ["completed", "completed", false, [[1, 0, 0], [0, 0, 0]]],
  ["completed", "completed", true, [[1, 0, 1], [0, 0, 1]]],
] as const)("shows the line of a search with no result one time when the Run %s, with an earlier Proposal: %s",
  async (_, status, earlier, expected) => {
    const scope = { owner_user_id: OWNER, project_id: PROJECT };
    const current = searchRun("018f0000-0000-7001-8000-000000000ca1", status, earlier);
    const history = status === "claimed" ? undefined : searchRun("018f0000-0000-7001-8000-000000000ca2", status, earlier);
    // The record of a history turn keeps the result text that the panel showed for its Run with no results.
    const stored = earlier || status === "completed" ? {} : { result: `${UNKNOWN_LINE}\n${FAILED_LINE}` };
    seedProseRequest({ scope, message: "Check the tide tables of 1890.", chapterId: CHAPTER,
      correlationId: "018f0000-0000-7001-8000-000000000ca3", idempotencyKey: "018f0000-0000-7001-8000-000000000ca4",
      snapshotId: "018f0000-0000-7001-8000-000000000ca5", runId: current.run_id,
      conversationId: agentRunFixture.conversation_id,
      history: history === undefined ? [] : [{ requestId: "018f0000-0000-7001-8000-000000000ca6", chapterId: CHAPTER,
        conversationId: agentRunFixture.conversation_id, runId: history.run_id, run: history,
        message: "Check the tide tables of 1890.", status, ...stored }] });
    const runs = history === undefined ? [current] : [current, history];
    const watch = runWatchFake();
    const unexpected: string[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input).pathname;
      if (path.endsWith("/assistance")) return jsonResponse({ ...assistanceFixture, project_scope: scope });
      if (path.endsWith(`/agent-runs/${current.run_id}/watch`)) return watch.answer(init);
      const run = runs.find((item) => path.endsWith(`/agent-runs/${item.run_id}`));
      if (run !== undefined) return jsonResponse(run);
      const listed = runs.find((item) => path.endsWith(`/agent-runs/${item.run_id}/research-sources`));
      if (listed !== undefined) {
        return jsonResponse({ ...sourcesFixture, project_scope: scope, run_id: listed.run_id, snapshots: [], gaps: [],
          unknown_calls: [{ ...sourcesFixture.unknown_calls[0]!, decision_id: SEARCH }] });
      }
      if (path.endsWith("/skills")) return jsonResponse({ code: "resource_unavailable" }, 404);
      unexpected.push(path);
      throw new Error(`Unexpected request ${path}`);
    };
    const panel = openPanelHost();
    try {
      await act(async () => {
        panel.root.render(createElement(WritingAssistantPanel, {
          collapsed: false,
          context: { scope, chapterId: CHAPTER, canSubmit: true, baseUrl: location.origin, fetchImpl, cryptoImpl: crypto },
        }));
      });
      for (let turn = 0; turn < 12; turn += 1) await act(async () => { await Promise.resolve(); });
      const copies = (turn: Element | null) => [UNKNOWN_LINE, FAILED_LINE, PROPOSAL_SENTENCE]
        .map((line) => [...turn?.querySelectorAll("p, li") ?? []].filter((item) => item.textContent?.includes(line)).length);
      const turns = [panel.host.querySelector("[data-assistant-current-run]"),
        ...history === undefined ? [] : [panel.host.querySelector(`[data-assistant-history-run="${history.run_id}"]`)]];

      expect({ copies: turns.map(copies), unexpected }).toEqual({ copies: expected, unexpected: [] });
    } finally {
      await panel.close();
    }
  });
