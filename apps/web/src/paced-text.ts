import { useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import { arrive, expectText, frame, type InkBatch, type Pacing, pacingDone, shownAtOnce } from "./text-pacing.ts";

/** The released length of a text that grows, the releases that fade, and `busy` while more text shows later. */
export type ShownText = { readonly released: number; readonly batches: readonly InkBatch[]; readonly busy: boolean };

// A shown text with the arrival that gave it.
type Paced = ShownText & { readonly text: string; readonly bound: number; readonly ended: boolean };

// The pacing of each text by its key, while an element or a panel that waits for the text holds the key.
// The state is outside the elements, so the settled answer of a Run continues the pacing of its preview.
const pacings = new Map<string, Pacing>();
const shownTexts = new Map<string, Paced>();
const holders = new Map<string, number>();
// The keys whose texts are paced from their first character.
const waiting = new Set<string>();
const listeners = new Map<string, Set<() => void>>();
// The group of each key, and the keys of the texts that grow, each with the timer of its end.
const groups = new Map<string, string>();
const growing = new Map<string, ReturnType<typeof setTimeout>>();
const growthListeners = new Set<() => void>();
/** A text that can have more characters grows until none came for this time. Two reads of it are nearer. */
export const QUIET_MS = 2_000;
let loop: number | undefined;
let lastFrame = 0;

const reducedMotion = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

function shownOf(pacing: Pacing): Paced {
  return { released: pacing.released, batches: pacing.batches, busy: !pacing.ended || pacing.released < pacing.text.length,
    text: pacing.text, bound: pacing.bound, ended: pacing.ended };
}

const same = (a: Paced, b: Paced) => a.released === b.released && a.batches === b.batches && a.busy === b.busy
  && a.text === b.text && a.bound === b.bound && a.ended === b.ended;

const tellGrowth = () => { for (const listener of growthListeners) listener(); };

/** The text of `key` has no more characters, or none came for `QUIET_MS`. */
function rest(key: string) {
  const timer = growing.get(key);
  if (timer === undefined) return;
  clearTimeout(timer);
  growing.delete(key);
  tellGrowth();
}

/** A new character of the text of `key` came. */
function grow(key: string) {
  const timer = growing.get(key);
  clearTimeout(timer);
  growing.set(key, setTimeout(() => rest(key), QUIET_MS));
  if (timer === undefined) tellGrowth();
}

/** True when `pacing` has a new character. A complete text of the page load has none. */
function hasNew(before: Pacing | undefined, pacing: Pacing): boolean {
  return pacing.text !== "" && (before === undefined ? !pacing.ended : pacing.text !== before.text || pacing.released !== before.released);
}

function put(key: string, pacing: Pacing) {
  if (pacing.ended && pacing.released >= pacing.bound) rest(key);
  else if (hasNew(pacings.get(key), pacing)) grow(key);
  const before = shownTexts.get(key);
  const shown = shownOf(pacing);
  pacings.set(key, pacing);
  if (before === undefined || !same(before, shown)) {
    shownTexts.set(key, shown);
    for (const listener of listeners.get(key) ?? []) listener();
  }
  if (!pacingDone(pacing) && loop === undefined) loop = requestAnimationFrame(step);
}

function step(now: number) {
  const dt = lastFrame === 0 ? 1000 / 60 : now - lastFrame;
  lastFrame = now;
  loop = undefined;
  for (const [key, pacing] of pacings) {
    const next = frame(pacing, now, dt);
    if (next !== pacing) put(key, next);
    // A release that fades needs the next frame also when this frame changed nothing.
    else if (!pacingDone(next) && loop === undefined) loop = requestAnimationFrame(step);
  }
  if (loop === undefined) lastFrame = 0;
}

/** The pacing after an arrival. A first text of a key shows at once, unless the page waits for its group. */
function arrival(known: Pacing | undefined, group: string | undefined, text: string, bound: number, ended: boolean) {
  const start = known ?? (group !== undefined && waiting.has(group) ? expectText() : undefined);
  return start === undefined ? shownAtOnce(text, bound, ended)
    : arrive(start, text, bound, ended, reducedMotion(), performance.now());
}

/** Holds the pacing of `key`. After the last release it goes at the end of the commit, for an element in its place. */
function hold(key: string): () => void {
  holders.set(key, (holders.get(key) ?? 0) + 1);
  return () => {
    holders.set(key, holders.get(key)! - 1);
    queueMicrotask(() => {
      if (holders.get(key) !== 0) return;
      holders.delete(key);
      pacings.delete(key);
      shownTexts.delete(key);
      groups.delete(key);
      rest(key);
    });
  };
}

/**
 * The page waits for the text of `key` and for each text of the group `key`, so their first characters are paced and
 * not shown as texts of the page load.
 */
export function expectPacedText(key: string): () => void {
  const known = pacings.get(key);
  if (known === undefined || (known.ended && pacingDone(known))) put(key, expectText());
  waiting.add(key);
  const release = hold(key);
  return () => {
    release();
    queueMicrotask(() => {
      if (!holders.has(key)) waiting.delete(key);
    });
  };
}

/** True while characters of a text wait or fade. */
export function pacedTextMoves(): boolean {
  for (const pacing of pacings.values()) if (!pacingDone(pacing)) return true;
  return false;
}

/** Shows each text that ended at once, so that a copy gets the complete text. */
export function finishEndedTexts() {
  for (const [key, pacing] of pacings) {
    if (pacing.ended && !pacingDone(pacing)) put(key, shownAtOnce(pacing.text, pacing.bound, true));
  }
}

/**
 * The shown part of `text` of `key`, of which `bound` characters can show now. `ended` is true when no more text comes.
 * With no key, the text shows at once. A new key of the group of an expected key is paced from its first character.
 */
export function usePacedText(key: string | undefined, text: string, bound: number, ended: boolean,
  group?: string): ShownText {
  const subscribe = useMemo(() => (listener: () => void) => {
    if (key === undefined) return () => {};
    const set = listeners.get(key) ?? new Set();
    listeners.set(key, set.add(listener));
    return () => {
      set.delete(listener);
      if (set.size === 0) listeners.delete(key);
    };
  }, [key]);
  const snapshot = () => key === undefined ? undefined : shownTexts.get(key);
  const stored = useSyncExternalStore(subscribe, snapshot, snapshot);
  useLayoutEffect(() => key === undefined ? undefined : hold(key), [key]);
  useLayoutEffect(() => {
    if (key !== undefined) groups.set(key, group ?? key);
  }, [key, group]);
  useLayoutEffect(() => {
    if (key === undefined) return;
    const known = pacings.get(key);
    put(key, arrival(known, group, text, bound, ended));
  }, [key, text, bound, ended, group]);
  // The subscription starts after the first commit, so the render takes the arrival as the effect above stores it.
  return useMemo(() => {
    if (key === undefined) return { released: text.length, batches: [], busy: false };
    const pacing = stored === undefined ? undefined : pacings.get(key);
    return stored !== undefined && stored.text === text && stored.bound === bound && stored.ended === ended ? stored
      : shownOf(arrival(pacing, group, text, bound, ended));
  }, [stored, key, text, bound, ended, group]);
}

const subscribeGrowth = (listener: () => void) => {
  growthListeners.add(listener);
  return () => {
    growthListeners.delete(listener);
  };
};

/** True while a text of the group `group` grows, also between two reads of it. */
export function useTextGrows(group: string | undefined): boolean {
  const read = () => group !== undefined && [...growing.keys()].some((key) => groups.get(key) === group);
  return useSyncExternalStore(subscribeGrowth, read, read);
}
