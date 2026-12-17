import { useEffect, useEffectEvent, useId, useRef, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

/**
 * A card over the workspace (docs/design/ui-standards.md, "Card over the workspace"). It is a modal dialog in
 * `document.body` while it is mounted: the workspace below stays mounted, the focus stays in the card, and each Esc or
 * click beside the card calls `onClose`. Only the owner closes the card, by its unmount. At the end the focus goes back
 * to `opener`. Only `children` scroll. The first element with `data-card-focus` gets the focus at the start.
 */
export function WorkspaceCard({ title, className, opener, onClose, children, foot, question = false, mark }: {
  title: string;
  /** The control that opened the card. A click does not focus a button in each browser, so the card names it. */
  opener: RefObject<HTMLElement | null>;
  /** The class of the card, which gives its width. */
  className: string;
  onClose: () => void;
  children: ReactNode;
  foot: ReactNode;
  /** A question that waits for an answer, such as 离开 or 留下, is an alert dialog that its content describes. */
  question?: boolean;
  /** The data attribute of the card, by which tests find it. */
  mark?: `data-${string}`;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  // Whether the press of the pointer started beside the card. A press that starts in the card and ends beside it
  // does not close the card.
  const pressBeside = useRef(false);
  const titleId = useId();
  const contentId = useId();
  const cancel = useEffectEvent((event: Event) => {
    event.preventDefault();
    onClose();
  });

  useEffect(() => {
    const element = dialog.current;
    if (element === null) return;
    let mounted = true;
    const show = () => {
      element.showModal();
      element.querySelector<HTMLElement>("[data-card-focus]")?.focus();
    };
    show();
    const onCancel = (event: Event) => cancel(event);
    // After a second Esc with no other input, the browser closes the dialog after its cancel event. The cancel event
    // gave the Esc to the owner, so the card shows again until the owner closes it.
    const onBrowserClose = () => {
      if (mounted) show();
    };
    element.addEventListener("cancel", onCancel);
    element.addEventListener("close", onBrowserClose);
    return () => {
      mounted = false;
      element.removeEventListener("cancel", onCancel);
      element.removeEventListener("close", onBrowserClose);
      element.close();
      opener.current?.focus();
    };
  }, [opener]);

  return createPortal(
    <dialog ref={dialog} className="workspace-card-layer" role={question ? "alertdialog" : undefined}
      aria-labelledby={titleId} aria-describedby={question ? contentId : undefined}
      // The dialog fills the window, so a press beside the card reaches the dialog itself.
      onPointerDown={(event) => { pressBeside.current = event.target === event.currentTarget; }}
      onClick={(event) => {
        if (pressBeside.current && event.target === event.currentTarget) onClose();
        pressBeside.current = false;
      }}>
      <div className={`workspace-card ${className}`} {...(mark === undefined ? {} : { [mark]: "" })}>
        {/* The title of a question can be cut, so its full text is also in the title attribute. */}
        <h2 id={titleId} title={question ? title : undefined}>{title}</h2>
        <div id={contentId} className="workspace-card-content">{children}</div>
        <div className="workspace-card-foot">{foot}</div>
      </div>
    </dialog>,
    document.body,
  );
}
