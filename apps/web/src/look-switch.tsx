import { useEffect, useRef, useState } from "react";

import { LookDots } from "./look-dots.tsx";
import { SymbolButton } from "./symbol-button.tsx";
import { DropSymbol } from "./ui-symbols.tsx";

/** The ink drop of the manuscript: a press shows the row of the looks at its left, until a press outside or Esc. */
export function LookSwitch() {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const drop = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const pressed = ({ target }: PointerEvent) => {
      if (!(target instanceof Node && box.current?.contains(target))) setOpen(false);
    };
    // A menu that is open over the row takes its Esc before this.
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      setOpen(false);
      drop.current?.focus();
    };
    document.addEventListener("pointerdown", pressed, true);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", pressed, true);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  return <div ref={box} className="look-switch">
    <SymbolButton ref={drop} name="外观" data-look-switch="" aria-haspopup="true" aria-expanded={open}
      onClick={() => { setOpen(!open); }}><DropSymbol /></SymbolButton>
    {open ? <LookDots aria-label="外观" /> : null}
  </div>;
}
