import type { FirstLine } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { SettingsSectionProps } from "./project-settings.tsx";

const CHOICES: readonly { value: FirstLine; label: string }[] = [
  { value: "indented", label: "空两格" },
  { value: "flush", label: "顶格" },
];

/**
 * The section 正文 of the settings card: the default first line of the paragraphs of the Project (ADR 0126). A press
 * shows in the manuscript at the click; a failure shows the earlier choice and a sentence here.
 */
export function BodyTextSection({ firstLine }: SettingsSectionProps) {
  return (
    <section className="settings-section" aria-labelledby="body-text-heading" data-body-text-section="">
      <h2 id="body-text-heading">正文</h2>
      <div className="settings-row">
        <div>
          <h3 id="paragraph-first-line-heading">段落首行</h3>
          <p className="settings-hint">用于这本书的所有段落。你单独改过的段落不变。</p>
        </div>
        <div className="settings-choice" role="group" aria-labelledby="paragraph-first-line-heading">
          {CHOICES.map(({ value, label }) => (
            <button key={value} type="button" aria-pressed={firstLine?.shown === value}
              data-paragraph-first-line={value} onClick={() => { firstLine?.choose(value); }}>{label}</button>
          ))}
        </div>
      </div>
      {firstLine?.failure === undefined ? null
        : <p role="alert" data-paragraph-first-line-failure="">{firstLine.failure}</p>}
    </section>
  );
}
