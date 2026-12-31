import type { FirstLine } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { useEffect, useRef } from "react";

import type { SettingsSectionProps } from "./project-settings.tsx";
import { useReadOnlyTab } from "./read-only-line.tsx";

/** The default first line of the open Project, as the section 正文 and the manuscript show it (ADR 0126). */
export interface FirstLineSetting {
  /** The asked value from the click to the answer, else the value of the Project. */
  shown: FirstLine;
  /** True while a change waits for its answer or for an earlier command of the Project. */
  waits: boolean;
  /** The sentence of the last change that the Server did not apply, until a read or an answer has the asked value. */
  failure: string | undefined;
  choose: (value: FirstLine) => void;
}

const CHOICES: readonly { value: FirstLine; label: string }[] = [
  { value: "indented", label: "紧凑" },
  { value: "flush", label: "舒展" },
];

/**
 * The section 正文 of the settings card: the paragraph layout of the Project, which is its default first line (ADR 0126). A press
 * shows in the manuscript at the click; a failure shows the earlier choice and a sentence here. The section tells the
 * card the wait and the end of a change, as 项目指令 does for a save.
 */
export function BodyTextSection({ firstLine, onCommand }: SettingsSectionProps) {
  // The card keeps itself through a close while the change waits, and opens again at 正文 after a failure.
  const readOnly = useReadOnlyTab();
  const waits = firstLine?.waits ?? false;
  const failure = firstLine?.failure;
  const told = useRef({ waits: false, failure: undefined as string | undefined });
  useEffect(() => {
    const before = told.current;
    told.current = { waits, failure };
    if (waits && !before.waits) onCommand?.("waiting");
    else if (!waits && before.waits) onCommand?.(failure === undefined ? "applied" : "failed");
  }, [waits, failure]);
  return (
    <section className="settings-section" aria-labelledby="body-text-heading">
      <h2 id="body-text-heading">正文</h2>
      <div className="settings-row">
        <div>
          <h3 id="paragraph-first-line-heading">段落排版</h3>
          <p className="settings-hint">紧凑：首行空两格，段距小。舒展：顶格，段距大。你单独改过首行的段落不变。</p>
        </div>
        <div className="settings-choice" role="group" aria-labelledby="paragraph-first-line-heading">
          {CHOICES.map(({ value, label }) => (
            <button key={value} type="button" disabled={readOnly} aria-pressed={firstLine?.shown === value}
              data-first-line-choice={value} onClick={() => { firstLine?.choose(value); }}>{label}</button>
          ))}
        </div>
      </div>
      {firstLine?.failure === undefined ? null
        : <p role="alert" data-paragraph-first-line-failure="">{firstLine.failure}</p>}
    </section>
  );
}
