import { forgetRecords } from "../../src/browser-record.ts";
import { pageChoice } from "../../src/chapter-open-focus.ts";
import type { PageTimers } from "../../src/page-timers.ts";
import { closeUnsavedTexts, pageTexts } from "../../src/unsaved-texts.ts";

/** The answers and the timers that a test gave after the open (`page-writing.ts`). */
export const given: { now: PageTimers & { fetchImpl?: typeof fetch } } = { now: {} };

/**
 * Ends the page as a browser does: the next open of a Project has no owner of the unsaved text. After a `crash` the owner
 * writes nothing more, so the caller closes the store first.
 */
export async function endPage({ crash = false } = {}): Promise<void> {
  if (!crash) await closeUnsavedTexts();
  pageTexts.last = Promise.resolve(undefined);
  pageTexts.timers = {};
  pageChoice.latest = undefined;
  forgetRecords();
  given.now = {};
}

/** The requests of one page. After `end`, the page sends nothing and gets no answer, as after a load of the browser. */
export function pageFetch(fetchImpl: typeof fetch): { fetchImpl: typeof fetch; end: () => void } {
  let ended = false;
  const never = new Promise<never>(() => {});
  return { fetchImpl: async (input, init) => {
    if (ended) return never;
    try {
      return await fetchImpl(input, init);
    } finally {
      if (ended) await never;
    }
  }, end: () => { ended = true; } };
}
