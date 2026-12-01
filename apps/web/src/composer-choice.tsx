import { useEffect, useRef, useState } from "react";
import type { ProjectAssistanceModel } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { CheckSymbol } from "./composer-symbols.tsx";
import { chosenEffort, effortLabel } from "./reasoning-effort-choice.ts";

/**
 * The choice button of the model and the Reasoning Effort, and its menu above the composer (ADR 0110 section 4). With
 * no `model`, the composer has neither. A click on a value, a click outside the menu, a move of the focus out of the
 * menu, a second click on the button, and the Escape key close the menu. The open menu has the focus on the selected
 * effort, so that the keyboard reaches each value with Tab and selects it with Enter.
 */
export function useChoiceMenu({ model, chosen, onEffort }: {
  model: ProjectAssistanceModel | undefined;
  /** The effort that the author chose, or `undefined` for the default of the model. */
  chosen: string | undefined;
  onEffort: (value: string) => void;
}) {
  const [opened, setOpened] = useState(false);
  const open = opened && model !== undefined;
  const menu = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpened(false);
    button.current?.focus();
  };

  // A read with no model removes the button, so the menu does not open again by itself when a later read gives one.
  useEffect(() => {
    if (model === undefined) setOpened(false);
  }, [model]);

  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLElement>('[data-effort-option][aria-checked="true"]')?.focus();
    // The button toggles the menu with its own click, so a press on it is not a press outside. A key can also move the
    // focus out, for example Tab to the send button, so a focus outside also closes the menu.
    const outside = (event: Event) => {
      if (!(event.target instanceof Node) || menu.current?.contains(event.target)
        || button.current?.contains(event.target)) return;
      setOpened(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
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

  if (model === undefined) return { open: false, button: null, menu: null };
  const effort = chosenEffort(model, chosen);
  const select = (value: string) => {
    onEffort(value);
    close();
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
          onClick={close}>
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
