import { type ReactNode, useId } from "react";

import { composing } from "./composing.ts";
import "./manuscript-drawer.css";
import { SymbolButton } from "./symbol-button.tsx";
import { CloseSymbol } from "./ui-symbols.tsx";
import { pageUndoKey } from "./undo-key.ts";

/**
 * A drawer over the manuscript (docs/design/ui-standards.md, "Workspace"). It comes out of the column `from`. The dim layer covers
 * the rest of the manuscript only, so the two other columns stay in use, and the drawer is not modal. `children` have their own
 * scroll. The owner gives the focus at the open and at the close.
 */
export function ManuscriptDrawer({ from, title, children, foot, onClose, onPointerEnter }: {
  from: "tree" | "assistant";
  title: ReactNode;
  children: ReactNode;
  foot?: ReactNode;
  onClose: () => void;
  onPointerEnter?: () => void;
}) {
  const titleId = useId();
  return <>
    <div className="manuscript-drawer-layer" data-manuscript-drawer-layer="" onClick={onClose} />
    <section className="manuscript-drawer" role="dialog" aria-labelledby={titleId} tabIndex={-1} data-manuscript-drawer={from}
      onPointerEnter={onPointerEnter}
      onKeyDown={(event) => {
        if (composing(event)) return;
        // ⌘Z of the page changes the manuscript, which the drawer covers. A field in the drawer keeps its own.
        if (pageUndoKey(event.nativeEvent) !== undefined) event.preventDefault();
        if (event.key !== "Escape") return;
        event.preventDefault();
        onClose();
      }}>
      <header>
        <h2 id={titleId}>{title}</h2>
        <SymbolButton name="关闭" data-close-manuscript-drawer="" onClick={onClose}><CloseSymbol /></SymbolButton>
      </header>
      {children}
      {foot === undefined ? null : <footer>{foot}</footer>}
    </section>
  </>;
}
