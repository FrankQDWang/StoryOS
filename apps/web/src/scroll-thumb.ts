const SHOWN_MS = 700;
let hides: ReturnType<typeof setTimeout> | undefined;

/** Shows the scrollbar thumb of the manuscript while `panel` scrolls and a moment after it (manuscript.css). */
export function showScrollThumb(panel: HTMLElement): void {
  panel.setAttribute("data-scrolling", "");
  clearTimeout(hides);
  hides = setTimeout(() => { panel.removeAttribute("data-scrolling"); }, SHOWN_MS);
}
