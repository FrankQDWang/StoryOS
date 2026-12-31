import { useSyncExternalStore } from "react";

import { chooseColours, chosenColours, watchColours, type Colours } from "./colours.ts";

const CHOICES: readonly { value: Colours; label: string }[] = [
  { value: "system", label: "跟随系统" },
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
];

/**
 * The section 外观 of the settings card: the colours of the page in this browser. The choice changes nothing in the
 * Project, so a tab that does not edit has it too.
 */
export function AppearanceSection() {
  const chosen = useSyncExternalStore(watchColours, chosenColours);
  return (
    <section className="settings-section" aria-labelledby="appearance-heading">
      <h2 id="appearance-heading">外观</h2>
      <div className="settings-row">
        <div>
          <h3 id="colours-heading">颜色</h3>
          <p className="settings-hint">用于这个浏览器里的所有作品。</p>
        </div>
        <div className="settings-choice" role="group" aria-labelledby="colours-heading">
          {CHOICES.map(({ value, label }) => (
            <button key={value} type="button" aria-pressed={chosen === value} data-colours-choice={value}
              onClick={() => { chooseColours(value); }}>{label}</button>
          ))}
        </div>
      </div>
    </section>
  );
}
