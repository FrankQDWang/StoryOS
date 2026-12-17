import { useEffect, useEffectEvent, useId, useRef, type ReactNode, type RefObject } from "react";

/**
 * A card over the workspace (docs/design/ui-standards.md, "Card over the workspace"). It is a modal dialog while it is
 * mounted: the workspace below stays mounted, the focus stays in the card, and Esc or a click beside the card calls
 * `onClose`. At the end the focus goes back to `opener`. Only `children` scroll. The first element with
 * `data-card-focus` gets the focus at the start.
 */
export function WorkspaceCard({ title, className, opener, onClose, children, foot }: {
  title: string;
  /** The control that opened the card. A click does not focus a button in each browser, so the card names it. */
  opener: RefObject<HTMLElement | null>;
  /** The class of the card, which gives its width. */
  className: string;
  onClose: () => void;
  children: ReactNode;
  foot: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  // The page owns the open state, so Esc asks the owner and does not close the dialog itself.
  const cancel = useEffectEvent((event: Event) => {
    event.preventDefault();
    onClose();
  });

  useEffect(() => {
    const element = dialog.current;
    if (element === null) return;
    element.showModal();
    element.querySelector<HTMLElement>("[data-card-focus]")?.focus();
    const listener = (event: Event) => cancel(event);
    element.addEventListener("cancel", listener);
    return () => {
      element.removeEventListener("cancel", listener);
      element.close();
      opener.current?.focus();
    };
  }, [opener]);

  return (
    <dialog ref={dialog} className="workspace-card-layer" aria-labelledby={titleId}
      // The dialog fills the window, so a click beside the card reaches the dialog itself.
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className={`workspace-card ${className}`}>
        <h2 id={titleId}>{title}</h2>
        <div className="workspace-card-content">{children}</div>
        <div className="workspace-card-foot">{foot}</div>
      </div>
    </dialog>
  );
}
