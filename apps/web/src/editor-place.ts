/**
 * Calls `update` when the editor `dom` can move or wrap its lines again: a scroll that moves it, a new size of the
 * window, and a new size of the editor or of its panel, for example when a panel opens or a divider moves. Gives the
 * function that stops it. The card of selected text and the paragraph handle follow their text with it.
 */
export function followEditorPlace(dom: HTMLElement, update: () => void): () => void {
  const scrolled = (event: Event) => {
    if (event.target instanceof Node && event.target.contains(dom)) update();
  };
  addEventListener("scroll", scrolled, true);
  addEventListener("resize", update);
  const resize = new ResizeObserver(update);
  resize.observe(dom);
  const panel = dom.closest(".editor-panel");
  if (panel !== null) resize.observe(panel);
  return () => {
    resize.disconnect();
    removeEventListener("scroll", scrolled, true);
    removeEventListener("resize", update);
  };
}
