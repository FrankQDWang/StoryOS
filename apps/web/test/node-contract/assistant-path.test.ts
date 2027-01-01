import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import type { GetAgentRunResponse } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { branchable, branchView, pathTurns } from "../../src/assistant-path.ts";
import type { RequestReference, TranscriptExchange } from "../../src/assistant-request-record.ts";
import type { ShownRun } from "../../src/assistant-run-outcome.ts";

// The rules of the shown path and of a branch (ADR 0140), with no module and no Server.
const agentRun = JSON.parse(readFileSync(new URL(
  "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json", import.meta.url), "utf8"),
) as GetAgentRunResponse;
const id = (suffix: string) => `018f0000-0000-7001-8000-000000216${suffix}`;
const scope = { owner_user_id: id("001"), project_id: id("002") };
const CHAPTER = id("003");
// The Run IDs in the order of their admission, as the Server gives them: the original, then the earlier turn, then the
// two versions of the last turn.
const [ORIGIN_RUN, EARLIER_RUN, VERSION, RUN] = [id("101"), id("102"), id("103"), id("104")];
const [ORIGIN, CONVERSATION] = [id("201"), id("202")];
const ANSWER = id("111");
/** A completed Run of `runId` in `conversationId` with the final answer "Done.", as the Server gives it. */
const runOf = (runId: string, conversationId: string, fields: Partial<GetAgentRunResponse> = {})
  : GetAgentRunResponse => ({ ...agentRun, project_scope: scope, run_id: runId, conversation_id: conversationId,
  status: "completed", decision: { kind: "advisory", decision_id: ANSWER, selected: true, text: "Done.",
    continuation: { kind: "absent" } }, results: [{ kind: "answer", decision_id: ANSWER, text: "Done." }], ...fields });
const turnOf = (runId: string, conversationId: string, message: string): TranscriptExchange => ({
  requestId: runId, chapterId: CHAPTER, conversationId, runId, message, status: "completed",
  run: runOf(runId, conversationId), result: "Done.", sentAt: "2026-12-19T10:00:00.000Z" });
const FROM_ORIGIN = turnOf(ORIGIN_RUN, ORIGIN, "Origin.");
const EARLIER = turnOf(EARLIER_RUN, CONVERSATION, "Earlier.");
const RECORD: RequestReference = { scope, message: "Last.", chapterId: CHAPTER, correlationId: id("401"),
  idempotencyKey: id("402"), runId: RUN, conversationId: CONVERSATION, history: [EARLIER],
  sentAt: "2026-12-19T11:00:00.000Z", versions: [VERSION, RUN] };
const STORED_BRANCH: RequestReference = { ...RECORD, history: [FROM_ORIGIN, EARLIER],
  branchedFrom: { conversationId: ORIGIN, runId: ORIGIN_RUN } };
const VIEW = id("499");

describe("the branch view", () => {
  // The three places of the answer. The view is a record of its own: its current turn is the branch point, the turns
  // before it are its history, and it has no key, no Snapshot, and no version of the record before it.
  it.each<[string, RequestReference, string, RequestReference]>([
    ["the last turn of the shown path", RECORD, RUN, { scope, correlationId: VIEW, message: "Last.", chapterId: CHAPTER,
      runId: RUN, conversationId: CONVERSATION, conversationChoice: "branch",
      branchedFrom: { conversationId: CONVERSATION, runId: RUN }, history: [EARLIER],
      sentAt: "2026-12-19T11:00:00.000Z" }],
    ["an earlier turn", RECORD, EARLIER_RUN, { scope, correlationId: VIEW, message: "Earlier.", chapterId: CHAPTER,
      runId: EARLIER_RUN, conversationId: CONVERSATION, conversationChoice: "branch",
      branchedFrom: { conversationId: CONVERSATION, runId: EARLIER_RUN }, history: [],
      sentAt: "2026-12-19T10:00:00.000Z" }],
    ["a turn that a stored branch has from its original", STORED_BRANCH, ORIGIN_RUN, { scope, correlationId: VIEW,
      message: "Origin.", chapterId: CHAPTER, runId: ORIGIN_RUN, conversationId: ORIGIN, conversationChoice: "branch",
      branchedFrom: { conversationId: ORIGIN, runId: ORIGIN_RUN }, history: [],
      sentAt: "2026-12-19T10:00:00.000Z" }],
  ])("is the record of the branch point at %s, with its Run from the page", (_, reference, runId, view) => {
    expect(branchView(reference, runOf(RUN, CONVERSATION), runId, VIEW))
      .toEqual({ ...view, shownRun: runOf(runId, view.conversationId!) });
  });

  // A second press of 从这里分出新对话 on the turn of a view, whose Run is the Run of the page.
  it("is the record of the branch point at the turn of a branch view", () => {
    const shown = branchView(RECORD, runOf(RUN, CONVERSATION), EARLIER_RUN, VIEW)!;
    const again = id("498");

    expect(branchView(shown, shown.shownRun, EARLIER_RUN, again)).toEqual({ ...shown, correlationId: again });
  });

  it("gives no view at a Run that no shown turn has", () => {
    expect(branchView(RECORD, runOf(RUN, CONVERSATION), id("199"), VIEW)).toBeUndefined();
  });

  it("gives no view at the last turn while the record has no Run", () => {
    expect(branchView(RECORD, undefined, RUN, VIEW)).toBeUndefined();
  });
});

describe("a final answer for a branch", () => {
  it.each<[string, Partial<GetAgentRunResponse>, boolean]>([
    ["a completed Run with a selected answer", {}, true],
    // The Server keeps the answer in the results, after the other results, and the decision is the change or the
    // research.
    ["a completed Run with an answer and a proposed change", { decision: { kind: "prose_change", decision_id: ANSWER,
      selected: true, text: "Changed.", producer_input: "[]", continuation: { kind: "absent" }, authoritative: false,
      opened_proposal: { kind: "absent" }, locations: [] }, results: [{ kind: "proposal", tool_call_id: "call", decision_id: ANSWER,
      proposal_id: id("302"), locations: [] }, { kind: "answer", decision_id: ANSWER, text: "Done." }] }, true],
    ["a completed Run with an answer and a research result", { decision: { kind: "research_synthesis",
      decision_id: ANSWER, selected: true, research_artifact_id: id("301"), continuation: { kind: "absent" } },
    results: [{ kind: "research_artifact", tool_call_id: "call", decision_id: ANSWER, research_artifact_id: id("301") },
      { kind: "answer", decision_id: ANSWER, text: "Done." }] }, true],
    ["a Run that works", { status: "claimed" }, false],
    ["a refused Run", { status: "refused" }, false],
    ["a completed Run whose last answer was blank", { decision: { kind: "absent" }, results: [] }, false],
    ["a completed Run with a blank answer result", { results: [{ kind: "answer", decision_id: ANSWER, text: "" }] },
      false],
    ["a completed Run with an answer result of only spaces", { results: [{ kind: "answer", decision_id: ANSWER,
      text: "  \n" }] }, false],
    ["a completed Run with a proposed change and a blank last answer", { decision: { kind: "absent" },
      results: [{ kind: "proposal", tool_call_id: "call", decision_id: ANSWER, proposal_id: id("302"), locations: [] }] }, true],
    ["a completed Run with only a proposed change", { decision: { kind: "prose_change", decision_id: ANSWER,
      selected: true, text: "Changed.", producer_input: "[]", continuation: { kind: "absent" }, authoritative: false,
      opened_proposal: { kind: "absent" }, locations: [] }, results: [{ kind: "proposal", tool_call_id: "call", decision_id: ANSWER,
      proposal_id: id("302"), locations: [] }] }, true],
    ["a completed Run with only research results", { decision: { kind: "research_synthesis", decision_id: ANSWER,
      selected: true, research_artifact_id: id("301"), continuation: { kind: "absent" } },
    results: [{ kind: "research_artifact", tool_call_id: "call", decision_id: ANSWER, research_artifact_id: id("301") }] }, true],
    ["a completed Run with only a replacement suggestion", { decision: { kind: "absent" }, results: [{
      kind: "replacement", decision_id: ANSWER, tool_call_id: id("303"), summary: "Renamed.", pairs: [], counts: [],
      state: "refused" }] }, true],
    ["a completed Run with only a used Memory Entry", { decision: { kind: "absent" }, results: [{ kind: "memory_use",
      decision_id: ANSWER, memory_entry_id: id("304"), entry_type: "other", title: "Tides", current: true }] }, false],
  ])("is there for %s", (_, fields, expected) => {
    expect(branchable(runOf(RUN, CONVERSATION, fields))).toBe(expected);
  });

  // The shown Run of a record of an earlier page has no `results`.
  it.each<[string, ShownRun, boolean]>([
    ["a selected answer", { ...runOf(RUN, CONVERSATION), results: undefined }, true],
    ["a selected answer of only spaces", { ...runOf(RUN, CONVERSATION), results: undefined,
      decision: { kind: "advisory", decision_id: ANSWER, selected: true, text: " ", continuation: { kind: "absent" } } },
      false],
    ["a proposed change", { ...runOf(RUN, CONVERSATION), results: undefined, decision: { kind: "prose_change",
      decision_id: ANSWER, selected: true, text: "Changed.", producer_input: "[]", continuation: { kind: "absent" },
      authoritative: false, opened_proposal: { kind: "absent" }, locations: [] } }, true],
    ["no answer", { ...runOf(RUN, CONVERSATION), results: undefined, decision: { kind: "absent" } }, false],
  ])("is there for a shown Run with no results and %s", (_, run, expected) => {
    expect(branchable(run)).toBe(expected);
  });
});

describe("the earlier turns of a shown path", () => {
  it.each<[string, RequestReference, string[]]>([
    ["a record of one Conversation", RECORD, [EARLIER_RUN]],
    ["a record that holds an exchange of an earlier Conversation", { ...RECORD, history: [FROM_ORIGIN, EARLIER] },
      [EARLIER_RUN]],
    ["a branch", STORED_BRANCH, [ORIGIN_RUN, EARLIER_RUN]],
    ["the choice of a new Conversation", { ...RECORD, conversationChoice: "new" }, []],
  ])("are the turns of the path of %s", (_, reference, turns) => {
    expect(pathTurns(reference).map((exchange) => exchange.runId)).toEqual(turns);
  });
});
