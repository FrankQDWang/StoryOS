import { useRef, useState, type RefObject } from "react";
import type { ProjectAssistanceModel } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { Menu } from "./menu.tsx";
import { chosenEffort, effortLabel, effortNote } from "./reasoning-effort-choice.ts";
import { useReadOnlyTab } from "./read-only-line.tsx";

const MENU_WIDTH = 232;

/**
 * The model button of the composer and its menu of the model and the Reasoning Effort (docs/design/ui-standards.md,
 * "Composer"). With no `model`, the composer has neither.
 */
export function useChoiceMenu({ model, chosen, onEffort, composer }: {
  model: ProjectAssistanceModel | undefined;
  /** The effort that the author chose, or `undefined` for the default of the model. */
  chosen: string | undefined;
  onEffort: (value: string) => void;
  composer: RefObject<HTMLElement | null>;
}) {
  const readOnly = useReadOnlyTab();
  const [opened, setOpened] = useState(false);
  const open = opened && model !== undefined;
  const button = useRef<HTMLButtonElement>(null);

  // A read with no model removes the button, so the menu does not open again by itself when a later read gives one.
  if (opened && model === undefined) setOpened(false);

  if (model === undefined) return { open: false, button: null, menu: null };
  const effort = chosenEffort(model, chosen);
  return {
    open,
    button: <button ref={button} type="button" className="choice-button" disabled={readOnly} aria-haspopup="menu" aria-expanded={open}
      data-model-choice="" onClick={() => setOpened(!open)}>
      {model.display_name} <span className="choice-effort">{effortLabel(effort)}</span>
    </button>,
    menu: open ? <Menu label="模型与思考强度" marker="data-choice-menu" control={button}
      onClose={() => setOpened(false)}
      // The right edge is 8 px inside the composer, and the bottom edge is 6 px above the button.
      place={() => ({ x: (composer.current?.getBoundingClientRect().right ?? 0) - 8,
        y: (button.current?.getBoundingClientRect().top ?? 0) - 6, width: MENU_WIDTH, edge: "right", side: "above" })}
      groups={[
        { heading: "模型", rows: [{ key: "model", label: model.display_name, checked: true,
          data: { "data-model-option": "" }, onChoose: () => undefined }] },
        { heading: "思考强度", rows: model.reasoning_efforts.map((value) => ({ key: value, label: effortLabel(value),
          note: effortNote(value), checked: value === effort, data: { "data-effort-option": value },
          onChoose: () => onEffort(value) })) },
      ]} /> : null,
  };
}
