export const MANUSCRIPT_EDITOR_SELECTOR = "[data-manuscript-editor]";

export function manuscriptEditor(
  root: ParentNode,
  realm: Window & typeof globalThis,
): HTMLElement {
  const node = root.querySelector(MANUSCRIPT_EDITOR_SELECTOR);
  if (!(node instanceof realm.HTMLElement)) {
    throw new Error("the manuscript editor is missing");
  }
  return node;
}

/** The text that the page shows. A held Block has its saved text in the document, and it does not show. */
export function manuscriptBody(editor: Element): string {
  return [...editor.querySelectorAll(":scope > p:not(.held-block-hidden), :scope > h1:not(.held-block-hidden)")]
    .map((block) => [...block.childNodes].filter((node) => !(node instanceof Element && node.matches(".held-block-hidden")))
      .map((node) => node.textContent ?? "").join(""))
    .join("\n");
}

export function manuscriptIsEditable(editor: Element): boolean {
  return editor.getAttribute("contenteditable") === "true";
}

export function focusManuscriptEnd(
  editor: HTMLElement,
  realm: Window & typeof globalThis,
): void {
  editor.focus();
  const selection = realm.getSelection();
  if (selection === null) throw new Error("the manuscript selection is unavailable");
  const range = editor.ownerDocument.createRange();
  range.selectNodeContents(editor);
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
  // 20 ms after the focus, `prosemirror-view` puts its own selection back when it did not get this event.
  editor.ownerDocument.dispatchEvent(new realm.Event("selectionchange"));
}
