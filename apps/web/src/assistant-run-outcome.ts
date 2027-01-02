import type {
  AgentRunResultInspect, GetAgentRunResponse, ProjectConversationRun,
  ProseChangeLocationInspect, ResearchArtifactInspect, SourceGapInspect, SourceGapReason, StopReasonInspect, ToolCallInspect,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { memoryResult, usedEntries, writtenEntries } from "./memory-writes.ts";

/**
 * The data of a Run that the panel shows. A Run read has it, and each Run of a Conversation read has it, so the panel
 * shows an earlier Run of an opened Conversation with no Run read (ADR 0115).
 */
export type ShownRun = Pick<ProjectConversationRun, "run_id" | "status" | "decision"
  | "skill_uses" | "plan" | "unknown_create_successor" | "ended_at" | "stop_reason" | "timeline" | "unknown_calls">
  & { results?: AgentRunResultInspect[] | undefined; started_at?: string | undefined }
  & Partial<Pick<GetAgentRunResponse, "run_preview">>;

/** The sentence for a request with no result and no proved cause. The author approved it (#2656). */
export const NO_RESULT_SENTENCE = "没有收到这次的结果，正文没有改动。请重新发送。";

/** The sentence of an old record: the Server gives no Run this refusal after #2656. The author approved it (#1132). */
export const PREVIOUS_REQUEST_UNRESOLVED_SENTENCE = "上一条请求还没有结果，请开始新对话。";

/** The sentence for a request that the author stopped. */
export const CANCELLED_SENTENCE = "任务已取消。";

/** The sentence for a request that the model destination refused. The author approved it (#1110). */
export const DESTINATION_REFUSED_SENTENCE = "模型服务拒绝了这次请求，正文没有改动。你可以重试，或继续手动写作。";

/** The sentence of a Run with no result for each cause that the Server proves. The other causes are of a Subrun. */
export const STOP_SENTENCES = {
  not_sent: "没有连上模型服务，请求没有发出，正文没有改动。请稍后重新发送。",
  no_complete_answer: "请求已经发出，但没有收到完整的回答，正文没有改动。请重新发送。",
  destination_refused: DESTINATION_REFUSED_SENTENCE,
  output_limit: "这次的思考和回答超过了单次长度上限，没有写完，正文没有改动。请把要求拆小后重新发送。",
  step_limit: "步数已用完，没有给出回答，正文没有改动。请把要求拆小后重新发送。",
} satisfies Partial<Record<StopReasonInspect, string>>;

/** The short words of each cause, for a Subrun and for the steps after the results of a Run. */
export const STOP_WORDS: Record<StopReasonInspect, string> = {
  not_sent: "没有连上模型服务",
  no_complete_answer: "没有收到完整的回答",
  destination_refused: "模型服务拒绝了请求",
  output_limit: "超过了单次长度上限",
  step_limit: "步数已用完",
  no_text: "没有写出内容",
  too_long: "读的内容太多",
};

/** The state words of a Subrun with no conclusion: with its cause, when the Server proves one. */
export function noConclusion(reason: StopReasonInspect | undefined): string {
  return reason === undefined ? "没有结论" : `没有结论：${STOP_WORDS[reason]}`;
}

/** The sentence for a model service key that the Server does not have. */
export const NO_CREDENTIAL_SENTENCE = "没有可用的模型服务密钥，请求没有发出，正文没有改动。";

/** The sentence for a request that waited while the model settings changed. */
export const MODEL_SETTINGS_CHANGED_SENTENCE = "等待期间模型设置有了更新，请求没有发出，正文没有改动。请重新发送。";

/** The sentence for a conversation that is too long for the model (ADR 0056). */
export const CONVERSATION_TOO_LONG_SENTENCE = "这段对话已经太长，请开始一个新对话。你可以继续手动写作。";

/** The sentence for a research request that no Tool could execute now: the Project does not enable the research
 * Tool now, or its Registration is not available now (#1426). */
export const RESEARCH_TOOL_UNAVAILABLE_SENTENCE = "联网检索现在不可用，正文没有改动。你可以重试，或继续手动写作。";

/** The line of a research call that did not give a result (ADR 0040). */
const TOOL_CALL_FAILED_SENTENCE = "有一次联网检索没有完成。";

/**
 * One line for each failed call (also a refused one) of a function request, with no identifier (ADR 0040), or
 * `undefined` when no call failed. A dispatched or a settled call is a step of the Run Timeline (issue 2524), and
 * `unknownCallLines` gives the line of a call with an unknown outcome.
 */
export function failedCallLines(calls: readonly ToolCallInspect[]): string | undefined {
  const lines = calls.filter((call) => call.outcome === "failed").map(() => TOOL_CALL_FAILED_SENTENCE);
  return lines.length === 0 ? undefined : lines.join("\n");
}

/** One line for each research call of `run` with an unknown outcome. The call may have run (ADR 0086). The pages that
 * the Run read are in its work. */
export function unknownCallLines(run: ShownRun): string[] {
  return (run.unknown_calls ?? []).map(({ call }) => call.kind === "search"
    ? `可能已联网搜索，但没有收到结果：${call.query}`
    : `可能已阅读，但没有收到结果：${call.urls.join("、")}`);
}

/** The words for a requested page that StoryOS could not capture (ADR 0040). */
const SOURCE_NOT_AVAILABLE = "无法获取";

/** The reason words of a Source Gap. */
const gapReasons: Record<SourceGapReason, string> = {
  failed: "读取失败",
  empty: "网页没有文字",
  missing: "检索结果中没有这个网页",
  unattributed: "无法确认内容来自这个网页",
};

/** The line of a page that is not available: its URL, "not available", and the reason (ADR 0040). */
function gapLine(gap: SourceGapInspect): string {
  return `${gap.locator}：${SOURCE_NOT_AVAILABLE}（${gapReasons[gap.reason]}）`;
}

/** The result sentence of a research synthesis. The claims and their sources follow it. */
export const RESEARCH_SYNTHESIS_SENTENCE = "研究结果如下。每条结论后的编号对应下方的来源。";

/** True when the read of `location` gave no decision of its change: the change can have a candidate in the manuscript. */
export const isOpenChange = ({ outcome, current }: ProseChangeLocationInspect): boolean => outcome.kind !== "refused"
  && (current === null || (current.closure === "open" && current.resolution === "pending" && current.reservation_state === "unresolved"));

/** The result sentence of a Proposal: the count of its Chapters and of its changes, or a sentence with no count. */
export function proposalSentence(locations: readonly ProseChangeLocationInspect[]): string {
  // A refused location has no Proposal, so the count leaves it out (issue 2527).
  const changed = locations.filter(location => location.outcome.kind !== "refused");
  return changed.length > 0
    ? `这次修改涉及 ${new Set(changed.map(location => location.chapter_id)).size} 个章节、${changed.length} 处文字，具体建议在下方。`
    : "本次修改建议已生成，可以在正文中查看。";
}

/**
 * Each result of a settled Run in the order in which the model made them (ADR 0091). `undefined` for a
 * Run in progress, a Run that the Host refused, and a Run with no result. The panel shows the decision of such a Run
 * after it settled. Memory writes
 * that leave no place in the memory line, as a create and a delete of one entry, are no result (ADR 0130). A Memory use
 * is a result of the memory line (ADR 0131).
 */
export function runResults(run: ShownRun): readonly AgentRunResultInspect[] | undefined {
  const results = run.results ?? [];
  const shown = results.some((result) => !memoryResult(result)) || writtenEntries(results).length > 0
    || usedEntries(results).length > 0;
  return settledRun(run) && run.decision.kind !== "execution_refused" && shown ? results : undefined;
}

/**
 * The answers of a settled Run: its answer results, or the text of its Decision for a completed Run with no result and
 * for a stored record with no `results`. The Run Timeline gives the texts of a Run with another end (ADR 0177).
 */
export function answerTexts(run: ShownRun): string[] {
  const results = runResults(run);
  if (results !== undefined) return results.flatMap((result) => result.kind === "answer" ? [result.text] : []);
  const read = run.status === "completed" || (settledRun(run) && run.results === undefined);
  return read && run.decision.kind === "advisory" ? [run.decision.text] : [];
}

/**
 * Whether the `prose_change` Decision of `run` gives its Proposal: only when the read has no
 * `results`, because `results` gives each Proposal of the Run (issue 2530). A record of an earlier release has no
 * `results`.
 */
export function decisionProposal(run: ShownRun):
  run is ShownRun & { decision: Extract<ShownRun["decision"], { kind: "prose_change" }> } {
  return run.decision.kind === "prose_change" && run.results === undefined;
}

/** The text of one Research Artifact with no identifier (ADR 0040, ADR 0087): each claim with the
 * numbers of its citations, and each numbered citation as the title or URL of its Snapshot with
 * the capture time, or as the URL of its Gap with "not available" and the reason. */
export function researchArtifactLines(artifact: ResearchArtifactInspect): { claims: string[]; citations: string[] } {
  const time = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" });
  return {
    claims: artifact.claims.map(claim => `${claim.text} ${claim.citations.map(number => `[${number}]`).join("")}`),
    citations: artifact.citations.map((citation, index) => citation.kind === "snapshot"
      ? `[${index + 1}] ${citation.snapshot.title ?? citation.snapshot.locator}（获取于 ${time.format(new Date(citation.snapshot.captured_at))}）`
      : `[${index + 1}] ${gapLine(citation.gap)}`),
  };
}

/**
 * A Run that changes no more by itself: it ended, it waits with an unknown outcome, or its recovery paused. The Server
 * has the same rule for the watch (`works_no_more`) and for the next message (`live_run`). A Decision of an earlier step
 * of the Run does not change it.
 */
export function settledRun(run: Pick<ShownRun, "status" | "unknown_create_successor">): boolean {
  switch (run.status) {
    case "completed": case "refused": case "cancelled": case "waiting":
      return true;
    case "paused":
      return run.unknown_create_successor.kind === "present" && (run.unknown_create_successor.pause_reason ?? "") !== "";
    case "queued": case "claimed":
      return false;
  }
}

/**
 * A settled Run with no answer: one that stopped by itself with no Decision or with Tool calls as its last Decision, or
 * a completed Run with no result, for example one whose last RunStep gave no text (ADR 0111). A Run that opened a
 * suggestion or answered before it stopped keeps that result.
 */
export function stoppedWithoutResult(run: ShownRun): boolean {
  if (!settledRun(run) || run.status === "refused" || run.status === "cancelled") return false;
  return run.decision.kind === "absent" || (run.decision.kind === "tool_request" && run.status !== "completed");
}

/** The sentence of a Run that `stoppedWithoutResult`. A record of an earlier release has no cause. */
export function stopSentence({ stop_reason: reason }: ShownRun): string {
  const sentences: Partial<Record<StopReasonInspect, string>> = STOP_SENTENCES;
  return (reason === undefined ? undefined : sentences[reason]) ?? NO_RESULT_SENTENCE;
}

/**
 * The line below the results of a Run whose last request failed, or `undefined`. A Run with results that used its steps
 * has no such line: the results are what it made.
 */
export function unfinishedLine(run: ShownRun): string | undefined {
  const reason = run.stop_reason;
  return reason === undefined || !["not_sent", "no_complete_answer", "destination_refused", "output_limit"].includes(reason)
    ? undefined : `后面的步骤没有完成：${STOP_WORDS[reason]}。`;
}

/**
 * True when a new version of the turn would most likely get the same refusal: it was too long for the model, which only
 * a later compaction can change. The sentence of the refusal names the next step, a new conversation.
 */
export function refusesAgain(run: Pick<ShownRun, "decision">): boolean {
  return run.decision.kind === "execution_refused" && run.decision.capability === "conversation_too_long";
}

/**
 * The Run that the panel shows after the read `result`. A new request of the Run has no Decision yet, so while the Run
 * works, a read with no Decision keeps the one that the panel shows, for the line of its failed calls.
 */
export function keptRun(shown: GetAgentRunResponse | undefined, result: GetAgentRunResponse): GetAgentRunResponse {
  return shown === undefined || settledRun(result) || result.decision.kind !== "absent" ? result
    : { ...result, decision: shown.decision };
}

/** True when a settled Run shows a text or a result that 复制 copies: an answer, or a Kept Text (ADR 0177). */
export const copyable = (run: ShownRun): boolean => answered(run)
  || (settledRun(run) && run.timeline?.some((item) => item.kind === "kept_text") === true);

/**
 * True when a settled Run shows an answer: a result, or the text of its decision. A Run with only steps, a failure
 * sentence, or the sentence of a Run with no result has no answer.
 */
export function answered(run: ShownRun): boolean {
  if (!settledRun(run)) return false;
  // The memory line of a Run with only Memory writes and uses is no answer (ADR 0130).
  if (runResults(run)?.some((result) => !memoryResult(result)) === true) return true;
  if (stoppedWithoutResult(run)) return false;
  switch (run.decision.kind) {
    case "advisory":
      return run.decision.text.trim() !== "";
    case "prose_change":
    case "research_synthesis":
      return true;
    default:
      return false;
  }
}
