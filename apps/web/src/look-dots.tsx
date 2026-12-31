import { Fragment, useState, useSyncExternalStore } from "react";

import { chooseLook, DAY_LOOKS, type Look, type LookChoice, lookChoice, NIGHT_LOOKS, watchLook } from "./colours.ts";
import "./look-dots.css";

const NAMES: Record<Look | "auto", string> = { auto: "自动", paper: "宣纸白", folio: "旧书页", moss: "雾苔",
  swiss: "瑞士刊物", ink: "松烟夜", moon: "月夜" };

/** The paper and the ink of a dot, and of its left half and its right half. The ink has the wave of the drop. */
const WHOLE = ["M10 .5a9.5 9.5 0 0 1 0 19 9.5 9.5 0 0 1 0-19z",
  "M.55 10.97C3.57 9.95 6.61 12.71 10 11.2 13.39 9.69 16.43 9.61 19.45 10.94A9.5 9.5 0 0 1 .55 10.97z"] as const;
const LEFT = ["M10 .5a9.5 9.5 0 0 0 0 19z", "M.55 10.97C3.57 9.95 6.61 12.71 10 11.2V19.5A9.5 9.5 0 0 1 .55 10.97z"] as const;
const RIGHT = ["M10 .5a9.5 9.5 0 0 1 0 19z", "M10 11.2C13.39 9.69 16.43 9.61 19.45 10.94A9.5 9.5 0 0 1 10 19.5z"] as const;

function Dot({ of, choice }: { of: Look | "auto"; choice: LookChoice }) {
  const parts = of === "auto" ? [[choice.day, LEFT], [choice.night, RIGHT]] as const : [[of, WHOLE]] as const;
  return <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" focusable="false">
    {parts.map(([look, [paper, ink]]) => <g key={look} data-look={look}>
      <path className="look-paper" d={paper} fill="currentColor" />
      <path className="look-accent" d={ink} fill="currentColor" />
    </g>)}
    <circle cx="10" cy="10" r="9.45" fill="none" stroke="currentColor" strokeWidth="1.1" />
  </svg>;
}

/**
 * The row of the looks: one name, and a dot for 自动 and for each look (docs/design/ui-standards.md, "The looks"). The
 * choice changes nothing in the Project, so a tab that does not edit has it too.
 */
export function LookDots(group: { "aria-label": string } | { "aria-labelledby": string }) {
  const choice = useSyncExternalStore(watchLook, lookChoice);
  const [pointed, setPointed] = useState<Look | "auto">();
  const [focused, setFocused] = useState<Look | "auto">();
  return <div className="look-dots" role="group" {...group}>
    <span aria-hidden="true" data-look-name="">{NAMES[pointed ?? focused ?? choice.chosen]}</span>
    {([["auto"], DAY_LOOKS, NIGHT_LOOKS] as const).map((looks, index) => <Fragment key={looks[0]}>
      {index === 0 ? null : <hr />}
      {looks.map((look) => <button key={look} type="button" aria-label={NAMES[look]} aria-pressed={choice.chosen === look}
        data-look-choice={look} onClick={() => { chooseLook(look); }}
        onPointerEnter={() => { setPointed(look); }} onPointerLeave={() => { setPointed(undefined); }}
        // The keyboard moved last, so its dot gives the name, also with the pointer at rest on another dot.
        onFocus={({ currentTarget }) => {
          if (!currentTarget.matches(":focus-visible")) return;
          setPointed(undefined);
          setFocused(look);
        }} onBlur={() => { setFocused(undefined); }}><Dot of={look} choice={choice} /></button>)}
    </Fragment>)}
  </div>;
}
