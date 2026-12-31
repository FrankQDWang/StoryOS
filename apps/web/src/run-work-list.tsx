import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import type {
  AgentRunSteeringInspect, SkillCatalogEntry, ToolUseInspect,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";

import { InkedText } from "./answer-text.tsx";
import { runNotes, settledRun, type ShownRun } from "./assistant-run-outcome.ts";
import { shownPreview } from "./assistant-run-preview.ts";
import { usePacedText } from "./paced-text.ts";
import {
  groupLabel, liveTime, liveWords, sourceChip, stepLine, stepSources, workParts, workingStep, workTime, type WorkGroup,
  type WorkNote, type WorkPart, type WorkStep,
} from "./run-work.ts";
import { shownSkillName } from "./skill-selection.ts";
import { SubrunDrawer, type RunAnswers } from "./subrun-drawer.tsx";
import {
  ChapterSymbol, FoldSymbol, GlobeSymbol, MemorySymbol, RenameSymbol, SearchSymbol, SkillSymbol, TextLinesSymbol,
  WindowSymbol,
} from "./ui-symbols.tsx";
import type { AssistantContext } from "./writing-assistant-panel.tsx";

/** The words of the live line when no step works and no text grows. */
const PROCESSING_WORDS = "正在处理…";
const STOPPING_WORDS = "正在停止…";

/**
 * The symbol of the kind of a step of a Run, 14 px: a page for a Chapter read, the magnifier for a search of the
 * manuscript or of the Memory, the bookmark for a Memory read, the spark for a Skill, a globe for a web search, a
 * window for a web page, a pen for a change, and lines of text for a research result.
 */
function StepSymbol({ kind }: { kind: ToolUseInspect["kind"] }) {
  switch (kind) {
    case "chapter_read": return <ChapterSymbol size={14} />;
    case "keyword_search": case "hybrid_search": case "memory_search": return <SearchSymbol size={14} />;
    case "memory_read": return <MemorySymbol size={14} />;
    case "skill_load": return <SkillSymbol size={14} />;
    case "web_search": return <GlobeSymbol size={14} />;
    case "web_fetch": return <WindowSymbol size={14} />;
    case "change_proposal": return <RenameSymbol size={14} />;
    case "research_result": return <TextLinesSymbol size={14} />;
  }
}

/** The symbol of a step: the symbol of the kind of a Tool Use, or the mark of a Subrun with its state. */
function StepMark({ step }: { step: WorkStep }) {
  return <span className="work-symbol">
    {step.kind === "tool_use" ? <StepSymbol kind={step.use.kind} />
      : <span className="assistant-subrun-mark" data-subrun-state={step.subrun.state} />}
  </span>;
}

/** The time since the start of the Run. A screen reader does not read it. */
function LiveTime({ startedAt }: { startedAt: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const start = Date.parse(startedAt);
    if (!Number.isFinite(start)) return;
    let timer: ReturnType<typeof setTimeout>;
    // The shown second changes at each half second after the start, because the time is rounded.
    const wait = () => {
      const past = (Date.now() - start + 500) % 1000;
      timer = setTimeout(() => {
        setNow(Date.now());
        wait();
      }, 1000 - (past < 0 ? past + 1000 : past));
    };
    wait();
    return () => clearTimeout(timer);
  }, [startedAt]);
  return <span className="work-time" data-work-time="" aria-hidden="true">{liveTime(startedAt, now)}</span>;
}

/**
 * The live line: the symbol of the step that works and its present words, or `正在处理…`, with the shimmer. With
 * `startedAt`, the start of the Run, it shows the time.
 */
function LiveText({ step, startedAt, words = PROCESSING_WORDS }: { step: WorkStep | undefined; startedAt: string | undefined;
  words?: string }) {
  return <>
    {step === undefined ? null : <StepMark step={step} />}
    <span className="work-text">{step === undefined ? words : liveWords(step)}</span>
    {startedAt === undefined ? null : <LiveTime key={startedAt} startedAt={startedAt} />}
  </>;
}

/** The live line `正在处理…`, or `正在停止…` from 停止 of a Run to its end. */
export function ProcessingLine({ startedAt, stopping = false }: { startedAt: string | undefined; stopping?: boolean }) {
  return <p className="work-live" data-assistant-run-status=""><LiveText step={undefined} startedAt={startedAt}
    {...stopping ? { words: STOPPING_WORDS } : {}} /></p>;
}

/** Shows after `LONG_SAVE_MS` with no answer of the Server to a send. The page goes on with its tries. */
const NO_CONNECTION_SENTENCE = "暂时连不上，连上后会自动发出。";

/**
 * In the place of `ProcessingLine`: the send waits for the save of a text (issue 2634), or for the network. `status`: in
 * the place of the status of a steering input.
 */
export function SendWaitsLine({ connection = false, status = false }: { connection?: boolean; status?: boolean }) {
  return <p className="work-live" {...status ? { role: "status" } : { "data-assistant-run-status": "" }}>
    {connection ? NO_CONNECTION_SENTENCE : "正文还没保存好，保存后会自动发出。"}</p>;
}

function SourcesLine({ step, text, open, onToggle }: { step: WorkStep; text: string; open: boolean; onToggle: () => void }) {
  const list = useId();
  return <li className="work-step-opens" data-tool-use-state="done">
    <button type="button" aria-expanded={open} aria-controls={list} data-step-key={step.key} onClick={onToggle}>
      <StepMark step={step} /><span className="work-text">{text}</span><FoldSymbol />
    </button>
    <ul id={list} className="work-sources" aria-label="来源" data-sources-of={step.key} hidden={!open}>
      {stepSources(step).map((source, index) => {
        const chip = sourceChip(source);
        const words = <><span>{chip.site}</span>{chip.title === undefined ? null : <span>{chip.title}</span>}</>;
        return <li key={index}>
          {chip.href === undefined ? <span className="work-source">{words}</span>
            : <a className="work-source" href={chip.href} target="_blank" rel="noopener noreferrer">{words}</a>}
        </li>;
      })}
    </ul>
  </li>;
}

/**
 * The selector of the control `element` of the work in the next render: the line of its group, a step with sources, a
 * link of a source by its step and its place, or a Subrun line. When the groups of a Run join at its end, a group after
 * the first is a new element. The line of the change that the model writes goes when its call is resolved, and then the
 * line of the last group is the control, if the work has a group. When the selector finds more than one control, the last one is the control.
 */
function controlOf(element: HTMLElement): string | undefined {
  const sources = element.closest<HTMLElement>("[data-sources-of]");
  if (sources !== null && element.parentElement !== null) {
    const place = [...sources.children].indexOf(element.parentElement) + 1;
    return `[data-sources-of="${CSS.escape(sources.dataset.sourcesOf!)}"] > :nth-child(${place}) > a`;
  }
  const { groupKeys, stepKey, assistantSubrun, runPreviewNotice } = element.dataset;
  if (runPreviewNotice !== undefined) return "[data-group-keys]";
  if (groupKeys !== undefined) return `[data-group-keys~="${CSS.escape(groupKeys.split(" ")[0]!)}"]`;
  if (stepKey !== undefined) return `[data-step-key="${CSS.escape(stepKey)}"]`;
  return assistantSubrun === undefined ? undefined : `[data-assistant-subrun="${CSS.escape(assistantSubrun)}"]`;
}

/** The pacing of a Work Note: its key, the Run of the key, and `ended` when the note is complete. */
type NotePace = { key: string; group: string; ended: boolean };

/** A Work Note, paced as the answer text. */
function NoteLine({ element: Line, text, pace }: { element: "p" | "li"; text: string; pace: NotePace }) {
  const shown = usePacedText(pace.key, text, text.length, pace.ended, pace.group);
  return <Line className="work-say" data-work-note="" aria-busy={shown.busy ? true : undefined}>
    <InkedText text={text} shown={shown} />
  </Line>;
}

/** The step of a change that the model writes, for its live line. */
const WRITING_CHANGE: WorkStep = { kind: "tool_use", key: "change", use: { kind: "change_proposal", state: "working" } };

function ChangeText({ text, paceKey, group }: { text: string; paceKey: string; group: string }) {
  const shown = usePacedText(paceKey, text, text.length, false, group);
  return <li className="work-say" data-run-preview-change="" aria-busy="true"><InkedText text={text} shown={shown} /></li>;
}

/**
 * The live line of the change that the model writes (ADR 0109). It is closed at first, and a click opens and closes the
 * change texts, one paragraph for each text. They are not a Proposal: they have no Accept, no Reject, and no link, and
 * the manuscript does not change. A closed line keeps its texts, so they grow at their pace while it is
 * closed.
 */
function ChangeLine({ texts, startedAt, paceKey, group }: { texts: readonly string[]; startedAt: string | undefined;
  paceKey: string; group: string }) {
  const [open, setOpen] = useState(false);
  const list = useId();
  const line = useId();
  return <div className="assistant-steps">
    <button type="button" id={line} className="work-live" aria-expanded={open} aria-controls={list}
      data-assistant-run-status="" data-run-preview-notice="" onClick={() => setOpen(!open)}>
      <LiveText step={WRITING_CHANGE} startedAt={startedAt} /></button>
    <ul id={list} aria-labelledby={line} data-run-preview-changes="" hidden={!open}>
      {texts.map((text, index) => <ChangeText key={index} text={text} paceKey={`${paceKey} ${index}`} group={group} />)}
    </ul>
  </div>;
}

/** One line for each step of an open group, and each Work Note among them. A Subrun line opens the drawer. */
function StepLines({ group, id, line: label, open, steps, notePace, onSubrun }: {
  group: WorkGroup;
  notePace: (note: WorkNote) => NotePace;
  id: string;
  /** The identity of the line of the group, which names the list. */
  line: string;
  open: boolean;
  steps: OpenSteps;
  onSubrun: (subrunId: string, line: HTMLButtonElement) => void;
}) {
  return <ul id={id} aria-labelledby={label} data-assistant-tool-uses="" hidden={!open}>
    {group.items.map((step) => {
      if (step.kind === "note") return <NoteLine key={step.key} element="li" text={step.text} pace={notePace(step)} />;
      const line = stepLine(step);
      if (stepSources(step).length > 0) {
        return <SourcesLine key={step.key} step={step} text={line.text} open={steps.open.has(step.key)}
          onToggle={() => steps.toggle(step.key)} />;
      }
      return step.kind === "tool_use"
        ? <li key={step.key} data-tool-use-state={step.use.state}>
          <StepMark step={step} /><span className="work-text">{line.text}</span>
        </li>
        : <li key={step.key}>
          <button type="button" className="work-subtask" data-assistant-subrun={step.subrun.subrun_id}
            data-subrun-state={step.subrun.state}
            aria-label={`${line.text}，${line.state ?? ""}`} onClick={(event) => onSubrun(step.subrun.subrun_id, event.currentTarget)}>
            <StepMark step={step} /><span className="work-text">{line.text}</span>
            <span className="work-state">{line.state}</span>
          </button>
        </li>;
    })}
  </ul>;
}

/** The steps that the author opened, by their key. */
type OpenSteps = { open: ReadonlySet<string>; toggle: (key: string) => void };

/** One group: the live line while a step of it works, else one folded line. A click opens and closes its steps. */
function Group({ group, label, live, startedAt, open, steps, notePace, onToggle, onSubrun }: {
  group: WorkGroup;
  notePace: (note: WorkNote) => NotePace;
  label: string;
  live: WorkStep | undefined;
  startedAt: string | undefined;
  open: boolean;
  steps: OpenSteps;
  onToggle: () => void;
  onSubrun: (subrunId: string, line: HTMLButtonElement) => void;
}) {
  const list = useId();
  const line = useId();
  return <div className="assistant-steps">
    {live === undefined
      ? <button type="button" id={line} aria-expanded={open} aria-controls={list} data-assistant-steps=""
        data-group-keys={group.keys.join(" ")} onClick={onToggle}>{label}<FoldSymbol /></button>
      : <button type="button" id={line} className="work-live" aria-expanded={open} aria-controls={list}
        data-assistant-run-status="" data-group-keys={group.keys.join(" ")} onClick={onToggle}>
        <LiveText step={live} startedAt={startedAt} /></button>}
    <StepLines group={group} id={list} line={line} open={open} steps={steps} notePace={notePace} onSubrun={onSubrun} />
  </div>;
}

/**
 * The work of a Run (ADR 0172; the UI standards give the form). While the model writes a change, its live line
 * is the last part of the RunStep that works, above a Steering Input that no RunStep read. With `processing`, the line
 * `正在处理…` follows the parts when no step works and no change shows. The fold changes only the `hidden` attribute of its list, so the panel does not
 * take it as new content.
 */
export function RunWorkList({ run, processing = false, asEnded = false, context, answers, input, catalog }: {
  run: ShownRun;
  /** The Skills that the page read, which give the name of a Skill for the author. */
  catalog: readonly SkillCatalogEntry[] | undefined;
  /** The bubble of a Steering Input. */
  input: (input: AgentRunSteeringInspect) => ReactNode;
  processing?: boolean;
  /** The work shows as after the end of the Run, also when that end did not come yet after 停止. */
  asEnded?: boolean;
  context: AssistantContext | undefined;
  /** The Run answers of the panel for the current exchange. An exchange of the history has none. */
  answers?: RunAnswers | undefined;
}) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [openSteps, setOpenSteps] = useState<ReadonlySet<string>>(new Set());
  const [opened, setOpened] = useState<{ subrunId: string; line: HTMLButtonElement }>();
  const work = useRef<HTMLDivElement>(null);
  // The control of the work that has the focus. When a render removes it, its control in the new tree gets the focus.
  const focused = useRef<{ element: HTMLElement; control: string }>(undefined);
  useLayoutEffect(() => {
    const last = focused.current;
    if (last === undefined || last.element.isConnected) return;
    focused.current = undefined;
    if (document.activeElement === null || document.activeElement === document.body) {
      [...work.current?.querySelectorAll<HTMLElement>(last.control) ?? []].at(-1)?.focus();
    }
  });
  const parts = workParts(run, (name) => shownSkillName(name, catalog), asEnded);
  const groups = parts.flatMap((part) => part.kind === "group" ? [part.group] : []);
  const settled = settledRun(run);
  const live = (group: WorkGroup) => settled || asEnded ? undefined : workingStep(group);
  const time = settled ? workTime(run) : undefined;
  const subrunShown = opened !== undefined && groups.some((group) => group.steps.some((step) =>
    step.kind === "subrun" && step.subrun.subrun_id === opened.subrunId));
  // A Run that no longer has the opened Subrun, for example after a change of the Conversation, closes the drawer.
  useEffect(() => {
    if (opened !== undefined && !subrunShown) setOpened(undefined);
  }, [opened, subrunShown]);
  // The line of the Subrun can be a new element when the groups of the Run join at its end.
  const closeDrawer = useCallback(() => {
    const line = opened?.line.isConnected ? opened.line : work.current?.querySelector<HTMLElement>(
      `[data-assistant-subrun="${CSS.escape(opened?.subrunId ?? "")}"]`);
    line?.focus();
    setOpened(undefined);
  }, [opened]);
  const shown = (group: WorkGroup) => group.keys.some((key) => open.has(key));
  const toggle = (group: WorkGroup) => setOpen((keys) => {
    const next = new Set(keys);
    if (group.keys.some((key) => next.has(key))) group.keys.forEach((key) => next.delete(key));
    else next.add(group.key);
    return next;
  });
  const steps: OpenSteps = { open: openSteps, toggle: (key) => setOpenSteps((keys) => {
    const next = new Set(keys);
    if (!next.delete(key)) next.add(key);
    return next;
  }) };
  const onSubrun = (subrunId: string, line: HTMLButtonElement) => setOpened({ subrunId, line });
  const changes = asEnded ? [] : shownPreview(run)?.changes ?? [];
  // The next change of the Run has its own line and pacing: the key has the count of the changes that are done.
  const changeKey = `change ${groups.flatMap((group) => group.steps).filter((step) =>
    step.kind === "tool_use" && step.use.kind === "change_proposal").length}`;
  const processingLine = processing && changes.length === 0 && !groups.some((group) => live(group) !== undefined);
  // Only the last live line shows the time.
  const timed = processingLine || changes.length > 0 ? undefined : groups.filter((group) => live(group) !== undefined).at(-1);
  // The place of a note among the notes of the Run (`runNotes`) is the key of its line and of its pace, so it stays one
  // line when it is stored (ADR 0172).
  const { stored: storedCount, texts: noteTexts } = runNotes(run);
  const previewNotes = asEnded ? [] : noteTexts.slice(storedCount);
  const notes = (run.timeline ?? []).flatMap((item) => item.kind === "work_note" ? [`note:${item.tool_call_id}`] : []);
  const notePace = (at: number, ended: boolean): NotePace => ({ key: `${run.run_id} note ${at}`, group: run.run_id, ended });
  const stored = (item: WorkNote) => notePace(notes.indexOf(item.key), true);
  const noteLine = (text: string, pace: NotePace) => <NoteLine key={pace.key} element="p" text={text} pace={pace} />;
  if (parts.length === 0 && !processingLine && previewNotes.length === 0 && changes.length === 0) return null;
  const last = groups.at(-1);
  const partLine = (part: WorkPart) => part.kind === "input"
    ? <Fragment key={part.input.steering_input_id}>{input(part.input)}</Fragment>
    : part.kind === "note" ? noteLine(part.note.text, stored(part.note))
      : <Group key={part.group.key} group={part.group} live={live(part.group)} open={shown(part.group)} steps={steps}
        startedAt={part.group === timed ? run.started_at : undefined} notePace={stored}
        label={time !== undefined && part.group === last ? `${time} · ${groupLabel(part.group)}` : groupLabel(part.group)}
        onToggle={() => toggle(part.group)} onSubrun={onSubrun} />;
  // The texts of the Run Preview are of a RunStep that did not read the inputs at the end of the Run Timeline, so they
  // are above these inputs, where the Run Timeline puts their calls.
  const firstUnread = parts.findIndex((part) => part.kind === "input" && part.input.input_snapshot_id === undefined);
  const unread = firstUnread === -1 ? parts.length : firstUnread;
  return <div className="assistant-work" data-assistant-work="" ref={work} onFocus={(event) => {
    const control = controlOf(event.target);
    focused.current = control === undefined ? undefined : { element: event.target, control };
  }} onBlur={(event) => {
    const element = event.target;
    // A blur of a control that stays is a move of the focus; a control that a render removed keeps its place.
    queueMicrotask(() => {
      if (element.isConnected && focused.current?.element === element) focused.current = undefined;
    });
  }}>
    {[...parts.slice(0, unread).map(partLine),
      ...previewNotes.map((text, at) => noteLine(text, notePace(storedCount + at, false))),
      ...changes.length === 0 ? [] : [<ChangeLine key={changeKey} texts={changes} startedAt={run.started_at}
        paceKey={`${run.run_id} ${changeKey}`} group={run.run_id} />],
      ...parts.slice(unread).map(partLine)]}
    {processingLine ? <ProcessingLine startedAt={run.started_at} /> : null}
    {opened === undefined || !subrunShown || context === undefined ? null
      : <SubrunDrawer key={opened.subrunId} context={context} subrunId={opened.subrunId} answers={answers} onClose={closeDrawer} />}
  </div>;
}
