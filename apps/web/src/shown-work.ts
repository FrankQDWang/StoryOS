/** The end of work that the page shows: the Server has it, it did not reach the Server, or it no longer shows. */
export type WorkEnd = "saved" | "not_saved" | "gone";

/**
 * The work that the page shows and the Server does not have yet (#2342). Each owner reports its work at the moment
 * that the page shows it, and its end with one result. Only the first end counts. A click of 导出 takes the open work
 * and waits for its ends, so work that starts after the click is not a part of that export.
 */
export interface ShownWork {
  /**
   * Reports work that the page shows now, and gives the end of it. `retry` is a step that each click starts again
   * while the work is open, such as a tree read after a change with no known result.
   */
  start(retry?: () => void): (end: WorkEnd) => void;
  /** Waits for the end of each work that is open now. False when one ended `not_saved`. */
  ended(): Promise<boolean>;
}

export function createShownWork(): ShownWork {
  const open = new Set<{ end: Promise<WorkEnd>; retry: (() => void) | undefined }>();
  return {
    start(retry) {
      let resolve: (end: WorkEnd) => void = () => {};
      const item = { end: new Promise<WorkEnd>((settle) => { resolve = settle; }), retry };
      open.add(item);
      return (end) => {
        if (!open.delete(item)) return;
        resolve(end);
      };
    },
    async ended() {
      const items = [...open];
      for (const item of items) item.retry?.();
      // Each end is a value, so no wait rejects.
      const ends = await Promise.all(items.map((item) => item.end));
      return !ends.includes("not_saved");
    },
  };
}

/** The work of no page, for a part that has no workspace view, such as a test of one part. */
export const NO_SHOWN_WORK: Pick<ShownWork, "start"> = { start: () => () => {} };
