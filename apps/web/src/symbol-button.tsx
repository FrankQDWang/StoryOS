import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type PointerEvent } from "react";
import { createPortal } from "react-dom";

import "./symbol-button.css";

/** The time from the entry of the pointer to the name. */
const NAME_DELAY = 350;
const NAME_GAP = 5;
const WINDOW_EDGE = 8;

/** The name below its control, inside the window. */
function HoverName({ name, x, y }: { name: string; x: number; y: number }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null) return;
    const width = element.offsetWidth;
    element.style.left = `${Math.max(WINDOW_EDGE, Math.min(x - width / 2, innerWidth - WINDOW_EDGE - width))}px`;
    element.style.top = `${y}px`;
  });
  return <div ref={box} className="hover-name" aria-hidden="true" data-hover-name="">{name}</div>;
}

/**
 * A button with a symbol and its name (docs/design/ui-standards.md, "Button, symbol, and symbol button"). `name` is the
 * accessible name, and it shows below the button 350 ms after the pointer enters it. It goes when the pointer leaves, at
 * a press or a click, and when the button goes. It does not show while the menu of the button is open. The class is
 * `symbol-button` unless `className` gives another look, as the send button does.
 */
export function SymbolButton({ name, className = "symbol-button", onPointerEnter, onPointerLeave, onPointerDown,
  onClick, ...button }: Omit<ComponentProps<"button">, "aria-label" | "title"> & { name: string }) {
  const [place, setPlace] = useState<{ x: number; y: number }>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hide = () => {
    clearTimeout(timer.current);
    setPlace(undefined);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  const enter = (event: PointerEvent<HTMLButtonElement>) => {
    onPointerEnter?.(event);
    if (event.pointerType === "touch") return;
    const element = event.currentTarget;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (!element.isConnected || (element.hasAttribute("aria-haspopup") && element.ariaExpanded === "true")) return;
      const box = element.getBoundingClientRect();
      setPlace({ x: box.left + box.width / 2, y: box.bottom + NAME_GAP });
    }, NAME_DELAY);
  };
  return <>
    <button type="button" {...button} className={className} aria-label={name} onPointerEnter={enter}
      onPointerLeave={(event) => {
        hide();
        onPointerLeave?.(event);
      }}
      onPointerDown={(event) => {
        hide();
        onPointerDown?.(event);
      }}
      onClick={(event) => {
        hide();
        onClick?.(event);
      }} />
    {place === undefined ? null : createPortal(<HoverName name={name} x={place.x} y={place.y} />, document.body)}
  </>;
}
