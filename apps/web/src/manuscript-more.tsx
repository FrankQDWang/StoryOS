import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import type { HistoryMove } from "./chapter-edit-history.ts";
import type { KeptCaret } from "./kept-caret.ts";
import { LookSwitch } from "./look-switch.tsx";
import { MAC } from "./manuscript-tiptap-adapter.ts";
import { Menu } from "./menu.tsx";
import { SymbolButton } from "./symbol-button.tsx";
import { MoreSymbol, RedoSymbol, UndoSymbol } from "./ui-symbols.tsx";

/** What the editor of the shown Chapter, or a Project with no Chapter, gives to a control outside it. */
export interface HistoryControls {
  /** True when a press of the key of `move` now changes something, shows a sentence, or waits for an open step. */
  can(move: HistoryMove): boolean;
  /** Does what one press of the key of `move` does. `pressed` gets the focus after the press. */
  run(move: HistoryMove, pressed: Element | null): void;
  /** Gives the focus to the editor. A Project with no Chapter has none. */
  focus?(): void;
  /** The selection of the editor, for the next editor part. */
  caret?(): KeptCaret | undefined;
  /** The selection with its open card. The card gives its text away, so its end keeps none. */
  takeCard?(): KeptCaret | undefined;
  showCaret?(caret: KeptCaret): void;
}

const KEYS = MAC ? { undo: "⌘Z", redo: "⇧⌘Z" } : { undo: "Ctrl+Z", redo: "Ctrl+Shift+Z" };

/** The symbols at the top right of the manuscript: 外观, and the ⋯ with 撤销 and 重做. Another one needs a decision of the author. */
export function ManuscriptMore({ controls }: { controls: RefObject<HistoryControls | null> }) {
  const [open, setOpen] = useState(false);
  const control = useRef<HTMLButtonElement>(null);
  const chosen = useRef(false);
  // A choice can show another Chapter with its own editor.
  const shown = useRef(controls);
  shown.current = controls;
  // An open menu follows the editor, the saves, and the commands. Not each of them tells its change, so the menu looks
  // at them in each frame.
  const [, show] = useState("");
  useEffect(() => {
    if (!open) return;
    let frame = 0;
    const look = () => {
      show(`${controls.current?.can("undo")} ${controls.current?.can("redo")}`);
      frame = requestAnimationFrame(look);
    };
    look();
    return () => { cancelAnimationFrame(frame); };
  }, [open, controls]);
  const row = (key: HistoryMove, label: string, symbol: ReactNode) => ({ key, label, keys: KEYS[key], symbol,
    disabled: controls.current?.can(key) !== true,
    onChoose: () => { chosen.current = true; controls.current?.run(key, control.current); } });
  return <>
    <div className="manuscript-symbols">
      <LookSwitch />
      <SymbolButton ref={control} data-manuscript-more="" name="更多" aria-haspopup="menu" aria-expanded={open}
        onClick={() => { chosen.current = false; setOpen(!open); }}><MoreSymbol /></SymbolButton>
    </div>
    {!open ? null : <Menu label="更多" marker="data-manuscript-menu" control={control} onClose={() => setOpen(false)}
      place={() => {
        const box = control.current?.getBoundingClientRect();
        return { x: box?.right ?? 0, y: (box?.bottom ?? 0) + 4, width: 172, edge: "right", side: "below" };
      }}
      // After a choice the author types on, so the editor gets the focus with its caret.
      focusBack={() => {
        if (chosen.current && shown.current.current?.focus !== undefined) shown.current.current.focus();
        else control.current?.focus();
      }}
      groups={[{ rows: [row("undo", "撤销", <UndoSymbol />), row("redo", "重做", <RedoSymbol />)] }]} />}
  </>;
}
