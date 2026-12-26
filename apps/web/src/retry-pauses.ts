import type { ChallengeAdmissionTimers } from "./challenge-admission-wait.ts";
import { FIRST_RETRY_PAUSE_MS, longerPause } from "./no-answer.ts";

/** The pauses between the requests of one command that has no result yet (ADR 0159). */
export interface RetryPauses {
  /** Waits for `Retry-After`. With none, it waits for the next, longer pause, which ends at once when the network comes back. */
  wait(retryAfterSeconds?: number): Promise<void>;
  /** An answer came, so the next pause is the first one again. */
  restart(): void;
  /** Ends the pause that runs. */
  end(): void;
  /** Ends the pause that runs and each later one, and no longer listens for the network. */
  close(): void;
}

export function createRetryPauses({
  setTimeoutImpl = (callback, timeout) => globalThis.setTimeout(callback, timeout),
  clearTimeoutImpl = (timer) => { globalThis.clearTimeout(timer); },
}: ChallengeAdmissionTimers = {}): RetryPauses {
  let pause = FIRST_RETRY_PAUSE_MS;
  let closed = false;
  let running: { readonly answered: boolean; readonly end: () => void } | undefined;
  const restart = () => { pause = FIRST_RETRY_PAUSE_MS; };
  const end = () => { running?.end(); };
  const online = () => {
    restart();
    if (running?.answered === false) end();
  };
  globalThis.addEventListener("online", online);
  return {
    async wait(retryAfterSeconds) {
      if (closed) return;
      const answered = retryAfterSeconds !== undefined;
      const length = answered ? retryAfterSeconds * 1000 : pause;
      pause = answered ? FIRST_RETRY_PAUSE_MS : longerPause(pause);
      await new Promise<void>((resolve) => {
        const timer = setTimeoutImpl(resolve, length);
        running = { answered, end: () => {
          clearTimeoutImpl(timer);
          resolve();
        } };
      });
      running = undefined;
    },
    restart,
    end,
    close() {
      closed = true;
      globalThis.removeEventListener("online", online);
      end();
    },
  };
}
