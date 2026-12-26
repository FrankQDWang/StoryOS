import { StoryOSProtocolError }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";

export type TimerHandle = number | ReturnType<typeof globalThis.setTimeout>;

export interface ChallengeAdmissionTimers {
  setTimeoutImpl?: (callback: () => void, timeout: number) => TimerHandle;
  clearTimeoutImpl?: (timer: TimerHandle) => void;
}

/** Repeats one command request while the Server refuses its Command Challenge with a rate limit. */
export interface ChallengeAdmissionWait {
  /**
   * Runs one request. On a Challenge rate limit, it returns `waiting` at once and calls `onRetry` after the
   * `Retry-After` wait. Thus the caller can do other work during the wait.
   */
  attempt<Result>(request: () => Promise<Result>, onRetry: () => void)
    : Promise<{ kind: "done"; result: Result } | { kind: "waiting" } | { kind: "cancelled" }>;
  /** Ends a current `Retry-After` wait at once and prevents later waits and attempts. */
  cancel(): void;
}

export function createChallengeAdmissionWait({
  setTimeoutImpl = (callback, timeout) => globalThis.setTimeout(callback, timeout),
  clearTimeoutImpl = (timer) => globalThis.clearTimeout(timer),
}: ChallengeAdmissionTimers = {}): ChallengeAdmissionWait {
  let cancelled = false;
  let pending: TimerHandle | undefined;
  return {
    async attempt(request, onRetry) {
      if (cancelled) return { kind: "cancelled" };
      try {
        return { kind: "done", result: await request() };
      } catch (error) {
        if (!(error instanceof StoryOSProtocolError && error.status === 429)) throw error;
        if (cancelled) return { kind: "cancelled" };
        const retryAfterSeconds = Math.max(1, error.retryAfterSeconds ?? 1);
        pending = setTimeoutImpl(() => {
          pending = undefined;
          if (!cancelled) onRetry();
        }, retryAfterSeconds * 1000);
        return { kind: "waiting" };
      }
    },
    cancel() {
      cancelled = true;
      if (pending !== undefined) clearTimeoutImpl(pending);
    },
  };
}
