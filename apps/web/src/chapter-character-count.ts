import { useSyncExternalStore } from "react";

/**
 * The character count of the profile `storyos.statistics.unicode-16.0.0.v2`: the Unicode scalar values of the block
 * texts. The border between two blocks is no character.
 */
export function chapterCharacterCount(texts: readonly string[]): number {
  let count = 0;
  for (const text of texts) {
    for (const _scalar of text) count += 1;
  }
  return count;
}

/** The Chapter on the screen and its count. The editor of a Chapter that still opens gives no `chapterId`. */
type ShownChapter = { chapterId: string | undefined; count: number };

// The editor that shows a Chapter gives its count here, and the statistics panel shows it.
let shown: ShownChapter | undefined;
const listeners = new Set<() => void>();

/** The editor shows this Chapter, or no Chapter (`undefined`). */
export function showChapterCharacterCount(chapter: ShownChapter | undefined): void {
  shown = chapter;
  for (const listener of listeners) listener();
}

/** The Chapter on the screen with its count, or `undefined` before an editor shows a Chapter. */
export function useShownChapterCharacterCount(): ShownChapter | undefined {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, () => shown);
}
