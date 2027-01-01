import { Fragment, type ReactNode, useState, useSyncExternalStore } from "react";

import { type Choice, chooseLook, DAY_LOOKS, type Font, font, FONTS, type Look, type LookChoice, look, NIGHT_LOOKS,
  TEXT_SIZES, type TextSize, textSize } from "./appearance.ts";
import { OUTLINES } from "./font-outlines.ts";
import "./appearance-rows.css";

const LOOK_NAMES: Record<Look | "auto", string> = { auto: "自动", paper: "宣纸白", folio: "旧书页", moss: "雾苔",
  swiss: "瑞士刊物", ink: "松烟夜", moon: "月夜" };
const FONT_NAMES: Record<Font, string> = { song: "宋体", noto: "思源宋体", fangsong: "仿宋", kai: "楷体", wenkai: "文楷",
  yozai: "悠哉", hei: "黑体", round: "圆体" };
const SIZE_NAMES: Record<TextSize, string> = { smallest: "最小", smaller: "小一号", standard: "标准", larger: "大一号",
  largest: "最大" };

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

/** The character 永 in a font. A font of the computer draws it, and for a font of the Server it is an outline. */
function Sample({ of }: { of: Font }) {
  const outline = OUTLINES[of];
  return outline === undefined ? <span data-font={of}>永</span>
    : <svg viewBox="0 -880 1000 1000" width="17" height="17" aria-hidden="true" focusable="false">
      <path d={outline} fill="currentColor" />
    </svg>;
}

const useChoice = <Value,>(choice: Choice<Value>) => useSyncExternalStore(choice.watch, choice.now);

/** A row of round buttons, with a hairline between two groups. The name is the one of the pointer or of the focus. */
function ButtonRow<Value extends string>({ label, names, groups, chosen, choose, children }: {
  label: string; names: Record<Value, string>; groups: readonly (readonly Value[])[]; chosen: Value;
  choose: (value: Value) => void; children: (value: Value) => ReactNode;
}) {
  const [pointed, setPointed] = useState<Value>();
  const [focused, setFocused] = useState<Value>();
  return <div className="appearance-row" role="group" aria-label={label}>
    <span aria-hidden="true" data-choice-name="">{names[pointed ?? focused ?? chosen]}</span>
    <div>
      {groups.map((values, index) => <Fragment key={values[0]}>
        {index === 0 ? null : <hr />}
        {values.map((value) => <button key={value} type="button" aria-label={names[value]} aria-pressed={chosen === value}
          data-choice={value} onClick={() => { choose(value); }}
          // A move, because a card that comes out under a pointer at rest also enters it.
          onPointerMove={() => { setPointed(value); }} onPointerLeave={() => { setPointed(undefined); }}
          // The keyboard moved last, so its button gives the name, also with the pointer at rest on another one.
          onFocus={({ currentTarget }) => {
            if (!currentTarget.matches(":focus-visible")) return;
            setPointed(undefined);
            setFocused(value);
          }} onBlur={() => { setFocused(undefined); }}>{children(value)}</button>)}
      </Fragment>)}
    </div>
  </div>;
}

function SizeRow() {
  const size = useChoice(textSize);
  return <div className="appearance-row">
    <span aria-hidden="true" data-choice-name="">{SIZE_NAMES[size]}</span>
    <div>
      <small aria-hidden="true">字</small>
      <span className="size-track">
        <input type="range" aria-label="字号" aria-valuetext={SIZE_NAMES[size]} max={TEXT_SIZES.length - 1}
          value={TEXT_SIZES.indexOf(size)}
          onChange={({ currentTarget }) => { textSize.choose(TEXT_SIZES[currentTarget.valueAsNumber]!); }} />
      </span>
      <big aria-hidden="true">字</big>
    </div>
  </div>;
}

/**
 * The three rows of the appearance: the look, the font, and the text size (docs/design/ui-standards.md, "The looks"). A
 * choice changes nothing in the Project, so a tab that does not edit has them too.
 */
export function AppearanceRows() {
  const looks = useChoice(look);
  return <div className="appearance-rows" role="group" aria-label="外观">
    <ButtonRow label="颜色" names={LOOK_NAMES} groups={[["auto"], DAY_LOOKS, NIGHT_LOOKS]} chosen={looks.chosen}
      choose={chooseLook}>{(value) => <Dot of={value} choice={looks} />}</ButtonRow>
    <ButtonRow label="字体" names={FONT_NAMES} groups={[FONTS]} chosen={useChoice(font)} choose={font.choose}>
      {(value) => <Sample of={value} />}</ButtonRow>
    <SizeRow />
  </div>;
}
