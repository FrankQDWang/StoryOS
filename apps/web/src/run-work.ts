import type {
  AgentRunResultInspect, AgentRunSteeringInspect, RunTimelineItemInspect, SubrunEntryInspect, ToolUseInspect,
  WebSourceInspect,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { answerTexts, noConclusion, settledRun, type ShownRun } from "./assistant-run-outcome.ts";
import { shownPreview } from "./assistant-run-preview.ts";
import { memoryResult, usedEntries } from "./memory-writes.ts";

/** One step of the work of a Run: a Tool Use or a Subrun entry. `key` stays the same for the step at each read. */
export type WorkStep =
  | { kind: "tool_use"; key: string; use: ToolUseInspect }
  | { kind: "subrun"; key: string; subrun: SubrunEntryInspect };

/**
 * The text of one response of the model. `key` has its place among the texts of the Run: a response gives one text, so
 * the text keeps its line and its pace from its first character to the end (ADR 0177). `form`: a Work Note, a text that
 * grows, a Kept Text, or the answer.
 */
export type RunText = { kind: "text"; key: string; text: string; form: "note" | "growing" | "kept" | "answer" };

/**
 * The steps of one group, and `items`, its steps with the Work Notes among them. `key` is the key of its first step.
 * `keys` has the key of each group that the texts and the cards made of it while the Run worked, so the group after the
 * end is open when one of them was open.
 */
export type WorkGroup = { key: string; keys: string[]; steps: WorkStep[]; items: (WorkStep | RunText)[] };

/** A result of a Run that has a card, at the place of its call, or with its text. */
export type CardResult = Exclude<AgentRunResultInspect, { kind: "memory_write" | "memory_use" | "answer" }>;

/** A part of a turn below the message of the author, in the order of the page. */
export type TurnPart = { kind: "group"; group: WorkGroup } | { kind: "input"; input: AgentRunSteeringInspect }
  | RunText | { kind: "card"; key: string; result: CardResult } | { kind: "change"; texts: readonly string[] };

/** The state words of a Subrun entry. */
function subrunStateWords({ state, stop_reason: reason }: SubrunEntryInspect): string {
  switch (state) {
    case "working": return "进行中";
    case "completed": return "已完成";
    case "no_result": return noConclusion(reason);
    case "stopped": return "已停止";
  }
}

/** The parsed address `url`, or `undefined` when it is not valid. */
function parsed(url: string): URL | undefined {
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
}

/** The host of each URL of a `web_fetch` call. A URL with no host is its own host. */
function hosts(urls: readonly string[]): string {
  return urls.map((url) => parsed(url)?.host || url).join("、");
}

/** The words of a search by meaning that ended: with no search by meaning, the words that the search used. */
function meaningSearchWords({ question, exact_terms: terms }: Extract<ToolUseInspect, { kind: "hybrid_search" }>): string {
  if (terms === undefined) return `按意思搜索了「${question}」`;
  return terms.length === 0 ? `没能按意思搜索「${question}」` : `没能按意思搜索，只按词搜索了「${terms.join("、")}」`;
}

/** The words of a Tool Use: the present words while it works, and the past words when it is done. */
function toolUseWords(use: ToolUseInspect): string {
  const working = use.state === "working";
  switch (use.kind) {
    case "chapter_read":
      return working ? use.number === undefined ? "正在读一章" : `正在读第 ${use.number} 章` : `读了「${use.title ?? ""}」`;
    case "keyword_search":
      return working ? `正在全书搜索「${use.query}」` : `在全书中搜索了「${use.query}」（${use.matches ?? 0} 处）`;
    case "hybrid_search":
      return working ? `正在按意思搜索「${use.question}」`
        : `${meaningSearchWords(use)}（${use.passages ?? 0} 处）`;
    case "memory_read":
      return working ? "正在查看记忆" : `查看了记忆「${use.title ?? ""}」`;
    case "memory_search":
      return working ? `正在检索记忆「${use.query}」` : `检索了记忆「${use.query}」（${use.entries ?? 0} 条）`;
    case "skill_load":
      return working ? `正在使用技能「${use.skill}」` : `用了技能「${use.skill}」`;
    case "web_search":
      return working ? `正在网上搜索「${use.query}」` : `网上搜索了「${use.query}」`;
    case "web_fetch":
      return working ? `正在打开网页「${hosts(use.urls)}」` : `打开了网页「${hosts(use.urls)}」`;
    case "change_proposal":
      return working ? "正在写修改建议" : "写了修改建议";
    case "research_result":
      return working ? "正在整理研究结果" : "整理了研究结果";
  }
}

/**
 * The chip of a search result of a web search step: the host of its address with no `www.` as the site name, and its
 * title. An address with no host is its own site name. The address comes from a search result, so only an `http` or
 * `https` address is the link of the chip.
 */
export function sourceChip(source: WebSourceInspect): { site: string; title: string | undefined; href?: string } {
  const address = parsed(source.url);
  const linked = address !== undefined && ["http:", "https:"].includes(address.protocol);
  return { site: address?.host.replace(/^www\./, "") || source.url, title: source.title,
    ...(linked ? { href: address.href } : {}) };
}

/** The search results of a done web search step, when it has one or more. The step then opens to its chips. */
export function stepSources(step: WorkStep): readonly WebSourceInspect[] {
  return step.kind === "tool_use" && step.use.kind === "web_search" && step.use.state === "done"
    ? step.use.sources ?? [] : [];
}

/** The line of a step in an open group, and the state words of a Subrun entry. */
export function stepLine(step: WorkStep): { text: string; state?: string } {
  return step.kind === "tool_use" ? { text: toolUseWords(step.use) }
    : { text: `子任务：${step.subrun.title}`, state: subrunStateWords(step.subrun) };
}

/** The words of the live line for a step that works. */
export function liveWords(step: WorkStep): string {
  return step.kind === "tool_use" ? `${toolUseWords(step.use)}…` : `正在做子任务「${step.subrun.title}」…`;
}

function works(step: WorkStep): boolean {
  return step.kind === "tool_use" ? step.use.state === "working" : step.subrun.state === "working";
}

/** The newest step of `group` that works, or `undefined`. */
export function workingStep(group: WorkGroup): WorkStep | undefined {
  return [...group.steps].reverse().find(works);
}

const isStep = (part: { kind: string }): part is WorkStep => part.kind === "tool_use" || part.kind === "subrun";

/** The steps of `run`, the newest one first. A step of a kind that this client does not know is no step. */
export const newestSteps = (run: ShownRun): WorkStep[] => timelineParts(run, (name) => name).filter(isStep).reverse();

/** The newest step of `run` that works, or `undefined`. */
export const newestWorkingStep = (run: ShownRun): WorkStep | undefined => newestSteps(run).find(works);

/** A step of the Run Timeline, a text, or a Steering Input. */
type TimelinePart = WorkStep | RunText | { kind: "input"; input: AgentRunSteeringInspect };

const textAt = (place: number, text: string, form: RunText["form"]): RunText =>
  ({ kind: "text", key: `text:${place}`, text, form });

/** Each kind of Tool Use that this client shows. */
const TOOL_USE_KINDS: Record<ToolUseInspect["kind"], true> = {
  chapter_read: true, keyword_search: true, hybrid_search: true, memory_read: true, memory_search: true,
  skill_load: true, web_search: true, web_fetch: true, change_proposal: true, research_result: true,
};
const known = (use: ToolUseInspect) => Object.hasOwn(TOOL_USE_KINDS, use.kind);

/** A record that this browser stored from a read before the Run Timeline. It has the lists of that read. */
type OldStoredRun = ShownRun & {
  tool_uses?: ToolUseInspect[]; subruns?: SubrunEntryInspect[]; steering_inputs?: AgentRunSteeringInspect[];
};

/**
 * The steps, the texts, and the Steering Inputs of the Run Timeline of `run`. A stored record from before the Run
 * Timeline gives its Tool Uses, then its Subruns, then its Steering Inputs at the end of the work, because it has no
 * place for them, until the read of the Run again (`readOldRuns`), also when that read fails (issue 2524).
 */
function timelineParts(run: ShownRun, skillName: (name: string) => string): TimelinePart[] {
  // A Skill load shows the name of the Skill for the author (issue 2524).
  const shownUse = (use: ToolUseInspect): ToolUseInspect =>
    use.kind === "skill_load" ? { ...use, skill: skillName(use.skill) } : use;
  if (run.timeline === undefined) {
    const old: OldStoredRun = run;
    return [
      ...(old.tool_uses ?? []).flatMap((use, index): WorkStep[] =>
        known(use) ? [{ kind: "tool_use", key: `tool-use:${index}`, use: shownUse(use) }] : []),
      ...(old.subruns ?? []).map((subrun): WorkStep => ({ kind: "subrun", key: subrun.subrun_id, subrun })),
      ...(old.steering_inputs ?? []).map((input): TimelinePart => ({ kind: "input", input })),
    ];
  }
  let texts = 0;
  // A Server of a later release can give a kind that this client does not know. Such an item shows no line.
  return run.timeline.flatMap((item: RunTimelineItemInspect): TimelinePart[] => {
    switch (item.kind) {
      case "tool_use":
        return known(item.tool_use) ? [{ kind: "tool_use", key: item.tool_call_id, use: shownUse(item.tool_use) }] : [];
      case "subrun": return [{ kind: "subrun", key: item.subrun.subrun_id, subrun: item.subrun }];
      case "steering_input": return [{ kind: "input", input: item.steering_input }];
      case "work_note": return [textAt(texts++, item.text, "note")];
      case "kept_text": return [textAt(texts++, item.text, "kept")];
      default: return [];
    }
  });
}

type Card = Extract<TurnPart, { kind: "card" }>;

/** The key of `result`. Two results of one Run can have one Proposal, because a revision keeps the `proposal_id`. */
function cardOf(result: CardResult): Card {
  const key = result.kind === "proposal" ? `proposal:${result.decision_id}`
    : result.kind === "replacement" ? `replacement:${result.tool_call_id}` : `research:${result.research_artifact_id}`;
  return { kind: "card", key, result };
}

/** The cards of `run` in the order of the model. A Research Artifact has its card from the end of the Run. */
function cardsOf(run: ShownRun): Card[] {
  const settled = settledRun(run);
  return (run.results ?? []).filter((result): result is CardResult => !memoryResult(result) && result.kind !== "answer"
    && (settled || result.kind !== "research_artifact")).map(cardOf);
}

/** Each card after the item of its call. A card with no such item comes after the last item that a RunStep read. */
function withCards(parts: readonly TimelinePart[], cards: readonly Card[]): (TimelinePart | Card)[] {
  const calls = new Set(parts.filter(isStep).map((part) => part.key));
  const placed = parts.flatMap((part) => [part, ...isStep(part)
    ? cards.filter((card) => card.result.tool_call_id === part.key) : []]);
  return [...placed, ...cards.filter((card) => !calls.has(card.result.tool_call_id))];
}

/**
 * The parts of the turn of `run` from its Run Timeline, its results, and its Run Preview (the UI standards give the
 * order). After the Run settles, the steps and the Work Notes of each segment are one group above its cards and its
 * texts, a group has only its done Tool Uses, and the read of an entry that the answer used is in the memory line
 * (ADR 0131). A Skill load has the name `skillName` of its Skill. With `asEnded`, the work of a Run after 停止 is as
 * after its end.
 */
export function turnParts(run: ShownRun, skillName: (name: string) => string, asEnded = false): TurnPart[] {
  const ended = settledRun(run);
  const folds = asEnded || ended;
  const used = new Set(folds ? usedEntries(run.results ?? []).map((entry) => entry.memoryEntryId) : []);
  const shown = (step: WorkStep) => !folds || step.kind !== "tool_use" || (step.use.state === "done"
    && !(step.use.kind === "memory_read" && step.use.memory_entry_id !== undefined && used.has(step.use.memory_entry_id)));
  const timeline = timelineParts(run, skillName);
  // The Run Preview is of a RunStep that did not read the inputs at the end of the Run Timeline. The Conversation read
  // does not tell which RunStep read an input, and a settled Run has no Run Preview.
  const unread = ended ? -1 : timeline.findIndex((part) => part.kind === "input" && part.input.input_snapshot_id === undefined);
  const read = unread === -1 ? timeline.length : unread;
  let texts = timeline.filter((part) => part.kind === "text").length;
  const preview = shownPreview(run);
  const now: (RunText | Extract<TurnPart, { kind: "change" }>)[] = [
    ...(preview?.texts ?? []).map((text) => textAt(texts++, text, "growing")),
    ...folds || preview === undefined || preview.changes.length === 0 ? []
      : [{ kind: "change" as const, texts: preview.changes }],
  ];
  const answers = answerTexts(run).map((text) => textAt(texts++, text, "answer"));
  const items = [...withCards(timeline.slice(0, read), cardsOf(run)), ...now, ...timeline.slice(read), ...answers];

  const parts: TurnPart[] = [];
  let segment: Exclude<(typeof items)[number], { kind: "input" }>[] = [];
  const close = () => {
    // A group is the steps with no text and no card between them.
    const groups: WorkStep[][] = [];
    const inOrder: TurnPart[] = [];
    const last: RunText[] = [];
    let steps: WorkStep[] | undefined;
    for (const part of segment) {
      // A Kept Text of a response with calls comes after the cards of these calls, as an answer does.
      if (part.kind === "text" && part.form === "kept") last.push(part);
      else if (!isStep(part)) {
        steps = undefined;
        inOrder.push(part);
      } else if (steps === undefined) {
        steps = [part];
        groups.push(steps);
        if (!folds) inOrder.push({ kind: "group", group: { key: part.key, keys: [part.key], steps, items: steps } });
      } else steps.push(part);
    }
    const left = segment.filter((part): part is WorkStep | RunText =>
      isStep(part) ? shown(part) : part.kind === "text" && part.form === "note");
    const leftSteps = left.filter(isStep);
    if (folds && leftSteps.length > 0) {
      const keys = groups.map((group) => group[0]!.key);
      parts.push({ kind: "group", group: { key: keys[0]!, keys, steps: leftSteps, items: left } },
        ...inOrder.filter((part) => part.kind !== "text" || part.form !== "note"), ...last);
    } else parts.push(...inOrder, ...last);
    segment = [];
  };
  for (const part of items) {
    if (part.kind === "input") {
      close();
      parts.push(part);
      continue;
    }
    // The end of the Run after 停止 stops its Subruns.
    segment.push(folds && !ended && part.kind === "subrun" && part.subrun.state === "working"
      ? { ...part, subrun: { ...part.subrun, state: "stopped" } } : part);
  }
  close();
  return parts;
}

/**
 * The folded line of a group: the counts of its Chapter reads and of its searches of the manuscript, of the Memory, and
 * of the web, else that it wrote a change, else the count of its steps.
 */
export function groupLabel(group: WorkGroup): string {
  let chapters = 0;
  let searches = 0;
  for (const step of group.steps) {
    if (step.kind !== "tool_use") continue;
    if (step.use.kind === "chapter_read") chapters += 1;
    if (["keyword_search", "hybrid_search", "memory_search", "web_search"].includes(step.use.kind)) searches += 1;
  }
  const parts = [...chapters > 0 ? [`读了 ${chapters} 章`] : [], ...searches > 0 ? [`搜索了 ${searches} 次`] : []];
  if (parts.length > 0) return parts.join(" · ");
  return group.steps.some((step) => step.kind === "tool_use" && step.use.kind === "change_proposal") ? "写了修改建议"
    : `做了 ${group.steps.length} 步`;
}

/** The time from `start` to `end`, for example `1 分 12 秒`. None below `from` seconds. */
function timeBetween(start: string, end: number, from = 0): string | undefined {
  const seconds = Math.round((end - Date.parse(start)) / 1000);
  if (!Number.isFinite(seconds) || seconds < from) return undefined;
  const minutes = Math.floor(seconds / 60);
  return minutes === 0 ? `${seconds} 秒` : `${minutes} 分 ${seconds % 60} 秒`;
}

/**
 * The time of the work: from the stored start of the Run to its stored end, for example `用时 1 分 12 秒`. A Run with
 * no stored end has none.
 */
export function workTime(run: ShownRun): string | undefined {
  if (run.started_at === undefined || run.ended_at === undefined) return undefined;
  const time = timeBetween(run.started_at, Date.parse(run.ended_at));
  return time === undefined ? undefined : `用时 ${time}`;
}

/** The time of the live line at `now`, from 15 seconds after the start of the Run. */
export const liveTime = (startedAt: string, now: number): string | undefined => timeBetween(startedAt, now, 15);
