import { expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import artifactFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-research-artifact.json";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import sourcesFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-research-sources.json";
import type {
  AgentRunResultInspect, ProseChangeLocationInspect, ToolCallInspect, UnknownResearchCallInspect,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RESEARCH_SYNTHESIS_SENTENCE, type ShownRun } from "../../src/assistant-run-outcome.ts";
import { resultText } from "../../src/assistant-request-record.ts";
import { seedProseRequest } from "./assistant-panel-harness.ts";
import { P, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, REVISION, jsonResponse } from "./scenario.ts";

// Issues 2530 and 2539. Each test opens the workspace with a stored request of a Run. When that Run does not work, the
// conversation also has a history turn, whose Run is in the same state.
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

const unknownOf = (query: string): ToolCallInspect[] => [{ kind: "search", query, outcome: "unknown" },
  { kind: "page_read", urls: ["https://example.org/log"], outcome: "unknown" }];
const QUERY = "harbour log of 1890";
/** The unknown calls of a Run with the search `query`. The ToolCall IDs start at `first`. */
const unknownCalls = (first: number, query = QUERY) => unknownOf(query)
  .map((call, index): UnknownResearchCallInspect => ({ call, decision_id: REQUEST, tool_call_id: id(first + index),
    late_result: false }));
const artifactOf = (runId: string) => runId.replace(/.{4}$/u, (tail) => `9${tail.slice(1)}`);

/** The Decisions of the read, by the last request of the Run. */
const decisions: Record<"calls" | "later" | "answer" | "proposal" | "synthesis" | "refused" | "none",
  ShownRun["decision"]> = {
  // The request of the calls is the last request.
  calls: { kind: "tool_request", decision_id: REQUEST,
    calls: [...unknownOf(QUERY), { kind: "search", query: "tide table", outcome: "failed" }] },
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

function runOf(runId: string, { status, decision, results = [] }: State, unknown_calls: UnknownResearchCallInspect[])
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
 * the source read of a Run. The history Run has the search `historyQuery`. */
async function openTurns(row: number, state: State, historyQuery = QUERY) {
  const current = runOf(id(0x1a00 + 2 * row), state, unknownCalls(0xd90));
  // The result text that the page keeps for the history turn.
  const result = resultText(current);
  const history = state.status === "claimed" ? undefined : runOf(id(0x1a01 + 2 * row), state, unknownCalls(0xda0, historyQuery));
  const runs = history === undefined ? [current] : [current, history];
  // The sources read gives the unknown calls of the Run read (`stored_calls` of `agent_run_tool_uses.rs`).
  const sourcesOf = (run: typeof current) => ({ snapshots: [], gaps: [], unknown_calls: run.unknown_calls });
  // The status of each answer to a read of the Artifact of a Run.
  const artifactAnswers = runs.map((): number[] => []);
  const workspace = await openWorkspace((server) => {
    server.assistance = true;
    server.run = current;
    server.sources = sourcesOf(current);
    server.routes.set(`GET ${P}/proposals/${PROPOSAL}`, () => jsonResponse({ ...proposalFixture, project_scope: scope,
      proposal: { ...proposalFixture.proposal, proposal_id: PROPOSAL,
        source: { ...proposalFixture.proposal.source, run_id: current.run_id, decision_id: proposal.decision_id } } }));
    for (const [index, { run_id }] of runs.entries()) {
      server.routes.set(`GET ${P}/research-artifacts/${artifactOf(run_id)}`, () => {
        const answered = state.artifactRead === "fails"
          ? jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "Not available." }, 404)
          : jsonResponse({ ...artifactFixture, project_scope: scope, artifact: { ...artifactFixture.artifact,
            research_artifact_id: artifactOf(run_id), lineage: { ...artifactFixture.artifact.lineage, run_id } } });
        artifactAnswers[index]!.push(answered.status);
        return answered;
      });
    }
    if (history !== undefined) server.routes.set(`GET ${P}/agent-runs/${history.run_id}/research-sources`,
      () => jsonResponse({ ...sourcesFixture, project_scope: scope, run_id: history.run_id, ...sourcesOf(history) }));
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
  /** The text of each line of the list of the unknown calls of `element`. */
  const unknownLines = (element: Element | null) =>
    [...element?.querySelectorAll("[data-assistant-unknown-calls] li") ?? []].map((line) => line.textContent);
  return { workspace, runs, turn, copies, reads, artifactAnswers, unknownLines };
}

// [unknown search, unknown page read, failed call, Proposal] of the current turn and of the history turn, then the reads
// of the research sources of each. No read gives a failed call of an earlier request, so only the rows whose last request
// has the calls have its line. `artifact` is the status of the Artifact read of each turn.
const BOTH = [1, 1, 0, 0], WITH_PROPOSAL = [1, 1, 0, 1], LAST = [1, 1, 1, 0], LAST_WITH_PROPOSAL = [1, 1, 1, 1];
const CAPTURED = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" })
  .format(new Date("2026-11-11T03:00:00.000Z"));
const ROWS: { name: string; state: State; turns: number[][]; reads: number[]; copied?: string; artifact?: number }[] = [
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
    results: ["artifact", answer] }, turns: [BOTH, BOTH], reads: [1, 1], artifact: 200, copied: [RESEARCH_SYNTHESIS_SENTENCE,
    "High water was at 10.42. The port log is not available.",
    "• High water at Liverpool was at 10.42. [1]\n• The port log could not be read. [2]",
    `• [1] Liverpool tide table 1890（获取于 ${CAPTURED}）\n• [2] https://example.org/port：无法获取（读取失败）`,
    ANSWER].join("\n\n") },
  { name: "D5: completed, Artifact read fails", state: { status: "completed", decision: "synthesis",
    results: ["artifact", answer], artifactRead: "fails" }, turns: [BOTH, BOTH], reads: [1, 1], artifact: 404,
    copied: `${RESEARCH_SYNTHESIS_SENTENCE}\n\n${ANSWER}` },
  { name: "D6: completed, no result", state: { status: "completed", decision: "none" }, turns: [BOTH, BOTH],
    reads: [1, 0] },
  { name: "D7: completed, Memory write", state: { status: "completed", decision: "none", results: [memory] },
    turns: [BOTH, BOTH], reads: [1, 0] },
  { name: "R1: refused", state: { status: "refused", decision: "refused" }, turns: [BOTH, BOTH], reads: [1, 0] },
  { name: "R2: refused, Memory write", state: { status: "refused", decision: "refused", results: [memory] },
    turns: [BOTH, BOTH], reads: [1, 0] },
];

it.each(ROWS.map((row, at) => ({ ...row, at })))("shows each research call with no result one time, $name",
  async ({ at, state, turns, reads, copied, artifact }) => {
    const copies: string[] = [];
    const write = vi.spyOn(navigator.clipboard, "writeText").mockImplementation(async (text) => { copies.push(text); });
    try {
      const page = await openTurns(at, state);
      const shown = () => ({ turns: page.runs.map(({ run_id }) => page.copies(page.turn(run_id))), reads: page.reads(),
        artifactAnswers: page.artifactAnswers, artifacts: page.runs
          .map(({ run_id }) => page.turn(run_id)?.querySelectorAll("[data-assistant-research-artifact]").length) });
      const expected = { turns, reads, artifactAnswers: turns.map(() => artifact === undefined ? [] : [artifact]),
        artifacts: turns.map(() => artifact === 200 ? 1 : 0) };
      await expect.poll(shown).toEqual(expected);
      for (const { run_id } of page.runs) {
        const button = page.turn(run_id)?.querySelector<HTMLButtonElement>("[data-copy-answer]");
        if (button != null) await userEvent.click(button);
      }

      expect({ ...shown(), copies, unexpected: page.workspace.server.unexpected }).toEqual({ ...expected,
        copies: copied === undefined ? [] : [copied, copied], unexpected: [] });
    } finally {
      write.mockRestore();
    }
  });

// The list keeps its place when the Run ends: below the sentence of the first Proposal, and above the text that grows.
it("keeps the list of the unknown calls at its place when a Run with a Proposal ends", async () => {
  const works: State = { status: "claimed", decision: "later", results: [proposal] };
  const page = await openTurns(ROWS.length, works);
  const [run] = page.runs;
  const watch = page.workspace.server.watch;
  await expect.poll(() => watch.open).toBe(1);
  watch.last.send({ ...run!, run_preview: { answer_text: ANSWER } });
  const list = () => page.turn(run!.run_id)?.querySelector("[data-assistant-unknown-calls]");
  const place = () => ({ above: list()?.previousElementSibling?.textContent, lines: page.unknownLines(page.turn(run!.run_id)),
    answerBelow: [...page.turn(run!.run_id)?.querySelectorAll(".assistant-answer") ?? []]
      .map((text) => Boolean(list()!.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING)) });
  const expected = { above: PROPOSAL_SENTENCE, lines: SENTENCES.slice(0, 2), answerBelow: [true] };
  await expect.poll(place).toEqual(expected);
  const before = list();
  const ended = { ...run!, status: "completed" as const, decision: decisions.proposal, results: [proposal, answer] };
  page.workspace.server.run = ended;
  watch.last.send(ended);
  await expect.poll(page.reads).toEqual([1]);

  await expect.poll(place).toEqual(expected);
  expect({ same: list() === before, unexpected: page.workspace.server.unexpected }).toEqual({ same: true, unexpected: [] });
});

// A branch at a history turn shows that turn as its last turn, in the form of the current turn (ADR 0140).
it("shows each research call with no result one time in the last turn of a new branch", async () => {
  const page = await openTurns(ROWS.length + 1, { status: "completed", decision: "answer", results: [answer] },
    "harbour log of 1891");
  const history = page.runs[1]!.run_id;
  const lines = ["可能已联网搜索，但没有收到结果：harbour log of 1891", SENTENCES[1]];
  await expect.poll(() => page.runs.map(({ run_id }) => page.unknownLines(page.turn(run_id))))
    .toEqual([SENTENCES.slice(0, 2), lines]);
  await userEvent.click(page.turn(history)!.querySelector('button[aria-label="从这里分出新对话"]')!);

  await expect.poll(() => ({ history: page.turn(history), reads: page.reads(),
    last: page.unknownLines(page.workspace.root.querySelector("[data-assistant-current-run]")) }))
    .toEqual({ history: null, reads: [1, 1], last: lines });
  expect(page.workspace.server.unexpected).toEqual([]);
});
