import { useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import { silentLength } from "./growing-markdown.ts";
import { arrive, expectText, frame, type InkBatch, type Pacing, pacingDone, shownAtOnce } from "./text-pacing.ts";

/**
 * The part of a growing text that the page shows: the released characters, the releases that still fade, and whether
 * more characters can come (`growing`), so that a tail that can still become a mark waits.
 */
export type ShownText = { readonly text: string; readonly batches: readonly InkBatch[]; readonly growing: boolean };

// A shown text with the pacing that gave it.
type Paced = ShownText & { readonly pacing: Pacing };

// The pacing of each text that grows, by its key (the Run), while an element or a panel that waits for the text holds
// the key. One animation frame loop moves all of them. The state is outside the elements, so the answer of a Run that
// ends continues its pacing in the element of the settled answer.
const pacings = new Map<string, Pacing>();
// The shown text of each key, which changes only when the page changes.
const shownTexts = new Map<string, Paced>();
const holders = new Map<string, number>();
const listeners = new Map<string, Set<() => void>>();
let loop: number | undefined;
let lastFrame = 0;

const reducedMotion = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

function shownOf(pacing: Pacing, before?: Paced): Paced {
  const text = pacing.text.slice(0, pacing.released);
  const growing = !pacing.ended || pacing.released < pacing.text.length;
  return before !== undefined && before.text === text && before.growing === growing && before.batches === pacing.batches
    && before.pacing.text === pacing.text && before.pacing.ended === pacing.ended
    ? before : { text, batches: pacing.batches, growing, pacing };
}

function put(key: string, pacing: Pacing) {
  const before = shownTexts.get(key);
  const shown = shownOf(pacing, before);
  pacings.set(key, pacing);
  shownTexts.set(key, shown);
  if (shown !== before) for (const listener of listeners.get(key) ?? []) listener();
  if (!pacingDone(pacing) && loop === undefined) loop = requestAnimationFrame(step);
}

function step(now: number) {
  const dt = lastFrame === 0 ? 1000 / 60 : now - lastFrame;
  lastFrame = now;
  loop = undefined;
  for (const [key, pacing] of pacings) {
    const next = frame(pacing, now, dt, silentLength);
    if (next !== pacing) put(key, next);
    // A release that fades needs the next frame also when this frame changed nothing.
    else if (!pacingDone(next) && loop === undefined) loop = requestAnimationFrame(step);
  }
  if (loop === undefined) lastFrame = 0;
}

/**
 * Holds the pacing of `key` until the returned release. After the last release, the pacing goes at the end of the
 * commit of React, so an element that takes the place of another element in the same commit continues it.
 */
function hold(key: string): () => void {
  holders.set(key, (holders.get(key) ?? 0) + 1);
  return () => {
    holders.set(key, holders.get(key)! - 1);
    queueMicrotask(() => {
      if (holders.get(key) !== 0) return;
      holders.delete(key);
      pacings.delete(key);
      shownTexts.delete(key);
    });
  };
}

/**
 * The page waits for the text of `key` while it shows its work: the first characters of the text are paced. Without
 * this, the first text of a key is a text that was there at the load of the page, and it shows at once. Returns the
 * release of the wait.
 */
export function expectPacedText(key: string): () => void {
  const known = pacings.get(key);
  if (known === undefined || pacingDone(known)) put(key, expectText());
  return hold(key);
}

/** True while a text grows on the page: characters wait or fade. */
export function pacedTextMoves(): boolean {
  for (const pacing of pacings.values()) if (!pacingDone(pacing)) return true;
  return false;
}

/**
 * The shown part of `text`, the complete text of `key` so far. `ended` is true when no more text comes. With no key,
 * the text shows at once.
 */
export function usePacedText(key: string | undefined, text: string, ended: boolean): ShownText {
  const subscribe = useMemo(() => (listener: () => void) => {
    if (key === undefined) return () => {};
    const set = listeners.get(key) ?? new Set();
    listeners.set(key, set.add(listener));
    return () => {
      set.delete(listener);
      if (set.size === 0) listeners.delete(key);
    };
  }, [key]);
  const stored = useSyncExternalStore(subscribe, () => key === undefined ? undefined : shownTexts.get(key));
  useLayoutEffect(() => key === undefined ? undefined : hold(key), [key]);
  useLayoutEffect(() => {
    if (key === undefined) return;
    const known = pacings.get(key);
    put(key, known === undefined ? shownAtOnce(text, ended) : arrive(known, text, ended, reducedMotion()));
  }, [key, text, ended]);
  // The render shows the text of an arrival as the effect above stores it.
  return useMemo(() => key === undefined ? { text, batches: [], growing: false }
    : stored === undefined ? { text, batches: [], growing: !ended }
      : stored.pacing.text === text && stored.pacing.ended === ended ? stored
        : shownOf(arrive(stored.pacing, text, ended, reducedMotion())), [stored, text, key, ended]);
}
