import type { ChallengeAdmissionTimers } from "./challenge-admission-wait.ts";
import { FIRST_RETRY_PAUSE_MS, longerPause } from "./no-answer.ts";

/** The pauses between the requests of one command that has no result yet (ADR 0159). */
export interface RetryPauses {
  /** Waits for `Retry-After`. With none, it waits for the next, longer pause, which ends at once when the network comes back. */
  wait(retryAfterSeconds?: number): Promise<void>;
  /** Ends the pause that runs. */
  end(): void;
}

export function createRetryPauses({
  setTimeoutImpl = (callback, timeout) => globalThis.setTimeout(callback, timeout),
  clearTimeoutImpl = (timer) => { globalThis.clearTimeout(timer); },
}: ChallengeAdmissionTimers = {}): RetryPauses {
  let pause = FIRST_RETRY_PAUSE_MS;
  let end = () => {};
  const online = () => {
    pause = FIRST_RETRY_PAUSE_MS;
    end();
  };
  return {
    async wait(retryAfterSeconds) {
      const answered = retryAfterSeconds !== undefined;
      const length = answered ? retryAfterSeconds * 1000 : pause;
      pause = answered ? FIRST_RETRY_PAUSE_MS : longerPause(pause);
      if (!answered) globalThis.addEventListener("online", online);
      await new Promise<void>((resolve) => {
        const timer = setTimeoutImpl(resolve, length);
        end = () => {
          clearTimeoutImpl(timer);
          resolve();
        };
      });
      end = () => {};
      globalThis.removeEventListener("online", online);
    },
    end: () => { end(); },
  };
}
