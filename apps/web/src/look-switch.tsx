import { useEffect, useRef, useState } from "react";

import { AppearanceRows } from "./appearance-rows.tsx";
import { composing } from "./composing.ts";
import { SymbolButton } from "./symbol-button.tsx";
import { DropSymbol } from "./ui-symbols.tsx";
import { modalOpen } from "./workspace-card.tsx";

/** The ink drop of the manuscript: a press shows the rows of the appearance at its left, until a press outside or Esc. */
export function LookSwitch() {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const drop = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const pressed = ({ target }: PointerEvent) => {
      if (!(target instanceof Node && box.current?.contains(target))) setOpen(false);
    };
    // A menu or a card over the rows and an IME composition have their Esc before this. The capture is before the
    // editor, which takes each Esc of the manuscript text.
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || composing(event) || modalOpen()
        || document.querySelector(".menu:not([hidden])") !== null) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      drop.current?.focus();
    };
    document.addEventListener("pointerdown", pressed, true);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("pointerdown", pressed, true);
      document.removeEventListener("keydown", key, true);
    };
  }, [open]);
  return <div ref={box} className="look-switch">
    <SymbolButton ref={drop} name="外观" data-look-switch="" aria-haspopup="true" aria-expanded={open}
      onClick={() => { setOpen(!open); }}><DropSymbol /></SymbolButton>
    {open ? <AppearanceRows /> : null}
  </div>;
}
