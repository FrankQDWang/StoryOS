import { beforeAll, expect, it, vi } from "vitest";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import artifactFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-research-artifact.json";
import {
  CANCELLED_SENTENCE, DESTINATION_REFUSED_SENTENCE, NO_RESULT_SENTENCE, RESEARCH_SYNTHESIS_SENTENCE, type ShownRun,
} from "../../src/assistant-run-outcome.ts";
import { seedProseRequest, toolUseTimeline } from "./assistant-panel-harness.ts";
import { P, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { frames } from "./frames.ts";
import { loadWorkspaceStyles } from "./manuscript-editor-harness.ts";
import { CHAPTER, OWNER, PROJECT, UNKNOWN_CALL, jsonResponse } from "./scenario.ts";

// After the end of a Run, only its results show below its folded work (issue 2546). Each row opens the
// workspace with a stored request of its Run, with an earlier turn of a Run with the same fields when `history` is given.
useArrivalWorkspace();
beforeAll(loadWorkspaceStyles);

const id = (suffix: number) => `018f0000-0000-7001-8000-${suffix.toString(16).padStart(12, "0")}`;
const QUESTION = "Check the tide tables of 1890.";
const EARLIER_QUESTION = "Check the ferry times of 1890.";
const ANSWER = "High water was at 10.42.";
const PLAN = [{ text: "Find the tide tables", status: "completed" }, { text: "Write the summary", status: "in_progress" }];
const STEPS = PLAN.map((step) => step.text);
const USES = [{ kind: "web_search", state: "done", query: "tide tables of 1890", sources: [
  { url: "https://example.org/tides", title: "Liverpool tide table 1890" },
  { url: "https://example.org/ferries", title: "Ferry times" }] }];
const FOLDED = "搜索了 1 次";
const WORK = `用时 1 分 12 秒 · ${FOLDED}`;
const UNKNOWN_LINE = "可能已联网搜索，但没有收到结果：harbour log of 1890";
const FAILED_LINE = "有一次联网检索没有完成。";
const cited = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" })
  .format(new Date(artifactFixture.artifact.citations[0]!.snapshot!.captured_at));
const CLAIMS = ["High water at Liverpool was at 10.42. [1]", "The port log could not be read. [2]"];
const CITATIONS = [`[1] Liverpool tide table 1890（获取于 ${cited}）`, "[2] https://example.org/port：无法获取（读取失败）"];
const ARTIFACT = [RESEARCH_SYNTHESIS_SENTENCE, artifactFixture.artifact.summary, ...CLAIMS, ...CITATIONS];

const artifactOf = (runId: string) => runId.replace("-7001-", "-7002-");
const search = (outcome: string) => ({ kind: "search", query: "harbour log of 1890", outcome });
const advisory = { kind: "advisory", decision_id: id(0xd01), selected: true, text: ANSWER, continuation: { kind: "absent" } };
const request = (...outcomes: string[]) => ({ kind: "tool_request", decision_id: id(0xd02), calls: outcomes.map(search) });
const answer = { kind: "answer", decision_id: advisory.decision_id, text: ANSWER };
const memory = { kind: "memory_write", decision_id: id(0xd03), action: "create", memory_entry_id: id(0xd04),
  entry_type: "foreshadowing", title: "铜铃", current: true };
const research = (runId: string) => ({ kind: "research_artifact", decision_id: id(0xd05),
  research_artifact_id: artifactOf(runId) });
// A call of a request before the last one, with no known result.
const unknown = [{ ...UNKNOWN_CALL, decision_id: id(0xd06) }];

type Row = {
  name: string;
  run: { status: ShownRun["status"]; decision: object; stop_reason?: ShownRun["stop_reason"] };
  /** The results of the Run `runId`. */
  results?: (runId: string) => readonly object[];
  unknownCalls?: readonly object[];
  /** The shown lines of the turn below the question of the author, except the row of 复制. */
  current: readonly string[];
  history?: readonly string[];
  /** The text that the record of the history turn keeps for a Run with no results. */
  text?: string;
  /** The history turn is a stored record of a release before the Run Timeline. */
  stored?: true;
  /** The text of 复制 of the current turn. */
  copied?: string;
};
const working = { decision: { kind: "absent" }, current: [FOLDED, "正在思考…", ...STEPS] };
const ROWS: readonly Row[] = [
  { name: "works", run: { status: "claimed", decision: working.decision }, current: working.current },
  { name: "is paused", run: { status: "paused", decision: working.decision }, current: working.current },
  { name: "completed with an Artifact and answer",
    run: { status: "completed", decision: advisory }, results: (runId) => [research(runId), answer, memory],
    current: [WORK, ...ARTIFACT, ANSWER, "已记住：伏笔 · 铜铃"], history: [WORK, ...ARTIFACT, ANSWER, "已记住：伏笔 · 铜铃"],
    copied: [ARTIFACT[0], ARTIFACT[1], CLAIMS.map((line) => `• ${line}`).join("\n"),
      CITATIONS.map((line) => `• ${line}`).join("\n"), ANSWER].join("\n\n") },
  { name: "completed with only web searches", run: { status: "completed", decision: advisory },
    results: () => [answer], current: [WORK, ANSWER], history: [WORK, ANSWER], copied: ANSWER },
  { name: "was refused", run: { status: "refused", decision: { kind: "execution_refused", capability: "destination_refused" } },
    current: [WORK, DESTINATION_REFUSED_SENTENCE], history: [WORK, DESTINATION_REFUSED_SENTENCE],
    text: DESTINATION_REFUSED_SENTENCE },
  { name: "was cancelled", run: { status: "cancelled", decision: { kind: "absent" } },
    current: [WORK, CANCELLED_SENTENCE], history: [WORK, CANCELLED_SENTENCE] },
  { name: "stopped with no result", run: { status: "waiting", decision: { kind: "absent" } },
    current: [FOLDED, NO_RESULT_SENTENCE], history: [FOLDED, NO_RESULT_SENTENCE], text: NO_RESULT_SENTENCE },
  { name: "stopped with no result after its Tool calls", run: { status: "waiting", decision: request("settled") },
    current: [FOLDED, NO_RESULT_SENTENCE], history: [FOLDED, NO_RESULT_SENTENCE], text: NO_RESULT_SENTENCE },
  // The result stays, and one line names the cause of the end (#2825). A Run with an unknown outcome waits.
  ...([["completed", "not_sent", "后面的步骤没有完成：没有连上模型服务。"],
    ["waiting", "no_complete_answer", "后面的步骤没有完成：没有收到完整的回答。"],
    ["completed", "destination_refused", "后面的步骤没有完成：模型服务拒绝了请求。"],
    ["completed", "output_limit", "后面的步骤没有完成：超过了单次长度上限。"]] as const).map(([status, reason, line]): Row => {
    const shown = [status === "waiting" ? FOLDED : WORK, ...ARTIFACT, line];
    return { name: `has an Artifact and stopped by ${reason}`, run: { status, decision: { kind: "absent" }, stop_reason: reason },
      results: (runId) => [research(runId)], current: shown, history: shown };
  }),
  // The results are what the Run made, so a last step with no text is no failure of them.
  { name: "has an Artifact and used its steps",
    run: { status: "completed", decision: { kind: "absent" }, stop_reason: "step_limit" }, results: (runId) => [research(runId)],
    current: [WORK, ...ARTIFACT], history: [WORK, ...ARTIFACT] },
  { name: "was cancelled during unknown calls", run: { status: "cancelled", decision: request("unknown", "failed") },
    unknownCalls: [{ ...UNKNOWN_CALL, decision_id: id(0xd02) }],
    current: [WORK, FAILED_LINE, UNKNOWN_LINE, CANCELLED_SENTENCE],
    history: [WORK, FAILED_LINE, UNKNOWN_LINE, CANCELLED_SENTENCE], text: FAILED_LINE },
  { name: "completed after an unknown call", run: { status: "completed", decision: advisory },
    results: () => [answer], unknownCalls: unknown, current: [WORK, ANSWER, UNKNOWN_LINE],
    history: [WORK, ANSWER, UNKNOWN_LINE] },
  { name: "has an Artifact and an unknown call",
    run: { status: "completed", decision: advisory }, results: (runId) => [research(runId), answer], unknownCalls: unknown,
    current: [WORK, ARTIFACT[0]!, UNKNOWN_LINE, ...ARTIFACT.slice(1), ANSWER],
    history: [WORK, ARTIFACT[0]!, UNKNOWN_LINE, ...ARTIFACT.slice(1), ANSWER] },
  { name: "has a record of an earlier release", run: { status: "completed", decision: advisory },
    results: () => [answer], stored: true, text: ANSWER, current: [WORK, ANSWER], history: [FOLDED, ANSWER] },
];

it.each(ROWS)("shows the work, the plan, and the results of a Run that $name", async (row) => {
  const at = ROWS.indexOf(row);
  const [currentId, historyId] = [id(0xe00 + 2 * at), id(0xe01 + 2 * at)];
  const scope = { owner_user_id: OWNER, project_id: PROJECT };
  const timeline = toolUseTimeline(USES);
  // The Server gives the end time only for these statuses (0018_agent_run_ended_at.sql). A Run that works shows no
  // elapsed time in its first 15 s.
  const times = ["completed", "refused", "cancelled"].includes(row.run.status)
    ? { started_at: "2026-11-10T03:00:00.000Z", ended_at: "2026-11-10T03:01:12.000Z" }
    : { started_at: new Date().toISOString() };
  const run = (runId: string) => ({ ...agentRunFixture, project_scope: scope, run_id: runId, ...row.run, plan: PLAN, timeline,
    results: row.results?.(runId) ?? [], unknown_calls: row.unknownCalls ?? [], ...times });
  const { timeline: _, results: __, started_at: ___, ended_at: ____, ...old } = run(historyId) as Record<string, unknown>;
  const earlier = row.stored ? { ...old, tool_uses: USES } : run(historyId);
  const problem = () => jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "Not found." }, 404);

  const workspace = await openWorkspace((server) => {
    server.assistance = true;
    server.run = run(currentId);
    server.routes.set(`GET ${P}/agent-runs/${historyId}`, problem);
    for (const runId of [currentId, historyId]) {
      server.routes.set(`GET ${P}/research-artifacts/${artifactOf(runId)}`, () => jsonResponse({ ...artifactFixture,
        project_scope: scope, artifact: { ...artifactFixture.artifact, research_artifact_id: artifactOf(runId),
          lineage: { ...artifactFixture.artifact.lineage, run_id: runId } } }));
    }
    seedProseRequest({ scope, message: QUESTION, chapterId: CHAPTER, correlationId: id(0xdf0), idempotencyKey: id(0xdf1),
      runId: currentId, conversationId: agentRunFixture.conversation_id,
      history: row.history === undefined ? [] : [{ requestId: id(0xdf3), chapterId: CHAPTER,
        conversationId: agentRunFixture.conversation_id, runId: historyId, run: earlier, message: EARLIER_QUESTION,
        status: row.run.status, ...row.text === undefined ? {} : { result: row.text } }] });
  });
  const lines = (selector: string) => [...workspace.root.querySelector(selector)?.children ?? []]
    .flatMap((part) => part.matches(".assistant-turn-end") ? [...part.children] : [part])
    .filter((part) => !part.matches(".answer-actions"))
    .flatMap((part) => (part as HTMLElement).innerText.split("\n")).filter((line) => line.trim() !== "");
  const shown = () => ({ current: lines("[data-assistant-current-run]"),
    history: row.history && lines(`[data-assistant-history-run="${historyId}"]`) });
  const expected = { current: [QUESTION, ...row.current], history: row.history && [EARLIER_QUESTION, ...row.history] };
  await expect.poll(shown).toEqual(expected);
  await frames(3);
  expect(shown()).toEqual(expected);
  // The buttons of the turn are its folds, its memory line, and its row: none of them sends a message for the author.
  expect([...workspace.root.querySelectorAll<HTMLElement>("[data-assistant-current-run] button")].filter((button) =>
    button.closest(".assistant-work, .memory-line, .answer-actions") === null)).toEqual([]);

  if (row.copied !== undefined) {
    const copied: string[] = [];
    const write = vi.spyOn(navigator.clipboard, "writeText").mockImplementation(async (text) => { copied.push(text); });
    workspace.root.querySelector<HTMLButtonElement>("[data-assistant-current-run] [data-copy-answer]")!.click();
    await expect.poll(() => copied).toEqual([row.copied]);
    write.mockRestore();
  }
});
