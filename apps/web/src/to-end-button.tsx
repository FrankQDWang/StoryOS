import { useState, type ReactNode, type Ref } from "react";

import { SymbolButton } from "./symbol-button.tsx";
import type { ToEndWork } from "./to-end-work.ts";
import "./to-end-button.css";

/** The states whose motion plays to the end of one period before another of them shows. */
const MOVES: ReadonlySet<ToEndWork> = new Set<ToEndWork>(["splits", "reads", "searches", "writes", "thinks"]);
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** `children` turned round the middle of the button, so that the parts of a form share one motion. */
const Turned = ({ by, children }: { by: number; children: ReactNode }) =>
  <g transform={`rotate(${by} 14 14)`}>{children}</g>;

/**
 * The button 回到底部. It shows `work` as three dots, three lines, or the arrow, and at hover and at the keyboard focus
 * always the arrow. A motion does not stop in the middle: the next work shows when the first part of the form starts
 * its next period.
 */
export function ToEndButton({ work, onClick, ref }: { work: ToEndWork; onClick: () => void;
  ref: Ref<HTMLButtonElement> }) {
  const [shown, setShown] = useState(work);
  if (shown !== work && !(MOVES.has(shown) && MOVES.has(work) && !reducedMotion())) setShown(work);
  const next = () => setShown(work);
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
