import { useEffect, useEffectEvent, type RefObject } from "react";
import { flushSync } from "react-dom";

import { SymbolButton } from "./symbol-button.tsx";
import { textPlaceAt } from "./point-text.ts";
import { FocusModeSymbol, LeaveFocusModeSymbol } from "./ui-symbols.tsx";
import { modalOpen } from "./workspace-card.tsx";

/** What Esc closes: a menu, the card of a text, a small card, a drawer, and the card of the appearance. In a drag of a Chapter, Esc ends the drag. */
const CLOSED_BY_ESCAPE = ".menu:not([hidden]), [data-manuscript-drawer], [data-count-card], [data-memory-line-sentence], "
  + ".look-switch > .appearance-rows, li[data-dragged]";
/** The fields that Esc closes. The message field of the assistant does nothing with it. */
const FIELDS = "input, textarea:not([name='assistant-message'])";

/** True when something else uses the Esc of `event`: a composition, or what it closes. */
const escapeIsUsed = (event: KeyboardEvent): boolean => event.isComposing || event.keyCode === 229 || modalOpen()
  || document.querySelector(CLOSED_BY_ESCAPE) !== null
  || event.target instanceof Element && event.target.closest(FIELDS) !== null;

/** Does `change`, and keeps the line at the top of the view of the manuscript there, also when the text wraps again. */
function keepingTopLine(change: () => void): void {
  const panel = document.querySelector<HTMLElement>(".editor-panel");
  const block = panel?.querySelector("[data-manuscript-editor]")?.firstElementChild;
  const at = panel === null || block == null || panel.scrollTop === 0 ? undefined
    : textPlaceAt(block.getBoundingClientRect().left + 1, panel.getBoundingClientRect().top + 1);
  if (panel === null || at === undefined || !panel.contains(at.node)) return change();
  const { node, offset } = at;
  const top = () => {
    if (!(node instanceof Text) || node.length === 0) {
      return (node instanceof Element ? node : node.parentElement!).getBoundingClientRect().top;
    }
    const character = document.createRange();
    character.setStart(node, Math.min(offset, node.length - 1));
    character.setEnd(node, Math.min(offset, node.length - 1) + 1);
    return character.getBoundingClientRect().top;
  };
  const before = top();
  change();
  panel.scrollTop += top() - before;
}

/**
 * The button of the focus mode at the left of the ⋯ of the manuscript (docs/design/ui-standards.md, "Workspace"). Esc
 * leaves the focus mode when nothing else uses the key.
 */
export function FocusModeButton({ on, onToggle, ref }: { on: boolean; onToggle: () => void; ref: RefObject<HTMLButtonElement | null> }) {
  const toggle = () => { keepingTopLine(() => { flushSync(onToggle); }); };
  // The capture is before each other listener of the key, so it sees what is open at the press.
  const pressed = useEffectEvent((event: KeyboardEvent) => {
    if (on && event.key === "Escape" && !event.repeat && !escapeIsUsed(event)) toggle();
  });
  useEffect(() => {
    const key = (event: KeyboardEvent) => { pressed(event); };
    addEventListener("keydown", key, true);
    return () => { removeEventListener("keydown", key, true); };
  }, []);
  return <SymbolButton ref={ref} className="symbol-button" data-focus-mode-toggle=""
    name={on ? "退出专注模式" : "专注模式"}
    // A press keeps the caret and the selection in the text. A field of the two columns ends before its column goes away.
    onMouseDown={(event) => { event.preventDefault(); }}
    onClick={(event) => {
      if (document.activeElement?.closest(".tree-panel, .agent-panel") != null) event.currentTarget.focus();
      toggle();
    }}>{on ? <LeaveFocusModeSymbol /> : <FocusModeSymbol />}</SymbolButton>;
}
