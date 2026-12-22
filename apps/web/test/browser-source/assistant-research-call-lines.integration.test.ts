import { expect, it } from "vitest";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import sourcesFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-research-sources.json";
import { seedProseRequest } from "./assistant-panel-harness.ts";
import { P, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { frameEnd } from "./frames.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, REVISION, jsonResponse } from "./scenario.ts";

// Issue 2530, fault 2. Each test opens the workspace with a stored request of the Run, and the fake Server gives the Run.
useArrivalWorkspace();

const id = (suffix: number) => `018f0000-0000-7001-8000-${suffix.toString(16).padStart(12, "0")}`;
const UNKNOWN_LINE = "可能已联网搜索，但没有收到结果：harbour log of 1890";
const FAILED_LINE = "有一次联网检索没有完成。";
const SEARCH = id(0xc97);
const PROPOSAL = id(0xc98);
const PROPOSAL_SENTENCE = "这次修改涉及 1 个章节、1 处文字，具体建议在下方。";
const changeLocation = { chapter_id: CHAPTER, manuscript_block_id: BLOCK, base_authoritative_revision_id: REVISION,
  candidate_text: "The tide rose at ten.", explanation: "Keep the narrator voice.", current: null,
  outcome: { kind: "opened", proposal_id: PROPOSAL, operation_id: id(0xc99), revision_id: id(0xc9a),
    validation_receipt_id: id(0xc9b) } };
const proposal = { kind: "proposal", decision_id: id(0xc9c), proposal_id: PROPOSAL, locations: [changeLocation] };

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
    : { kind: "advisory", decision_id: id(0xc9d), selected: true, text: answer, continuation: { kind: "absent" } };
  const results = [...earlier ? [proposal] : [],
    ...status === "completed" ? [{ kind: "answer", decision_id: id(0xc9d), text: answer }] : []];
  return { ...agentRunFixture, project_scope: { owner_user_id: OWNER, project_id: PROJECT }, run_id: runId, status,
    decision, results };
}

// The line of a research call with no result shows one time in each turn: from the function request of a Run that works
// or that the author cancelled (also beside an earlier Proposal, in the current turn and in a history turn), and from
// the source list of a completed Run, whose last request is not the request of the call. The failed call has a line
// only beside its function request (ADR 0040). A history turn of a completed Run shows no source list, so it has no line
// (a limit of issue 2530). Each row has its own Runs, because the page keeps the source read of a Run.
it.each([
  ["works", "claimed", false, 0, [[1, 1, 0]]],
  ["works", "claimed", true, 1, [[1, 1, 1]]],
  ["was cancelled", "cancelled", false, 2, [[1, 1, 0], [1, 1, 0]]],
  ["was cancelled", "cancelled", true, 3, [[1, 1, 1], [1, 1, 1]]],
  ["completed", "completed", false, 4, [[1, 0, 0], [0, 0, 0]]],
  ["completed", "completed", true, 5, [[1, 0, 1], [0, 0, 1]]],
] as const)("shows the line of a search with no result one time when the Run %s, with an earlier Proposal: %s",
  async (_, status, earlier, row, expected) => {
    const scope = { owner_user_id: OWNER, project_id: PROJECT };
    const current = searchRun(id(0xca0 + 2 * row), status, earlier);
    const history = status === "claimed" ? undefined : searchRun(id(0xca1 + 2 * row), status, earlier);
    // The record of a history turn keeps the result text that the panel showed for its Run with no results.
    const stored = earlier || status === "completed" ? {} : { result: `${UNKNOWN_LINE}\n${FAILED_LINE}` };
    const sources = { snapshots: [], gaps: [], unknown_calls: [{ ...sourcesFixture.unknown_calls[0]!, decision_id: SEARCH }] };
    const reads = [current, ...history === undefined ? [] : [history]].map((run) => `GET ${P}/agent-runs/${run.run_id}/research-sources`);
    const workspace = await openWorkspace((server) => {
      server.assistance = true;
      server.run = current;
      server.sources = sources;
      // The workspace reads the Proposal of the Run, in the form of its golden wire file.
      server.routes.set(`GET ${P}/proposals/${PROPOSAL}`, () => jsonResponse({ ...proposalFixture, project_scope: scope,
        proposal: { ...proposalFixture.proposal, proposal_id: PROPOSAL,
          source: { ...proposalFixture.proposal.source, run_id: current.run_id, decision_id: proposal.decision_id } } }));
      if (history !== undefined) {
        server.routes.set(`GET ${P}/agent-runs/${history.run_id}`, () => jsonResponse(history));
        server.routes.set(reads[1]!, () => jsonResponse({ ...sourcesFixture, project_scope: scope, run_id: history.run_id,
          ...sources }));
      }
      seedProseRequest({ scope, message: "Check the tide tables of 1890.", chapterId: CHAPTER,
        correlationId: id(0xcb0), idempotencyKey: id(0xcb1), snapshotId: id(0xcb2), runId: current.run_id,
        conversationId: agentRunFixture.conversation_id,
        history: history === undefined ? [] : [{ requestId: id(0xcb3), chapterId: CHAPTER,
          conversationId: agentRunFixture.conversation_id, runId: history.run_id, run: history,
          message: "Check the tide tables of 1890.", status, ...stored }] });
    });
    const turns = () => [workspace.root.querySelector("[data-assistant-current-run]"),
      ...history === undefined ? [] : [workspace.root.querySelector(`[data-assistant-history-run="${history.run_id}"]`)]];
    // A settled Run reads its sources, and the count waits until the page shows the source read.
    await expect.poll(() => turns().every((turn) => turn?.textContent?.includes(current.status === "completed"
      ? "High water was at 10.42." : FAILED_LINE))).toBe(true);
    if (status !== "claimed") {
      await expect.poll(() => workspace.server.requests.filter((name) => name === reads[0]).length).toBe(1);
      if (status === "completed") await expect.poll(() => turns()[0]?.textContent?.includes(UNKNOWN_LINE)).toBe(true);
    }
    for (let frame = 0; frame < 3; frame++) await frameEnd();
    // The count of each sentence in the text of each turn.
    const copies = (turn: Element | null) => [UNKNOWN_LINE, FAILED_LINE, PROPOSAL_SENTENCE]
      .map((line) => (turn?.textContent ?? "").split(line).length - 1);

    expect({ copies: turns().map(copies), unexpected: workspace.server.unexpected })
      .toEqual({ copies: expected, unexpected: [] });
  });
