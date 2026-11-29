import { act, createElement } from "react";
import { expect, it } from "vitest";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import artifactFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-research-artifact.json";
import { RESEARCH_SYNTHESIS_SENTENCE } from "../../src/assistant-run-outcome.ts";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { inActEnvironment, openPanelHost, seedProseRequest } from "./assistant-panel-harness.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, REVISION, jsonResponse } from "./scenario.ts";

const scope = { owner_user_id: OWNER, project_id: PROJECT };
const CONVERSATION = agentRunFixture.conversation_id;
const ARTIFACT = artifactFixture.artifact.research_artifact_id;
const PROPOSAL = "018f0000-0000-7001-8000-000000000d21";
const OPERATION = "018f0000-0000-7001-8000-000000000d22";
const PROPOSAL_DECISION = "018f0000-0000-7001-8000-000000000d23";
const ANSWER = "I changed the first passage and checked the tide tables.";
const PROPOSAL_SENTENCE = "这次修改涉及 1 个章节、1 处文字，具体建议在下方。";
const LOCATION = "· 第1处修改↗Keep the narrator voice.";

const changeLocation = {
  chapter_id: CHAPTER, manuscript_block_id: BLOCK, base_authoritative_revision_id: REVISION,
  candidate_text: "The tide rose at ten.", explanation: "Keep the narrator voice.",
  outcome: { kind: "opened", proposal_id: PROPOSAL, operation_id: OPERATION,
    revision_id: "018f0000-0000-7001-8000-000000000d24", validation_receipt_id: "018f0000-0000-7001-8000-000000000d25" },
  current: null,
};
const proposal = { kind: "proposal", decision_id: PROPOSAL_DECISION, proposal_id: PROPOSAL, locations: [changeLocation] };
const research = { kind: "research_artifact", decision_id: artifactFixture.artifact.lineage.decision_id,
  research_artifact_id: ARTIFACT };
const answer = { kind: "answer", decision_id: "018f0000-0000-7001-8000-000000000d26", text: ANSWER };

/** A completed Run with `results`, as the Run read gives it: the derived decision keeps the Proposal. */
function completedRun(runId: string, results: readonly object[]) {
  return { ...agentRunFixture, project_scope: scope, run_id: runId, status: "completed", results,
    decision: { kind: "prose_change", decision_id: PROPOSAL_DECISION, selected: true, text: "Kept the voice.",
      producer_input: "[]", locations: [changeLocation], continuation: { kind: "absent" }, authoritative: false,
      opened_proposal: { kind: "present", proposal_id: PROPOSAL } } };
}

const ALL = completedRun(artifactFixture.artifact.lineage.run_id, [research, proposal, answer]);
// ADR 0108 section 1: one line names the Skills of the turn, after its first result and before the research sources.
const WITH_SKILLS = { ...ALL, skill_uses: [{ provenance: "author_selected", name: "dialogue-style-guide" },
  { provenance: "agent_selected", name: "internal-comms", reason: "The request asks for an update." }] };
const SKILL_LINES = ["用了技能：dialogue-style-guide、internal-comms"];
// ADR 0095 section 1: the manuscript Tool uses of the turn go after its Skills.
const WITH_USES = { ...WITH_SKILLS, manuscript_uses: [{ kind: "keyword_search", query: "Lin" },
  { kind: "hybrid_search", question: "谁在渡口等船？" }, { kind: "chapter_read", chapter_id: CHAPTER, title: "Fog" }] };
const USE_LINES = ["在全书中搜索了「Lin」", "按意思在全书中搜索了「谁在渡口等船？」", "查阅了章节「Fog」"];
// ADR 0094 section 5: each Memory write of the turn is one line at the position of its result.
const create = { kind: "memory_write", decision_id: PROPOSAL_DECISION, action: "create", title: "铜铃" };
const change = { kind: "memory_write", decision_id: PROPOSAL_DECISION, action: "change", title: "铜铃声" };
const remove = { kind: "memory_write", decision_id: "018f0000-0000-7001-8000-000000000d27", action: "delete", title: "旧雨" };
const WITH_WRITES = completedRun("018f0000-0000-7001-8000-000000000d32", [create, proposal, remove, answer]);
const ARTIFACT_LINES = [
  "High water was at 10.42. The port log is not available.",
  "High water at Liverpool was at 10.42. [1]",
  "The port log could not be read. [2]",
  `[1] Liverpool tide table 1890（获取于 ${new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium",
    timeStyle: "short" }).format(new Date("2026-11-11T03:00:00.000Z"))}）`,
  "[2] https://example.org/port：无法获取（读取失败）",
];

/** Renders the panel for the stored request and returns its host, the opened Proposals, and a cleanup. */
async function renderPanel(runs: readonly { run_id: string }[], stored: object) {
  seedProseRequest({ scope, chapterId: CHAPTER,
    conversationId: CONVERSATION, ...stored });
  const fetchImpl: typeof fetch = async (input) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    if (path.endsWith("/assistance")) return jsonResponse({ ...assistanceFixture, project_scope: scope });
    const run = runs.find(item => path.endsWith(`/agent-runs/${item.run_id}`));
    if (run !== undefined) return jsonResponse(run);
    if (path.endsWith("/research-sources")) return jsonResponse({ code: "resource_unavailable" }, 404);
    if (path.endsWith(`/research-artifacts/${ARTIFACT}`)) return jsonResponse({ ...artifactFixture, project_scope: scope });
    throw new Error(`Unexpected request ${path}`);
  };
  const opened: string[] = [];
  const host = openPanelHost();
  await act(async () => {
    host.root.render(createElement(WritingAssistantPanel, {
      collapsed: false,
      context: { scope, chapterId: CHAPTER, canSubmit: true, baseUrl: location.origin, fetchImpl, cryptoImpl: crypto },
      onOpenedProposal: (locator) => { opened.push(locator.proposalId); },
      scheduleRefresh: () => () => {},
    }));
  });
  for (let turn = 0; turn < 40; turn += 1) await act(async () => { await Promise.resolve(); });
  return { host: host.host, opened, remove: () => host.close() };
}

/** The result lines of one exchange in their order, with the controls that go with them. */
function shownResults(section: Element | null) {
  return [...section?.querySelectorAll(".assistant-result, [data-assistant-skill-uses], "
    + "[data-assistant-manuscript-uses] li, "
    + "[data-assistant-research-artifact] p, [data-assistant-research-artifact] li, [data-assistant-use-research], "
    + "[data-proposal-location]") ?? []]
    .map(item => item.textContent);
}

it.each([
  ["a Research Artifact, a Proposal, and a final answer text", ALL,
    [RESEARCH_SYNTHESIS_SENTENCE, ...ARTIFACT_LINES, "用到故事里", PROPOSAL_SENTENCE, LOCATION, ANSWER]],
  ["a Research Artifact, a Proposal, a final answer text, and two Skills", WITH_SKILLS,
    [RESEARCH_SYNTHESIS_SENTENCE, ...SKILL_LINES, ...ARTIFACT_LINES, "用到故事里", PROPOSAL_SENTENCE, LOCATION, ANSWER]],
  ["two Skills, a search, a search by meaning, and a read of a Chapter", WITH_USES, [RESEARCH_SYNTHESIS_SENTENCE, ...SKILL_LINES,
    ...USE_LINES, ...ARTIFACT_LINES, "用到故事里", PROPOSAL_SENTENCE, LOCATION, ANSWER]],
  ["a Proposal and a final answer text", completedRun("018f0000-0000-7001-8000-000000000d31", [proposal, answer]),
    [PROPOSAL_SENTENCE, LOCATION, ANSWER]],
  ["a create, a Proposal, a delete, and a final answer text", WITH_WRITES,
    ["已记住：铜铃", PROPOSAL_SENTENCE, LOCATION, "已删除记忆：旧雨", ANSWER]],
])("shows each result of a Run with %s in the order of the model", async (_, run, expected) => {
  await inActEnvironment(async () => {
    const panel = await renderPanel([run], { message: "Check the tides and revise the passage.",
      correlationId: "018f0000-0000-7001-8000-000000000d11", idempotencyKey: "018f0000-0000-7001-8000-000000000d12",
      snapshotId: "018f0000-0000-7001-8000-000000000d13", runId: run.run_id });
    try {
      expect({ results: shownResults(panel.host.querySelector("[data-assistant-current-run]")), opened: panel.opened })
        .toEqual({ results: expected, opened: [PROPOSAL] });
    } finally {
      await panel.remove();
    }
  });
});

// ADR 0108 section 1: the control back to the Chapter of the request has a plain name.
it("names the control back to the Chapter of the request `回到原来的章节`", async () => {
  await inActEnvironment(async () => {
    const run = completedRun("018f0000-0000-7001-8000-000000000d32", [proposal, answer]);
    const panel = await renderPanel([run], { message: "Revise the passage.",
      correlationId: "018f0000-0000-7001-8000-000000000d33", idempotencyKey: "018f0000-0000-7001-8000-000000000d34",
      snapshotId: "018f0000-0000-7001-8000-000000000d35", runId: run.run_id });
    try {
      expect(panel.host.querySelector("[data-assistant-current-run] [data-proposal-return]")?.textContent)
        .toBe("回到原来的章节");
    } finally {
      await panel.remove();
    }
  });
});

it.each([
  ["no manuscript Tool use", ALL, []],
  ["a search, a search by meaning, and a read of a Chapter", WITH_USES, [...SKILL_LINES, ...USE_LINES]],
])("shows the same results in the history turn of a Run with %s", async (_, earlier, lines) => {
  const current = { ...agentRunFixture, project_scope: scope, run_id: "018f0000-0000-7001-8000-000000000d41",
    status: "queued", decision: { kind: "absent" } };
  await inActEnvironment(async () => {
    const panel = await renderPanel([earlier, current], { message: "Use this in the story.",
      correlationId: "018f0000-0000-7001-8000-000000000d14", idempotencyKey: "018f0000-0000-7001-8000-000000000d15",
      snapshotId: "018f0000-0000-7001-8000-000000000d16", runId: current.run_id,
      history: [{ requestId: "018f0000-0000-7001-8000-000000000d17", chapterId: CHAPTER, conversationId: CONVERSATION,
        runId: earlier.run_id, run: earlier, message: "Check the tides and revise the passage.", status: "completed",
        result: PROPOSAL_SENTENCE }] });
    try {
      // The button "用到故事里" stays with the current Run (#1427).
      expect(shownResults(panel.host.querySelector(`[data-assistant-history-run="${earlier.run_id}"]`)))
        .toEqual([RESEARCH_SYNTHESIS_SENTENCE, ...lines, ...ARTIFACT_LINES, PROPOSAL_SENTENCE, LOCATION, ANSWER]);
    } finally {
      await panel.remove();
    }
  });
});

// ADR 0095 section 1: a search by meaning that settled with the exact-term list only, because the embedding request
// gave no vector, has the same entry. The Agent got a result, so the turn shows the line after its first result and no
// error.
it("shows the line of a search by meaning with no error, in the current turn and in a history turn", async () => {
  const uses = { manuscript_uses: [{ kind: "hybrid_search", question: "钟声从哪里来？" }] };
  const earlier = { ...completedRun("018f0000-0000-7001-8000-000000000d44", [answer]), ...uses };
  const current = { ...completedRun("018f0000-0000-7001-8000-000000000d45", [answer]), ...uses };
  await inActEnvironment(async () => {
    const panel = await renderPanel([earlier, current], { message: "钟声从哪里来？",
      correlationId: "018f0000-0000-7001-8000-000000000d1c", idempotencyKey: "018f0000-0000-7001-8000-000000000d1d",
      snapshotId: "018f0000-0000-7001-8000-000000000d1e", runId: current.run_id,
      history: [{ requestId: "018f0000-0000-7001-8000-000000000d1f", chapterId: CHAPTER, conversationId: CONVERSATION,
        runId: earlier.run_id, run: earlier, message: "钟声从哪里来？", status: "completed", result: ANSWER }] });
    try {
      const turns = [panel.host.querySelector(`[data-assistant-history-run="${earlier.run_id}"]`),
        panel.host.querySelector("[data-assistant-current-run]")];
      expect(turns.map(turn => [shownResults(turn), turn?.querySelectorAll("[role=alert], [role=status]").length,
        turn?.querySelector("[data-assistant-manuscript-uses]")?.querySelectorAll("a, button").length]))
        .toEqual([0, 1].map(() => [[ANSWER, "按意思在全书中搜索了「钟声从哪里来？」"], 0, 0]));
    } finally {
      await panel.remove();
    }
  });
});

it("shows a Memory write as the result of a Run with no other result, also of a cancelled Run in a history turn",
  async () => {
    // The author cancelled the earlier Run after its change settled. The entry is stored, so the Run read gives it.
    const earlier = { ...completedRun("018f0000-0000-7001-8000-000000000d42", [change]), status: "cancelled",
      decision: { kind: "absent" } };
    const current = completedRun("018f0000-0000-7001-8000-000000000d43", [create]);
    await inActEnvironment(async () => {
      const panel = await renderPanel([earlier, current], { message: "记住铜铃。",
        correlationId: "018f0000-0000-7001-8000-000000000d18", idempotencyKey: "018f0000-0000-7001-8000-000000000d19",
        snapshotId: "018f0000-0000-7001-8000-000000000d1a", runId: current.run_id,
        history: [{ requestId: "018f0000-0000-7001-8000-000000000d1b", chapterId: CHAPTER, conversationId: CONVERSATION,
          runId: earlier.run_id, run: earlier, message: "改成铜铃声。", status: "cancelled" }] });
      try {
        const history = panel.host.querySelector(`[data-assistant-history-run="${earlier.run_id}"]`);
        const turn = panel.host.querySelector("[data-assistant-current-run]");
        // The line has no control and no link, and the sentence for a Run with no result is not there.
        expect([shownResults(history), shownResults(turn),
          [history, turn].map(section => section?.querySelectorAll("a, button").length)])
          .toEqual([["已记住：铜铃声"], ["已记住：铜铃"], [0, 0]]);
      } finally {
        await panel.remove();
      }
    });
  });
