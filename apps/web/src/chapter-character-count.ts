import { useSyncExternalStore } from "react";

/**
 * The character count of the profile `storyos.statistics.unicode-16.0.0.v1`: the Unicode scalar values of the block
 * texts, joined with one line feed between two blocks (ADR 0108 section 2).
 */
export function chapterCharacterCount(texts: readonly string[]): number {
  let count = Math.max(texts.length - 1, 0);
  for (const text of texts) {
    for (const _scalar of text) count += 1;
  }
  return count;
}

// The editor that shows a Chapter gives its count here, and the statistics panel shows it.
let shown: number | undefined;
const listeners = new Set<() => void>();

/** The editor shows a Chapter with `count` characters, or no Chapter (`undefined`). */
export function showChapterCharacterCount(count: number | undefined): void {
  shown = count;
  for (const listener of listeners) listener();
}

/** The character count of the Chapter on the screen, or `undefined` before an editor shows a Chapter. */
export function useShownChapterCharacterCount(): number | undefined {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, () => shown);
}
