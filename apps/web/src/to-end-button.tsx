import { useState, type AnimationEvent, type ReactNode, type Ref } from "react";

import type { ShownRun } from "./assistant-run-outcome.ts";
import { newestSteps } from "./run-work.ts";
import { SymbolButton } from "./symbol-button.tsx";
import { stepWork, type ToEndWork } from "./to-end-work.ts";
import "./to-end-button.css";

/** The states whose motion plays to the end of one period before another of them shows. */
const MOVES: ReadonlySet<ToEndWork> = new Set<ToEndWork>(["splits", "reads", "searches", "writes", "thinks"]);
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The Run and the keys of its steps that the button saw. */
const stepsOf = (run: ShownRun | undefined) =>
  ({ runId: run?.run_id, keys: run === undefined ? [] : newestSteps(run).map((step) => step.key) });

/** `children` turned round the middle of the button, so that the parts of a form share one motion. */
const Turned = ({ by, children }: { by: number; children: ReactNode }) =>
  <g transform={`rotate(${by} 14 14)`}>{children}</g>;

/**
 * The button 回到底部. It shows `work` as three dots, three lines, or the arrow, and at hover and at the keyboard focus
 * always the arrow. A motion does not stop in the middle: the next work shows when the first part of the form starts
 * its next period. A new step of `run` shows for one period, also when it is done before that, and then `work` shows.
 */
export function ToEndButton({ work, run, onClick, ref }: { work: ToEndWork; run: ShownRun | undefined;
  onClick: () => void; ref: Ref<HTMLButtonElement> }) {
  const [shown, setShown] = useState(work);
  const [seen, setSeen] = useState(() => stepsOf(run));
  // The work of the newest step whose motion did not start. It takes the place of an earlier one, so the button is not
  // late.
  const [waits, setWaits] = useState<ToEndWork>();
  // A refused call leaves the Run Timeline, and the step before it is then not new.
  const fresh = run === undefined ? undefined : newestSteps(run).find((step) => !seen.keys.includes(step.key));
  if (seen.runId !== run?.run_id) {
    // The steps of the first read of a Run are not new.
    setSeen(stepsOf(run));
    setWaits(undefined);
  } else if (fresh !== undefined) {
    setSeen(stepsOf(run));
    setWaits(stepWork(fresh));
  } else if (!MOVES.has(work) || reducedMotion()) {
    if (waits !== undefined) setWaits(undefined);
    if (shown !== work) setShown(work);
  } else if (!MOVES.has(shown)) {
    setShown(waits ?? work);
    setWaits(undefined);
  }
  const next = (event: AnimationEvent) => {
    // A part in the form can have a motion of its own.
    if (event.target !== event.currentTarget) return;
    setShown(waits ?? work);
    setWaits(undefined);
  };
  return <SymbolButton ref={ref} className="assistant-to-end" name="回到底部" data-work={shown} onClick={onClick}>
    <svg viewBox="0 0 28 28" width="28" height="28" aria-hidden="true" focusable="false" fill="currentColor">
      <g data-form="thinks">
        <circle cx="8.9" cy="14" r="1.7" onAnimationIteration={next} />
        <circle data-middle="" cx="14" cy="14" r="1.7" />
        <Turned by={180}><circle cx="8.9" cy="14" r="1.7" /></Turned>
      </g>
      <g data-form="reads">
        {[8.5, 14, 19.5].map((x, at) => <g key={x} onAnimationIteration={at === 0 ? next : undefined}>
          <circle cx={x} cy="14" r="1.7" />
          <circle cx={x} cy="14" r="1.7" />
        </g>)}
      </g>
      <g data-form="searches" onAnimationIteration={next}>
        <circle cx="14" cy="9.2" r="1.7" />
        <circle cx="9.84" cy="16.4" r="1.4" />
        <circle cx="18.16" cy="16.4" r="1.1" />
      </g>
      <g data-form="writes">
        <rect x="8.5" y="9.5" width="11" height="1.8" rx=".9" onAnimationIteration={next} />
        <rect x="8.5" y="13.1" width="11" height="1.8" rx=".9" />
        <rect x="8.5" y="16.7" width="7" height="1.8" rx=".9" />
      </g>
      <g data-form="splits">
        <circle cx="14" cy="8" r="1.7" onAnimationIteration={next} />
        <Turned by={240}><circle cx="14" cy="8" r="1.7" /></Turned>
        <Turned by={120}><circle cx="14" cy="8" r="1.7" /></Turned>
      </g>
      <g data-form="stops">
        <circle cx="14" cy="14" r="1.7" />
        <circle data-middle="" cx="14" cy="14" r="1.7" />
        <Turned by={180}><circle cx="14" cy="14" r="1.7" /></Turned>
      </g>
      <g data-form="still">
        <circle cx="8.8" cy="14" r="1.36" />
        <circle cx="14" cy="14" r="1.36" />
        <circle cx="19.2" cy="14" r="1.36" />
      </g>
      <path data-form="arrow" d="M14 8.5V19.5M9.75 15.25L14 19.5L18.25 15.25" fill="none" stroke="currentColor"
        strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  </SymbolButton>;
}
