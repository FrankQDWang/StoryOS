import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type PointerEvent } from "react";
import { createPortal } from "react-dom";

import "./symbol-button.css";

/** The time from the entry of the pointer to the name. */
const NAME_DELAY = 350;
const NAME_GAP = 5;
const WINDOW_EDGE = 8;

/** The name below its control, or above it when the window has no room below. It stays inside the window. */
function HoverName({ name, box }: { name: string; box: DOMRect }) {
  const tip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = tip.current;
    if (element === null) return;
    const { offsetWidth: width, offsetHeight: height } = element;
    const below = box.bottom + NAME_GAP;
    const left = box.left + box.width / 2 - width / 2;
    element.style.left = `${Math.max(WINDOW_EDGE, Math.min(left, innerWidth - WINDOW_EDGE - width))}px`;
    element.style.top = `${below + height <= innerHeight - WINDOW_EDGE ? below : box.top - NAME_GAP - height}px`;
  });
  return <div ref={tip} className="hover-name" aria-hidden="true" data-hover-name="">{name}</div>;
}

/** True when the name of `control` can show: it is on the page, enabled, and its menu is not open. */
const showable = (control: HTMLElement) => control.isConnected && !control.matches(":disabled")
  && !(control.hasAttribute("aria-haspopup") && control.getAttribute("aria-expanded") === "true");

/**
 * The name of a control at hover (docs/design/ui-standards.md, "Button, symbol, and symbol button"). It shows 350 ms
 * after the pointer enters the control, while the pointer is on it. A leave, a press, a click, a scroll, Esc, and a
 * change that disables the control or opens its menu remove it. It goes into the nearest `dialog`, so that it is above
 * a modal card.
 */
export function useHoverName(name: string) {
  const [shown, setShown] = useState<{ control: HTMLElement; box: DOMRect }>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hide = () => {
    clearTimeout(timer.current);
    setShown(undefined);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (shown === undefined) return;
    const changed = new MutationObserver(() => {
      if (!showable(shown.control)) hide();
    });
    changed.observe(shown.control, { attributes: true, attributeFilter: ["disabled", "aria-expanded"] });
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") hide();
    };
    addEventListener("scroll", hide, true);
    addEventListener("keydown", key, true);
    return () => {
      changed.disconnect();
      removeEventListener("scroll", hide, true);
      removeEventListener("keydown", key, true);
    };
  }, [shown]);
  const enter = (event: PointerEvent<HTMLElement>) => {
    if (event.pointerType === "touch") return;
    const control = event.currentTarget;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (showable(control) && control.matches(":hover")) setShown({ control, box: control.getBoundingClientRect() });
    }, NAME_DELAY);
  };
  return {
    hide, enter,
    tip: shown === undefined ? null
      : createPortal(<HoverName name={name} box={shown.box} />, shown.control.closest("dialog") ?? document.body),
  };
}

/**
 * A button with a symbol and its name. `name` is the accessible name, and it shows at hover (`useHoverName`). The class
 * is `symbol-button` unless `className` gives another look, as the send button does.
 */
export function SymbolButton({ name, className = "symbol-button", onPointerEnter, onPointerLeave, onPointerDown,
  onClick, ...button }: Omit<ComponentProps<"button">, "aria-label" | "title"> & { name: string }) {
  const { hide, enter, tip } = useHoverName(name);
  return <>
    <button type="button" {...button} className={className} aria-label={name}
      onPointerEnter={(event) => {
        onPointerEnter?.(event);
        enter(event);
      }}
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
    {tip}
  </>;
}
