import { onTestFinished } from "vitest";

/**
 * Counts the history entries that the test page adds from the call to the end of the test. The length of the history
 * of the page cannot give it: the history is joint across the files of a run, and it stops at 50 entries (#2395). The
 * count wraps `history.pushState`, and the end of the test puts the original back, also when the test fails.
 */
export function historyEntries(): () => number {
  let added = 0;
  const original = history.pushState;
  history.pushState = (data: unknown, unused: string, url?: string | URL | null) => {
    added += 1;
    original.call(history, data, unused, url);
  };
  onTestFinished(() => { Reflect.deleteProperty(history, "pushState"); });
  return () => added;
}
