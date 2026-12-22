import { expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import artifactFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-research-artifact.json";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import sourcesFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-research-sources.json";
import type {
  AgentRunResultInspect, ProseChangeLocationInspect, ToolCallInspect, UnknownResearchCallInspect,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { ShownRun } from "../../src/assistant-run-outcome.ts";
import { resultText } from "../../src/assistant-request-record.ts";
import { seedProseRequest } from "./assistant-panel-harness.ts";
import { P, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { frameEnd } from "./frames.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, REVISION, jsonResponse } from "./scenario.ts";

// Issues 2530 and 2539. Each test opens the workspace with a stored request of the Run, and the fake Server gives the
// Run and the Run of a history turn in the same state.
useArrivalWorkspace();

const id = (suffix: number) => `018f0000-0000-7001-8000-${suffix.toString(16).padStart(12, "0")}`;
const scope = { owner_user_id: OWNER, project_id: PROJECT };
const REQUEST = id(0xc97);
const PROPOSAL = id(0xc98);
const DECISION = id(0xc9d);
const PROPOSAL_SENTENCE = "这次修改涉及 1 个章节、1 处文字，具体建议在下方。";
/** The sentences that each turn counts: the unknown search, the unknown page read, the failed call, and the Proposal. */
const SENTENCES = ["可能已联网搜索，但没有收到结果：harbour log of 1890", "可能已阅读，但没有收到结果：https://example.org/log",
  "有一次联网检索没有完成。", PROPOSAL_SENTENCE];
const ANSWER = "High water was at 10.42.";
const changeLocation: ProseChangeLocationInspect = { chapter_id: CHAPTER, manuscript_block_id: BLOCK, base_authoritative_revision_id: REVISION,
  candidate_text: "The tide rose at ten.", explanation: "Keep the narrator voice.", current: null,
  outcome: { kind: "opened", proposal_id: PROPOSAL, operation_id: id(0xc99), revision_id: id(0xc9a),
    validation_receipt_id: id(0xc9b) } };
const proposal: AgentRunResultInspect = { kind: "proposal", decision_id: id(0xc9c), proposal_id: PROPOSAL, locations: [changeLocation] };
const answer: AgentRunResultInspect = { kind: "answer", decision_id: DECISION, text: ANSWER };
const memory: AgentRunResultInspect = { kind: "memory_write", decision_id: DECISION, action: "create", memory_entry_id: id(0xd61),
  entry_type: "foreshadowing", title: "铜铃", current: true };

const unknown: ToolCallInspect[] = [{ kind: "search", query: "harbour log of 1890", outcome: "unknown" },
  { kind: "page_read", urls: ["https://example.org/log"], outcome: "unknown" }];
const unknown_calls = unknown.map((call, index): UnknownResearchCallInspect => ({ call, decision_id: REQUEST,
  tool_call_id: id(0xd90 + index), late_result: false }));
const artifactOf = (runId: string) => runId.replace(/.{4}$/u, (tail) => `9${tail.slice(1)}`);

/** The Decisions of the read, by the last request of the Run. */
const decisions: Record<"calls" | "later" | "answer" | "proposal" | "synthesis" | "refused" | "none",
  ShownRun["decision"]> = {
  // The request of the calls is the last request.
  calls: { kind: "tool_request", decision_id: REQUEST,
    calls: [...unknown, { kind: "search", query: "tide table", outcome: "failed" }] },
  // A later request followed it.
  later: { kind: "tool_request", decision_id: id(0xc96), calls: [{ kind: "search", query: "moon", outcome: "settled" }] },
  answer: { kind: "advisory", decision_id: DECISION, selected: true, text: ANSWER, continuation: { kind: "absent" } },
  proposal: { kind: "prose_change", decision_id: proposal.decision_id, selected: true, text: ANSWER, producer_input: "[]",
    locations: [changeLocation], continuation: { kind: "absent" }, authoritative: false,
    opened_proposal: { kind: "present", proposal_id: PROPOSAL } },
  synthesis: { kind: "research_synthesis", decision_id: DECISION, selected: true, research_artifact_id: artifactFixture.artifact.research_artifact_id,
    continuation: { kind: "absent" } },
  refused: { kind: "execution_refused", capability: "destination_refused" },
  none: { kind: "absent" },
};
type Result = AgentRunResultInspect | "artifact";
type State = { status: ShownRun["status"]; decision: keyof typeof decisions;
  results?: Result[]; artifactRead?: "fails" };

function runOf(runId: string, { status, decision, results = [] }: State)
  : Omit<typeof agentRunFixture, keyof ShownRun> & ShownRun {
  const artifact = { research_artifact_id: artifactOf(runId) };
  const last = decisions[decision];
  return { ...agentRunFixture, project_scope: scope, run_id: runId, status, unknown_calls,
    unknown_create_successor: { kind: "absent" },
    decision: last.kind === "research_synthesis" ? { ...last, ...artifact } : last,
    results: results.map((result): AgentRunResultInspect => result === "artifact"
      ? { kind: "research_artifact", decision_id: DECISION, ...artifact } : result) };
}

/** Opens the workspace with the Run and the history Run of `state`. Each row has its own Runs, because the page keeps
 * the source read of a Run. */
async function openTurns(row: number, state: State) {
  const current = runOf(id(0x1a00 + 2 * row), state);
  // The result text that the page keeps for the history turn.
  const result = resultText(current);
  const history = state.status === "claimed" ? undefined : runOf(id(0x1a01 + 2 * row), state);
  const runs = history === undefined ? [current] : [current, history];
  const sources = { snapshots: [], gaps: [], unknown_calls };
  const workspace = await openWorkspace((server) => {
    server.assistance = true;
    server.run = current;
    server.sources = sources;
    server.routes.set(`GET ${P}/proposals/${PROPOSAL}`, () => jsonResponse({ ...proposalFixture, project_scope: scope,
      proposal: { ...proposalFixture.proposal, proposal_id: PROPOSAL,
        source: { ...proposalFixture.proposal.source, run_id: current.run_id, decision_id: proposal.decision_id } } }));
    for (const { run_id } of runs) {
      server.routes.set(`GET ${P}/research-artifacts/${artifactOf(run_id)}`, () => state.artifactRead === "fails"
        ? jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "Not available." }, 404)
        : jsonResponse({ ...artifactFixture, project_scope: scope, artifact: { ...artifactFixture.artifact,
          research_artifact_id: artifactOf(run_id), lineage: { ...artifactFixture.artifact.lineage, run_id } } }));
    }
    if (history !== undefined) server.routes.set(`GET ${P}/agent-runs/${history.run_id}/research-sources`,
      () => jsonResponse({ ...sourcesFixture, project_scope: scope, run_id: history.run_id, ...sources }));
    seedProseRequest({ scope, message: "Check the tide tables of 1890.", chapterId: CHAPTER,
      correlationId: id(0xcb0), idempotencyKey: id(0xcb1), snapshotId: id(0xcb2), runId: current.run_id,
      conversationId: agentRunFixture.conversation_id,
      history: history === undefined ? [] : [{ requestId: id(0xcb3), chapterId: CHAPTER,
        conversationId: agentRunFixture.conversation_id, runId: history.run_id, run: history,
        message: "Check the tide tables of 1890.", status: state.status, ...result === undefined ? {} : { result } }] });
  });
  const turn = (runId: string) => workspace.root.querySelector(runId === current.run_id
    ? "[data-assistant-current-run]" : `[data-assistant-history-run="${runId}"]`);
  const copies = (element: Element | null) => SENTENCES
    .map((sentence) => (element?.textContent ?? "").split(sentence).length - 1);
  const reads = () => runs.map(({ run_id }) => workspace.server.requests
    .filter((name) => name === `GET ${P}/agent-runs/${run_id}/research-sources`).length);
  return { workspace, runs, turn, copies, reads };
}

// [unknown search, unknown page read, failed call, Proposal] of the current turn and of the history turn, then the reads
// of the research sources of each. A failed call has a line only while its request is the last request (ADR 0040).
const BOTH = [1, 1, 0, 0], WITH_PROPOSAL = [1, 1, 0, 1], LAST = [1, 1, 1, 0], LAST_WITH_PROPOSAL = [1, 1, 1, 1];
const ROWS: { name: string; state: State; turns: number[][]; reads: number[]; copied?: string }[] = [
  { name: "W1: works, last request", state: { status: "claimed", decision: "calls" }, turns: [LAST], reads: [0] },
  { name: "W2: works, earlier request", state: { status: "claimed", decision: "later" }, turns: [BOTH], reads: [0] },
  { name: "W3: works, earlier request, Proposal", state: { status: "claimed", decision: "later", results: [proposal] },
    turns: [WITH_PROPOSAL], reads: [0] },
  { name: "C1: cancelled, last request", state: { status: "cancelled", decision: "calls" }, turns: [LAST, LAST],
    reads: [1, 1] },
  { name: "C2: cancelled, last request, Proposal", state: { status: "cancelled", decision: "calls", results: [proposal] },
    turns: [LAST_WITH_PROPOSAL, LAST_WITH_PROPOSAL], reads: [1, 0], copied: PROPOSAL_SENTENCE },
  { name: "C3: cancelled, earlier request", state: { status: "cancelled", decision: "later" }, turns: [BOTH, BOTH],
    reads: [1, 1] },
  { name: "C4: cancelled, earlier request, Proposal", state: { status: "cancelled", decision: "later",
    results: [proposal] }, turns: [WITH_PROPOSAL, WITH_PROPOSAL], reads: [1, 0], copied: PROPOSAL_SENTENCE },
  { name: "D1: completed, answer", state: { status: "completed", decision: "answer", results: [answer] },
    turns: [BOTH, BOTH], reads: [1, 0], copied: ANSWER },
  { name: "D2: completed, Proposal", state: { status: "completed", decision: "proposal", results: [proposal] },
    turns: [WITH_PROPOSAL, WITH_PROPOSAL], reads: [1, 0], copied: PROPOSAL_SENTENCE },
  { name: "D3: completed, Proposal and answer", state: { status: "completed", decision: "proposal",
    results: [proposal, answer] }, turns: [WITH_PROPOSAL, WITH_PROPOSAL], reads: [1, 0],
    copied: `${PROPOSAL_SENTENCE}\n\n${ANSWER}` },
  { name: "D4: completed, Artifact and answer", state: { status: "completed", decision: "synthesis",
    results: ["artifact", answer] }, turns: [BOTH, BOTH], reads: [1, 1] },
  { name: "D5: completed, Artifact read fails", state: { status: "completed", decision: "synthesis",
    results: ["artifact", answer], artifactRead: "fails" }, turns: [BOTH, BOTH], reads: [1, 1],
    copied: `研究结果如下。每条结论后的编号对应下方的来源。\n\n${ANSWER}` },
  { name: "D6: completed, no result", state: { status: "completed", decision: "none" }, turns: [BOTH, BOTH],
    reads: [1, 0] },
  { name: "D7: completed, Memory write", state: { status: "completed", decision: "none", results: [memory] },
    turns: [BOTH, BOTH], reads: [1, 0] },
  { name: "R1: refused", state: { status: "refused", decision: "refused" }, turns: [BOTH, BOTH], reads: [1, 0] },
  { name: "R2: refused, Memory write", state: { status: "refused", decision: "refused", results: [memory] },
    turns: [BOTH, BOTH], reads: [1, 0] },
];

it.each(ROWS.map((row, at) => ({ ...row, at })))("shows each research call with no result one time, $name",
  async ({ at, name, state, turns, reads, copied }) => {
    const copies: string[] = [];
    const write = vi.spyOn(navigator.clipboard, "writeText").mockImplementation(async (text) => { copies.push(text); });
    try {
      const page = await openTurns(at, state);
      const shown = () => ({ turns: page.runs.map(({ run_id }) => page.copies(page.turn(run_id))), reads: page.reads() });
      await expect.poll(shown).toEqual({ turns, reads });
      // The Artifact of the row that has one shows in each turn before the copy.
      if (name.startsWith("D4")) await expect.poll(() => page.runs
        .every(({ run_id }) => page.turn(run_id)?.querySelector("[data-assistant-research-artifact]"))).toBe(true);
      for (let frame = 0; frame < 3; frame++) await frameEnd();
      for (const { run_id } of page.runs) {
        const button = page.turn(run_id)?.querySelector<HTMLButtonElement>("[data-copy-answer]");
        if (button != null) await userEvent.click(button);
      }

      const lines = copies.filter((text) => SENTENCES.slice(0, 3).some((sentence) => text.includes(sentence)));
      expect({ ...shown(), copies: name.startsWith("D4") ? copies.length : copies, lines,
        unexpected: page.workspace.server.unexpected }).toEqual({ turns, reads,
        copies: name.startsWith("D4") ? 2 : copied === undefined ? [] : [copied, copied], lines: [], unexpected: [] });
    } finally {
      write.mockRestore();
    }
  });

// A branch at a history turn shows that turn as its last turn, in the form of the current turn (ADR 0140).
it("shows each research call with no result one time in the last turn of a new branch", async () => {
  const page = await openTurns(ROWS.length, { status: "completed", decision: "answer", results: [answer] });
  const history = page.runs[1]!.run_id;
  await expect.poll(() => page.copies(page.turn(history))).toEqual(BOTH);
  await userEvent.click(page.turn(history)!.querySelector('button[aria-label="从这里分出新对话"]')!);
  await expect.poll(() => page.turn(history)).toBeNull();
  await expect.poll(page.reads).toEqual([1, 1]);
  for (let frame = 0; frame < 3; frame++) await frameEnd();

  expect({ last: page.copies(page.workspace.root.querySelector("[data-assistant-current-run]")),
    unexpected: page.workspace.server.unexpected }).toEqual({ last: BOTH, unexpected: [] });
});
