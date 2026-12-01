import { useEffect, useRef, useState } from "react";
import type { ProjectAssistanceModel } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { CheckSymbol } from "./composer-symbols.tsx";
import { effortLabel } from "./reasoning-effort-choice.ts";

/**
 * The choice button of the model and the Reasoning Effort, and its menu above the composer (ADR 0110 section 4). With
 * no `model`, the composer has neither. A click on a value, a click outside the menu, a move of the focus out of the
 * menu, a second click on the button, and the Escape key close the menu.
 */
export function useChoiceMenu({ model, effort, onEffort }: {
  model: ProjectAssistanceModel | undefined;
  /** The effort of the next Run, which the button shows. */
  effort: string | undefined;
  onEffort: (value: string) => void;
}) {
  const [opened, setOpened] = useState(false);
  const shown = model !== undefined && effort !== undefined;
  const open = opened && shown;
  const menu = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    // The button toggles the menu with its own click, so a press on it is not a press outside. A key can also move the
    // focus out, for example Tab to the send button, so a focus outside also closes the menu.
    const outside = (event: Event) => {
      if (!(event.target instanceof Node) || menu.current?.contains(event.target)
        || button.current?.contains(event.target)) return;
      setOpened(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpened(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open]);

  if (!shown) return { open: false, button: null, menu: null };
  const select = (value: string) => {
    onEffort(value);
    setOpened(false);
  };
  return {
    open,
    button: <button ref={button} type="button" className="choice-button" aria-haspopup="menu" aria-expanded={open}
      data-model-choice="" onClick={() => setOpened(!open)}>
      {`${model.display_name} · ${effortLabel(effort)}`}
    </button>,
    menu: open ? <div ref={menu} className="choice-menu" role="menu" aria-label="模型与思考强度" data-choice-menu="">
      <div className="choice-section" role="group" aria-label="模型">
        <div className="choice-heading" aria-hidden="true">模型</div>
        <button type="button" role="menuitemradio" aria-checked="true" data-model-option=""
          onClick={() => setOpened(false)}>
          <span>{model.display_name}</span><CheckSymbol />
        </button>
      </div>
      <div className="choice-section" role="group" aria-label="思考强度">
        <div className="choice-heading" aria-hidden="true">思考强度</div>
        {model.reasoning_efforts.map((value) => <button key={value} type="button" role="menuitemradio"
          aria-checked={value === effort} data-effort-option={value} onClick={() => select(value)}>
          <span>{effortLabel(value)}</span>{value === effort ? <CheckSymbol /> : null}
        </button>)}
      </div>
    </div> : null,
  };
}
