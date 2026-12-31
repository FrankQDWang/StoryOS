/**
 * The colours that the author chose for this browser (docs/design/ui-standards.md, "Settings card"). index.html loads
 * this module before the first frame, so it imports nothing.
 */

export type Colours = "system" | "light" | "dark";

const KEY = "colours";
const watchers = new Set<() => void>();

/** The choice of this page. Its one place is the attribute of the root element that ui-base.css reads. */
export function chosenColours(): Colours {
  const { colours } = document.documentElement.dataset;
  return colours === "light" || colours === "dark" ? colours : "system";
}

/** Shows the colours of `value`. A value that is no choice, and no value, are the colours of the system. */
function show(value: string | null): void {
  if (value === "light" || value === "dark") document.documentElement.dataset.colours = value;
  else delete document.documentElement.dataset.colours;
  for (const watcher of watchers) watcher();
}

function kept(): string | null {
  try {
    return globalThis.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

/** Shows the choice of the author now, and keeps it for each page of this browser. */
export function chooseColours(colours: Colours): void {
  show(colours);
  try {
    if (colours === "system") globalThis.localStorage.removeItem(KEY);
    else globalThis.localStorage.setItem(KEY, colours);
  } catch {
    // The page has the choice until its reload.
  }
}

/** Calls `watcher` after each change of the choice, also one of another tab, until the returned function runs. */
export function watchColours(watcher: () => void): () => void {
  watchers.add(watcher);
  return () => { watchers.delete(watcher); };
}

show(kept());
globalThis.addEventListener("storage", ({ key }) => {
  // The key is null when another tab clears the storage.
  if (key === KEY || key === null) show(kept());
});
