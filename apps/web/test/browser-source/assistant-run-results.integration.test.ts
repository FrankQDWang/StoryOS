import { act, createElement } from "react";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import "../support/short-poll.ts";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import artifactFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-research-artifact.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import { COPY_REFUSED_SENTENCE, answerCopyText } from "../../src/answer-actions.tsx";
import { NO_RESULT_SENTENCE, RESEARCH_SYNTHESIS_SENTENCE } from "../../src/assistant-run-outcome.ts";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { inActEnvironment, openPanelHost, seedProseRequest, toolUseTimeline } from "./assistant-panel-harness.ts";
import { runWatchFake } from "./run-watch-fake.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, REVISION, jsonResponse } from "./scenario.ts";

const scope = { owner_user_id: OWNER, project_id: PROJECT };
const CONVERSATION = agentRunFixture.conversation_id;
const ARTIFACT = artifactFixture.artifact.research_artifact_id;
const PROPOSAL = "018f0000-0000-7001-8000-000000000d21";
const OPERATION = "018f0000-0000-7001-8000-000000000d22";
const PROPOSAL_DECISION = "018f0000-0000-7001-8000-000000000d23";
const ANSWER = "I changed the first passage and checked the tide tables.";
const PROPOSAL_SENTENCE = "这次修改涉及 1 个章节、1 处文字，具体建议在下方。";
const LOCATION = " · 第1处修改Keep the narrator voice.";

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
// One line names the Skills of the turn, after its first result and before the research sources.
const WITH_SKILLS = { ...ALL, skill_uses: [{ provenance: "author_selected", name: "dialogue-style-guide" },
  { provenance: "agent_selected", name: "internal-comms", reason: "The request asks for an update." }] };
const SKILL_LINES = ["用了技能：dialogue-style-guide、internal-comms"];
// The Tool Uses of a settled turn are in a folded group above its first result: one line for each done call of
// each kind.
const WITH_USES = { ...WITH_SKILLS, timeline: toolUseTimeline([{ kind: "keyword_search", state: "done", query: "Lin",
  matches: 2 },
  { kind: "hybrid_search", state: "done", question: "谁在渡口等船？", passages: 1 },
  { kind: "chapter_read", state: "done", number: 2, chapter_id: CHAPTER, title: "Fog" },
  { kind: "memory_read", state: "done", title: "铜铃" },
  { kind: "memory_search", state: "done", query: "铜铃", entries: 0 },
  { kind: "skill_load", state: "done", skill: "internal-comms" },
  { kind: "web_search", state: "done", query: "明代渡船", sources: [{ url: "https://example.org/boat", title: "渡船" }] },
  { kind: "web_fetch", state: "done", urls: ["https://example.org/a?b=1", "https://tide.example.net/"] }]) };
const USE_LINES = ["在全书中搜索了「Lin」（2 处）", "按意思搜索了「谁在渡口等船？」（1 处）", "读了「Fog」", "查看了记忆「铜铃」",
  "检索了记忆「铜铃」（0 条）", "用了技能「internal-comms」", "网上搜索了「明代渡船」",
  "打开了网页「example.org、tide.example.net」"];
// The Memory writes of the turn are one memory line after its results (ADR 0130).
const BELL = "018f0000-0000-7001-8000-000000000d61";
const LIN = "018f0000-0000-7001-8000-000000000d62";
const RAIN = "018f0000-0000-7001-8000-000000000d63";
const write = (action: string, memory_entry_id: string, entry_type: string, title: string) => ({ kind: "memory_write",
  decision_id: PROPOSAL_DECISION, action, memory_entry_id, entry_type, title, current: action !== "delete" });
const create = write("create", BELL, "foreshadowing", "铜铃");
const change = write("change", BELL, "foreshadowing", "铜铃声");
const remove = write("delete", RAIN, "other", "旧雨");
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
async function renderPanel(runs: readonly { run_id: string }[], stored: object,
  openMemoryEntry?: (link: HTMLElement, target: { memoryEntryId: string; character: boolean }) => void,
  held?: { runId: string; released: Promise<void> }, failing?: { runId: string; reads: number; answered: () => void }) {
  seedProseRequest({ scope, chapterId: CHAPTER,
    conversationId: CONVERSATION, ...stored });
  const watch = runWatchFake();
  const unexpected: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const method = init?.method ?? "GET";
    // A Run that works opens its Run Watch, which stays open.
    if (runs.some((item) => path.endsWith(`/agent-runs/${item.run_id}/watch`))) return watch.answer(init);
    if (path.endsWith("/assistance")) return jsonResponse({ ...assistanceFixture, project_scope: scope });
    // The Skills read of the panel, in the form of its golden wire file, with no Skill.
    if (method === "GET" && path === `/api/v1/projects/${PROJECT}/skills`) {
      return jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] });
    }
    if (failing !== undefined && method === "GET" && path === `/api/v1/projects/${PROJECT}/agent-runs/${failing.runId}`) {
      failing.reads += 1;
      failing.answered();
      // The problem of the Server when its Project store is unavailable (`command_admission.rs`).
      return jsonResponse({ schema_id: "storyos.problem.v1", code: "project_store_unavailable",
        message: "The Project store is unavailable." }, 503);
    }
    const run = runs.find(item => path.endsWith(`/agent-runs/${item.run_id}`));
    if (run !== undefined && run.run_id === held?.runId) await held.released;
    if (run !== undefined) return jsonResponse(run);
    if (path.endsWith(`/research-artifacts/${ARTIFACT}`)) return jsonResponse({ ...artifactFixture, project_scope: scope });
    unexpected.push(`${method} ${path}`);
    throw new Error(`Unexpected request ${path}`);
  };
  const opened: string[] = [];
  const host = openPanelHost();
  await act(async () => {
    host.root.render(createElement(WritingAssistantPanel, {
      collapsed: false,
      context: { scope, chapterId: CHAPTER, canSubmit: true, baseUrl: location.origin, fetchImpl, cryptoImpl: crypto,
        openMemoryEntry },
      onOpenedProposal: (locator) => { opened.push(locator.proposalId); },
    }));
  });
  // Each test waits for the results that it reads.
  return { host: host.host, opened, unexpected, remove: () => host.close() };
}

/** The result lines of one exchange in their order, with the controls that go with them. */
function shownResults(section: Element | null) {
  return [...section?.querySelectorAll(".assistant-result, [data-assistant-skill-uses], "
    + "[data-assistant-tool-uses] > li .work-text, "
    + "[data-assistant-research-artifact] p, [data-assistant-research-artifact] li, "
    + "[data-proposal-location], .memory-line-sum") ?? []]
    .map(item => item.textContent);
}

it.each([
  ["a Research Artifact, a Proposal, and a final answer text", ALL,
    [RESEARCH_SYNTHESIS_SENTENCE, ...ARTIFACT_LINES, PROPOSAL_SENTENCE, LOCATION, ANSWER]],
  ["a Research Artifact, a Proposal, a final answer text, and two Skills", WITH_SKILLS,
    [RESEARCH_SYNTHESIS_SENTENCE, ...SKILL_LINES, ...ARTIFACT_LINES, PROPOSAL_SENTENCE, LOCATION, ANSWER]],
  ["two Skills and a Tool Use of each kind", WITH_USES, [...USE_LINES, RESEARCH_SYNTHESIS_SENTENCE, ...SKILL_LINES,
    ...ARTIFACT_LINES, PROPOSAL_SENTENCE, LOCATION, ANSWER]],
  ["a Proposal and a final answer text", completedRun("018f0000-0000-7001-8000-000000000d31", [proposal, answer]),
    [PROPOSAL_SENTENCE, LOCATION, ANSWER]],
  ["a create, a Proposal, a delete, and a final answer text", WITH_WRITES,
    [PROPOSAL_SENTENCE, LOCATION, ANSWER, "已记住 1 条，已删除 1 条"]],
])("shows each result of a Run with %s in the order of the model", async (_, run, expected) => {
  await inActEnvironment(async () => {
    const panel = await renderPanel([run], { message: "Check the tides and revise the passage.",
      correlationId: "018f0000-0000-7001-8000-000000000d11", idempotencyKey: "018f0000-0000-7001-8000-000000000d12",
      snapshotId: "018f0000-0000-7001-8000-000000000d13", runId: run.run_id });
    try {
      await expect.poll(() => ({ results: shownResults(panel.host.querySelector("[data-assistant-current-run]")),
        opened: [...panel.opened] })).toEqual({ results: expected, opened: [PROPOSAL] });
    } finally {
      await panel.remove();
    }
  });
});

it.each([
  ["no Tool Use", ALL, [], []],
  ["a Tool Use of each kind", WITH_USES, USE_LINES, SKILL_LINES],
])("shows the same results in the history turn of a Run with %s", async (_, earlier, uses, skills) => {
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
      await expect.poll(() => shownResults(panel.host.querySelector(`[data-assistant-history-run="${earlier.run_id}"]`)))
        .toEqual([...uses, RESEARCH_SYNTHESIS_SENTENCE, ...skills, ...ARTIFACT_LINES, PROPOSAL_SENTENCE, LOCATION,
          ANSWER]);
    } finally {
      await panel.remove();
    }
  });
});

// Issue 2527, review row 7: a stored record of an earlier release has no results, and its count sentence counts the
// refused location too. The turn makes the count sentence from the locations of its Decision.
it("counts only the locations with a Proposal in the sentence of a stored record with no results", async () => {
  const refused = { ...changeLocation, manuscript_block_id: "018f0000-0000-7001-8000-000000000d81",
    outcome: { kind: "refused", reason: "conflicting_reservation" } };
  const { results: _, ...run } = completedRun("018f0000-0000-7001-8000-000000000d80", []);
  const earlier = { ...run, decision: { ...run.decision, locations: [changeLocation, refused] } };
  const current = { ...agentRunFixture, project_scope: scope, run_id: "018f0000-0000-7001-8000-000000000d82",
    status: "queued", decision: { kind: "absent" } };
  await inActEnvironment(async () => {
    const panel = await renderPanel([earlier, current], { message: "Revise the passage.",
      correlationId: "018f0000-0000-7001-8000-000000000d83", idempotencyKey: "018f0000-0000-7001-8000-000000000d84",
      snapshotId: "018f0000-0000-7001-8000-000000000d85", runId: current.run_id,
      history: [{ requestId: "018f0000-0000-7001-8000-000000000d86", chapterId: CHAPTER, conversationId: CONVERSATION,
        runId: earlier.run_id, run: earlier, message: "Revise the passage.", status: "completed",
        result: "这次修改涉及 1 个章节、2 处文字，具体建议在下方。" }] });
    try {
      const turn = () => panel.host.querySelector(`[data-assistant-history-run="${earlier.run_id}"]`);
      await expect.poll(() => turn()?.querySelector(".assistant-result")?.textContent).toBe(PROPOSAL_SENTENCE);
    } finally {
      await panel.remove();
    }
  });
});

// A search by meaning that settled with the exact-term list only, because the embedding request gave no vector, has
// the same entry (ADR 0119). The Agent got a result, so the turn shows the line in its fold and no error.
it("shows the line of a search by meaning with no error, in the current turn and in a history turn", async () => {
  const uses = { timeline: toolUseTimeline([{ kind: "hybrid_search", state: "done", question: "钟声从哪里来？",
    passages: 1 }]) };
  const earlier = { ...completedRun("018f0000-0000-7001-8000-000000000d44", [answer]), ...uses };
  const current = { ...completedRun("018f0000-0000-7001-8000-000000000d45", [answer]), ...uses };
  await inActEnvironment(async () => {
    const panel = await renderPanel([earlier, current], { message: "钟声从哪里来？",
      correlationId: "018f0000-0000-7001-8000-000000000d1c", idempotencyKey: "018f0000-0000-7001-8000-000000000d1d",
      snapshotId: "018f0000-0000-7001-8000-000000000d1e", runId: current.run_id,
      history: [{ requestId: "018f0000-0000-7001-8000-000000000d1f", chapterId: CHAPTER, conversationId: CONVERSATION,
        runId: earlier.run_id, run: earlier, message: "钟声从哪里来？", status: "completed", result: ANSWER }] });
    try {
      const turns = () => [panel.host.querySelector(`[data-assistant-history-run="${earlier.run_id}"]`),
        panel.host.querySelector("[data-assistant-current-run]")];
      await expect.poll(() => turns().map(turn => [shownResults(turn),
        turn?.querySelectorAll("[role=alert], [role=status]").length,
        turn?.querySelector("[data-assistant-tool-uses]")?.querySelectorAll("a, button").length]))
        .toEqual([0, 1].map(() => [["按意思搜索了「钟声从哪里来？」（1 处）", ANSWER], 0, 0]));
    } finally {
      await panel.remove();
    }
  });
});

// A Run with only a Memory write has its memory line and no answer actions (ADR 0130). The sentence of a cancelled Run is
// below its results.
it("shows the Memory write of a Run with no other result as its memory line, also of a cancelled Run in a history turn",
  async () => {
    // The author cancelled the earlier Run after its change settled. The entry is stored, so the Run read gives it.
    const earlier = { ...completedRun("018f0000-0000-7001-8000-000000000d42", [change]), status: "cancelled",
      decision: { kind: "absent" } };
    const current = { ...completedRun("018f0000-0000-7001-8000-000000000d43", [create]), decision: { kind: "advisory",
      decision_id: PROPOSAL_DECISION, selected: true, text: "", continuation: { kind: "absent" } } };
    await inActEnvironment(async () => {
      const panel = await renderPanel([earlier, current], { message: "记住铜铃。",
        correlationId: "018f0000-0000-7001-8000-000000000d18", idempotencyKey: "018f0000-0000-7001-8000-000000000d19",
        snapshotId: "018f0000-0000-7001-8000-000000000d1a", runId: current.run_id,
        history: [{ requestId: "018f0000-0000-7001-8000-000000000d1b", chapterId: CHAPTER, conversationId: CONVERSATION,
          runId: earlier.run_id, run: earlier, message: "改成铜铃声。", status: "cancelled" }] }, () => undefined);
      try {
        const turns = () => [panel.host.querySelector(`[data-assistant-history-run="${earlier.run_id}"]`),
          panel.host.querySelector("[data-assistant-current-run]")];
        await expect.poll(() => turns().map((turn) => [shownResults(turn),
          [...turn?.querySelectorAll("button[data-memory-line-entry]") ?? []].map((link) => link.getAttribute(
            "data-memory-line-entry")), turn?.querySelectorAll("[data-answer-actions]").length,
          turn?.querySelectorAll("[data-copy-answer]").length]))
          // As the last turn, the settled Run has its row, with no 复制.
          .toEqual([[["已更新：伏笔 · 铜铃声", "任务已取消。"], [BELL], 0, 0], [["已记住：伏笔 · 铜铃"], [BELL], 1, 0]]);
      } finally {
        await panel.remove();
      }
    });
  });

const LIN_CREATE = write("create", LIN, "character", "林舟");
const SENTENCE = "铜铃又响了一次。";
/**
 * One Memory use of the answer (ADR 0131), with the sentence of the Host at `number`, or with no sentence. A use has
 * the Decision of the answer, as the `finish` call gives both.
 */
const used = (memory_entry_id: string, entry_type: string, title: string, number?: number) => ({
  kind: "memory_use", decision_id: answer.decision_id, memory_entry_id, entry_type, title, current: true,
  ...(number === undefined ? {} : { sentence: SENTENCE, sentence_number: number }) });
const CITY = "018f0000-0000-7001-8000-000000000d64";
const NEW_RAIN = "018f0000-0000-7001-8000-000000000d65";
const BELL_TARGET = { memoryEntryId: BELL, character: false };
const LIN_TARGET = { memoryEntryId: LIN, character: true };
const REFUSED_SENTENCE = "模型服务拒绝了这次请求，正文没有改动。你可以重试，或继续手动写作。";
// Each row: the results, the line, the lines of the open list, the name of each link, and the target of each link.
// The text of a line is its name for a screen reader: a line with no link has the form of a link.
it.each([
  ["three entries, one made and changed by the Run", [create, change, LIN_CREATE, remove, answer],
    "已记住 2 条，已删除 1 条", ["已记住：伏笔 · 铜铃声", "已记住：人物 · 林舟", "已删除：其他 · 旧雨"],
    ["已记住：伏笔 · 铜铃声", "已记住：人物 · 林舟"], [BELL_TARGET, LIN_TARGET]],
  ["two deletes", [remove, write("delete", CITY, "major_event", "城墙"), answer], "已删除 2 条",
    ["其他 · 旧雨", "重大事件 · 城墙"], [], []],
  ["two changes", [change, write("change", CITY, "major_event", "城墙"), answer], "已更新 2 条",
    ["伏笔 · 铜铃声", "重大事件 · 城墙"], ["伏笔 · 铜铃声", "重大事件 · 城墙"],
    [BELL_TARGET, { memoryEntryId: CITY, character: false }]],
  ["the three effects", [create, write("change", CITY, "major_event", "城墙"), remove, answer],
    "已记住 1 条，已更新 1 条，已删除 1 条", ["已记住：伏笔 · 铜铃", "已更新：重大事件 · 城墙", "已删除：其他 · 旧雨"],
    ["已记住：伏笔 · 铜铃", "已更新：重大事件 · 城墙"], [BELL_TARGET, { memoryEntryId: CITY, character: false }]],
  ["a delete and a create with one title", [remove, write("create", NEW_RAIN, "other", "旧雨"), answer],
    "已记住 1 条，已删除 1 条", ["已删除：其他 · 旧雨", "已记住：其他 · 旧雨"], ["已记住：其他 · 旧雨"],
    [{ memoryEntryId: NEW_RAIN, character: false }]],
  ["a change of an earlier entry and an entry that the Run made and deleted",
    [change, LIN_CREATE, write("delete", LIN, "character", "林舟"), answer], "已更新：伏笔 · 铜铃声", [],
    ["已更新：伏笔 · 铜铃声"], [BELL_TARGET]],
  ["an earlier entry that the Run changed and then deleted", [change, write("delete", BELL, "foreshadowing", "铜铃声"),
    answer], "已删除：伏笔 · 铜铃声", [], [], []],
  ["a write that changed the type", [create, write("change", BELL, "character", "铜铃"), answer], "已记住：人物 · 铜铃",
    [], ["已记住：人物 · 铜铃"], [{ memoryEntryId: BELL, character: true }]],
  ["one change", [change, answer], "已更新：伏笔 · 铜铃声", [], ["已更新：伏笔 · 铜铃声"], [BELL_TARGET]],
  ["one character entry", [LIN_CREATE, answer], "已记住：人物 · 林舟", [], ["已记住：人物 · 林舟"], [LIN_TARGET]],
  ["one deleted entry", [remove, answer], "已删除：其他 · 旧雨", [], [], []],
  ["an entry that a later Run deleted", [{ ...create, current: false }, answer], "已记住：伏笔 · 铜铃", [], [], []],
  ["one used entry", [used(BELL, "foreshadowing", "铜铃", 2), answer], "参考了：伏笔 · 铜铃 · 第 2 句", [],
    ["参考了：伏笔 · 铜铃 · 第 2 句"], [{ ...BELL_TARGET, sentence: SENTENCE }]],
  ["one used character entry", [used(LIN, "character", "林舟", 1), answer], "参考了：人物 · 林舟 · 档案第 1 句", [],
    ["参考了：人物 · 林舟 · 档案第 1 句"], [{ ...LIN_TARGET, sentence: SENTENCE }]],
  ["a used entry with no sentence", [used(BELL, "foreshadowing", "铜铃"), answer], "参考了：伏笔 · 铜铃", [],
    ["参考了：伏笔 · 铜铃"], [BELL_TARGET]],
  ["a write and two uses", [create, used(LIN, "character", "林舟", 1),
    used(CITY, "major_event", "城墙", 3), answer], "已记住 1 条，参考了 2 条记忆",
  ["已记住：伏笔 · 铜铃", "参考了：人物 · 林舟 · 档案第 1 句", "参考了：重大事件 · 城墙 · 第 3 句"],
  ["已记住：伏笔 · 铜铃", "参考了：人物 · 林舟 · 档案第 1 句", "参考了：重大事件 · 城墙 · 第 3 句"],
  [BELL_TARGET, { ...LIN_TARGET, sentence: SENTENCE }, { memoryEntryId: CITY, character: false, sentence: SENTENCE }]],
  ["two uses, one of them deleted", [used(BELL, "foreshadowing", "铜铃", 2),
    { ...used(CITY, "major_event", "城墙"), current: false }, answer], "参考了 2 条记忆",
  ["伏笔 · 铜铃 · 第 2 句", "重大事件 · 城墙"], ["伏笔 · 铜铃 · 第 2 句"], [{ ...BELL_TARGET, sentence: SENTENCE }]],
  ["no write", [answer], undefined, [], [], []],
])("shows the memory line of an answer with %s, and each entry opens the settings card", async (_, results, line,
  lines, names, opened) => {
  const run = completedRun("018f0000-0000-7001-8000-000000000d46", results);
  await inActEnvironment(async () => {
    const targets: object[] = [];
    const panel = await renderPanel([run], { message: "记住。",
      correlationId: "018f0000-0000-7001-8000-000000000d47", idempotencyKey: "018f0000-0000-7001-8000-000000000d48",
      snapshotId: "018f0000-0000-7001-8000-000000000d49", runId: run.run_id },
    (_link, target) => { targets.push(target); });
    try {
      const turn = () => panel.host.querySelector("[data-assistant-current-run]")!;
      await expect.poll(() => turn().querySelector("[data-answer-actions]")).not.toBeNull();
      const count = turn().querySelector<HTMLButtonElement>("[data-memory-line-count]");
      const list = () => turn().querySelector<HTMLElement>("[data-memory-line] ul");
      const closed = [count?.getAttribute("aria-expanded"), list()?.checkVisibility()];
      await act(async () => count?.click());
      const opens = [count?.getAttribute("aria-expanded"), list()?.checkVisibility()];
      // A line reads as its list item: a line with no link has no role of its own.
      const shown = page.getByRole("list", { name: "记忆" }).getByRole("listitem").elements()
        .filter((item) => turn().contains(item)).map((item) => item.textContent);
      // The line is after the answer and before its actions.
      const order = [...turn().querySelectorAll(".assistant-result, [data-memory-line], [data-answer-actions]")]
        .map((item) => item.className.split(" ")[0]);
      const links = [...turn().querySelectorAll<HTMLButtonElement>("button[data-memory-line-entry]")];
      // The name of each link for a screen reader, by role and name.
      const named = names.filter((name) => page.getByRole("button", { name, exact: true }).query() !== null);
      await act(async () => { for (const link of links) link.click(); });
      expect({ line: turn().querySelector(".memory-line-sum")?.textContent, closed, opens, shown, order,
        names: named, links: links.length, targets })
        .toEqual({ line, closed: lines.length > 0 ? ["false", false] : [undefined, undefined],
          opens: lines.length > 0 ? ["true", true] : [undefined, undefined], shown: lines,
          order: line === undefined ? ["assistant-result", "answer-actions"]
            : ["assistant-result", "memory-line", "answer-actions"], names, links: names.length, targets: opened });
    } finally {
      await panel.remove();
    }
  });
});

// A write is a fact: a Run that ended with a failure sentence shows it. A Run whose writes leave no place shows what a
// Run with no result shows (ADR 0130).
it.each([
  ["ended with a failure sentence", { status: "refused",
    decision: { kind: "execution_refused", capability: "destination_refused" } },
    [create], [REFUSED_SENTENCE, "已记住：伏笔 · 铜铃"]],
  ["made and deleted one entry and has no other result", { decision: { kind: "absent" } },
    [create, write("delete", BELL, "foreshadowing", "铜铃")], [NO_RESULT_SENTENCE]],
])("shows the line of a Run that %s", async (_, decision, results, expected) => {
  const run = { ...completedRun("018f0000-0000-7001-8000-000000000d4a", results), ...decision };
  await inActEnvironment(async () => {
    const panel = await renderPanel([run], { message: "记住。",
      correlationId: "018f0000-0000-7001-8000-000000000d4b", idempotencyKey: "018f0000-0000-7001-8000-000000000d4c",
      snapshotId: "018f0000-0000-7001-8000-000000000d4d", runId: run.run_id }, () => undefined);
    try {
      const turn = () => panel.host.querySelector("[data-assistant-current-run]");
      await expect.poll(() => [...turn()?.querySelectorAll(".assistant-result, .memory-line-sum") ?? []]
        .map((item) => item.textContent)).toEqual(expected);
    } finally {
      await panel.remove();
    }
  });
});

// A record of the browser from before ADR 0130 keeps an earlier Run whose writes have no entry and no type. The page
// reads that Run from the Server, and never shows a place with no type.
it("reads an earlier Run of a stored record from before the entry identity from the Server", async () => {
  const old = { kind: "memory_write", decision_id: PROPOSAL_DECISION, action: "create", title: "铜铃" };
  const stored = { ...completedRun("018f0000-0000-7001-8000-000000000d4e", [old, answer]) };
  const served = completedRun(stored.run_id, [create, answer]);
  const current = completedRun("018f0000-0000-7001-8000-000000000d4f", [answer]);
  await inActEnvironment(async () => {
    const panel = await renderPanel([served, current], { message: "再看一遍。",
      correlationId: "018f0000-0000-7001-8000-000000000d56", idempotencyKey: "018f0000-0000-7001-8000-000000000d57",
      snapshotId: "018f0000-0000-7001-8000-000000000d58", runId: current.run_id,
      history: [{ requestId: "018f0000-0000-7001-8000-000000000d59", chapterId: CHAPTER, conversationId: CONVERSATION,
        runId: stored.run_id, run: stored, message: "记住铜铃。", status: "completed", result: ANSWER }] },
    () => undefined);
    try {
      const history = () => panel.host.querySelector(`[data-assistant-history-run="${stored.run_id}"]`);
      await expect.poll(() => history()?.querySelector(".memory-line-sum")?.textContent).toBe("已记住：伏笔 · 铜铃");
      expect(panel.host.textContent).not.toContain("undefined");
    } finally {
      await panel.remove();
    }
  });
});

// The next message puts the Run into the history of the record, with the state of its change at that time. A load reads the
// Run again, so the row shows the later decision (#2657).
it.each([["拒绝", "rejected", 0], ["接受", "applied", 0], ["no decision", "pending", 1]] as const)(
  "shows the jump of a change of an earlier turn as the Server has it at a load after %s", async (_name, resolution, jumps) => {
    const [first, later] = ["018f0000-0000-7001-8000-000000000d24", "018f0000-0000-7001-8000-000000000d8a"];
    const runWith = (revision_id: string, state: object) => {
      const locations = [{ ...changeLocation, current: { revision_id, generation: "ready", validation: "valid", closure: "open", ...state } }];
      const run = completedRun("018f0000-0000-7001-8000-000000000d8b", [{ ...proposal, locations }, answer]);
      return { ...run, decision: { ...run.decision, locations } };
    };
    const stored = runWith(first, { resolution: "pending", reservation_state: "unresolved" });
    // An Undo and a second decision make a later Revision (ADR 0157).
    const served = runWith(later, { resolution, reservation_state: resolution === "pending" ? "unresolved" : "resolved" });
    const current = completedRun("018f0000-0000-7001-8000-000000000d8c", [answer]);
    await inActEnvironment(async () => {
      const panel = await renderPanel([served, current], { message: "再看一遍。",
        correlationId: "018f0000-0000-7001-8000-000000000d8d", idempotencyKey: "018f0000-0000-7001-8000-000000000d8e",
        snapshotId: "018f0000-0000-7001-8000-000000000d8f", runId: current.run_id,
        history: [{ requestId: "018f0000-0000-7001-8000-000000000d90", chapterId: CHAPTER, conversationId: CONVERSATION,
          runId: stored.run_id, run: stored, message: "改一处。", status: "completed", result: ANSWER }] });
      try {
        await expect.poll(() => Object.values({ ...sessionStorage }).some((item) => String(item).includes(later))).toBe(true);
        await expect.poll(() => [...panel.host.querySelectorAll(`[data-assistant-history-run="${stored.run_id}"] .proposal-locations > p`)]
          .map((row) => row.querySelectorAll("button").length)).toEqual([jumps]);
      } finally {
        await panel.remove();
      }
    });
  });

// A record of the browser from before the Run Timeline keeps an earlier Run with no start time, no Run Timeline, its
// Tool Uses and its Subruns in two lists, and its Steering Inputs in a list. The Server gives none of these lists. Until
// the read of that Run answers, its Tool Uses, then its Subruns, are one folded group with no time, and its Steering
// Inputs are at the end of the work (issue 2524). The page reads that Run from the Server one time, and the turn then
// shows the Run Timeline of the Server.
it("reads an earlier Run of a stored record from before the Run Timeline from the Server", async () => {
  const input = { steering_input_id: "018f0000-0000-7001-8000-000000000d5a", input_position: 2,
    author_message: "短一点。" };
  const read = { kind: "chapter_read", state: "done", number: 2, chapter_id: CHAPTER, title: "Fog" };
  const search = { kind: "keyword_search", state: "done", query: "Lin", matches: 2 };
  const subrun = { subrun_id: "018f0000-0000-7001-8000-000000000d61", title: "通读前五章", state: "completed" };
  const { started_at: _started, ...stored } = { ...completedRun("018f0000-0000-7001-8000-000000000d5b", [answer]),
    tool_uses: [read, search], subruns: [subrun], steering_inputs: [input] };
  const served = { ...completedRun(stored.run_id, [answer]), timeline: [
    ...toolUseTimeline([read]), { kind: "steering_input", steering_input: input }] };
  const current = completedRun("018f0000-0000-7001-8000-000000000d5c", [answer]);
  let release = () => {};
  const released = new Promise<void>((resolve) => { release = resolve; });
  await inActEnvironment(async () => {
    const panel = await renderPanel([served, current], { message: "再看一遍。",
      correlationId: "018f0000-0000-7001-8000-000000000d5d", idempotencyKey: "018f0000-0000-7001-8000-000000000d5e",
      snapshotId: "018f0000-0000-7001-8000-000000000d5f", runId: current.run_id,
      history: [{ requestId: "018f0000-0000-7001-8000-000000000d60", chapterId: CHAPTER, conversationId: CONVERSATION,
        runId: stored.run_id, run: stored, message: "改成铜铃声。", status: "completed", result: ANSWER }] },
    () => undefined, { runId: stored.run_id, released });
    try {
      const history = () => panel.host.querySelector(`[data-assistant-history-run="${stored.run_id}"]`);
      const work = () => [...history()?.querySelectorAll(".assistant-steps > button, [data-steering-input], "
        + "[data-assistant-tool-uses]:not([hidden]) > li .work-text") ?? []].map((part) => part.textContent);
      await expect.poll(work).toEqual(["读了 1 章 · 搜索了 1 次", "短一点。"]);
      await act(async () => { history()!.querySelector<HTMLElement>(".assistant-steps > button")!.click(); });
      expect(work()).toEqual(
        ["读了 1 章 · 搜索了 1 次", "读了「Fog」", "在全书中搜索了「Lin」（2 处）", "子任务：通读前五章", "短一点。"]);
      release();
      await expect.poll(() => work()[0]).toBe("读了 1 章");
      expect(work()).toEqual(["读了 1 章", "短一点。"]);
    } finally {
      release();
      await panel.remove();
    }
  });
});

// Issue 2524, finding 4: when the read of the earlier Run of a stored record from before the Run Timeline fails, the
// turn keeps the work of the record, with its Steering Inputs. The read of a second such Run answers after the failed
// read, so when its turn shows the Run of the Server, the module handled the failure.
it("keeps the Steering Inputs of a stored record from before the Run Timeline after a failed read of its Run", async () => {
  const input = { steering_input_id: "018f0000-0000-7001-8000-000000000d62", input_position: 2,
    author_message: "再短一点。" };
  const read = { kind: "chapter_read", state: "done", number: 2, chapter_id: CHAPTER, title: "Fog" };
  const old = (runId: string) => {
    const { started_at: _started, ...run } = { ...completedRun(runId, [answer]), tool_uses: [read], steering_inputs: [input] };
    return run;
  };
  const stored = old("018f0000-0000-7001-8000-000000000d63");
  const later = old("018f0000-0000-7001-8000-000000000d69");
  const current = completedRun("018f0000-0000-7001-8000-000000000d64", [answer]);
  let answered = () => {};
  const released = new Promise<void>((resolve) => { answered = resolve; });
  const failing = { runId: stored.run_id, reads: 0, answered };
  const exchange = (run: { run_id: string }, requestId: string) => ({ requestId, chapterId: CHAPTER,
    conversationId: CONVERSATION, runId: run.run_id, run, message: "改成铜铃声。", status: "completed", result: ANSWER });
  await inActEnvironment(async () => {
    const panel = await renderPanel([current, completedRun(later.run_id, [answer])], { message: "再看一遍。",
      correlationId: "018f0000-0000-7001-8000-000000000d65", idempotencyKey: "018f0000-0000-7001-8000-000000000d66",
      snapshotId: "018f0000-0000-7001-8000-000000000d67", runId: current.run_id,
      history: [exchange(stored, "018f0000-0000-7001-8000-000000000d68"),
        exchange(later, "018f0000-0000-7001-8000-000000000d6a")] },
    () => undefined, { runId: later.run_id, released }, failing);
    try {
      const work = (runId: string) => [...panel.host.querySelector(`[data-assistant-history-run="${runId}"]`)
        ?.querySelectorAll(".assistant-steps > button, [data-steering-input]") ?? []].map((part) => part.textContent);
      // The Run of the Server of the later record has no Run Timeline, so its turn shows no work.
      await expect.poll(() => work(later.run_id)).toEqual([]);

      expect({ work: work(stored.run_id), reads: failing.reads, unexpected: panel.unexpected })
        .toEqual({ work: ["读了 1 章", "再短一点。"], reads: 1, unexpected: [] });
    } finally {
      await panel.remove();
    }
  });
});

const LIST_ANSWER = { kind: "answer", decision_id: "018f0000-0000-7001-8000-000000000d28",
  text: "先看两处：\n\n- **开头**太快\n- 结尾\n\n3. 甲\n4. 乙" };
// The text of the answer as the page shows it: no Markdown mark, and the marker of each list item.
const LIST_COPY = "先看两处：\n\n• 开头太快\n• 结尾\n\n3. 甲\n4. 乙";
// The clock of the tests of the time: the earlier question was sent 5 minutes before it, the current one 20 s before.
const NOW = new Date("2026-12-10T10:00:00.000Z");
const SENT_AT = new Date(NOW.getTime() - 5 * 60_000).toISOString();
const CURRENT_SENT_AT = new Date(NOW.getTime() - 20_000).toISOString();
const FULL_TIME = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" })
  .format(new Date(SENT_AT));

/** One answer of the clipboard to a write: a copy, a refusal, or a throw at the call, as a page with no clipboard does. */
type Clipboard = (text: string) => Promise<void>;

/**
 * The panel with an earlier turn and the current turn of one Conversation, and each text that 复制 wrote. `clipboard`
 * answers each write; a test can change it. `times` gives the stored time of the two questions.
 */
async function renderTurns(earlier: { run_id: string; status: string }, current: { run_id: string },
  { result, times = [SENT_AT, CURRENT_SENT_AT] }: { result?: string; times?: readonly (string | undefined)[] } = {}) {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  await new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; document.head.append(styles); });
  const copies: string[] = [];
  const clipboard: { answer: Clipboard } = { answer: async (text) => { copies.push(text); } };
  const write = vi.spyOn(navigator.clipboard, "writeText").mockImplementation((text) => clipboard.answer(text));
  const at = (time: string | undefined) => time === undefined ? {} : { sentAt: time };
  const panel = await renderPanel([earlier, current], { message: "Check the tides and revise the passage.",
    correlationId: "018f0000-0000-7001-8000-000000000d51", idempotencyKey: "018f0000-0000-7001-8000-000000000d52",
    snapshotId: "018f0000-0000-7001-8000-000000000d53", runId: current.run_id, ...at(times[1]),
    history: [{ requestId: "018f0000-0000-7001-8000-000000000d54", chapterId: CHAPTER, conversationId: CONVERSATION,
      runId: earlier.run_id, run: earlier, message: "改成铜铃声。", status: earlier.status, ...at(times[0]),
      ...(result === undefined ? {} : { result }) }] }, () => undefined);
  Object.assign(panel.host.style, { width: "390px", height: "640px" });
  const turns = () => [panel.host.querySelector(`[data-assistant-history-run="${earlier.run_id}"]`),
    panel.host.querySelector("[data-assistant-current-run]")];
  const copy = (turn: number) => turns()[turn]!.querySelector<HTMLButtonElement>("[data-copy-answer]")!;
  const actions = (turn: number) => turns()[turn]!.querySelector<HTMLElement>("[data-answer-actions]")!;
  return { ...panel, copies, clipboard, write, turns, copy, actions, remove: async () => {
    write.mockRestore();
    styles.remove();
    await panel.remove();
  } };
}

// The line of a Run that ended with a failure sentence also shows in the history of a Conversation (ADR 0130).
it("shows the failure sentence and the memory line of a failed Run in a history turn", async () => {
  const earlier = { ...completedRun("018f0000-0000-7001-8000-000000000d5a", [create]),
    status: "refused", decision: { kind: "execution_refused", capability: "destination_refused" } };
  const current = completedRun("018f0000-0000-7001-8000-000000000d5b", [answer]);
  await inActEnvironment(async () => {
    const panel = await renderPanel([earlier, current], { message: "再试一次。",
      correlationId: "018f0000-0000-7001-8000-000000000d5c", idempotencyKey: "018f0000-0000-7001-8000-000000000d5d",
      snapshotId: "018f0000-0000-7001-8000-000000000d5e", runId: current.run_id,
      history: [{ requestId: "018f0000-0000-7001-8000-000000000d5f", chapterId: CHAPTER, conversationId: CONVERSATION,
        runId: earlier.run_id, run: earlier, message: "记住铜铃。", status: "refused", result: REFUSED_SENTENCE }] },
    () => undefined);
    try {
      const history = () => panel.host.querySelector(`[data-assistant-history-run="${earlier.run_id}"]`);
      await expect.poll(() => [...history()?.querySelectorAll(".assistant-result, .memory-line-sum") ?? []]
        .map((item) => item.textContent)).toEqual([REFUSED_SENTENCE, "已记住：伏笔 · 铜铃"]);
    } finally {
      await panel.remove();
    }
  });
});

// At the end of a long conversation, the open list comes into view (ADR 0130).
it("scrolls the open list of the memory line into view", async () => {
  const long = { kind: "answer", decision_id: PROPOSAL_DECISION, text: Array.from({ length: 30 }, (_, index) =>
    `第 ${index + 1} 行。`).join("\n\n") };
  const earlier = completedRun("018f0000-0000-7001-8000-000000000d66", [answer]);
  const current = completedRun("018f0000-0000-7001-8000-000000000d67", [create, LIN_CREATE, remove, long]);
  await inActEnvironment(async () => {
    const panel = await renderTurns(earlier, current);
    try {
      const turn = () => panel.turns()[1]!;
      await expect.poll(() => turn().querySelector("[data-memory-line-count]")).not.toBeNull();
      const view = panel.host.querySelector<HTMLElement>(".assistant-conversation")!;
      // The author reads the line at the bottom of the view.
      turn().querySelector("[data-memory-line-count]")!.scrollIntoView({ block: "end" });
      await act(async () => turn().querySelector<HTMLElement>("[data-memory-line-count]")!.click());
      const list = turn().querySelector<HTMLElement>("[data-memory-line] ul")!;
      await expect.poll(() => list.getBoundingClientRect().bottom <= view.getBoundingClientRect().bottom + 1)
        .toBe(true);
    } finally {
      await panel.remove();
    }
  });
});

// The sentence of a used entry shows at hover and at keyboard focus, at the left of the panel and in the window, and
// takes no focus. The line names it. Esc and a scroll close it. A deleted used entry takes the keyboard focus for it.
it("shows the sentence of a used entry in a small card at the left of the panel", async () => {
  const earlier = completedRun("018f0000-0000-7001-8000-000000000d68", [answer]);
  const current = completedRun("018f0000-0000-7001-8000-000000000d69", [used(BELL, "foreshadowing", "铜铃", 2),
    { ...used(LIN, "character", "林舟", 1), current: false }, answer]);
  await inActEnvironment(async () => {
    const panel = await renderTurns(earlier, current);
    // The panel has room at its left, as the assistant column of the workspace.
    Object.assign(panel.host.style, { position: "fixed", left: "150px", top: "0", width: "300px" });
    try {
      const turn = () => panel.turns()[1]!;
      await expect.poll(() => turn().querySelector("[data-memory-line-count]")).not.toBeNull();
      await act(async () => turn().querySelector<HTMLElement>("[data-memory-line-count]")!.click());
      const link = turn().querySelector<HTMLElement>(`button[data-memory-line-entry="${BELL}"]`)!;
      const deleted = turn().querySelector<HTMLElement>("span[data-memory-line-entry]")!;
      const card = () => document.querySelector<HTMLElement>("[data-memory-line-sentence]");
      const aside = panel.host.querySelector(".agent-panel") ?? panel.host;
      const place = () => {
        const box = card()!.getBoundingClientRect();
        return { left: box.right <= aside.getBoundingClientRect().left && box.left >= 0,
          inside: box.top >= 0 && box.bottom <= document.documentElement.clientHeight,
          described: link.getAttribute("aria-describedby") === card()!.id, focus: document.activeElement === card() };
      };
      await userEvent.hover(link);
      await expect.poll(() => card()?.textContent).toBe(SENTENCE);
      const hovered = place();
      await userEvent.unhover(link);
      await expect.poll(card).toBeNull();
      await act(async () => link.focus());
      const focused = card()?.textContent;
      await userEvent.keyboard("{Escape}");
      const afterEsc = card();
      await act(async () => link.blur());
      // The scroll that the focus makes to show a line out of view does not close the card; a later scroll does.
      const frames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const view = { height: panel.host.style.height, overflow: panel.host.style.overflow };
      Object.assign(panel.host.style, { overflow: "auto",
        height: `${link.getBoundingClientRect().top - panel.host.getBoundingClientRect().top - 4}px` });
      panel.host.scrollTop = 0;
      await frames();
      await act(async () => link.focus());
      await frames();
      const scrolled = () => { for (let box = link.parentElement; box !== null; box = box.parentElement) {
        if (box.scrollTop > 0) return true;
      } return false; };
      const focusScroll = [scrolled(), card()?.textContent];
      Object.assign(panel.host.style, view);
      await act(async () => { globalThis.dispatchEvent(new Event("scroll")); });
      const afterScroll = card();
      await act(async () => deleted.focus());

      expect({ hovered, focused, afterEsc, focusScroll, afterScroll, deleted: [document.activeElement === deleted,
        card()?.textContent, deleted.getAttribute("role"), deleted.getAttribute("aria-disabled"),
        deleted.getAttribute("aria-describedby") === card()?.id] }).toEqual({
        hovered: { left: true, inside: true, described: true, focus: false }, focused: SENTENCE, afterEsc: null,
        focusScroll: [true, SENTENCE], afterScroll: null, deleted: [true, SENTENCE, "button", "true", true] });
      // A line at the top edge or at the bottom edge of the window has its card in the window.
      const edges = [];
      for (const edge of ["top", "bottom"] as const) {
        const box = link.getBoundingClientRect();
        const top = Number.parseFloat(panel.host.style.top);
        panel.host.style.top = `${edge === "top" ? top - box.top + 1
          : top + document.documentElement.clientHeight - 1 - box.bottom}px`;
        await userEvent.hover(link);
        await expect.poll(() => card()?.textContent).toBe(SENTENCE);
        edges.push(place().inside);
        await userEvent.unhover(link);
        await expect.poll(card).toBeNull();
      }
      expect(edges).toEqual([true, true]);
    } finally {
      await panel.remove();
    }
  });
});

// A sentence of 4,000 characters with no end mark shows in at most 10 lines, and its card stays in the window (#2396).
// A run of letters and digits with no space breaks too.
it.each([
  { name: "of Chinese characters", long: "铜".repeat(4000) },
  { name: "of letters and digits", long: "a1".repeat(2000) },
])("cuts a long sentence $name of a used entry at 10 lines in the window", async ({ long }) => {
  const current = completedRun("018f0000-0000-7001-8000-000000000d6b", [{ ...used(BELL, "foreshadowing", "铜铃"),
    sentence: long, sentence_number: 1 }, used(LIN, "character", "林舟"), answer]);
  await inActEnvironment(async () => {
    const panel = await renderTurns(completedRun("018f0000-0000-7001-8000-000000000d6c", [answer]), current);
    Object.assign(panel.host.style, { position: "fixed", left: "150px", top: "0", width: "300px" });
    try {
      const turn = () => panel.turns()[1]!;
      await expect.poll(() => turn().querySelector("[data-memory-line-count]")).not.toBeNull();
      await act(async () => turn().querySelector<HTMLElement>("[data-memory-line-count]")!.click());
      await userEvent.hover(turn().querySelector<HTMLElement>(`button[data-memory-line-entry="${BELL}"]`)!);
      const card = () => document.querySelector<HTMLElement>("[data-memory-line-sentence]");
      await expect.poll(() => card()?.textContent).toBe(long);
      const box = card()!.getBoundingClientRect();
      const lines = Number.parseFloat(getComputedStyle(card()!).lineHeight);

      expect({ inside: box.top >= 0 && box.bottom <= document.documentElement.clientHeight,
        lines: Math.round((card()!.clientHeight - 16) / lines) }).toEqual({ inside: true, lines: 10 });
    } finally {
      await panel.remove();
    }
  });
});

// After the Run settles, the step of a read of an entry that the answer used is in the memory line (ADR 0131).
it("folds no step line of a read of an entry that the answer used", async () => {
  const reads = { timeline: toolUseTimeline([{ kind: "memory_read", state: "done", title: "铜铃", memory_entry_id: BELL },
    { kind: "memory_read", state: "done", title: "林舟", memory_entry_id: LIN }]) };
  const run = { ...completedRun("018f0000-0000-7001-8000-000000000d6a", [used(BELL, "foreshadowing", "铜铃", 2),
    answer]), ...reads };
  await inActEnvironment(async () => {
    const panel = await renderPanel([run], { message: "铜铃响了几次？",
      correlationId: "018f0000-0000-7001-8000-000000000d6b", idempotencyKey: "018f0000-0000-7001-8000-000000000d6c",
      snapshotId: "018f0000-0000-7001-8000-000000000d6d", runId: run.run_id }, () => undefined);
    try {
      const turn = () => panel.host.querySelector("[data-assistant-current-run]");
      await expect.poll(() => turn()?.querySelector("[data-memory-line]")).not.toBeNull();
      expect([turn()?.querySelector("[data-assistant-steps]")?.textContent, shownResults(turn())])
        .toEqual(["做了 1 步", ["查看了记忆「林舟」", ANSWER, "参考了：伏笔 · 铜铃 · 第 2 句"]]);
    } finally {
      await panel.remove();
    }
  });
});

it("copies each answer as the page shows it, with its results and no step, Skill line, location row, or memory line",
  async () => {
  // The author stopped the earlier Run after a change of a Memory entry and a Proposal settled.
  const earlier = { ...completedRun("018f0000-0000-7001-8000-000000000d55", [change, proposal]), status: "cancelled",
    decision: { kind: "absent" }, timeline: WITH_USES.timeline };
  const current = { ...completedRun(ALL.run_id, [research, create, proposal, LIST_ANSWER]),
    skill_uses: WITH_SKILLS.skill_uses, timeline: WITH_USES.timeline };
  await inActEnvironment(async () => {
    const panel = await renderTurns(earlier, current);
    try {
      await expect.poll(() => panel.turns()[1]?.querySelectorAll("[data-assistant-research-artifact] li").length)
        .toBe(4);
      await act(async () => panel.copy(1).click());
      // The check shows at the click, and the name tells it.
      const clicked = panel.copy(1).getAttribute("aria-label");
      await act(async () => panel.copy(0).click());
      await expect.poll(() => panel.copies.length).toBe(2);
      expect({ clicked, copies: panel.copies }).toEqual({ clicked: "已复制", copies: [
        [RESEARCH_SYNTHESIS_SENTENCE, ARTIFACT_LINES[0], ARTIFACT_LINES.slice(1, 3).map((line) => `• ${line}`).join("\n"),
          ARTIFACT_LINES.slice(3).map((line) => `• ${line}`).join("\n"), PROPOSAL_SENTENCE, LIST_COPY].join("\n\n"),
        PROPOSAL_SENTENCE,
      ] });
      await expect.poll(() => [0, 1].map((turn) => panel.copy(turn).getAttribute("aria-label")), { timeout: 3000 })
        .toEqual(["复制", "复制"]);
    } finally {
      await panel.remove();
    }
  });
});

it.each([
  ["refuses the copy", "refused"],
  ["has no clipboard", "none"],
] as const)("removes the check and shows one sentence in the row of the answer when the browser %s", async (_, kind) => {
  const earlier = completedRun("018f0000-0000-7001-8000-000000000d56", [answer]);
  const current = completedRun("018f0000-0000-7001-8000-000000000d57", [LIST_ANSWER]);
  await inActEnvironment(async () => {
    const panel = await renderTurns(earlier, current);
    panel.clipboard.answer = kind === "refused"
      ? async () => { throw new DOMException("The page has no clipboard access.", "NotAllowedError"); }
      : () => { throw new TypeError("navigator.clipboard is undefined"); };
    const row = () => ({ name: panel.copy(0).getAttribute("aria-label"),
      status: [...panel.actions(0).querySelectorAll("[role=status]")].map((line) => line.textContent),
      seen: getComputedStyle(panel.actions(0)).opacity,
      elsewhere: [...panel.host.querySelectorAll("[role=status]")].filter((line) => !panel.actions(0).contains(line))
        .map((line) => line.textContent) });
    try {
      await expect.poll(() => panel.turns()[1]?.querySelector("[data-copy-answer]")).not.toBeNull();
      const before = row().elsewhere;
      // The write starts in the click.
      panel.copy(0).click();
      const written = panel.write.mock.calls.length;
      // The sentence keeps the row of the earlier answer visible with no hover.
      await expect.poll(row).toEqual({ name: "复制", status: [COPY_REFUSED_SENTENCE], seen: "1", elsewhere: before });
      // The next press removes the sentence.
      panel.clipboard.answer = async (text) => { panel.copies.push(text); };
      await act(async () => panel.copy(0).click());
      expect({ written, after: row(), copies: panel.copies })
        .toEqual({ written: 1, after: { name: "已复制", status: [], seen: "1", elsewhere: before }, copies: [ANSWER] });
    } finally {
      await panel.remove();
    }
  });
});

it("lets only the last press decide when an earlier write of the clipboard fails after it", async () => {
  const earlier = completedRun("018f0000-0000-7001-8000-000000000d5d", [answer]);
  const current = completedRun("018f0000-0000-7001-8000-000000000d5e", [LIST_ANSWER]);
  await inActEnvironment(async () => {
    const panel = await renderTurns(earlier, current);
    let refuse = () => {};
    panel.clipboard.answer = () => new Promise((_, reject) => {
      refuse = () => reject(new DOMException("Late refusal.", "NotAllowedError"));
    });
    try {
      await expect.poll(() => panel.turns()[1]?.querySelector("[data-copy-answer]")).not.toBeNull();
      await act(async () => panel.copy(1).click());
      panel.clipboard.answer = async (text) => { panel.copies.push(text); };
      await act(async () => panel.copy(1).click());
      await act(async () => refuse());
      expect({ name: panel.copy(1).getAttribute("aria-label"),
        status: panel.actions(1).querySelectorAll("[role=status]").length, copies: panel.copies })
        .toEqual({ name: "已复制", status: 0, copies: [LIST_COPY] });
    } finally {
      await panel.remove();
    }
  });
});

it("keeps the start of each line of an answer, and leaves out an empty list and the empty lines at its ends", () => {
  const part = document.createElement("div");
  part.innerHTML = '<p style="white-space: pre-wrap">\n  他说：\n    “走吧。”\n\n</p><ul></ul><ul><li></li></ul><p>末行</p>';
  document.body.append(part);
  try {
    expect(answerCopyText([part])).toBe("  他说：\n    “走吧。”\n\n末行");
  } finally {
    part.remove();
  }
});

it("copies inline code and a link of an answer as their text, and each row of a table as one line with a tab between "
  + "its cells", async () => {
  const earlier = completedRun("018f0000-0000-7001-8000-000000000d5f", [answer]);
  const current = completedRun("018f0000-0000-7001-8000-000000000d60", [{ ...answer, text: ["用 `青枫渡`，见[来源](https://example.org/)。",
    "", "| 位置 | 建议 |", "| --- | --- |", "| 第 3 章 | **改**成三文 |", "| | 不改 |"].join("\n") }]);
  await inActEnvironment(async () => {
    const panel = await renderTurns(earlier, current);
    try {
      await expect.poll(() => panel.turns()[1]?.querySelector("[data-copy-answer]")).not.toBeNull();
      await act(async () => panel.copy(1).click());
      await expect.poll(() => panel.copies.length).toBe(1);

      expect(panel.copies).toEqual(["用 青枫渡，见来源。\n\n位置\t建议\n第 3 章\t改成三文\n\t不改"]);
    } finally {
      await panel.remove();
    }
  });
});

it("folds the steps of a settled Run into one line with their counts above its result, which a click and the keyboard open", async () => {
  // The model refused the earlier Run after one step: its sentence stays out of the fold, and it has no 复制.
  const earlier = { ...completedRun("018f0000-0000-7001-8000-000000000d58", []), status: "refused",
    decision: { kind: "execution_refused", capability: "destination_refused" },
    timeline: toolUseTimeline([{ kind: "chapter_read", state: "done", number: 2, chapter_id: CHAPTER, title: "Fog" }]) };
  const current = { ...completedRun("018f0000-0000-7001-8000-000000000d59", [answer]), timeline: WITH_USES.timeline };
  const noStep = completedRun("018f0000-0000-7001-8000-000000000d5a", [answer]);
  await inActEnvironment(async () => {
    const panel = await renderTurns(earlier, current, { result: REFUSED_SENTENCE });
    const fold = (turn: number) => panel.turns()[turn]!.querySelector<HTMLButtonElement>("[data-assistant-steps]")!;
    const shown = (turn: number) => {
      const section = panel.turns()[turn]!;
      return { line: fold(turn).textContent, open: fold(turn).getAttribute("aria-expanded"),
        hidden: section.querySelector<HTMLElement>("[data-assistant-tool-uses]")!.hidden,
        parts: [...section.querySelectorAll("[data-assistant-steps], .assistant-result")].map((part) =>
          part.hasAttribute("data-assistant-steps") ? "steps" : part.textContent),
        copy: section.querySelectorAll("[data-copy-answer]").length };
    };
    try {
      await expect.poll(() => panel.turns().map((turn) => turn?.querySelector("[data-assistant-steps]") ?? null)
        .includes(null)).toBe(false);
      const closed = [shown(0), shown(1)];
      await act(async () => fold(0).click());
      fold(1).focus();
      await userEvent.keyboard("{Enter}");
      const opened = [shown(0), shown(1)];
      await userEvent.keyboard(" ");
      expect({ closed, opened, closedAgain: shown(1).open }).toEqual({
        closed: [
          { line: "读了 1 章", open: "false", hidden: true, copy: 0,
            parts: ["steps", REFUSED_SENTENCE] },
          { line: "读了 1 章 · 搜索了 4 次", open: "false", hidden: true, parts: ["steps", ANSWER], copy: 1 },
        ],
        opened: [
          { line: "读了 1 章", open: "true", hidden: false, copy: 0,
            parts: ["steps", REFUSED_SENTENCE] },
          { line: "读了 1 章 · 搜索了 4 次", open: "true", hidden: false, parts: ["steps", ANSWER], copy: 1 },
        ],
        closedAgain: "false",
      });
    } finally {
      await panel.remove();
    }
    // An answer with no step has no line.
    const single = await renderTurns(earlier, noStep, { result: REFUSED_SENTENCE });
    try {
      await expect.poll(() => single.turns()[1]?.querySelector("[data-copy-answer]")).not.toBeNull();
      expect(single.turns()[1]!.querySelectorAll("[data-assistant-steps], [data-assistant-tool-uses]").length).toBe(0);
    } finally {
      await single.remove();
    }
  });
});

it.each([
  ["works", { status: "claimed", results: [], decision: { kind: "absent" } }],
  ["was refused", { status: "refused", results: [], decision: { kind: "execution_refused",
    capability: "destination_refused" } }],
  ["was stopped after a search only", { status: "cancelled", results: [], decision: { kind: "absent" },
    timeline: toolUseTimeline([{ kind: "keyword_search", state: "done", query: "Lin", matches: 2 }]) }],
] as const)("gives the last turn whose Run %s no 复制, and shows the row of the earlier answer only at hover",
  async (name, fields) => {
    const earlier = completedRun("018f0000-0000-7001-8000-000000000d5f", [answer]);
    const current = { ...completedRun("018f0000-0000-7001-8000-000000000d60", []), ...fields };
    await inActEnvironment(async () => {
      const panel = await renderTurns(earlier, current);
      try {
        await expect.poll(() => panel.turns().map((turn) => turn?.querySelectorAll("[data-copy-answer]").length))
          .toEqual([1, 0]);
        // The pointer of an earlier test can be over the earlier answer, so the test puts it on the composer.
        await userEvent.hover(panel.host.querySelector("textarea")!);
        // A settled last turn has its row with 重新生成 and the time; a Run that works has no row.
        await expect.poll(() => [panel.actions(0).hasAttribute("data-newest"), getComputedStyle(panel.actions(0)).opacity,
          panel.turns()[1]!.querySelector("[data-answer-actions]")?.hasAttribute("data-newest") ?? null,
          panel.turns()[1]!.querySelectorAll("[data-regenerate-answer]").length])
          .toEqual(name === "works" ? [false, "0", null, 0] : [false, "0", true, 1]);
      } finally {
        await panel.remove();
      }
    });
  });

it("shows 复制 and the time always below the newest answer, and below an earlier answer at hover or focus", async () => {
  const earlier = completedRun("018f0000-0000-7001-8000-000000000d5b", [answer]);
  const current = completedRun("018f0000-0000-7001-8000-000000000d5c", [LIST_ANSWER]);
  await inActEnvironment(async () => {
    // The clock of the page is that of the test, so each relative time is known.
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now: NOW });
    const panel = await renderTurns(earlier, current);
    const seen = () => [0, 1].map((turn) => getComputedStyle(panel.actions(turn)).opacity);
    const times = () => [0, 1].map((turn) => panel.actions(turn).querySelector("time")!.textContent);
    try {
      await expect.poll(() => panel.turns()[1]?.querySelector("[data-answer-actions] time")).not.toBeNull();
      // The pointer of an earlier test can be over the earlier answer, so the test puts it on the composer.
      await userEvent.hover(panel.host.querySelector("textarea")!);
      // The opacity changes in 120 ms.
      await expect.poll(seen).toEqual(["0", "1"]);
      const rest = { times: times(), height: panel.actions(0).getBoundingClientRect().height };
      // The one clock of the panel moves each time once a minute.
      await act(async () => { vi.advanceTimersByTime(60_000); });
      const minuteLater = times();
      await userEvent.hover(panel.turns()[0]!.querySelector(".assistant-result")!);
      await expect.poll(seen).toEqual(["1", "1"]);
      await userEvent.hover(panel.actions(0).querySelector("time")!);
      await expect.poll(() => document.querySelector("[data-hover-name]")?.textContent, { timeout: 2000 })
        .toBe(FULL_TIME);
      await userEvent.unhover(panel.actions(0).querySelector("time")!);
      await userEvent.hover(panel.turns()[1]!.querySelector(".assistant-result")!);
      await expect.poll(seen).toEqual(["0", "1"]);
      panel.copy(0).focus();
      await expect.poll(seen).toEqual(["1", "1"]);
      expect({ rest, minuteLater }).toEqual({ rest: { times: ["5 分钟前", "刚刚"], height: 28 },
        minuteLater: ["6 分钟前", "1 分钟前"] });
    } finally {
      await panel.remove();
      vi.useRealTimers();
    }
  });
});

it("shows 复制 with no time for a stored question with no time or with a time that is not valid", async () => {
  const earlier = completedRun("018f0000-0000-7001-8000-000000000d61", [answer]);
  const current = completedRun("018f0000-0000-7001-8000-000000000d62", [LIST_ANSWER]);
  await inActEnvironment(async () => {
    const panel = await renderTurns(earlier, current, { times: ["昨天", undefined] });
    try {
      await expect.poll(() => panel.turns().map((turn) => turn?.querySelectorAll("[data-copy-answer]").length))
        .toEqual([1, 1]);
      expect([0, 1].map((turn) => panel.actions(turn).querySelectorAll("time").length)).toEqual([0, 0]);
    } finally {
      await panel.remove();
    }
  });
});

// Issue 2527 (case B of its case table): StoryOS opened two locations of a call and refused four. The row of a refused
// location says that this change was not made and why, with no reason of the model and no jump: one sentence for each
// reason, and one for a reason with no sentence. The count sentence and the numbers of the rows count only the locations
// with a Proposal.
it("shows the row of a refused location and counts only the locations with a Proposal", async () => {
  const refused = (block: string, reason: string) => ({ ...changeLocation, manuscript_block_id: block,
    explanation: "The model thinks that this change was made.", outcome: { kind: "refused", reason } });
  const second = { ...changeLocation, manuscript_block_id: "018f0000-0000-7001-8000-000000000d76",
    outcome: { ...changeLocation.outcome, operation_id: "018f0000-0000-7001-8000-000000000d77" } };
  const locations = [changeLocation, refused("018f0000-0000-7001-8000-000000000d78", "conflicting_reservation"), second,
    refused("018f0000-0000-7001-8000-000000000d79", "changed_head"),
    refused("018f0000-0000-7001-8000-000000000d7d", "group_precondition_failed"),
    refused("018f0000-0000-7001-8000-000000000d7e", "wrong_scope")];
  const run = { ...completedRun("018f0000-0000-7001-8000-000000000d75", [{ ...proposal, locations }]),
    decision: { ...completedRun("018f0000-0000-7001-8000-000000000d75", []).decision, locations } };
  await inActEnvironment(async () => {
    const panel = await renderPanel([run], { message: "Revise the passage.",
      correlationId: "018f0000-0000-7001-8000-000000000d7a", idempotencyKey: "018f0000-0000-7001-8000-000000000d7b",
      snapshotId: "018f0000-0000-7001-8000-000000000d7c", runId: run.run_id });
    try {
      const current = () => panel.host.querySelector("[data-assistant-current-run]");
      await expect.poll(() => current()?.querySelector("[data-proposal-return]")).not.toBeNull();
      const texts = (selector: string) => [...current()!.querySelectorAll(selector)].map((row) => row.textContent);

      expect({ sentence: texts("p").filter((text) => text?.startsWith("这次修改涉及")),
        rows: texts(".proposal-locations > p"), jumps: texts("button[data-proposal-location]").length })
        .toEqual({ sentence: ["这次修改涉及 1 个章节、2 处文字，具体建议在下方。"],
          rows: [LOCATION, " · 没有改的一处这段有待处理的建议，这次没有改。", " · 第2处修改Keep the narrator voice.",
            " · 没有改的一处写建议时正文有了改动，这次没有改。", " · 没有改的一处同组的另一处没能改，这一处也没有改。",
            " · 没有改的一处这一处这次没有改。"], jumps: 2 });
    } finally {
      await panel.remove();
    }
  });
});

// A closed change has no candidate in the manuscript, so its row starts no jump (#2407, found at the review of #2404).
it.each([["open", 1, 0], ["superseded", 0, 1], ["withdrawn", 0, 1]] as const)(
  "starts a jump only from a location whose Proposal is %s", async (closure, links, closed) => {
    const location = { ...changeLocation, current: { revision_id: changeLocation.outcome.revision_id,
      generation: "1", validation: "valid", closure, resolution: "pending", reservation_state: "unresolved" } };
    const run = { ...completedRun("018f0000-0000-7001-8000-000000000d71", [{ ...proposal, locations: [location] }]),
      decision: { ...completedRun("018f0000-0000-7001-8000-000000000d71", []).decision, locations: [location] } };
    await inActEnvironment(async () => {
      const panel = await renderPanel([run], { message: "Revise the passage.",
        correlationId: "018f0000-0000-7001-8000-000000000d72", idempotencyKey: "018f0000-0000-7001-8000-000000000d73",
        snapshotId: "018f0000-0000-7001-8000-000000000d74", runId: run.run_id });
      try {
        const current = () => panel.host.querySelector("[data-assistant-current-run]");
        await expect.poll(() => current()?.querySelector("[data-proposal-return]")).not.toBeNull();
        expect({ links: current()?.querySelectorAll("button[data-proposal-location]").length,
          closed: current()?.querySelectorAll("[data-proposal-location-closed]").length,
          text: current()?.querySelector("[data-proposal-location], [data-proposal-location-closed]")?.textContent })
          .toEqual({ links, closed, text: LOCATION });
      } finally {
        await panel.remove();
      }
    });
  });
