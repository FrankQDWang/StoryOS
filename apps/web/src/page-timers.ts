export type TimerHandle = number | ReturnType<typeof globalThis.setTimeout>;

/** The timers of the page. A test gives its own ones. */
export interface PageTimers {
  setTimeoutImpl?: (callback: () => void, timeout: number) => TimerHandle;
  clearTimeoutImpl?: (timer: TimerHandle) => void;
}
