import type {
  AgentRunResultInspect, GetAgentRunResponse, ProjectConversationRun,
  ProseChangeLocationInspect, ResearchArtifactInspect, SourceGapInspect, SourceGapReason, ToolCallInspect,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { memoryResult, usedEntries, writtenEntries } from "./memory-writes.ts";

/**
 * The data of a Run that the panel shows. A Run read has it, and each Run of a Conversation read has it, so the panel
 * shows an earlier Run of an opened Conversation with no Run read (ADR 0115).
 */
export type ShownRun = Pick<ProjectConversationRun, "run_id" | "status" | "decision"
  | "skill_uses" | "plan" | "unknown_create_successor" | "ended_at" | "timeline" | "unknown_calls">
  & { results?: AgentRunResultInspect[] | undefined; started_at?: string | undefined }
  & Partial<Pick<GetAgentRunResponse, "run_preview">>;

/** The sentence for a request whose result did not arrive. The author approved it (#2656). */
export const NO_RESULT_SENTENCE = "没有收到这次的结果，正文没有改动。请重新发送。";

/** The sentence of an old record: the Server gives no Run this refusal after #2656. The author approved it (#1132). */
export const PREVIOUS_REQUEST_UNRESOLVED_SENTENCE = "上一条请求还没有结果，请开始新对话。";

/** The sentence for a request that the author stopped. */
export const CANCELLED_SENTENCE = "任务已取消。";

/** The sentence for a request that the model destination refused. The author approved it (#1110). */
export const DESTINATION_REFUSED_SENTENCE = "模型服务拒绝了这次请求，正文没有改动。你可以重试，或继续手动写作。";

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
 * Run in progress, a Run that the Host refused, and a Run with no result. The panel shows the decision of such a Run,
 * and the Proposals of a Run in progress (`listedResults`). Memory writes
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
 * The results that the result list of the current turn shows: each result of a settled Run (`runResults`), and while
 * the Run works, its Proposals and its replacement, which the Run read gives in `results` from the read in which their call settles (issue
 * 2530). `undefined` when the list shows nothing.
 */
export function listedResults(run: ShownRun): readonly AgentRunResultInspect[] | undefined {
  if (settledRun(run)) return runResults(run);
  const proposals = (run.results ?? []).filter((result) => result.kind === "proposal" || result.kind === "replacement");
  return proposals.length > 0 ? proposals : undefined;
}

/**
 * Whether the `prose_change` Decision of `run` gives its Proposal in the current turn: only when the read has no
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
 * a completed Run with no result, for example a `finish` call with an empty answer (ADR 0111). A Run that opened a
 * suggestion or answered before it stopped keeps that result.
 */
export function stoppedWithoutResult(run: ShownRun): boolean {
  if (!settledRun(run) || run.status === "refused" || run.status === "cancelled") return false;
  return run.decision.kind === "absent" || (run.decision.kind === "tool_request" && run.status !== "completed");
}

/**
 * True when a new version of the turn would most likely get the same refusal: it was too long for the model, which only
 * a later compaction can change. The sentence of the refusal names the next step, a new conversation.
 */
export function refusesAgain(run: Pick<ShownRun, "decision">): boolean {
  return run.decision.kind === "execution_refused" && run.decision.capability === "conversation_too_long";
}

/**
 * The Work Notes of `run` by their place among the notes of the Run (issue 2524): the notes of its Run Timeline in
 * Timeline order, then the note of its Run Preview. The place is the key of the line of a note and of its pacing, so the
 * two stay when its call is stored (ADR 0172).
 */
export function runNotes(run: ShownRun): { stored: number; texts: string[] } {
  const stored = (run.timeline ?? []).flatMap((item) => item.kind === "work_note" ? [item.text] : []);
  const preview = settledRun(run) ? [] : run.run_preview?.work_notes ?? [];
  return { stored: stored.length, texts: [...stored, ...preview] };
}

/**
 * True when a text of the read `result` of a Run that works is new against the Run `before` that the panel showed: its
 * answer text, a change text, or a Work Note of its Run Preview at its place among the notes of the Run, or the answer of a
 * new Decision, which was the Work Note until then (ADR 0172). A text that `keptRun` keeps from an earlier read (a
 * decision) is not new, and a note that only went into the Run Timeline is not new.
 */
export function readTextGrew(result: GetAgentRunResponse, before: ShownRun | undefined): boolean {
  if (settledRun(result)) return false;
  const now = result.run_preview;
  const earlier = before?.run_id === result.run_id ? before : undefined;
  const was = earlier?.run_preview;
  const changed = (text: string | undefined, earlier: string | undefined) => (text ?? "") !== "" && text !== earlier;
  const notes = runNotes(result);
  const wasNotes = earlier === undefined ? [] : runNotes(earlier).texts;
  const newAnswer = earlier !== undefined && result.decision.kind === "advisory"
    && !(earlier.decision.kind === "advisory" && earlier.decision.decision_id === result.decision.decision_id);
  return newAnswer || changed(now?.answer_text, was?.answer_text)
    || (now?.change_texts ?? []).some((text, at) => changed(text, was?.change_texts?.[at]))
    || notes.texts.slice(notes.stored).some((text, at) => changed(text, wasNotes[notes.stored + at]));
}

/**
 * The place of the current answer of a Run, and the stored answer after which it started. `whole`: the answer text of the
 * Run Preview is complete, because it was the Work Note of an earlier read (ADR 0172).
 */
export type ShownAnswer = { readonly place: number; readonly after?: string; readonly whole: boolean };

/**
 * The current answer of the Run after the read `result`. A new answer starts when the panel shows a stored answer of the
 * Run and the read gives an answer text or another stored answer: a request after a Steering Input answers again. Its
 * text then starts at its first character, and the earlier answer keeps its own pace (issue 2524). The place goes up
 * one time for each new answer, and no place is of two Runs, because the pace key also has the Run. The text of a response
 * that ended with no call goes from the Work Notes to the answer, so it starts with the text of the note that is gone.
 */
export function nextAnswer(shown: ShownRun | undefined, answer: ShownAnswer, result: GetAgentRunResponse): ShownAnswer {
  const earlier = shown?.run_id === result.run_id ? shown : undefined;
  const text = result.run_preview?.answer_text ?? "";
  const note = earlier !== undefined && runNotes(result).texts.length < runNotes(earlier).texts.length
    ? earlier.run_preview?.work_notes?.at(-1) : undefined;
  const whole = text !== "" && ((note !== undefined && text.startsWith(note))
    || (answer.whole && text === earlier?.run_preview?.answer_text));
  const before = earlier?.decision.kind === "advisory" ? earlier.decision.decision_id : undefined;
  const again = before !== undefined && before !== answer.after
    && (text !== "" || (result.decision.kind === "advisory" && result.decision.decision_id !== before));
  return again ? { place: answer.place + 1, after: before, whole } : { ...answer, whole };
}

/**
 * The Run that the panel shows after the read `result`. A new request of the Run has no Decision yet, so while the Run
 * works, a read with no Decision keeps the Decision that the panel shows. The texts of the Run Preview are only those
 * of `result`, which gives the change texts and the answer text (ADR 0111).
 */
export function keptRun(shown: GetAgentRunResponse | undefined, result: GetAgentRunResponse): GetAgentRunResponse {
  if (shown === undefined || settledRun(result)) return result;
  const kept = { ...result,
    decision: shown.decision.kind !== "absent" && result.decision.kind === "absent" ? shown.decision : result.decision };
  const answer = result.run_preview?.answer_text || undefined;
  const changes = result.run_preview?.change_texts?.some((text) => text.length > 0)
    ? result.run_preview.change_texts : undefined;
  const notes = result.run_preview?.work_notes;
  if (answer === undefined && changes === undefined && notes === undefined) {
    delete kept.run_preview;
    return kept;
  }
  return { ...kept, run_preview: { ...answer === undefined ? {} : { answer_text: answer },
    ...changes === undefined ? {} : { change_texts: changes }, ...notes === undefined ? {} : { work_notes: notes } } };
}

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
