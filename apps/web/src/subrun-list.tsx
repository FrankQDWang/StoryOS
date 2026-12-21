import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  getSubrun,
  type GetSubrunResponse, type SubrunStateInspect,
  type SubrunStepInspect,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { AnswerText } from "./answer-text.tsx";
import type { ShownRun } from "./assistant-run-outcome.ts";
import { FIRST_WAIT_MS, LAST_WAIT_MS, failureOf } from "./run-watch.ts";
import type { AssistantContext } from "./writing-assistant-panel.tsx";

/** The limit of RunSteps of a Subrun: `SUBRUN_MAX_RUN_STEPS` of `storyos-core`. */
const SUBRUN_MAX_RUN_STEPS = 12;

/** Line 1 of the card of each state (ADR 0103). */
const CARD_LINES: Record<SubrunStateInspect, string> = {
  working: "正在通读前文",
  completed: "已通读前文",
  no_result: "通读前文没有得出结论",
  stopped: "已停止",
};

/**
 * The state text of the drawer. A working Subrun names its RunStep in work: `step_count` has only the RunSteps with a
 * settled response, so the RunStep in work is the next one.
 */
function stateText({ state, step_count: count }: GetSubrunResponse): string {
  if (state === "working") return `进行中 · 第 ${Math.min(count + 1, SUBRUN_MAX_RUN_STEPS)} 步`;
  if (state === "completed") return `已完成 · ${count} 步`;
  return state === "no_result" ? "没有结论" : "已停止";
}

/** The lines of the steps: `chapter_read` entries that follow one another are one line. */
function stepLines(steps: readonly SubrunStepInspect[]): { text: string; paragraph: boolean }[] {
  const lines: { text: string; paragraph: boolean; chapters?: string[] }[] = [];
  for (const step of steps) {
    const last = lines.at(-1);
    if (step.kind === "chapter_read" && last?.chapters !== undefined) {
      last.chapters.push(step.title);
      last.text = `读取 ${last.chapters.join("、")}`;
    } else if (step.kind === "chapter_read") {
      lines.push({ text: `读取 ${step.title}`, paragraph: false, chapters: [step.title] });
    } else if (step.kind === "text") {
      lines.push({ text: step.text, paragraph: true });
    } else if (step.kind === "keyword_search") {
      lines.push({ text: `检索 “${step.query}” — ${step.matches} 处`, paragraph: false });
    } else if (step.kind === "hybrid_search") {
      lines.push({ text: `检索 “${step.question}” — ${step.passages} 处`, paragraph: false });
    } else if (step.kind === "memory_read") {
      lines.push({ text: `查看记忆 ${step.title}`, paragraph: false });
    } else {
      lines.push({ text: `检索记忆 “${step.query}” — ${step.entries} 条`, paragraph: false });
    }
  }
  return lines;
}

/**
 * The Run answers that the panel applies. The open drawer gets each Run answer when the panel applies it, so that it
 * decides with its state at that time (ADR 0112).
 */
export type RunAnswers = { listen: (listener: () => void) => () => void };

/** Makes the Run answers of a panel: `give` gives one Run answer to the listener, the one open drawer. */
export function runAnswers(): RunAnswers & { give: () => void } {
  let listener: (() => void) | undefined;
  return {
    listen(next) {
      listener = next;
      return () => { listener = undefined; };
    },
    give: () => listener?.(),
  };
}

/**
 * The record of one Subrun in a drawer from the right side of the window. It reads `getSubrun` when it opens and at the
 * Run answers of the panel (ADR 0112). In the current exchange, a read with no answer, the status 429, or a
 * status 5xx is sent again, because the last read of a Subrun can come after the end of the Run Watch, and no Run
 * answer comes after that.
 */
function SubrunDrawer({ context, subrunId, answers, onClose }: {
  context: AssistantContext;
  subrunId: string;
  /** The Run answers of the panel, or `undefined` for an exchange of the history. */
  answers: RunAnswers | undefined;
  onClose: () => void;
}) {
  const [record, setRecord] = useState<GetSubrunResponse>();
  // A read failed. The drawer shows the sentence only while it has no record.
  const [unreadable, setUnreadable] = useState(false);
  const close = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLDivElement>(null);
  const follows = answers !== undefined;
  useEffect(() => { close.current?.focus(); }, []);
  useEffect(() => {
    // Tab and Shift+Tab go through the close button and each link of the conclusion, and keep the focus in the drawer,
    // also after a click on its text. The dim layer takes each pointer event outside the drawer. A modal card above the
    // drawer, as the settings card after a failed save, has the keys.
    const onKey = (event: KeyboardEvent) => {
      if (document.querySelector("dialog:modal") !== null) return;
      if (event.key === "Escape") onClose();
      if (event.key !== "Tab") return;
      event.preventDefault();
      const controls = [...drawer.current?.querySelectorAll<HTMLElement>("button, a[href]") ?? []];
      const at = controls.indexOf(document.activeElement as HTMLElement);
      const step = event.shiftKey ? -1 : 1;
      controls.at(at < 0 ? (event.shiftKey ? -1 : 0) : (at + step) % controls.length)?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  useEffect(() => {
    // The close aborts the open read, and its outcome changes nothing.
    const controller = new AbortController();
    // The state of the reads (ADR 0112). `end`: a record shows the Subrun as one that works no more, a status
    // stopped the reads, or the drawer is of an exchange of the history.
    let state: "quiet" | "open" | "wait" | "end" = "quiet";
    // A Run answer during the open read asks for one more read after it.
    let more = false;
    let wait = FIRST_WAIT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      state = "open";
      more = false;
      void getSubrun({ baseUrl: context.baseUrl, fetchImpl: context.fetchImpl, projectId: context.scope.project_id,
        subrunId, signal: controller.signal }).then((response) => arrive({ kind: "record", response }),
      (error: unknown) => arrive({ kind: "failure", again: failureOf(error).again }));
    };
    // The one place that decides what each arrival does in each state.
    const arrive = (arrival: { kind: "run" } | { kind: "record"; response: GetSubrunResponse }
      | { kind: "failure"; again: boolean }) => {
      if (controller.signal.aborted) return;
      if (arrival.kind === "run") {
        // A read again that waits gives the newest record, so it takes this Run answer.
        if (state === "quiet") read();
        else if (state === "open") more = true;
        return;
      }
      if (arrival.kind === "record") {
        setRecord(arrival.response);
        wait = FIRST_WAIT_MS;
        if (!follows || arrival.response.state !== "working") state = "end";
        else if (more) read();
        else state = "quiet";
        return;
      }
      setUnreadable(true);
      if (!follows || !arrival.again) {
        state = "end";
        return;
      }
      // The read again gives the newest record, so a kept request for one more read goes away.
      state = "wait";
      timer = setTimeout(read, wait);
      wait = Math.min(wait * 2, LAST_WAIT_MS);
    };
    const stopListening = answers?.listen(() => arrive({ kind: "run" }));
    read();
    return () => {
      controller.abort();
      clearTimeout(timer);
      stopListening?.();
    };
  }, [context.baseUrl, context.fetchImpl, context.scope.project_id, subrunId, follows, answers]);

  // The drawer is outside the live region of the conversation, so a new step is not announced as a message.
  return createPortal(<>
    <div className="subrun-drawer-layer" data-subrun-drawer-layer="" onClick={onClose} />
    {/* A click on the text of the drawer keeps the focus in the drawer. */}
    <div className="subrun-drawer soft-edge" role="dialog" aria-modal="true" aria-label="子任务记录" data-subrun-drawer=""
      tabIndex={-1} ref={drawer}>
      <header>
        <h2>子任务：通读前文</h2>
        {/* The place of the state text. A failed read with no record shows the sentence of the panel for a result
            that it cannot read. */}
        {record !== undefined ? <p data-subrun-drawer-state="">{stateText(record)}</p>
          : unreadable ? <p data-subrun-drawer-state="">请求结果暂不可读取，请稍后检查。</p> : null}
        <button type="button" ref={close} onClick={onClose}>关闭</button>
      </header>
      {record === undefined ? null : <>
        <section>
          <h3>指令</h3>
          <p className="subrun-drawer-text">{record.brief}</p>
        </section>
        <section>
          <h3>过程</h3>
          {stepLines(record.steps).map((line, index) => <p key={index}
            className={line.paragraph ? "subrun-drawer-text" : "subrun-drawer-line"}>{line.text}</p>)}
        </section>
        {record.state !== "completed" || record.answer === undefined ? null : <section>
          <h3>结论</h3>
          {/* The conclusion is the answer of the model. */}
          <AnswerText text={record.answer} className="subrun-drawer-text" />
        </section>}
      </>}
    </div>
  </>, document.body);
}

/**
 * One card for each Subrun of the Run, in the order of the read (ADR 0103). A click on a card opens the
 * drawer with its record. The focus goes back to the card when the drawer closes. A Run with no Subrun shows nothing.
 */
export function SubrunList({ run, context, answers }: {
  run: ShownRun;
  context: AssistantContext | undefined;
  /** The Run answers of the panel for the current exchange. An exchange of the history has none. */
  answers?: RunAnswers | undefined;
}) {
  const [opened, setOpened] = useState<{ subrunId: string; card: HTMLButtonElement }>();
  const subruns = run.subruns ?? [];
  const openedEntry = subruns.find((subrun) => subrun.subrun_id === opened?.subrunId);
  // A Run that no longer has the opened Subrun, for example after a change of the Conversation, closes the drawer.
  useEffect(() => {
    if (opened !== undefined && openedEntry === undefined) setOpened(undefined);
  }, [opened, openedEntry]);
  const closeDrawer = useCallback(() => {
    opened?.card.focus();
    setOpened(undefined);
  }, [opened]);
  if (subruns.length === 0) return null;
  return <div className="assistant-subruns">
    {subruns.map((subrun) => <button type="button" key={subrun.subrun_id} data-assistant-subrun=""
      data-subrun-state={subrun.state}
      onClick={(event) => setOpened({ subrunId: subrun.subrun_id, card: event.currentTarget })}>
      <span className="assistant-subrun-mark" aria-hidden="true" />
      <span className="assistant-subrun-state">{CARD_LINES[subrun.state]}</span>
      <span className="assistant-subrun-title">{subrun.title}</span>
    </button>)}
    {opened === undefined || openedEntry === undefined || context === undefined ? null
      : <SubrunDrawer context={context} subrunId={opened.subrunId} answers={answers} onClose={closeDrawer} />}
  </div>;
}
